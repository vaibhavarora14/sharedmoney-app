-- connect_group_participant checks the account it links.
--
-- The function now takes two optional contact parameters and checks the
-- target account (p_user_id) before any write. The 3-argument version is
-- dropped in this migration, so only the checked signature stays granted.
-- Calls that pass only p_participant_id, p_user_id and p_role (by name or by
-- position) resolve to the new function, with both contacts NULL.
--
-- Rules for a user caller (anyone other than a trusted caller):
--
-- 1. Caller check (unchanged, from 20261217090000): the caller must be an
--    active, non-guest member of the participant's group.
--
-- 2. The target account must be one the caller may link. Either:
--    a. it matches a contact: its auth.users email equals p_contact_email
--       (trimmed, case-insensitive, as get_user_id_by_email), or its
--       profiles.phone equals p_contact_phone (trimmed, as the edge lookup).
--       When both contacts are NULL or blank, the participant row's saved
--       email/phone are used instead, which is what the participants edge
--       function looks up when no contact is typed; or
--    b. it is already linked to a participant in a group the caller has
--       shared: the caller has a group_members row there (any status) or
--       created that group. This is the same rule as hasBeenGroupedIn in
--       the participants edge function, used by "add existing account".
--
-- 3. The target must not be a guest (auth.users.is_anonymous), and neither
--    the caller nor the target may have blocked the other (same rule as the
--    edge helper isMutuallyBlocked; caller = target is never a block).
--
-- Every refusal in 2-3 raises the same 42501 message, so the error does not
-- say which rule refused it. All checks run before any write.
--
-- Trusted callers (service_role JWT, or a direct database session without a
-- JWT: migrations, pgTAP, SQL run by the owner) skip rules 1-3. They run
-- server code that chose the account itself, and they have no caller account
-- for the shared-group and block rules to apply to.
--
-- Unchanged from 20261217181000: pinned search_path, grants (authenticated,
-- service_role), and the role rule: p_role is used only for a trusted caller
-- or an active owner of the group; anyone else links as 'member', and an
-- existing owner row stays 'owner'.

BEGIN;

DROP FUNCTION IF EXISTS public.connect_group_participant(UUID, UUID, TEXT);

CREATE FUNCTION public.connect_group_participant(
  p_participant_id UUID,
  p_user_id UUID,
  p_role TEXT DEFAULT 'member',
  p_contact_email TEXT DEFAULT NULL,
  p_contact_phone TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_participant RECORD;
  v_user_email TEXT;
  v_canonical_participant_id UUID;
  v_caller UUID := auth.uid();
  v_jwt_role TEXT := NULLIF(auth.jwt() ->> 'role', '');
  -- Trusted callers: service_role, or a direct database session without a
  -- JWT (migrations, pgTAP, SQL run by the owner).
  v_trusted_caller BOOLEAN :=
    v_jwt_role IS NOT DISTINCT FROM 'service_role'
    OR (v_caller IS NULL AND v_jwt_role IS NULL);
  v_role TEXT;
  v_contact_email TEXT := NULLIF(LOWER(TRIM(p_contact_email)), '');
  v_contact_phone TEXT := NULLIF(TRIM(p_contact_phone), '');
  v_account_allowed BOOLEAN;
BEGIN
  SELECT *
  INTO v_participant
  FROM public.participants
  WHERE id = p_participant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant not found';
  END IF;

  IF NOT v_trusted_caller THEN
    -- 1. The caller must be an active, non-guest member of the group.
    IF NOT public.current_user_can_link_group_participants(v_participant.group_id) THEN
      RAISE EXCEPTION 'Permission denied: you must be an active member of this group to connect people'
        USING ERRCODE = '42501';
    END IF;

    -- 2a. Contact match. With no contact given, use the saved contact.
    IF v_contact_email IS NULL AND v_contact_phone IS NULL THEN
      v_contact_email := NULLIF(LOWER(TRIM(v_participant.email)), '');
      v_contact_phone := NULLIF(TRIM(v_participant.phone), '');
    END IF;

    v_account_allowed :=
      (
        v_contact_email IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM auth.users u
          WHERE u.id = p_user_id
            AND LOWER(u.email) = v_contact_email
        )
      )
      OR (
        v_contact_phone IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.profiles pr
          WHERE pr.id = p_user_id
            AND pr.phone = v_contact_phone
        )
      )
      -- 2b. Already linked to a participant in a group the caller has
      -- shared (any membership status, or the group's creator).
      OR EXISTS (
        SELECT 1
        FROM public.participants sp
        JOIN public.groups g ON g.id = sp.group_id
        WHERE sp.user_id = p_user_id
          AND (
            g.created_by = v_caller
            OR EXISTS (
              SELECT 1
              FROM public.group_members gm
              WHERE gm.group_id = sp.group_id
                AND gm.user_id = v_caller
            )
          )
      );

    -- 3. No guest target, and no block in either direction.
    IF NOT v_account_allowed
       OR EXISTS (
         SELECT 1
         FROM auth.users u
         WHERE u.id = p_user_id
           AND COALESCE(u.is_anonymous, false)
       )
       OR (
         v_caller IS DISTINCT FROM p_user_id
         AND EXISTS (
           SELECT 1
           FROM public.user_blocks ub
           WHERE (ub.blocker_id = v_caller AND ub.blocked_user_id = p_user_id)
              OR (ub.blocker_id = p_user_id AND ub.blocked_user_id = v_caller)
         )
       ) THEN
      RAISE EXCEPTION 'This account can''t be connected to this participant'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Role choice. Only a trusted caller or an active owner of the group picks
  -- the role; anyone else links the account as 'member'. An existing owner
  -- row stays owner (see the upsert below).
  IF v_trusted_caller
     OR public.is_user_active_group_owner(v_participant.group_id, v_caller) THEN
    v_role := p_role;
  ELSE
    v_role := 'member';
  END IF;

  IF v_participant.user_id IS NOT NULL
     AND v_participant.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Participant is already connected to another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT LOWER(TRIM(email))
  INTO v_user_email
  FROM auth.users
  WHERE id = p_user_id;

  IF v_user_email IS NULL THEN
    RAISE EXCEPTION 'User email not found';
  END IF;

  v_canonical_participant_id := public.sync_participant_state(
    v_participant.group_id,
    p_user_id,
    COALESCE(v_participant.email, v_user_email),
    v_role,
    'member'
  );

  INSERT INTO public.group_members (group_id, user_id, role, status, left_at)
  VALUES (v_participant.group_id, p_user_id, v_role, 'active', NULL)
  ON CONFLICT (group_id, user_id)
  DO UPDATE SET
    role = CASE
      WHEN public.group_members.role = 'owner' THEN public.group_members.role
      ELSE EXCLUDED.role
    END,
    status = 'active',
    left_at = NULL;

  IF v_canonical_participant_id <> p_participant_id THEN
    PERFORM public.merge_participant_into_canonical(
      v_canonical_participant_id,
      p_participant_id
    );
  END IF;

  RETURN v_canonical_participant_id;
END;
$$;

REVOKE ALL ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT, TEXT, TEXT) IS
  'Connects an existing group participant to an auth user while preserving transaction, split, and settlement history. User callers must be active, non-guest members of the group, and the account must match p_contact_email/p_contact_phone (or the participant''s saved contact when both are NULL) or already be linked to a participant in a group the caller has shared; guest accounts and blocks in either direction are refused. Trusted callers (service_role, no JWT) skip these checks. p_role applies only for trusted callers and active group owners; other callers link as member, and an existing owner row stays owner.';

COMMIT;
