-- #646 Phase 0 invariant guard for `connect_group_participant`.
--
-- Builds a group with linked members (owner, canonical target, other member)
-- plus two unlinked placeholders:
--   1. an email duplicate that owns expense, split, overlapping multi-payer,
--      and both from/to settlement history (merges into canonical Meera), and
--   2. a phone-only unlinked participant with expense/split history (connects
--      to a new account not yet in the group).
-- Asserts that group totals and every person's net balance match before and
-- after `connect_group_participant`.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email) VALUES
  ('aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111', 'owner@example.com'),
  ('bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222', 'target@example.com'),
  ('cccc3333-cccc-4ccc-8ccc-cccccccc3333', 'other@example.com'),
  ('dddd4444-dddd-4ddd-8ddd-dddddddd4444', 'phone-user@example.com');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('d5555555-5555-4555-8555-555555555555',
   'Flat 646',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('d5555555-5555-4555-8555-555555555555',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111', 'owner', 'active'),
  ('d5555555-5555-4555-8555-555555555555',
   'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222', 'member', 'active'),
  ('d5555555-5555-4555-8555-555555555555',
   'cccc3333-cccc-4ccc-8ccc-cccccccc3333', 'member', 'active')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role,
    status = EXCLUDED.status;

-- The group/member triggers auto-create participant rows for linked users;
-- enrich them in place via ON CONFLICT so we keep their canonical UUIDs.
INSERT INTO public.participants
  (group_id, user_id, type, role, full_name)
VALUES
  ('d5555555-5555-4555-8555-555555555555',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111', 'member', 'owner', 'Ayaan'),
  ('d5555555-5555-4555-8555-555555555555',
   'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222', 'member', 'member', 'Meera'),
  ('d5555555-5555-4555-8555-555555555555',
   'cccc3333-cccc-4ccc-8ccc-cccccccc3333', 'member', 'member', 'Rohan')
ON CONFLICT (group_id, user_id) DO UPDATE
SET type = EXCLUDED.type,
    role = EXCLUDED.role,
    full_name = EXCLUDED.full_name;

-- Unlinked email duplicate with the target's email. Connect merges into Meera.
INSERT INTO public.participants
  (id, group_id, email, type, role, full_name)
VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1',
   'd5555555-5555-4555-8555-555555555555',
   'target@example.com',
   'member', 'member', 'Meera placeholder');

-- Phone-only unlinked placeholder (no email). Connect links to dddd4444-...
INSERT INTO public.participants
  (id, group_id, phone, type, role, full_name)
VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeee00d2',
   'd5555555-5555-4555-8555-555555555555',
   '+919876543210',
   'member', 'member', 'Kiran');

CREATE TEMP TABLE test_pids AS
SELECT
  (SELECT id FROM public.participants
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'
     AND user_id = 'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111') AS owner_pid,
  (SELECT id FROM public.participants
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'
     AND user_id = 'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222') AS canonical_pid,
  (SELECT id FROM public.participants
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'
     AND user_id = 'cccc3333-cccc-4ccc-8ccc-cccccccc3333') AS other_pid,
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1'::uuid AS dup_pid,
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d2'::uuid AS phone_pid;

-- Transaction 1: owner pays 300, split equally 75 four-way.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
SELECT
  300, 'Dinner', '2026-12-01', 'expense',
  'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111',
  'd5555555-5555-4555-8555-555555555555', 'USD',
  owner_pid
FROM test_pids;

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 75
FROM test_pids,
LATERAL (VALUES (owner_pid), (canonical_pid), (other_pid), (dup_pid)) AS v(pid);

-- Transaction 2: multi-payer — owner 60, duplicate 40 of 100. Split 50/50
-- between duplicate and other.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
SELECT
  100, 'Groceries', '2026-12-02', 'expense',
  'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111',
  'd5555555-5555-4555-8555-555555555555', 'USD',
  owner_pid
FROM test_pids;

INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, amt
FROM test_pids,
LATERAL (VALUES (owner_pid, 60), (dup_pid, 40)) AS v(pid, amt);

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 50
FROM test_pids,
LATERAL (VALUES (dup_pid), (other_pid)) AS v(pid);

-- Transaction 3: canonical and duplicate BOTH appear in payers (30 + 20) AND
-- splits (25 + 25) on the SAME expense to exercise overlap-sum in both tables.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
SELECT
  50, 'Coffee', '2026-12-03', 'expense',
  'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222',
  'd5555555-5555-4555-8555-555555555555', 'USD',
  canonical_pid
FROM test_pids;

INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, amt
FROM test_pids,
LATERAL (VALUES (canonical_pid, 30), (dup_pid, 20)) AS v(pid, amt);

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 25
FROM test_pids,
LATERAL (VALUES (canonical_pid), (dup_pid)) AS v(pid);

-- Transaction 4: phone-only participant pays 40, split 20/20 with owner.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
SELECT
  40, 'Snacks', '2026-12-04', 'expense',
  'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111',
  'd5555555-5555-4555-8555-555555555555', 'USD',
  phone_pid
FROM test_pids;

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 20
FROM test_pids,
LATERAL (VALUES (owner_pid), (phone_pid)) AS v(pid);

-- Settlement 1: other settles 30 to owner.
INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency,
   created_by)
SELECT
  'd5555555-5555-4555-8555-555555555555',
  other_pid, owner_pid, 30, 'USD',
  'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111'
FROM test_pids;

-- Settlement 2: unlinked duplicate settles 20 to owner (from_participant_id).
INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency,
   created_by)
SELECT
  'd5555555-5555-4555-8555-555555555555',
  dup_pid, owner_pid, 20, 'USD',
  'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111'
FROM test_pids;

-- Settlement 3: owner settles 10 to unlinked duplicate (to_participant_id).
INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency,
   created_by)
SELECT
  'd5555555-5555-4555-8555-555555555555',
  owner_pid, dup_pid, 10, 'USD',
  'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111'
FROM test_pids;

-- Fire deferred transaction_payers triggers before snapshotting balances,
-- then restore deferred mode so `connect_group_participant` executes under
-- Postgres's normal INITIALLY DEFERRED constraint timing.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- Snapshot pre-connect balances matching calculate-group-balances.ts:
-- Net = payers - splits + settlements_from - settlements_to.
CREATE TEMP TABLE pre_balances AS
SELECT
  p.id AS participant_id,
  (COALESCE((SELECT SUM(amount) FROM public.transaction_payers
             WHERE participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.transaction_splits
               WHERE participant_id = p.id), 0)
   + COALESCE((SELECT SUM(amount) FROM public.settlements
               WHERE from_participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.settlements
               WHERE to_participant_id = p.id), 0))::NUMERIC AS net
FROM public.participants p
WHERE p.group_id = 'd5555555-5555-4555-8555-555555555555';

CREATE TEMP TABLE pre_totals AS
SELECT
  (SELECT COALESCE(SUM(amount), 0) FROM public.transactions
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555')::NUMERIC AS tx_total,
  (SELECT COALESCE(SUM(amount), 0) FROM public.settlements
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555')::NUMERIC AS settle_total,
  (SELECT COALESCE(SUM(ts.amount), 0) FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = 'd5555555-5555-4555-8555-555555555555')::NUMERIC AS split_total,
  (SELECT COALESCE(SUM(tp.amount), 0) FROM public.transaction_payers tp
   JOIN public.transactions t ON t.id = tp.transaction_id
   WHERE t.group_id = 'd5555555-5555-4555-8555-555555555555')::NUMERIC AS payer_total;

-- 1. Precondition: balances sum to zero across the ledger.
SELECT is(
  (SELECT COALESCE(SUM(net), 0)::NUMERIC FROM pre_balances),
  0::NUMERIC,
  'precondition: net balances sum to zero before connect'
);

-- Invoke the production RPC for both email-merge and phone-only connect.
SELECT public.connect_group_participant(
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1'::uuid,
  'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222'::uuid,
  'member'
);

SELECT public.connect_group_participant(
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d2'::uuid,
  'dddd4444-dddd-4ddd-8ddd-dddddddd4444'::uuid,
  'member'
);

SET CONSTRAINTS ALL IMMEDIATE;

-- 2. Email duplicate is removed after merge.
SELECT is(
  (SELECT COUNT(*)::int FROM public.participants
   WHERE id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1'),
  0,
  'the unlinked duplicate is gone after the merge'
);

-- 3. Exactly one canonical row remains for target user.
SELECT is(
  (SELECT COUNT(*)::int FROM public.participants
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'
     AND user_id = 'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222'),
  1,
  'exactly one canonical participant for the target user remains'
);

CREATE TEMP TABLE post_balances AS
SELECT
  p.id AS participant_id,
  p.user_id,
  (COALESCE((SELECT SUM(amount) FROM public.transaction_payers
             WHERE participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.transaction_splits
               WHERE participant_id = p.id), 0)
   + COALESCE((SELECT SUM(amount) FROM public.settlements
               WHERE from_participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.settlements
               WHERE to_participant_id = p.id), 0))::NUMERIC AS net
FROM public.participants p
WHERE p.group_id = 'd5555555-5555-4555-8555-555555555555';

-- 4. Owner net balance preserved.
SELECT is(
  (SELECT net FROM post_balances, test_pids WHERE participant_id = owner_pid),
  (SELECT net FROM pre_balances, test_pids WHERE participant_id = owner_pid),
  'owner net balance is identical after connect'
);

-- 5. Unrelated member net balance preserved.
SELECT is(
  (SELECT net FROM post_balances, test_pids WHERE participant_id = other_pid),
  (SELECT net FROM pre_balances, test_pids WHERE participant_id = other_pid),
  'other member net balance is identical after connect'
);

-- 6. Canonical Meera net = pre(canonical) + pre(duplicate).
SELECT is(
  (SELECT net FROM post_balances, test_pids WHERE participant_id = canonical_pid),
  ((SELECT net FROM pre_balances, test_pids WHERE participant_id = canonical_pid)
   + (SELECT net FROM pre_balances, test_pids WHERE participant_id = dup_pid)),
  'canonical net equals pre(canonical) + pre(duplicate)'
);

-- 7. Phone-only participant now linked and active in group_members.
SELECT is(
  (SELECT COUNT(*)::int FROM public.group_members
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'
     AND user_id = 'dddd4444-dddd-4ddd-8ddd-dddddddd4444'
     AND status = 'active'),
  1,
  'phone-only connect creates active group_members row for the linked user'
);

-- 8. Phone-only user net balance equals pre(phone_pid).
SELECT is(
  (SELECT net FROM post_balances
   WHERE user_id = 'dddd4444-dddd-4ddd-8ddd-dddddddd4444'),
  (SELECT net FROM pre_balances, test_pids WHERE participant_id = phone_pid),
  'phone-only connected user net balance matches placeholder pre-connect net'
);

-- 9. Net balances still sum to zero after connect + merge.
SELECT is(
  (SELECT COALESCE(SUM(net), 0)::NUMERIC FROM post_balances),
  0::NUMERIC,
  'post-connect: net balances still sum to zero'
);

-- 10-13. Group-wide totals: no transactions, settlements, splits, or payers lost.
SELECT is(
  (SELECT COALESCE(SUM(amount), 0)::NUMERIC FROM public.transactions
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'),
  (SELECT tx_total FROM pre_totals),
  'transactions total preserved'
);

SELECT is(
  (SELECT COALESCE(SUM(amount), 0)::NUMERIC FROM public.settlements
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'),
  (SELECT settle_total FROM pre_totals),
  'settlements total preserved'
);

SELECT is(
  (SELECT COALESCE(SUM(ts.amount), 0)::NUMERIC
   FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = 'd5555555-5555-4555-8555-555555555555'),
  (SELECT split_total FROM pre_totals),
  'transaction_splits total preserved (overlap sums collapsed)'
);

SELECT is(
  (SELECT COALESCE(SUM(tp.amount), 0)::NUMERIC
   FROM public.transaction_payers tp
   JOIN public.transactions t ON t.id = tp.transaction_id
   WHERE t.group_id = 'd5555555-5555-4555-8555-555555555555'),
  (SELECT payer_total FROM pre_totals),
  'transaction_payers total preserved (overlap sums collapsed)'
);

SELECT * FROM finish();
ROLLBACK;
