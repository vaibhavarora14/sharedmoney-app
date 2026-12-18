-- Invitation accept RPCs check the caller (#674); membership helpers read the
-- membership row only (#675).
--
-- 1. accept_group_invitation(invitation_id, accepting_user_id)
--    Same body as 20261218130000 plus a caller check before any write. Allowed:
--      a. a trusted caller: service_role, or a direct database session
--         without a JWT (migrations, pgTAP, SQL run by the owner);
--      b. the accepting account itself (auth.uid() = accepting_user_id);
--      c. an active, non-guest member of the invitation's group
--         (current_user_can_link_group_participants). This is the existing
--         "member adds an existing account" path in the invitations and
--         group-members edge functions, which call this RPC with the caller's
--         token and the invited account's id.
--    Anyone else gets 42501 'Permission denied: you cannot accept this
--    invitation' and nothing is written; the invitation stays pending. The
--    email-match and phone checks are unchanged. Signature, return type,
--    SECURITY DEFINER and the pinned search_path are unchanged.
--
-- 2. accept_pending_invitations_for_user(user_email)
--    No app, edge-function or test code calls it, so EXECUTE is revoked from
--    PUBLIC, anon and authenticated (service_role keeps it). The body also
--    refuses a signed-in caller unless user_email is the caller's own account
--    email (case-insensitive), and search_path is pinned. Signature and return
--    type are unchanged.
--
-- 3. is_user_group_owner / is_user_active_group_member
--    No group-creator fallback: owner = an active group_members row with role
--    'owner'; active member = an active group_members row. Every creator gets
--    an owner row from add_group_creator_as_owner when the group is created,
--    so a creator who is still in the group passes as before; a creator who
--    left no longer does. Signatures, SECURITY DEFINER, search_path and grants
--    are unchanged. Callers (re-checked): group_members UPDATE "Active members
--    can reactivate members", group_members DELETE "Users can leave groups or
--    owners can remove members", group_invitations INSERT/UPDATE/DELETE,
--    participants UPDATE, add_group_member and submit_moderation_action. None
--    needs a policy change.
--
-- Deploy order: `supabase db push` runs before functions deploy. The deployed
-- edge functions already call accept_group_invitation either for the caller's
-- own account (POST /invitations/:id/accept) or as a group member adding an
-- existing account (invitations POST, group-members POST), so they keep
-- working. Nothing deployed calls accept_pending_invitations_for_user.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. accept_group_invitation
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accept_group_invitation(
  invitation_id UUID,
  accepting_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_jwt_role TEXT := NULLIF(auth.jwt() ->> 'role', '');
  -- Trusted callers: service_role, or a direct database session without a
  -- JWT (migrations, pgTAP, SQL run by the owner).
  v_trusted_caller BOOLEAN :=
    v_jwt_role IS NOT DISTINCT FROM 'service_role'
    OR (v_caller IS NULL AND v_jwt_role IS NULL);
  v_invitation RECORD;
  v_email TEXT;
BEGIN
  -- 1. Get user email
  SELECT email INTO v_email FROM auth.users WHERE id = accepting_user_id;

  -- 2. Lock and Check Invitation
  SELECT * INTO v_invitation FROM public.group_invitations
  WHERE id = invitation_id AND status = 'pending' AND expires_at >= CURRENT_TIMESTAMP
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found or expired';
  END IF;

  -- 3. Caller: trusted, the accepting account itself, or an active non-guest
  --    member of the invitation's group.
  IF NOT v_trusted_caller
     AND (v_caller IS NULL OR v_caller IS DISTINCT FROM accepting_user_id)
     AND NOT public.current_user_can_link_group_participants(v_invitation.group_id) THEN
    RAISE EXCEPTION 'Permission denied: you cannot accept this invitation'
      USING ERRCODE = '42501';
  END IF;

  IF v_invitation.email IS NULL THEN
    IF v_invitation.phone IS NULL
       OR (v_caller IS NOT NULL AND v_caller IS DISTINCT FROM accepting_user_id)
       OR NOT public.user_has_confirmed_phone(accepting_user_id, v_invitation.phone) THEN
      RAISE EXCEPTION 'Permission denied: this invitation cannot be accepted for this account'
        USING ERRCODE = '42501';
    END IF;
  ELSIF LOWER(v_invitation.email) != LOWER(v_email) THEN
    RAISE EXCEPTION 'Invitation email mismatch';
  END IF;

  -- 4. Update Invitation
  UPDATE public.group_invitations
  SET status = 'accepted', accepted_at = CURRENT_TIMESTAMP
  WHERE id = invitation_id;

  -- 5. Sync participant and ensure membership.
  PERFORM public.sync_participant_state(
    v_invitation.group_id,
    accepting_user_id,
    v_invitation.email,
    'member',
    'member'
  );

  INSERT INTO public.group_members (group_id, user_id, role)
  VALUES (v_invitation.group_id, accepting_user_id, 'member')
  ON CONFLICT (group_id, user_id) DO UPDATE SET status = 'active', left_at = NULL;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_group_invitation(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_group_invitation(UUID, UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. accept_pending_invitations_for_user
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accept_pending_invitations_for_user(
  user_email TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_jwt_role TEXT := NULLIF(auth.jwt() ->> 'role', '');
  -- Trusted callers: service_role, or a direct database session without a
  -- JWT (migrations, pgTAP, SQL run by the owner).
  v_trusted_caller BOOLEAN :=
    v_jwt_role IS NOT DISTINCT FROM 'service_role'
    OR (v_caller IS NULL AND v_jwt_role IS NULL);
  invitation_record RECORD;
  v_user_id UUID;
  accepted_count INTEGER := 0;
BEGIN
  -- A signed-in caller may only accept invitations sent to their own email.
  IF NOT v_trusted_caller
     AND (
       v_caller IS NULL
       OR NOT EXISTS (
         SELECT 1
         FROM auth.users u
         WHERE u.id = v_caller
           AND u.email IS NOT NULL
           AND LOWER(u.email) = LOWER(user_email)
       )
     ) THEN
    RAISE EXCEPTION 'Permission denied: you can only accept invitations sent to your own email'
      USING ERRCODE = '42501';
  END IF;

  -- Get user ID from email
  SELECT id INTO v_user_id
  FROM auth.users
  WHERE LOWER(email) = LOWER(user_email);

  IF v_user_id IS NULL THEN
    RETURN 0;
  END IF;

  -- Find all pending invitations for this email that haven't expired
  FOR invitation_record IN
    SELECT * FROM public.group_invitations
    WHERE LOWER(email) = LOWER(user_email)
    AND status = 'pending'
    AND expires_at >= CURRENT_TIMESTAMP
    FOR UPDATE
  LOOP
    -- Check if user is already a member
    IF NOT EXISTS (
      SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = invitation_record.group_id
      AND gm.user_id = v_user_id
    ) THEN
      -- Add user to group
      INSERT INTO public.group_members (group_id, user_id, role)
      VALUES (invitation_record.group_id, v_user_id, 'member')
      ON CONFLICT (group_id, user_id) DO NOTHING;
    END IF;

    -- Mark invitation as accepted
    UPDATE public.group_invitations
    SET status = 'accepted', accepted_at = CURRENT_TIMESTAMP
    WHERE id = invitation_record.id;

    accepted_count := accepted_count + 1;
  END LOOP;

  -- Mark expired invitations
  UPDATE public.group_invitations
  SET status = 'expired'
  WHERE LOWER(email) = LOWER(user_email)
  AND status = 'pending'
  AND expires_at < CURRENT_TIMESTAMP;

  RETURN accepted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_pending_invitations_for_user(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_pending_invitations_for_user(TEXT) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Membership helpers: membership row only, no creator fallback
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_user_group_owner(check_group_id UUID, check_user_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.group_members
    WHERE group_id = check_group_id
      AND user_id = check_user_id
      AND role = 'owner'
      AND status = 'active'
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public;

REVOKE ALL ON FUNCTION public.is_user_group_owner(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_user_group_owner(uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_user_active_group_member(check_group_id UUID, check_user_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.group_members
    WHERE group_id = check_group_id
      AND user_id = check_user_id
      AND status = 'active'
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public;

REVOKE ALL ON FUNCTION public.is_user_active_group_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_user_active_group_member(uuid, uuid) TO authenticated, service_role;

COMMIT;
