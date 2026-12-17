-- Only active owners change group member roles.
--
-- Policies "Active owners can update group members" and
-- "Active members can reactivate members", plus the
-- prevent_client_group_member_role_change trigger:
-- * an active member who is not an owner cannot change anyone's role (their
--   own, another member's, or an owner's), including while reactivating a
--   member who left; the refusal is 42501 with a fixed message and no row
--   changes;
-- * an active member can still reactivate a member who left, as 'member'
--   (also a former owner);
-- * an active owner can still promote and demote;
-- * SECURITY DEFINER paths still work for client callers: leaving, removing,
--   ownership hand-over (remove_group_member) and
--   update_my_group_membership_visibility; so do service_role and direct
--   database sessions.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(38);

-- O owner, M and X active members, L member who left, F former owner who
-- left, S outsider.
INSERT INTO auth.users (id, email) VALUES
  ('a7000000-0000-4000-8000-000000000001', 'owner-roles@example.com'),
  ('a7000000-0000-4000-8000-000000000002', 'member-roles@example.com'),
  ('a7000000-0000-4000-8000-000000000003', 'other-roles@example.com'),
  ('a7000000-0000-4000-8000-000000000004', 'left-roles@example.com'),
  ('a7000000-0000-4000-8000-000000000005', 'former-owner-roles@example.com'),
  ('a7000000-0000-4000-8000-000000000006', 'outsider-roles@example.com');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b7000000-0000-4000-8000-000000000001', 'Member roles',
   'a7000000-0000-4000-8000-000000000001');

INSERT INTO public.group_members (group_id, user_id, role, status, left_at, joined_at) VALUES
  ('b7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001',
   'owner', 'active', NULL, '2026-01-01 00:00:00'),
  ('b7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000002',
   'member', 'active', NULL, '2026-01-02 00:00:00'),
  ('b7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000003',
   'member', 'active', NULL, '2026-01-03 00:00:00'),
  ('b7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000004',
   'member', 'left', now(), '2026-01-04 00:00:00'),
  ('b7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000005',
   'owner', 'left', now(), '2026-01-05 00:00:00')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status,
    left_at = EXCLUDED.left_at, joined_at = EXCLUDED.joined_at;

CREATE TEMP VIEW gm_state AS
SELECT user_id, role::text || '/' || status::text AS state
FROM public.group_members
WHERE group_id = 'b7000000-0000-4000-8000-000000000001';

-- ---------------------------------------------------------------------------
-- Shape
-- ---------------------------------------------------------------------------

-- 1
SELECT has_trigger('public', 'group_members',
  'prevent_client_group_member_role_change',
  'group_members has the client role change trigger');

-- 2
SELECT is(
  (SELECT prosecdef FROM pg_proc
   WHERE oid = 'public.prevent_client_group_member_role_change()'::regprocedure),
  false,
  'the trigger function is not SECURITY DEFINER (it must see the caller role)'
);

-- 3
SELECT policies_are('public', 'group_members', ARRAY[
  'Users can view members of their groups',
  'Group owners can add members',
  'Users can leave groups or owners can remove members',
  'Active owners can update group members',
  'Active members can reactivate members'
], 'group_members has the owner and reactivation UPDATE policies');

-- ---------------------------------------------------------------------------
-- Active member (not owner): role changes are refused
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

-- 4
SELECT throws_ok(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000002'$$,
  '42501',
  'Permission denied: only an active group owner can change member roles',
  'only owners change roles: a member cannot make themselves owner'
);

-- 5
SELECT throws_ok(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  '42501',
  'Permission denied: only an active group owner can change member roles',
  'only owners change roles: a member cannot make another member owner'
);

-- 6
SELECT throws_ok(
  $$UPDATE public.group_members SET role = 'member'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000001'$$,
  '42501',
  'Permission denied: only an active group owner can change member roles',
  'only owners change roles: a member cannot change an owner to member'
);

-- 7
SELECT throws_ok(
  $$UPDATE public.group_members
    SET status = 'active', left_at = NULL, role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000004'$$,
  '42501',
  'Permission denied: only an active group owner can change member roles',
  'only owners change roles: a member cannot reactivate someone as owner'
);

-- 8
SELECT throws_ok(
  $$UPDATE public.group_members
    SET status = 'active', left_at = NULL
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000005'$$,
  '42501',
  'new row violates row-level security policy for table "group_members"',
  'a member cannot reactivate a former owner while keeping the owner role'
);

-- 9
SELECT throws_ok(
  $$UPDATE public.group_members SET left_at = now()
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000001'$$,
  '42501',
  'new row violates row-level security policy for table "group_members"',
  'a member cannot edit an owner row (the result must be an active member)'
);

-- 10
SELECT throws_ok(
  $$UPDATE public.group_members SET status = 'left', left_at = now()
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  '42501',
  'new row violates row-level security policy for table "group_members"',
  'a member cannot set another row to left directly (remove_group_member does that)'
);

RESET ROLE;

-- 11
SELECT results_eq(
  $$SELECT user_id::text, state FROM gm_state ORDER BY user_id$$,
  $$VALUES
    ('a7000000-0000-4000-8000-000000000001', 'owner/active'),
    ('a7000000-0000-4000-8000-000000000002', 'member/active'),
    ('a7000000-0000-4000-8000-000000000003', 'member/active'),
    ('a7000000-0000-4000-8000-000000000004', 'member/left'),
    ('a7000000-0000-4000-8000-000000000005', 'owner/left')$$,
  'refused updates leave every row unchanged'
);

-- ---------------------------------------------------------------------------
-- Active member (not owner): reactivation as member still works
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

-- 12
SELECT lives_ok(
  $$UPDATE public.group_members
    SET status = 'active', left_at = NULL, role = 'member'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000004'$$,
  'a member can reactivate a member who left, as member'
);

-- 13
SELECT lives_ok(
  $$UPDATE public.group_members
    SET status = 'active', left_at = NULL, role = 'member'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000005'$$,
  'a member can reactivate a former owner, as member'
);

RESET ROLE;

-- 14
SELECT is(
  (SELECT state FROM gm_state WHERE user_id = 'a7000000-0000-4000-8000-000000000004'),
  'member/active',
  'the member who left is active again as member'
);

-- 15
SELECT is(
  (SELECT state FROM gm_state WHERE user_id = 'a7000000-0000-4000-8000-000000000005'),
  'member/active',
  'the former owner is active again as member'
);

-- 16
SELECT is(
  (SELECT left_at FROM public.group_members
   WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
     AND user_id = 'a7000000-0000-4000-8000-000000000004'),
  NULL,
  'reactivation cleared left_at'
);

-- ---------------------------------------------------------------------------
-- Active owner: role changes still work
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 17
SELECT lives_ok(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  'an owner can make a member owner'
);

RESET ROLE;
-- 18
SELECT is(
  (SELECT state FROM gm_state WHERE user_id = 'a7000000-0000-4000-8000-000000000003'),
  'owner/active',
  'the member is now owner'
);

SET LOCAL ROLE authenticated;
-- 19
SELECT lives_ok(
  $$UPDATE public.group_members SET role = 'member'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  'an owner can change an owner back to member'
);

-- 20
SELECT lives_ok(
  $$UPDATE public.group_members SET status = 'left', left_at = now()
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000004'$$,
  'an owner can still update other columns of a member row'
);

RESET ROLE;
-- 21
SELECT results_eq(
  $$SELECT user_id::text, state FROM gm_state
    WHERE user_id IN ('a7000000-0000-4000-8000-000000000003',
                      'a7000000-0000-4000-8000-000000000004')
    ORDER BY user_id$$,
  $$VALUES
    ('a7000000-0000-4000-8000-000000000003', 'member/active'),
    ('a7000000-0000-4000-8000-000000000004', 'member/left')$$,
  'owner changes were applied'
);

-- ---------------------------------------------------------------------------
-- Owner who has left, outsider: no rows change
-- ---------------------------------------------------------------------------

-- F was reactivated as member above; put back a departed owner for this case.
UPDATE public.group_members SET role = 'owner', status = 'left', left_at = now()
WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
  AND user_id = 'a7000000-0000-4000-8000-000000000005';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
-- 22
SELECT is_empty(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000002'
    RETURNING id$$,
  'an owner who has left updates no rows'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
-- 23
SELECT is_empty(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000002'
    RETURNING id$$,
  'an outsider updates no rows'
);
RESET ROLE;

-- 24
SELECT is(
  (SELECT state FROM gm_state WHERE user_id = 'a7000000-0000-4000-8000-000000000002'),
  'member/active',
  'the member is still a member'
);

-- ---------------------------------------------------------------------------
-- Trusted paths
-- ---------------------------------------------------------------------------

-- 25. service_role can change roles.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000002'$$,
  'service_role can change a role'
);
RESET ROLE;

-- 26
SELECT is(
  (SELECT state FROM gm_state WHERE user_id = 'a7000000-0000-4000-8000-000000000002'),
  'owner/active',
  'service_role role change applied'
);

-- 27. Direct database session.
SELECT lives_ok(
  $$UPDATE public.group_members SET role = 'member'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000002'$$,
  'a direct database session can change a role'
);

-- 28. A member archives the group for themselves (SECURITY DEFINER).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.update_my_group_membership_visibility(
      'b7000000-0000-4000-8000-000000000001', true, NULL)$$,
  'a member can archive the group with update_my_group_membership_visibility'
);

-- 29. A member removes another member (remove_group_member; any active member
-- may, see 20251217100000_admin_free_groups.sql).
SELECT lives_ok(
  $$SELECT public.remove_group_member(
      'b7000000-0000-4000-8000-000000000001',
      'a7000000-0000-4000-8000-000000000003')$$,
  'a member can remove another member with remove_group_member'
);

-- 30. The owner leaves: ownership passes to the earliest active member (M).
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.remove_group_member(
      'b7000000-0000-4000-8000-000000000001',
      'a7000000-0000-4000-8000-000000000001')$$,
  'the owner can leave with remove_group_member'
);
RESET ROLE;

-- 31
SELECT is(
  (SELECT archived_at IS NOT NULL FROM public.group_members
   WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
     AND user_id = 'a7000000-0000-4000-8000-000000000002'),
  true,
  'the archive was recorded'
);

-- 32
SELECT results_eq(
  $$SELECT user_id::text, state FROM gm_state
    WHERE user_id IN ('a7000000-0000-4000-8000-000000000001',
                      'a7000000-0000-4000-8000-000000000002',
                      'a7000000-0000-4000-8000-000000000003')
    ORDER BY user_id$$,
  $$VALUES
    ('a7000000-0000-4000-8000-000000000001', 'member/left'),
    ('a7000000-0000-4000-8000-000000000002', 'owner/active'),
    ('a7000000-0000-4000-8000-000000000003', 'member/left')$$,
  'remove and leave applied, and ownership passed to the earliest active member'
);

-- 33
SELECT is(
  (SELECT role::text FROM public.participants
   WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
     AND user_id = 'a7000000-0000-4000-8000-000000000002'
     AND type = 'member'),
  'owner',
  'the new owner''s participant role follows'
);

-- 34. The new owner (M) can now change roles directly.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT lives_ok(
  $$UPDATE public.group_members
    SET status = 'active', left_at = NULL, role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000001'$$,
  'the new owner can reactivate the previous owner as owner'
);

-- 35. A member who has left cannot change roles.
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
SELECT is_empty(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000004'
    RETURNING id$$,
  'a member who has left updates no rows'
);
RESET ROLE;

-- 36
SELECT is(
  (SELECT state FROM gm_state WHERE user_id = 'a7000000-0000-4000-8000-000000000001'),
  'owner/active',
  'the previous owner is active again as owner'
);

-- 37. The member leaves on their own (remove_group_member on self).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.remove_group_member(
      'b7000000-0000-4000-8000-000000000001',
      'a7000000-0000-4000-8000-000000000002')$$,
  'an owner can leave while another owner stays'
);
RESET ROLE;

-- 38
SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
     AND role = 'owner' AND status = 'active'),
  1,
  'one active owner remains'
);

SELECT * FROM finish();
ROLLBACK;
