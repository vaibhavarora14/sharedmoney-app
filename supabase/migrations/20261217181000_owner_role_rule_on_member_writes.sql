-- Role choice follows the same owner rule on every path.
--
-- Role changes are limited to active group owners; other members can still
-- add or reactivate a row as 'member'. 20261217180000 applies this rule to
-- UPDATE. This migration applies it to the two remaining ways a row's role is
-- chosen:
--
-- 1. INSERT policy "Group owners can add members": an active owner
--    (is_user_active_group_owner) may insert any role. Everyone else the
--    policy admitted before (is_user_group_owner) may insert role 'member'
--    only.
--    Group creation is unaffected: create_group (and any direct insert into
--    groups) fires the SECURITY DEFINER trigger add_group_creator_as_owner,
--    which writes the creator's owner row as the table owner, outside RLS;
--    create_or_get_direct_group is SECURITY DEFINER too. The other SECURITY
--    DEFINER writers
--    (accept_group_invitation, accept_pending_invitations_for_user,
--    redeem_group_invite_link_registered, relink_direct_participant,
--    handle_new_user, merge_guest_into_user) and service_role are also
--    outside RLS. accept_phone_invite_for_existing_user (SECURITY DEFINER,
--    20261217150000) checks the same rule itself: 'owner' only for an active
--    owner caller, 'member' otherwise. The group-members and invitations edge
--    functions insert with the caller's token: an active owner's chosen role,
--    or 'member'.
--
-- 2. connect_group_participant keeps its signature, grants, pinned
--    search_path and caller check. Only the role choice changes: p_role is
--    used for a trusted caller (service_role JWT, or a direct database session
--    with no JWT) or an active owner of the group; any other caller links the
--    account as 'member'. A row that is already 'owner' stays 'owner'.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. INSERT policy
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Group owners can add members" ON public.group_members;

CREATE POLICY "Group owners can add members"
  ON public.group_members
  FOR INSERT
  WITH CHECK (
    public.is_user_active_group_owner(group_id, auth.uid())
    OR (
      role = 'member'
      AND public.is_user_group_owner(group_id, auth.uid())
    )
  );

-- ---------------------------------------------------------------------------
-- 2. connect_group_participant: owner rule for the role choice
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.connect_group_participant(
  p_participant_id UUID,
  p_user_id UUID,
  p_role TEXT DEFAULT 'member'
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
BEGIN
  SELECT *
  INTO v_participant
  FROM public.participants
  WHERE id = p_participant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant not found';
  END IF;

  -- Everyone other than a trusted caller must be an active, non-guest member
  -- of the participant's group.
  IF NOT v_trusted_caller THEN
    IF NOT public.current_user_can_link_group_participants(v_participant.group_id) THEN
      RAISE EXCEPTION 'Permission denied: you must be an active member of this group to connect people'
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

REVOKE ALL ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT) IS
  'Connects an existing group participant to an auth user while preserving transaction, split, and settlement history. User callers must be active, non-guest members of the group. p_role applies only for trusted callers (service_role, no JWT) and active group owners; other callers link as member, and an existing owner row stays owner.';

COMMIT;
