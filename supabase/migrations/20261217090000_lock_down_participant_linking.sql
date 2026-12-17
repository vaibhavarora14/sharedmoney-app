-- Lock down participant linking (people-first redesign, slice 0).
--
-- Found by reading the code, not exploited:
-- 1. connect_group_participant is SECURITY DEFINER and executable by
--    `authenticated`, with no caller check. Any signed-in user could call
--    /rpc/connect_group_participant directly to link any placeholder to any
--    account and create an active membership for it.
-- 2. The participants UPDATE policy accepted any group_members row (no status
--    check) and any column, so a former member, or any member, could set
--    participants.user_id from the client. In a direct group the
--    relink_direct_participant trigger then adds that user as a member.
--
-- Fix:
-- 1. connect_group_participant keeps its grant to `authenticated` (the
--    participants edge function calls it with the caller's token), but a
--    caller with a user JWT must now be an ACTIVE member of the participant's
--    group and must not be a guest. Trusted callers (service_role JWT, or a
--    direct database session with no JWT such as migrations and pgTAP) are
--    unchanged. It also refuses to re-point a participant that is already
--    linked to a different account. The linking and merge logic itself is
--    unchanged. search_path is now pinned.
-- 2. A BEFORE INSERT OR UPDATE OF user_id trigger rejects any change to
--    participants.user_id made directly by the `authenticated` or `anon`
--    roles. SECURITY DEFINER functions (connect, sync_participant_state,
--    merge_participant_into_canonical, merge_guest_into_user,
--    reassign_guest_direct_keys, remove_group_member, accept_group_invitation,
--    handle_new_user, create_or_get_direct_group, ...) run as their owner, so
--    they still pass, as do service_role and auth-admin writes.
-- 3. The participants UPDATE policy now requires an active member (or the
--    group creator), matching requireCanManageParticipants in the edge
--    function and the existing group_members UPDATE policy.
-- 4. current_user_can_link_group_participants(group) is the single caller rule
--    for linking: an ACTIVE group_members row for auth.uid() (no group-creator
--    fallback) and not a guest. connect_group_participant uses it, and the
--    phone-invite link path in the group-members/invitations edge functions
--    calls it with the caller's token before accepting the invitation and
--    before its service-role write. (is_user_active_group_member, used there
--    before, returns true for a creator who has left the group.)
-- 5. get_or_create_participant and sync_participant_state are SECURITY DEFINER
--    with no caller check, and `authenticated` could still execute them via
--    /rpc, which reached the same "link any account / placeholder" hole. No
--    client, edge-function or test code calls them as a client role (only
--    seed.sql and SECURITY DEFINER functions/triggers, which run as the
--    owner), so EXECUTE is revoked from PUBLIC, anon and authenticated.

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Shared caller rule for linking a participant to an account
-- ---------------------------------------------------------------------------

-- SECURITY DEFINER so the group_members lookup does not depend on RLS. It only
-- answers for auth.uid() itself, so it reveals nothing about other users.
CREATE OR REPLACE FUNCTION public.current_user_can_link_group_participants(
  p_group_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND NOT public.current_user_is_guest()
    AND EXISTS (
      SELECT 1
      FROM public.group_members gm
      WHERE gm.group_id = p_group_id
        AND gm.user_id = auth.uid()
        AND gm.status = 'active'
    );
$$;

REVOKE ALL ON FUNCTION public.current_user_can_link_group_participants(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_can_link_group_participants(UUID) TO authenticated, service_role;

COMMENT ON FUNCTION public.current_user_can_link_group_participants(UUID) IS
  'True when the calling user is an active (status = active), non-guest member of the group. Group creators who left are not included. Used by connect_group_participant and the phone-invite link path.';

-- ---------------------------------------------------------------------------
-- 1. connect_group_participant: caller check + pinned search_path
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
BEGIN
  SELECT *
  INTO v_participant
  FROM public.participants
  WHERE id = p_participant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant not found';
  END IF;

  -- Trusted callers: service_role, or a direct database session without a
  -- JWT (migrations, pgTAP, SQL run by the owner). Everyone else must be an
  -- active, non-guest member of the participant's group.
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND (v_caller IS NOT NULL OR v_jwt_role IS NOT NULL) THEN
    IF NOT public.current_user_can_link_group_participants(v_participant.group_id) THEN
      RAISE EXCEPTION 'Permission denied: you must be an active member of this group to connect people'
        USING ERRCODE = '42501';
    END IF;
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
    p_role,
    'member'
  );

  INSERT INTO public.group_members (group_id, user_id, role, status, left_at)
  VALUES (v_participant.group_id, p_user_id, p_role, 'active', NULL)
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
  'Connects an existing group participant to an auth user while preserving transaction, split, and settlement history. User callers must be active, non-guest members of the group.';

-- ---------------------------------------------------------------------------
-- 2. Block client-side changes to participants.user_id
-- ---------------------------------------------------------------------------

-- SECURITY INVOKER on purpose: current_user must be the role that issued the
-- write. Inside a SECURITY DEFINER function it is the function owner.
CREATE OR REPLACE FUNCTION public.prevent_client_participant_user_id_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' AND NEW.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'Permission denied: participants.user_id can only be set by the server'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Permission denied: participants.user_id can only be changed by the server'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_client_participant_user_id_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS prevent_client_participant_user_id_change ON public.participants;
CREATE TRIGGER prevent_client_participant_user_id_change
  BEFORE INSERT OR UPDATE OF user_id ON public.participants
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_client_participant_user_id_change();

-- ---------------------------------------------------------------------------
-- 3. Participants UPDATE policy: active members (or the group creator) only
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Users can update participants in their groups" ON public.participants;
DROP POLICY IF EXISTS "Active members can update participants in their groups" ON public.participants;

CREATE POLICY "Active members can update participants in their groups"
  ON public.participants
  FOR UPDATE
  TO authenticated
  USING (public.is_user_active_group_member(group_id, auth.uid()))
  WITH CHECK (public.is_user_active_group_member(group_id, auth.uid()));

-- ---------------------------------------------------------------------------
-- 4. Unchecked SECURITY DEFINER participant writers: server-only
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.get_or_create_participant(UUID, UUID, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_participant_state(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

COMMIT;
