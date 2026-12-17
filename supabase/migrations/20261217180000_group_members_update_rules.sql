-- Only active group owners change member roles.
--
-- Role changes are limited to active group owners; other members can still
-- reactivate a row as member. This migration covers UPDATE;
-- 20261217181000_owner_role_rule_on_member_writes.sql applies the same owner
-- rule to INSERT and connect_group_participant.
-- accept_phone_invite_for_existing_user (20261217150000) already follows it:
-- p_role 'owner' needs an active owner caller, otherwise it writes 'member'.
--
-- This migration:
-- 1. Adds public.is_user_active_group_owner(group_id, user_id): an ACTIVE
--    group_members row with role 'owner' (no group-creator fallback, same as
--    requireCanManageParticipants since #677).
-- 2. Replaces the UPDATE policy with two policies:
--    * "Active owners can update group members": active owners may update
--      rows in their group.
--    * "Active members can reactivate members": other active members may
--      update a row only if it ends up status = 'active' and role = 'member'
--      (reactivation), never to set or clear 'owner'.
-- 3. Adds the BEFORE UPDATE trigger prevent_client_group_member_role_change.
--    When the effective role (current_user) is `authenticated` or `anon`,
--    i.e. a PostgREST request with a user or anon key, it refuses (42501) a
--    change to role unless the caller is an active owner of the group,
--    including changing an owner to 'member'. One case stays open:
--    reactivating a row that has left (status 'left' -> 'active') with role
--    'member', so a former owner can be re-added as a member by any active
--    member.
--
-- Trusted writers are unaffected because current_user is not a client role
-- for them:
-- * SECURITY DEFINER functions and triggers, which run as their owner
--   (postgres): remove_group_member (leave/remove and ownership hand-over),
--   update_my_group_membership_visibility, accept_group_invitation,
--   accept_pending_invitations_for_user, connect_group_participant,
--   accept_phone_invite_for_existing_user (phone-invite link),
--   redeem_group_invite_link_registered, create_or_get_direct_group,
--   relink_direct_participant, add_group_creator_as_owner, handle_new_user
--   and merge_guest_into_user;
-- * service_role requests (delete-account);
-- * direct database sessions (migrations, pgTAP, owner SQL).
--
-- The trigger function itself is deliberately NOT SECURITY DEFINER: it must
-- see the caller's effective role.
--
-- Table grants are unchanged (core_api_privileges keeps table-wide UPDATE for
-- authenticated; RLS and this trigger decide what an update may do).

BEGIN;

CREATE OR REPLACE FUNCTION public.is_user_active_group_owner(check_group_id uuid, check_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.group_members
    WHERE group_id = check_group_id
      AND user_id = check_user_id
      AND role = 'owner'
      AND status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION public.is_user_active_group_owner(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_user_active_group_owner(uuid, uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.is_user_active_group_owner(uuid, uuid) IS
  'True when the user has an active group_members row with role owner in the group (no group-creator fallback).';

DROP POLICY IF EXISTS "Active members can update group members" ON public.group_members;
DROP POLICY IF EXISTS "Active owners can update group members" ON public.group_members;
DROP POLICY IF EXISTS "Active members can reactivate members" ON public.group_members;

CREATE POLICY "Active owners can update group members"
  ON public.group_members
  FOR UPDATE
  TO authenticated
  USING (public.is_user_active_group_owner(group_id, auth.uid()))
  WITH CHECK (public.is_user_active_group_owner(group_id, auth.uid()));

CREATE POLICY "Active members can reactivate members"
  ON public.group_members
  FOR UPDATE
  TO authenticated
  USING (public.is_user_active_group_member(group_id, auth.uid()))
  WITH CHECK (
    public.is_user_active_group_member(group_id, auth.uid())
    AND status = 'active'
    AND role = 'member'
  );

CREATE OR REPLACE FUNCTION public.prevent_client_group_member_role_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS NOT DISTINCT FROM OLD.role THEN
    RETURN NEW;
  END IF;

  -- Reactivating a row that has left, as a plain member.
  IF OLD.status = 'left'
     AND NEW.status = 'active'
     AND NEW.role = 'member'
     AND NEW.group_id = OLD.group_id THEN
    RETURN NEW;
  END IF;

  IF public.is_user_active_group_owner(OLD.group_id, auth.uid())
     AND public.is_user_active_group_owner(NEW.group_id, auth.uid()) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Permission denied: only an active group owner can change member roles'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_client_group_member_role_change() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.prevent_client_group_member_role_change() IS
  'Trigger: refuses (42501) client (authenticated/anon) UPDATEs that change group_members.role unless the caller is an active owner of the group. Reactivating a left row as member is allowed. service_role, direct DB sessions and SECURITY DEFINER functions are allowed.';

DROP TRIGGER IF EXISTS prevent_client_group_member_role_change ON public.group_members;
CREATE TRIGGER prevent_client_group_member_role_change
  BEFORE UPDATE ON public.group_members
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_client_group_member_role_change();

COMMIT;
