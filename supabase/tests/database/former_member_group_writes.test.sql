-- #755: group writes require an active membership.
--
-- Policies covered: groups UPDATE; participants INSERT and DELETE;
-- transactions INSERT, UPDATE and DELETE; settlements UPDATE and DELETE;
-- transaction_payers and transaction_splits INSERT, UPDATE and DELETE.
--
-- A former member and a creator who has left are refused, and nothing
-- changes. An active owner and an active member keep the same actions. A
-- transaction without a group keeps the owner rule. The service role keeps
-- full access.
--
-- Accounts (all synthetic):
--   O  creator and active owner of G1; active owner of G2 (handover)  75500..01
--   M  active member of G1 and G2                                      75500..02
--   L  former member of G1 (status left)                               75500..03
--   C  creator of G2, has left                                         75500..04

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(68);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('75500000-0000-4000-8000-000000000001', 'fmw-owner@example.com', false),
  ('75500000-0000-4000-8000-000000000002', 'fmw-member@example.com', false),
  ('75500000-0000-4000-8000-000000000003', 'fmw-former@example.com', false),
  ('75500000-0000-4000-8000-000000000004', 'fmw-creator@example.com', false);

INSERT INTO public.groups (id, name, created_by) VALUES
  ('75510000-0000-4000-8000-000000000001', 'Writes G1', '75500000-0000-4000-8000-000000000001'),
  ('75510000-0000-4000-8000-000000000002', 'Writes G2', '75500000-0000-4000-8000-000000000004');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('75510000-0000-4000-8000-000000000001', '75500000-0000-4000-8000-000000000002', 'member', 'active'),
  ('75510000-0000-4000-8000-000000000001', '75500000-0000-4000-8000-000000000003', 'member', 'active'),
  ('75510000-0000-4000-8000-000000000002', '75500000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('75510000-0000-4000-8000-000000000002', '75500000-0000-4000-8000-000000000002', 'member', 'active');

-- Unlinked people (no account) in each group.
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('75530000-0000-4000-8000-000000000001', '75510000-0000-4000-8000-000000000001', 'member', 'member', 'Unlinked G1'),
  ('75530000-0000-4000-8000-000000000002', '75510000-0000-4000-8000-000000000002', 'member', 'member', 'Unlinked G2');

CREATE TEMP TABLE fmw_pids AS
SELECT
  (SELECT id FROM public.participants WHERE group_id = '75510000-0000-4000-8000-000000000001'
     AND user_id = '75500000-0000-4000-8000-000000000001') AS o1,
  (SELECT id FROM public.participants WHERE group_id = '75510000-0000-4000-8000-000000000001'
     AND user_id = '75500000-0000-4000-8000-000000000002') AS m1,
  (SELECT id FROM public.participants WHERE group_id = '75510000-0000-4000-8000-000000000001'
     AND user_id = '75500000-0000-4000-8000-000000000003') AS l1,
  (SELECT id FROM public.participants WHERE group_id = '75510000-0000-4000-8000-000000000002'
     AND user_id = '75500000-0000-4000-8000-000000000001') AS o2,
  (SELECT id FROM public.participants WHERE group_id = '75510000-0000-4000-8000-000000000002'
     AND user_id = '75500000-0000-4000-8000-000000000002') AS m2,
  (SELECT id FROM public.participants WHERE group_id = '75510000-0000-4000-8000-000000000002'
     AND user_id = '75500000-0000-4000-8000-000000000004') AS c2;
GRANT SELECT ON fmw_pids TO authenticated, service_role;

-- Transactions. L's and C's own rows were added while they were members.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 100, 'fmw-L-own', '2026-12-01', 'expense',
  '75500000-0000-4000-8000-000000000003', '75510000-0000-4000-8000-000000000001', 'USD', l1
FROM fmw_pids;
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 50, 'fmw-O-g1', '2026-12-02', 'expense',
  '75500000-0000-4000-8000-000000000001', '75510000-0000-4000-8000-000000000001', 'USD', o1
FROM fmw_pids;
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 80, 'fmw-C-own', '2026-12-03', 'expense',
  '75500000-0000-4000-8000-000000000004', '75510000-0000-4000-8000-000000000002', 'USD', c2
FROM fmw_pids;
-- A transaction without a group (paid_by_participant_id is required, so it
-- points at O's person row in G1).
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 10, 'fmw-O-personal', '2026-12-04', 'expense',
  '75500000-0000-4000-8000-000000000001', NULL, 'USD', o1
FROM fmw_pids;

CREATE TEMP TABLE fmw_tx AS
SELECT
  (SELECT id FROM public.transactions WHERE description = 'fmw-L-own') AS t_l,
  (SELECT id FROM public.transactions WHERE description = 'fmw-O-g1') AS t_o,
  (SELECT id FROM public.transactions WHERE description = 'fmw-C-own') AS t_c,
  (SELECT id FROM public.transactions WHERE description = 'fmw-O-personal') AS t_p;
GRANT SELECT ON fmw_tx TO authenticated, service_role;

INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
SELECT t_l, l1, 100 FROM fmw_tx, fmw_pids
UNION ALL SELECT t_o, o1, 50 FROM fmw_tx, fmw_pids
UNION ALL SELECT t_c, c2, 80 FROM fmw_tx, fmw_pids;

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT t_l, l1, 50 FROM fmw_tx, fmw_pids
UNION ALL SELECT t_l, m1, 50 FROM fmw_tx, fmw_pids
UNION ALL SELECT t_o, o1, 25 FROM fmw_tx, fmw_pids
UNION ALL SELECT t_o, m1, 25 FROM fmw_tx, fmw_pids
UNION ALL SELECT t_c, c2, 40 FROM fmw_tx, fmw_pids
UNION ALL SELECT t_c, m2, 40 FROM fmw_tx, fmw_pids;

INSERT INTO public.settlements
  (id, group_id, from_participant_id, to_participant_id, amount, currency, created_by)
SELECT '75540000-0000-4000-8000-000000000001'::uuid, '75510000-0000-4000-8000-000000000001'::uuid,
  l1, o1, 20, 'USD', '75500000-0000-4000-8000-000000000003'::uuid FROM fmw_pids
UNION ALL
SELECT '75540000-0000-4000-8000-000000000002', '75510000-0000-4000-8000-000000000002',
  c2, o2, 30, 'USD', '75500000-0000-4000-8000-000000000004' FROM fmw_pids
UNION ALL
SELECT '75540000-0000-4000-8000-000000000003', '75510000-0000-4000-8000-000000000001',
  m1, o1, 15, 'USD', '75500000-0000-4000-8000-000000000002' FROM fmw_pids;

-- L leaves G1. C hands G2 to O (above) and leaves.
UPDATE public.group_members SET status = 'left', left_at = NOW()
WHERE (group_id, user_id) IN (
  ('75510000-0000-4000-8000-000000000001'::uuid, '75500000-0000-4000-8000-000000000003'::uuid),
  ('75510000-0000-4000-8000-000000000002'::uuid, '75500000-0000-4000-8000-000000000004'::uuid));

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

-- One text snapshot per table for a group, read without RLS.
CREATE FUNCTION pg_temp.snap(p_table TEXT, p_group UUID) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  v TEXT;
BEGIN
  IF p_table = 'groups' THEN
    SELECT name || '|' || COALESCE(description, '') INTO v FROM public.groups WHERE id = p_group;
  ELSIF p_table = 'participants' THEN
    SELECT string_agg(id::text || ':' || COALESCE(full_name, '') || ':' || type, ',' ORDER BY id)
      INTO v FROM public.participants WHERE group_id = p_group;
  ELSIF p_table = 'transactions' THEN
    SELECT string_agg(id::text || ':' || amount::text || ':' || description, ',' ORDER BY id)
      INTO v FROM public.transactions WHERE group_id = p_group;
  ELSIF p_table = 'transaction_payers' THEN
    SELECT string_agg(p.transaction_id::text || ':' || p.participant_id::text || ':' || p.amount::text, ','
                      ORDER BY p.transaction_id, p.participant_id)
      INTO v FROM public.transaction_payers p
      JOIN public.transactions t ON t.id = p.transaction_id WHERE t.group_id = p_group;
  ELSIF p_table = 'transaction_splits' THEN
    SELECT string_agg(s.transaction_id::text || ':' || s.participant_id::text || ':' || s.amount::text, ','
                      ORDER BY s.transaction_id, s.participant_id)
      INTO v FROM public.transaction_splits s
      JOIN public.transactions t ON t.id = s.transaction_id WHERE t.group_id = p_group;
  ELSIF p_table = 'settlements' THEN
    SELECT string_agg(id::text || ':' || amount::text || ':' || COALESCE(notes, ''), ',' ORDER BY id)
      INTO v FROM public.settlements WHERE group_id = p_group;
  END IF;
  RETURN COALESCE(v, '');
END;
$$;

CREATE TEMP TABLE fmw_before AS
SELECT t.name AS tbl, g.id AS group_id, pg_temp.snap(t.name, g.id) AS snapshot
FROM (VALUES ('groups'), ('participants'), ('transactions'), ('transaction_payers'),
             ('transaction_splits'), ('settlements')) AS t(name),
     (VALUES ('75510000-0000-4000-8000-000000000001'::uuid),
             ('75510000-0000-4000-8000-000000000002'::uuid)) AS g(id);

-- ---------------------------------------------------------------------------
-- Former member L (G1): every write is refused
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('75500000-0000-4000-8000-000000000003');

-- 1
SELECT is(pg_temp.rows_affected($$UPDATE public.groups SET name = 'by former member'
  WHERE id = '75510000-0000-4000-8000-000000000001'$$),
  0, 'former member: groups UPDATE changes no row');
-- 2
SELECT throws_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('75510000-0000-4000-8000-000000000001', 'member', 'member', 'Added by former member')$$,
  '42501', 'new row violates row-level security policy for table "participants"',
  'former member: participants INSERT is refused');
-- 3
SELECT is(pg_temp.rows_affected($$DELETE FROM public.participants
  WHERE id = '75530000-0000-4000-8000-000000000001'$$),
  0, 'former member: participants DELETE of an unlinked person removes no row');
-- 4
SELECT throws_ok(
  $$INSERT INTO public.transactions (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
    SELECT 5, 'fmw-by-L', '2026-12-10', 'expense', '75500000-0000-4000-8000-000000000003',
           '75510000-0000-4000-8000-000000000001', 'USD', l1 FROM fmw_pids$$,
  '42501', 'new row violates row-level security policy for table "transactions"',
  'former member: transactions INSERT is refused');
-- 5
SELECT is(pg_temp.rows_affected($$UPDATE public.transactions SET description = 'changed by L'
  WHERE id = (SELECT t_l FROM fmw_tx)$$),
  0, 'former member: UPDATE of their own group transaction changes no row');
-- 6
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transactions
  WHERE id = (SELECT t_l FROM fmw_tx)$$),
  0, 'former member: DELETE of their own group transaction removes no row');
-- 7
SELECT is(pg_temp.rows_affected($$UPDATE public.settlements SET notes = 'changed by L'
  WHERE id = '75540000-0000-4000-8000-000000000001'$$),
  0, 'former member: UPDATE of a settlement they created changes no row');
-- 8
SELECT is(pg_temp.rows_affected($$DELETE FROM public.settlements
  WHERE id = '75540000-0000-4000-8000-000000000001'$$),
  0, 'former member: DELETE of a settlement they created removes no row');
-- 9
SELECT throws_ok(
  $$INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
    SELECT t_l, m1, 1 FROM fmw_tx, fmw_pids$$,
  '42501', 'new row violates row-level security policy for table "transaction_payers"',
  'former member: transaction_payers INSERT is refused');
-- 10
SELECT is(pg_temp.rows_affected($$UPDATE public.transaction_payers SET amount = 99
  WHERE transaction_id = (SELECT t_l FROM fmw_tx)$$),
  0, 'former member: transaction_payers UPDATE changes no row');
-- 11
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transaction_payers
  WHERE transaction_id = (SELECT t_l FROM fmw_tx)$$),
  0, 'former member: transaction_payers DELETE removes no row');
-- 12
SELECT throws_ok(
  $$INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
    SELECT t_l, o1, 1 FROM fmw_tx, fmw_pids$$,
  '42501', 'new row violates row-level security policy for table "transaction_splits"',
  'former member: transaction_splits INSERT is refused');
-- 13
SELECT is(pg_temp.rows_affected($$UPDATE public.transaction_splits SET amount = 1
  WHERE transaction_id = (SELECT t_l FROM fmw_tx)$$),
  0, 'former member: transaction_splits UPDATE changes no row');
-- 14
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transaction_splits
  WHERE transaction_id = (SELECT t_l FROM fmw_tx)$$),
  0, 'former member: transaction_splits DELETE removes no row');

-- ---------------------------------------------------------------------------
-- Creator who has left C (G2): every write is refused
-- ---------------------------------------------------------------------------

SELECT pg_temp.act_as('75500000-0000-4000-8000-000000000004');

-- 15
SELECT is(pg_temp.rows_affected($$UPDATE public.groups SET name = 'by departed creator'
  WHERE id = '75510000-0000-4000-8000-000000000002'$$),
  0, 'departed creator: groups UPDATE changes no row');
-- 16
SELECT throws_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('75510000-0000-4000-8000-000000000002', 'member', 'member', 'Added by departed creator')$$,
  '42501', 'new row violates row-level security policy for table "participants"',
  'departed creator: participants INSERT is refused');
-- 17
SELECT is(pg_temp.rows_affected($$DELETE FROM public.participants
  WHERE id = '75530000-0000-4000-8000-000000000002'$$),
  0, 'departed creator: participants DELETE of an unlinked person removes no row');
-- 18
SELECT throws_ok(
  $$INSERT INTO public.transactions (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
    SELECT 5, 'fmw-by-C', '2026-12-10', 'expense', '75500000-0000-4000-8000-000000000004',
           '75510000-0000-4000-8000-000000000002', 'USD', c2 FROM fmw_pids$$,
  '42501', 'new row violates row-level security policy for table "transactions"',
  'departed creator: transactions INSERT is refused');
-- 19
SELECT is(pg_temp.rows_affected($$UPDATE public.transactions SET description = 'changed by C'
  WHERE id = (SELECT t_c FROM fmw_tx)$$),
  0, 'departed creator: UPDATE of their own group transaction changes no row');
-- 20
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transactions
  WHERE id = (SELECT t_c FROM fmw_tx)$$),
  0, 'departed creator: DELETE of their own group transaction removes no row');
-- 21
SELECT is(pg_temp.rows_affected($$UPDATE public.settlements SET notes = 'changed by C'
  WHERE id = '75540000-0000-4000-8000-000000000002'$$),
  0, 'departed creator: UPDATE of a settlement they created changes no row');
-- 22
SELECT is(pg_temp.rows_affected($$DELETE FROM public.settlements
  WHERE id = '75540000-0000-4000-8000-000000000002'$$),
  0, 'departed creator: DELETE of a settlement they created removes no row');
-- 23
SELECT throws_ok(
  $$INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
    SELECT t_c, m2, 1 FROM fmw_tx, fmw_pids$$,
  '42501', 'new row violates row-level security policy for table "transaction_payers"',
  'departed creator: transaction_payers INSERT is refused');
-- 24
SELECT is(pg_temp.rows_affected($$UPDATE public.transaction_payers SET amount = 99
  WHERE transaction_id = (SELECT t_c FROM fmw_tx)$$),
  0, 'departed creator: transaction_payers UPDATE changes no row');
-- 25
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transaction_payers
  WHERE transaction_id = (SELECT t_c FROM fmw_tx)$$),
  0, 'departed creator: transaction_payers DELETE removes no row');
-- 26
SELECT throws_ok(
  $$INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
    SELECT t_c, o2, 1 FROM fmw_tx, fmw_pids$$,
  '42501', 'new row violates row-level security policy for table "transaction_splits"',
  'departed creator: transaction_splits INSERT is refused');
-- 27
SELECT is(pg_temp.rows_affected($$UPDATE public.transaction_splits SET amount = 1
  WHERE transaction_id = (SELECT t_c FROM fmw_tx)$$),
  0, 'departed creator: transaction_splits UPDATE changes no row');
-- 28
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transaction_splits
  WHERE transaction_id = (SELECT t_c FROM fmw_tx)$$),
  0, 'departed creator: transaction_splits DELETE removes no row');

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 29-40. Nothing changed in either group.
SELECT is(pg_temp.snap(b.tbl, b.group_id), b.snapshot,
  format('no write: %s in %s unchanged', b.tbl,
         CASE WHEN b.group_id = '75510000-0000-4000-8000-000000000001' THEN 'G1 (former member)'
              ELSE 'G2 (departed creator)' END))
FROM fmw_before b
ORDER BY b.group_id, b.tbl;

-- ---------------------------------------------------------------------------
-- Active owner and active member keep the same actions
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;

-- Active owner O.
SELECT pg_temp.act_as('75500000-0000-4000-8000-000000000001');
-- 41
SELECT is(pg_temp.rows_affected($$UPDATE public.groups SET name = 'Writes G1 renamed'
  WHERE id = '75510000-0000-4000-8000-000000000001'$$),
  1, 'active owner (creator): groups UPDATE allowed');
-- 42
SELECT is(pg_temp.rows_affected($$UPDATE public.groups SET name = 'Writes G2 renamed'
  WHERE id = '75510000-0000-4000-8000-000000000002'$$),
  1, 'active owner (not creator): groups UPDATE allowed');
-- 43
SELECT is(pg_temp.rows_affected($$UPDATE public.transactions SET description = 'fmw-O-personal edited'
  WHERE id = (SELECT t_p FROM fmw_tx)$$),
  1, 'owner of a transaction without a group: UPDATE allowed');

-- Active member M.
SELECT pg_temp.act_as('75500000-0000-4000-8000-000000000002');
-- 44
SELECT is(pg_temp.rows_affected($$UPDATE public.groups SET name = 'by member'
  WHERE id = '75510000-0000-4000-8000-000000000001'$$),
  0, 'active member (not owner): groups UPDATE still owner-only');
-- 45
SELECT lives_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('75510000-0000-4000-8000-000000000001', 'member', 'member', 'Added by member')$$,
  'active member: participants INSERT allowed');
-- 46
SELECT is(pg_temp.rows_affected($$DELETE FROM public.participants
  WHERE id = '75530000-0000-4000-8000-000000000001'$$),
  1, 'active member: participants DELETE of an unlinked person allowed');
-- 47
SELECT lives_ok(
  $$INSERT INTO public.transactions (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
    SELECT 7, 'fmw-by-M', '2026-12-11', 'expense', '75500000-0000-4000-8000-000000000002',
           '75510000-0000-4000-8000-000000000001', 'USD', m1 FROM fmw_pids$$,
  'active member: transactions INSERT allowed');
-- 48
SELECT is(pg_temp.rows_affected($$UPDATE public.transactions SET description = 'fmw-O-g1 edited by M'
  WHERE id = (SELECT t_o FROM fmw_tx)$$),
  1, 'active member: UPDATE of another member''s transaction allowed');
-- 49
SELECT is(pg_temp.rows_affected($$UPDATE public.transactions SET description = 'fmw-L-own edited by M'
  WHERE id = (SELECT t_l FROM fmw_tx)$$),
  1, 'active member: UPDATE of a former member''s transaction allowed');
-- 50
SELECT lives_ok(
  $$INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
    SELECT t_o, m1, 10 FROM fmw_tx, fmw_pids$$,
  'active member: transaction_payers INSERT allowed');
-- 51
SELECT is(pg_temp.rows_affected($$UPDATE public.transaction_payers SET amount = 40
  WHERE transaction_id = (SELECT t_o FROM fmw_tx) AND participant_id = (SELECT o1 FROM fmw_pids)$$),
  1, 'active member: transaction_payers UPDATE allowed');
-- 52
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transaction_payers
  WHERE transaction_id = (SELECT t_o FROM fmw_tx) AND participant_id = (SELECT m1 FROM fmw_pids)$$),
  1, 'active member: transaction_payers DELETE allowed');
-- 53
SELECT lives_ok(
  $$INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
    SELECT t_o, l1, 5 FROM fmw_tx, fmw_pids$$,
  'active member: transaction_splits INSERT allowed');
-- 54
SELECT is(pg_temp.rows_affected($$UPDATE public.transaction_splits SET amount = 20
  WHERE transaction_id = (SELECT t_o FROM fmw_tx) AND participant_id = (SELECT m1 FROM fmw_pids)$$),
  1, 'active member: transaction_splits UPDATE allowed');
-- 55
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transaction_splits
  WHERE transaction_id = (SELECT t_o FROM fmw_tx) AND participant_id = (SELECT l1 FROM fmw_pids)$$),
  1, 'active member: transaction_splits DELETE allowed');
-- 56
SELECT is(pg_temp.rows_affected($$UPDATE public.settlements SET notes = 'edited by M'
  WHERE id = '75540000-0000-4000-8000-000000000001'$$),
  1, 'active member: UPDATE of a settlement created by a former member allowed');
-- 57
SELECT is(pg_temp.rows_affected($$DELETE FROM public.settlements
  WHERE id = '75540000-0000-4000-8000-000000000003'$$),
  1, 'active member: settlements DELETE allowed');
-- 58
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transactions
  WHERE id = (SELECT t_o FROM fmw_tx)$$),
  1, 'active member: DELETE of another member''s transaction allowed');
-- 59
SELECT is(pg_temp.rows_affected($$UPDATE public.transactions SET description = 'by M'
  WHERE id = (SELECT t_p FROM fmw_tx)$$),
  0, 'transaction without a group: another user cannot UPDATE it');

-- Back to O for their transaction without a group.
SELECT pg_temp.act_as('75500000-0000-4000-8000-000000000001');
-- 60
SELECT is(pg_temp.rows_affected($$DELETE FROM public.transactions
  WHERE id = (SELECT t_p FROM fmw_tx)$$),
  1, 'owner of a transaction without a group: DELETE allowed');

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 61. The allowed writes took effect.
SELECT is(
  (SELECT string_agg(name, ',' ORDER BY id) FROM public.groups
   WHERE id IN ('75510000-0000-4000-8000-000000000001', '75510000-0000-4000-8000-000000000002')),
  'Writes G1 renamed,Writes G2 renamed', 'allowed: group names updated');
-- 62
SELECT is(
  (SELECT string_agg(description, ',' ORDER BY description COLLATE "C") FROM public.transactions
   WHERE description LIKE 'fmw-%'),
  'fmw-C-own,fmw-L-own edited by M,fmw-by-M',
  'allowed: transaction edits and deletes took effect');
-- 63
SELECT is(
  (SELECT string_agg(id::text || ':' || COALESCE(notes, ''), ',' ORDER BY id) FROM public.settlements
   WHERE group_id = '75510000-0000-4000-8000-000000000001'),
  '75540000-0000-4000-8000-000000000001:edited by M',
  'allowed: settlement edit and delete took effect');
-- 64
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = '75510000-0000-4000-8000-000000000001'
     AND full_name IN ('Added by member', 'Unlinked G1')),
  1, 'allowed: participant added and unlinked person removed');

-- ---------------------------------------------------------------------------
-- Service role keeps full access
-- ---------------------------------------------------------------------------

SET LOCAL ROLE service_role;
-- 65
SELECT is(pg_temp.rows_affected($$UPDATE public.groups SET description = 'service'
  WHERE id = '75510000-0000-4000-8000-000000000002'$$),
  1, 'service role: groups UPDATE allowed');
-- 66
SELECT lives_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('75510000-0000-4000-8000-000000000002', 'member', 'member', 'Added by service');
    DELETE FROM public.participants WHERE id = '75530000-0000-4000-8000-000000000002';
    INSERT INTO public.transactions (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
      SELECT 3, 'fmw-by-service', '2026-12-12', 'expense', '75500000-0000-4000-8000-000000000001',
             '75510000-0000-4000-8000-000000000002', 'USD', o2 FROM fmw_pids;
    UPDATE public.transactions SET description = 'fmw-C-own by service' WHERE id = (SELECT t_c FROM fmw_tx);
    UPDATE public.transaction_payers SET amount = 80 WHERE transaction_id = (SELECT t_c FROM fmw_tx);
    UPDATE public.transaction_splits SET amount = 40 WHERE transaction_id = (SELECT t_c FROM fmw_tx);
    UPDATE public.settlements SET notes = 'service' WHERE id = '75540000-0000-4000-8000-000000000002'$$,
  'service role: participants, transactions, payers, splits and settlements writes allowed');
-- 67
SELECT is(
  (SELECT (SELECT count(*) FROM public.participants WHERE group_id = '75510000-0000-4000-8000-000000000002' AND full_name = 'Added by service')
        + (SELECT count(*) FROM public.participants WHERE id = '75530000-0000-4000-8000-000000000002')
        + (SELECT count(*) FROM public.transactions WHERE description IN ('fmw-by-service', 'fmw-C-own by service'))
        + (SELECT count(*) FROM public.settlements WHERE notes = 'service'))::int,
  4, 'service role: writes took effect');
-- 68
SELECT lives_ok(
  $$DELETE FROM public.transaction_splits WHERE transaction_id = (SELECT t_c FROM fmw_tx);
    DELETE FROM public.transaction_payers WHERE transaction_id = (SELECT t_c FROM fmw_tx);
    DELETE FROM public.settlements WHERE id = '75540000-0000-4000-8000-000000000002';
    DELETE FROM public.transactions WHERE id = (SELECT t_c FROM fmw_tx)$$,
  'service role: payers, splits, settlements and transactions DELETE allowed');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
