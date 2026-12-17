-- Block direct client writes to participants.user_id (follow-up to #671, #676).
--
-- After 20261217090000_lock_down_participant_linking.sql, the participants
-- INSERT/UPDATE policies still let a client set user_id directly:
-- * an active member (including a guest who is an active member), and
-- * a group creator who has left (is_user_active_group_member falls back to
--   groups.created_by, see #675)
-- could point a participant at any account without going through
-- connect_group_participant's checks. In a direct group the
-- relink_direct_participant trigger then also adds that account as a member.
--
-- Fix: a BEFORE INSERT OR UPDATE trigger refuses, with 42501,
-- * an INSERT that sets a non-null user_id, and
-- * an UPDATE that changes user_id,
-- when the effective role (current_user) is `authenticated` or `anon`, i.e. a
-- PostgREST request made with a user or anon key.
--
-- Trusted writers are unaffected because current_user is not a client role
-- for them:
-- * service_role requests (current_user = service_role): the phone-invite
--   link in group-members/invitations (_shared/phone-invite-link.ts) and
--   delete-account;
-- * direct database sessions (migrations, pgTAP, owner SQL);
-- * SECURITY DEFINER functions and triggers, which run as their owner
--   (postgres). Every public function that writes participants is SECURITY
--   DEFINER: sync_participant_state, get_or_create_participant,
--   merge_participant_into_canonical, create_or_get_direct_group,
--   merge_guest_into_user, remove_group_member and
--   auto_create_participant_for_invitation. So is every function that calls
--   them: connect_group_participant, accept_group_invitation,
--   auto_create_participant_for_member, auto_update_participant_for_member,
--   handle_new_user, redeem_group_invite_link_registered and
--   repair_participant_duplicates.
--
-- The trigger function itself is deliberately NOT SECURITY DEFINER: it must
-- see the caller's effective role.
--
-- Deploy order: the edge functions from #671 (which moved the phone-invite
-- user_id write to the service-role client) are live in production since
-- 2026-12-17, so no live client path writes user_id with a user JWT.

BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_client_participant_user_id_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' AND NEW.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'Permission denied: participants.user_id can only be set by the server (connect the person instead)'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Permission denied: participants.user_id can only be changed by the server (connect the person instead)'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_client_participant_user_id_change() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.prevent_client_participant_user_id_change() IS
  'Trigger: refuses (42501) client (authenticated/anon) INSERTs that set participants.user_id and UPDATEs that change it. service_role, direct DB sessions and SECURITY DEFINER functions are allowed.';

DROP TRIGGER IF EXISTS prevent_client_participant_user_id_change ON public.participants;
CREATE TRIGGER prevent_client_participant_user_id_change
  BEFORE INSERT OR UPDATE ON public.participants
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_client_participant_user_id_change();

COMMIT;
