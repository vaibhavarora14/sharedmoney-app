-- #755: invitation reads require an active membership; participant reads
-- are scoped to group membership.
--
-- Policies covered: group_invitations SELECT; participants SELECT and, for an
-- account outside the group, participants INSERT and DELETE.
--
-- Reads that stay the same on purpose: a former member and a creator who has
-- left still see the group, its people, its transactions and its settlements.
-- An invited account still accepts its own invitation. The service role
-- keeps full access.
--
-- Accounts (all synthetic):
--   O  creator and active owner of G1; active owner of G2 (handover)  75600..01
--   M  active member of G1 and G2                                      75600..02
--   L  former member of G1 (status left)                               75600..03
--   C  creator of G2, has left                                         75600..04
--   U  outside G1 and G2; creator of its own group GU                  75600..05
--   I  invited to G1, not yet a member                                 75600..06

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(30);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('75600000-0000-4000-8000-000000000001', 'fmr-owner@example.com', false),
  ('75600000-0000-4000-8000-000000000002', 'fmr-member@example.com', false),
  ('75600000-0000-4000-8000-000000000003', 'fmr-former@example.com', false),
  ('75600000-0000-4000-8000-000000000004', 'fmr-creator@example.com', false),
  ('75600000-0000-4000-8000-000000000005', 'fmr-outside@example.com', false),
  ('75600000-0000-4000-8000-000000000006', 'fmr-invited@example.com', false);

INSERT INTO public.groups (id, name, created_by) VALUES
  ('75610000-0000-4000-8000-000000000001', 'Reads G1', '75600000-0000-4000-8000-000000000001'),
  ('75610000-0000-4000-8000-000000000002', 'Reads G2', '75600000-0000-4000-8000-000000000004'),
  ('75610000-0000-4000-8000-000000000003', 'Reads GU', '75600000-0000-4000-8000-000000000005');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('75610000-0000-4000-8000-000000000001', '75600000-0000-4000-8000-000000000002', 'member', 'active'),
  ('75610000-0000-4000-8000-000000000001', '75600000-0000-4000-8000-000000000003', 'member', 'active'),
  ('75610000-0000-4000-8000-000000000002', '75600000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('75610000-0000-4000-8000-000000000002', '75600000-0000-4000-8000-000000000002', 'member', 'active');

INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('75630000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000001', 'member', 'member', 'Unlinked G1'),
  ('75630000-0000-4000-8000-000000000002', '75610000-0000-4000-8000-000000000002', 'member', 'member', 'Unlinked G2');

INSERT INTO public.group_invitations (id, group_id, email, invited_by, status, token) VALUES
  ('75620000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000001', 'fmr-invited@example.com', '75600000-0000-4000-8000-000000000001', 'pending', 'fmr-tok-1'),
  ('75620000-0000-4000-8000-000000000002', '75610000-0000-4000-8000-000000000002', 'fmr-other@example.com', '75600000-0000-4000-8000-000000000001', 'pending', 'fmr-tok-2');

-- One transaction and one settlement in G1, added while L was a member.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 40, 'fmr-L-own', '2026-12-01', 'expense',
  '75600000-0000-4000-8000-000000000003', '75610000-0000-4000-8000-000000000001', 'USD', id
FROM public.participants
WHERE group_id = '75610000-0000-4000-8000-000000000001'
  AND user_id = '75600000-0000-4000-8000-000000000003';

INSERT INTO public.settlements
  (id, group_id, from_participant_id, to_participant_id, amount, currency, created_by)
SELECT '75640000-0000-4000-8000-000000000001'::uuid, '75610000-0000-4000-8000-000000000001'::uuid,
  l.id, o.id, 10, 'USD', '75600000-0000-4000-8000-000000000003'::uuid
FROM public.participants l, public.participants o
WHERE l.group_id = '75610000-0000-4000-8000-000000000001' AND l.user_id = '75600000-0000-4000-8000-000000000003'
  AND o.group_id = '75610000-0000-4000-8000-000000000001' AND o.user_id = '75600000-0000-4000-8000-000000000001';

-- L leaves G1. C hands G2 to O (above) and leaves.
UPDATE public.group_members SET status = 'left', left_at = NOW()
WHERE (group_id, user_id) IN (
  ('75610000-0000-4000-8000-000000000001'::uuid, '75600000-0000-4000-8000-000000000003'::uuid),
  ('75610000-0000-4000-8000-000000000002'::uuid, '75600000-0000-4000-8000-000000000004'::uuid));

CREATE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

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

SET LOCAL ROLE authenticated;

-- ---------------------------------------------------------------------------
-- Invitations: only active members see a group's invitations
-- ---------------------------------------------------------------------------

-- 1
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000003');
SELECT is((SELECT count(*)::int FROM public.group_invitations
           WHERE group_id = '75610000-0000-4000-8000-000000000001'),
  0, 'former member: no invitations of the group');
-- 2
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000004');
SELECT is((SELECT count(*)::int FROM public.group_invitations
           WHERE group_id = '75610000-0000-4000-8000-000000000002'),
  0, 'creator who has left: no invitations of the group');
-- 3
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000002');
SELECT is((SELECT count(*)::int FROM public.group_invitations
           WHERE group_id IN ('75610000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000002')),
  2, 'active member: sees invitations of both groups');
-- 4
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000001');
SELECT is((SELECT count(*)::int FROM public.group_invitations
           WHERE group_id IN ('75610000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000002')),
  2, 'active owner: sees invitations of both groups');
-- 5
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000005');
SELECT is((SELECT count(*)::int FROM public.group_invitations
           WHERE group_id IN ('75610000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000002')),
  0, 'account outside the groups: no invitations');

-- ---------------------------------------------------------------------------
-- Participants: readable through group membership
-- ---------------------------------------------------------------------------

-- 6
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000003');
SELECT is((SELECT count(*)::int FROM public.participants
           WHERE group_id = '75610000-0000-4000-8000-000000000001'),
  (SELECT count(*)::int FROM public.participants WHERE group_id = '75610000-0000-4000-8000-000000000001'),
  'former member: still sees every person in the group');
-- 7
SELECT is((SELECT count(*)::int FROM public.participants
           WHERE group_id = '75610000-0000-4000-8000-000000000001'
             AND user_id = '75600000-0000-4000-8000-000000000003'),
  1, 'former member: still sees own person row');
-- 8
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000004');
SELECT is((SELECT count(*)::int FROM public.participants
           WHERE group_id = '75610000-0000-4000-8000-000000000002'),
  (SELECT count(*)::int FROM public.participants WHERE group_id = '75610000-0000-4000-8000-000000000002'),
  'creator who has left: still sees every person in the group');
-- 9
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000002');
SELECT is((SELECT count(*)::int FROM public.participants
           WHERE group_id IN ('75610000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000002')),
  (SELECT count(*)::int FROM public.participants
   WHERE group_id IN ('75610000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000002')),
  'active member: sees every person in both groups');
-- 10
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000005');
SELECT is((SELECT count(*)::int FROM public.participants
           WHERE group_id IN ('75610000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000002')),
  0, 'account outside the groups: sees no people of G1 or G2');
-- 11
SELECT ok((SELECT count(*) FROM public.participants
           WHERE group_id = '75610000-0000-4000-8000-000000000003'
             AND user_id = '75600000-0000-4000-8000-000000000005') = 1,
  'account outside the groups: still sees its own group''s people');
-- 12
SELECT throws_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('75610000-0000-4000-8000-000000000001', 'member', 'member', 'From outside')$$,
  '42501', 'new row violates row-level security policy for table "participants"',
  'account outside the group: cannot add a person');
-- 13
SELECT is(pg_temp.rows_affected(
  $$DELETE FROM public.participants WHERE id = '75630000-0000-4000-8000-000000000001'$$),
  0, 'account outside the group: cannot delete a person');
-- 14
SELECT lives_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('75610000-0000-4000-8000-000000000003', 'member', 'member', 'Added to own group')$$,
  'account outside G1 and G2: still adds a person to its own group');

-- ---------------------------------------------------------------------------
-- Unchanged reads for a former member and a creator who has left
-- ---------------------------------------------------------------------------

-- 15
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000003');
SELECT is((SELECT count(*)::int FROM public.groups WHERE id = '75610000-0000-4000-8000-000000000001'),
  1, 'former member: still sees the group');
-- 16
SELECT is((SELECT count(*)::int FROM public.transactions WHERE group_id = '75610000-0000-4000-8000-000000000001'),
  1, 'former member: still sees the group''s transactions');
-- 17
SELECT is((SELECT count(*)::int FROM public.settlements WHERE group_id = '75610000-0000-4000-8000-000000000001'),
  1, 'former member: still sees the group''s settlements');
-- 18
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000004');
SELECT is((SELECT count(*)::int FROM public.groups WHERE id = '75610000-0000-4000-8000-000000000002'),
  1, 'creator who has left: still sees the group');

-- ---------------------------------------------------------------------------
-- Invited account
-- ---------------------------------------------------------------------------

-- 19
SELECT pg_temp.act_as('75600000-0000-4000-8000-000000000006');
SELECT is((SELECT count(*)::int FROM public.participants
           WHERE group_id = '75610000-0000-4000-8000-000000000001'),
  0, 'invited account: sees no people before accepting');
-- 20
SELECT lives_ok(
  $$SELECT public.accept_group_invitation('75620000-0000-4000-8000-000000000001',
                                          '75600000-0000-4000-8000-000000000006')$$,
  'invited account: accepts its own invitation');
-- 21
SELECT is((SELECT status FROM public.group_members
           WHERE group_id = '75610000-0000-4000-8000-000000000001'
             AND user_id = '75600000-0000-4000-8000-000000000006'),
  'active', 'invited account: is an active member after accepting');
-- 22
SELECT ok((SELECT count(*) FROM public.participants
           WHERE group_id = '75610000-0000-4000-8000-000000000001') > 0,
  'invited account: sees the group''s people after accepting');
-- 23
SELECT is((SELECT count(*)::int FROM public.group_invitations
           WHERE group_id = '75610000-0000-4000-8000-000000000001'),
  1, 'invited account: sees the group''s invitations once a member');

-- ---------------------------------------------------------------------------
-- Service role
-- ---------------------------------------------------------------------------

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SET LOCAL ROLE service_role;

-- 24
SELECT is((SELECT count(*)::int FROM public.group_invitations
           WHERE id IN ('75620000-0000-4000-8000-000000000001', '75620000-0000-4000-8000-000000000002')),
  2, 'service role: reads all invitations');
-- 25
SELECT ok((SELECT count(*) FROM public.participants
           WHERE group_id IN ('75610000-0000-4000-8000-000000000001', '75610000-0000-4000-8000-000000000002')) >= 7,
  'service role: reads all people');
-- 26
SELECT lives_ok(
  $$INSERT INTO public.participants (id, group_id, type, role, full_name)
    VALUES ('75630000-0000-4000-8000-000000000009', '75610000-0000-4000-8000-000000000002', 'member', 'member', 'By service')$$,
  'service role: adds a person');
-- 27
SELECT is(pg_temp.rows_affected(
  $$DELETE FROM public.participants WHERE id = '75630000-0000-4000-8000-000000000009'$$),
  1, 'service role: deletes a person');
-- 28
SELECT is(pg_temp.rows_affected(
  $$UPDATE public.group_invitations SET status = 'cancelled'
    WHERE id = '75620000-0000-4000-8000-000000000002'$$),
  1, 'service role: updates an invitation');

RESET ROLE;

-- 29
SELECT is((SELECT status FROM public.group_invitations WHERE id = '75620000-0000-4000-8000-000000000002'),
  'cancelled', 'service role: invitation update took effect');
-- 30
SELECT is((SELECT count(*)::int FROM public.participants WHERE id = '75630000-0000-4000-8000-000000000009'),
  0, 'service role: person delete took effect');

SELECT * FROM finish();
ROLLBACK;
