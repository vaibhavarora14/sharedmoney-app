-- #675: is_user_group_owner / is_user_active_group_member read the
-- group_members row only. A group creator who has left gets FALSE from both
-- and is refused by every policy that uses them; an active owner and an
-- active member keep their access; a new group still gives its creator an
-- active owner row.
--
-- Accounts (all synthetic):
--   C  creator of G, has left               67500..01
--   O  active owner of G                    67500..02
--   M  active member of G                   67500..03
--   T  active member of G (removal target)  67500..04
--   R  former member of G (reactivation)    67500..05
--   N  creates a new group                  67500..06
--   U  second removal target                67500..07

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(30);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('67500000-0000-4000-8000-000000000001', 'dc-creator@example.com', false),
  ('67500000-0000-4000-8000-000000000002', 'dc-owner@example.com', false),
  ('67500000-0000-4000-8000-000000000003', 'dc-member@example.com', false),
  ('67500000-0000-4000-8000-000000000004', 'dc-target@example.com', false),
  ('67500000-0000-4000-8000-000000000005', 'dc-former@example.com', false),
  ('67500000-0000-4000-8000-000000000006', 'dc-new@example.com', false),
  ('67500000-0000-4000-8000-000000000007', 'dc-target2@example.com', false);

INSERT INTO public.groups (id, name, created_by) VALUES
  ('67510000-0000-4000-8000-000000000001', 'Departed creator', '67500000-0000-4000-8000-000000000001');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000002', 'owner', 'active'),
  ('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000003', 'member', 'active'),
  ('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000004', 'member', 'active'),
  ('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000005', 'member', 'active'),
  ('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000007', 'member', 'active');

-- The creator (owner row from add_group_creator_as_owner) and R leave.
UPDATE public.group_members
SET status = 'left', left_at = NOW()
WHERE group_id = '67510000-0000-4000-8000-000000000001'
  AND user_id IN ('67500000-0000-4000-8000-000000000001',
                  '67500000-0000-4000-8000-000000000005');

INSERT INTO public.group_invitations (id, group_id, email, invited_by, status, token) VALUES
  ('67520000-0000-4000-8000-000000000001', '67510000-0000-4000-8000-000000000001', 'dc-inv1@example.com', '67500000-0000-4000-8000-000000000002', 'pending', 'dc-tok-1'),
  ('67520000-0000-4000-8000-000000000002', '67510000-0000-4000-8000-000000000001', 'dc-inv2@example.com', '67500000-0000-4000-8000-000000000002', 'pending', 'dc-tok-2');

INSERT INTO public.participants (id, group_id, type, full_name) VALUES
  ('67530000-0000-4000-8000-000000000001', '67510000-0000-4000-8000-000000000001', 'member', 'Placeholder');

CREATE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

-- Runs one statement as the current role and returns the affected row count
-- (RLS hides rows the caller may not change, so a refusal is 0 rows).
CREATE FUNCTION pg_temp.rows_affected(p_sql TEXT) RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  v_count INTEGER;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE FUNCTION pg_temp.member_state(p_user UUID) RETURNS TEXT
LANGUAGE sql AS $$
  SELECT COALESCE((
    SELECT role || '/' || status FROM public.group_members
    WHERE group_id = '67510000-0000-4000-8000-000000000001' AND user_id = p_user
  ), 'none');
$$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- 1-4
SELECT ok(NOT public.is_user_group_owner('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000001'),
  'is_user_group_owner: FALSE for a creator who has left');
SELECT ok(NOT public.is_user_active_group_member('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000001'),
  'is_user_active_group_member: FALSE for a creator who has left');
SELECT ok(public.is_user_group_owner('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000002'),
  'is_user_group_owner: TRUE for an active owner');
SELECT ok(public.is_user_active_group_member('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000003')
  AND NOT public.is_user_group_owner('67510000-0000-4000-8000-000000000001', '67500000-0000-4000-8000-000000000003'),
  'active member: active member TRUE, owner FALSE');

-- ---------------------------------------------------------------------------
-- Creator who has left: refused everywhere
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('67500000-0000-4000-8000-000000000001');

-- 5. group_invitations UPDATE
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_invitations SET status = 'cancelled'
    WHERE id = '67520000-0000-4000-8000-000000000001'$$),
  0, 'departed creator: group_invitations UPDATE changes no row');

-- 6. group_invitations DELETE
SELECT is(
  pg_temp.rows_affected($$DELETE FROM public.group_invitations
    WHERE id = '67520000-0000-4000-8000-000000000002'$$),
  0, 'departed creator: group_invitations DELETE removes no row');

-- 7. group_invitations INSERT
SELECT throws_ok(
  $$INSERT INTO public.group_invitations (group_id, email, invited_by, token)
    VALUES ('67510000-0000-4000-8000-000000000001', 'dc-new-inv@example.com',
            '67500000-0000-4000-8000-000000000001', 'dc-tok-3')$$,
  '42501',
  'new row violates row-level security policy for table "group_invitations"',
  'departed creator: group_invitations INSERT is refused');

-- 8. group_members UPDATE (reactivate a former member)
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_members SET status = 'active', left_at = NULL
    WHERE group_id = '67510000-0000-4000-8000-000000000001'
      AND user_id = '67500000-0000-4000-8000-000000000005'$$),
  0, 'departed creator: cannot reactivate a former member');

-- 9. group_members UPDATE (reactivate themself)
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_members SET status = 'active', left_at = NULL
    WHERE group_id = '67510000-0000-4000-8000-000000000001'
      AND user_id = '67500000-0000-4000-8000-000000000001'$$),
  0, 'departed creator: cannot reactivate themself');

-- 10. group_members DELETE of another member
SELECT is(
  pg_temp.rows_affected($$DELETE FROM public.group_members
    WHERE group_id = '67510000-0000-4000-8000-000000000001'
      AND user_id = '67500000-0000-4000-8000-000000000004'$$),
  0, 'departed creator: cannot remove another member');

-- 11. participants UPDATE
SELECT is(
  pg_temp.rows_affected($$UPDATE public.participants SET full_name = 'Renamed by creator'
    WHERE id = '67530000-0000-4000-8000-000000000001'$$),
  0, 'departed creator: participants UPDATE changes no row');

-- 12. add_group_member (uses is_user_group_owner for role member)
SELECT throws_ok(
  $$SELECT public.add_group_member('67510000-0000-4000-8000-000000000001',
      '67500000-0000-4000-8000-000000000006', 'member',
      p_contact_email => 'dc-new@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'departed creator: add_group_member is refused');

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 13. Nothing changed.
SELECT results_eq(
  $$SELECT id::text, status::text FROM public.group_invitations
    WHERE group_id = '67510000-0000-4000-8000-000000000001' ORDER BY id$$,
  $$VALUES ('67520000-0000-4000-8000-000000000001', 'pending'),
           ('67520000-0000-4000-8000-000000000002', 'pending')$$,
  'departed creator: invitations unchanged and none added');
-- 14
SELECT results_eq(
  $$SELECT user_id::text, role::text || '/' || status::text FROM public.group_members
    WHERE group_id = '67510000-0000-4000-8000-000000000001' ORDER BY user_id$$,
  $$VALUES ('67500000-0000-4000-8000-000000000001', 'owner/left'),
           ('67500000-0000-4000-8000-000000000002', 'owner/active'),
           ('67500000-0000-4000-8000-000000000003', 'member/active'),
           ('67500000-0000-4000-8000-000000000004', 'member/active'),
           ('67500000-0000-4000-8000-000000000005', 'member/left'),
           ('67500000-0000-4000-8000-000000000007', 'member/active')$$,
  'departed creator: memberships unchanged');
-- 15
SELECT is(
  (SELECT full_name::text FROM public.participants WHERE id = '67530000-0000-4000-8000-000000000001'),
  'Placeholder', 'departed creator: participant unchanged');

-- ---------------------------------------------------------------------------
-- Active owner and active member keep the same actions
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;

-- Member-level actions: active member M.
SELECT pg_temp.act_as('67500000-0000-4000-8000-000000000003');

-- 16
SELECT lives_ok(
  $$INSERT INTO public.group_invitations (group_id, email, invited_by, token)
    VALUES ('67510000-0000-4000-8000-000000000001', 'dc-member-inv@example.com',
            '67500000-0000-4000-8000-000000000003', 'dc-tok-4')$$,
  'active member: group_invitations INSERT allowed');
-- 17
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_members SET status = 'active', left_at = NULL
    WHERE group_id = '67510000-0000-4000-8000-000000000001'
      AND user_id = '67500000-0000-4000-8000-000000000005'$$),
  1, 'active member: can reactivate a former member');
-- 18
SELECT is(
  pg_temp.rows_affected($$UPDATE public.participants SET full_name = 'Renamed by member'
    WHERE id = '67530000-0000-4000-8000-000000000001'$$),
  1, 'active member: participants UPDATE allowed');
-- 19. Owner-only actions stay closed to a plain member.
SELECT is(
  pg_temp.rows_affected($$DELETE FROM public.group_members
    WHERE group_id = '67510000-0000-4000-8000-000000000001'
      AND user_id = '67500000-0000-4000-8000-000000000004'$$),
  0, 'active member: cannot remove another member (owner only)');

-- Owner-level actions: active owner O.
SELECT pg_temp.act_as('67500000-0000-4000-8000-000000000002');

-- 20
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_invitations SET status = 'cancelled'
    WHERE id = '67520000-0000-4000-8000-000000000001'$$),
  1, 'active owner: group_invitations UPDATE allowed');
-- 21
SELECT is(
  pg_temp.rows_affected($$DELETE FROM public.group_invitations
    WHERE id = '67520000-0000-4000-8000-000000000002'$$),
  1, 'active owner: group_invitations DELETE allowed');
-- 22
SELECT is(
  pg_temp.rows_affected($$DELETE FROM public.group_members
    WHERE group_id = '67510000-0000-4000-8000-000000000001'
      AND user_id = '67500000-0000-4000-8000-000000000004'$$),
  1, 'active owner: can remove another member');
-- 23
SELECT lives_ok(
  $$INSERT INTO public.group_invitations (group_id, email, invited_by, token)
    VALUES ('67510000-0000-4000-8000-000000000001', 'dc-owner-inv@example.com',
            '67500000-0000-4000-8000-000000000002', 'dc-tok-5')$$,
  'active owner: group_invitations INSERT allowed');

-- 24. Any member can still remove themself.
SELECT pg_temp.act_as('67500000-0000-4000-8000-000000000007');
SELECT is(
  pg_temp.rows_affected($$DELETE FROM public.group_members
    WHERE group_id = '67510000-0000-4000-8000-000000000001'
      AND user_id = '67500000-0000-4000-8000-000000000007'$$),
  1, 'a member can still remove their own row');

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 25
SELECT is(
  (SELECT string_agg(user_id::text || '=' || role::text || '/' || status::text, ',' ORDER BY user_id)
   FROM public.group_members
   WHERE group_id = '67510000-0000-4000-8000-000000000001'
     AND user_id IN ('67500000-0000-4000-8000-000000000004',
                     '67500000-0000-4000-8000-000000000005',
                     '67500000-0000-4000-8000-000000000007')),
  '67500000-0000-4000-8000-000000000005=member/active',
  'allowed actions took effect (T and U removed, R reactivated)');

-- ---------------------------------------------------------------------------
-- New group: the creator gets an active owner row and can invite
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('67500000-0000-4000-8000-000000000006');

-- 26
SELECT lives_ok(
  $$SELECT public.create_group('Departed creator new group', NULL)$$,
  'a user can create a group');

RESET ROLE;
CREATE TEMP TABLE dc_new_group AS
  SELECT id FROM public.groups
  WHERE created_by = '67500000-0000-4000-8000-000000000006'
    AND name = 'Departed creator new group';
GRANT SELECT ON dc_new_group TO authenticated;

-- 27
SELECT is(
  (SELECT gm.role::text || '/' || gm.status::text FROM public.group_members gm
   JOIN dc_new_group g ON g.id = gm.group_id
   WHERE gm.user_id = '67500000-0000-4000-8000-000000000006'),
  'owner/active', 'new group: the creator has an active owner row');
-- 28
SELECT ok(
  (SELECT public.is_user_group_owner(id, '67500000-0000-4000-8000-000000000006')
     AND public.is_user_active_group_member(id, '67500000-0000-4000-8000-000000000006')
   FROM dc_new_group),
  'new group: both helpers are TRUE for the creator');

SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('67500000-0000-4000-8000-000000000006');
-- 29
SELECT lives_ok(
  $$INSERT INTO public.group_invitations (group_id, email, invited_by, token)
    SELECT id, 'dc-new-group-inv@example.com', '67500000-0000-4000-8000-000000000006', 'dc-tok-6'
    FROM dc_new_group$$,
  'new group: the creator can invite');
-- 30
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_invitations SET status = 'cancelled'
    WHERE token = 'dc-tok-6'$$),
  1, 'new group: the creator can cancel their invitation');
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT * FROM finish();
ROLLBACK;
