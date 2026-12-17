-- Atomic phone-invite link for an existing account (#673).
--
-- Before: the group-members and invitations edge functions linked a phone
-- invite in three separate writes:
--   1. mark the invitation accepted with the caller's client (RLS: owners only),
--   2. link the phone placeholder participant with the service-role client,
--   3. insert group_members with the caller's client (RLS: owners only).
-- For an active non-owner member, step 1 silently updated 0 rows, step 2
-- succeeded and step 3 failed with a 500, leaving a linked person with no
-- membership and a pending invitation.
--
-- After: one SECURITY DEFINER function does all of it in one transaction:
--   * caller check: public.current_user_can_link_group_participants(group),
--     the same rule as connect_group_participant (ACTIVE group_members row, no
--     group-creator fallback, not a guest). Refused callers get 42501 and
--     nothing is written. Adding someone as an owner additionally needs the
--     caller to be an active owner (the old path only let owners insert
--     group_members, so this keeps non-owners from granting ownership).
--   * locks the pending phone invitation of that group and marks it accepted;
--   * target check, before any write: p_user_id must have a profile whose
--     phone equals the invitation phone (the same exact, trimmed E.164 match
--     the edge functions use to find the account), must not be a guest
--     (auth.users.is_anonymous), and the caller and target must not have
--     blocked each other in either direction (same rule as the edge helper
--     isMutuallyBlocked; no refusal when caller = target). Every one of these
--     gets the same neutral 22023 message, so a refusal does not reveal a
--     block or a guest account;
--   * links the invited placeholder participant (user_id IS NULL guard). A
--     placeholder already linked to a different account, or an account that
--     already has its own person in the group, is refused with 23505 before
--     any write (merging two people touches split history and is out of
--     scope here);
--   * inserts the group_members row; idempotent when the membership already
--     exists (an active row is left as is, a left row is reactivated).
--
-- Deploy order: this migration only ADDS a function. The currently live edge
-- functions do not call it and keep their exact behaviour until the new
-- functions are deployed (the pipeline applies migrations first). The new
-- functions call only this RPC on the phone path, so if they ever ran before
-- this migration the call fails with "function not found" before any write.

BEGIN;

CREATE OR REPLACE FUNCTION public.accept_phone_invite_for_existing_user(
  p_group_id UUID,
  p_invitation_id UUID,
  p_user_id UUID,
  p_role TEXT DEFAULT 'member'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_role TEXT := COALESCE(NULLIF(TRIM(p_role), ''), 'member');
  v_invitation RECORD;
  v_placeholder RECORD;
  v_member RECORD;
  v_now TIMESTAMPTZ := CURRENT_TIMESTAMP;
BEGIN
  -- 1. Caller check before anything else (no reads of invitation data).
  IF v_caller IS NULL
     OR NOT public.current_user_can_link_group_participants(p_group_id) THEN
    RAISE EXCEPTION 'Permission denied: you must be an active member of this group to add people'
      USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('member', 'owner') THEN
    RAISE EXCEPTION 'Invalid role: must be member or owner'
      USING ERRCODE = '22023';
  END IF;

  IF v_role = 'owner' AND NOT EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = v_caller
      AND gm.status = 'active'
      AND gm.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'Permission denied: only group owners can add someone as an owner'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'Invitation and user are required'
      USING ERRCODE = '22023';
  END IF;

  -- 2. Lock the pending phone invitation of this group.
  SELECT gi.id, gi.phone
  INTO v_invitation
  FROM public.group_invitations gi
  WHERE gi.id = p_invitation_id
    AND gi.group_id = p_group_id
    AND gi.status = 'pending'
    AND gi.phone IS NOT NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending phone invitation not found for this group'
      USING ERRCODE = 'P0002';
  END IF;

  -- 3. The target must be the account the invitation was sent to: a
  --    non-guest whose profile phone is the invitation phone (exact, trimmed
  --    match, as findUserIdByPhone does), and not blocked either way.
  IF NOT EXISTS (
       SELECT 1
       FROM public.profiles pr
       WHERE pr.id = p_user_id
         AND pr.phone IS NOT NULL
         AND pr.phone = BTRIM(v_invitation.phone)
     )
     OR EXISTS (
       SELECT 1
       FROM auth.users u
       WHERE u.id = p_user_id
         AND COALESCE(u.is_anonymous, false)
     )
     OR (
       v_caller <> p_user_id
       AND EXISTS (
         SELECT 1
         FROM public.user_blocks ub
         WHERE (ub.blocker_id = v_caller AND ub.blocked_user_id = p_user_id)
            OR (ub.blocker_id = p_user_id AND ub.blocked_user_id = v_caller)
       )
     ) THEN
    RAISE EXCEPTION 'This account cannot accept this phone invitation'
      USING ERRCODE = '22023';
  END IF;

  -- 4. Validate the link before writing anything.
  SELECT p.id, p.user_id
  INTO v_placeholder
  FROM public.participants p
  WHERE p.group_id = p_group_id
    AND p.phone = v_invitation.phone
  FOR UPDATE;

  IF FOUND
     AND v_placeholder.user_id IS NOT NULL
     AND v_placeholder.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'This phone invite is already connected to another account'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.participants p
    WHERE p.group_id = p_group_id
      AND p.user_id = p_user_id
      AND p.id IS DISTINCT FROM v_placeholder.id
  ) THEN
    RAISE EXCEPTION 'This account already has a person in this group'
      USING ERRCODE = '23505';
  END IF;

  -- 5. Accept the invitation.
  UPDATE public.group_invitations
  SET status = 'accepted',
      accepted_at = v_now,
      accepted_by = p_user_id
  WHERE id = v_invitation.id;

  -- 6. Link the invited placeholder (no-op if it is gone or already ours).
  UPDATE public.participants
  SET user_id = p_user_id,
      phone = NULL,
      type = 'member',
      role = v_role,
      joined_at = v_now,
      updated_at = v_now
  WHERE group_id = p_group_id
    AND phone = v_invitation.phone
    AND type = 'invited'
    AND user_id IS NULL;

  -- 7. Membership. An active row is kept as is; a left row is reactivated.
  INSERT INTO public.group_members (group_id, user_id, role, status, left_at)
  VALUES (p_group_id, p_user_id, v_role, 'active', NULL)
  ON CONFLICT (group_id, user_id)
  DO UPDATE SET
    role = EXCLUDED.role,
    status = 'active',
    left_at = NULL
  WHERE public.group_members.status = 'left';

  SELECT gm.id, gm.group_id, gm.user_id, gm.role, gm.joined_at
  INTO v_member
  FROM public.group_members gm
  WHERE gm.group_id = p_group_id
    AND gm.user_id = p_user_id;

  RETURN jsonb_build_object(
    'id', v_member.id,
    'group_id', v_member.group_id,
    'user_id', v_member.user_id,
    'role', v_member.role,
    'joined_at', v_member.joined_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_phone_invite_for_existing_user(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.accept_phone_invite_for_existing_user(UUID, UUID, UUID, TEXT) TO authenticated;

COMMENT ON FUNCTION public.accept_phone_invite_for_existing_user(UUID, UUID, UUID, TEXT) IS
  'Atomically accepts a pending phone invitation for an existing account: marks it accepted, links the invited placeholder participant and ensures an active membership. Caller must be an active, non-guest member (current_user_can_link_group_participants); adding an owner needs an active owner. The target must have a profile whose phone is the invitation phone, must not be a guest, and must not be blocked by or have blocked the caller (22023 otherwise). 42501 when refused, 23505 when the placeholder or account is already linked, P0002 when no pending phone invitation exists.';

COMMIT;
