-- #646 Phase 0 invariant guard for `connect_group_participant`.
--
-- Builds a group with four participants (owner, other member, the account
-- the Connect action will link to, and an unlinked duplicate that owns
-- expense, split, multi-payer, and settlement history) then connects the
-- duplicate to the target auth user. Asserts that group totals and each
-- remaining person's net balance match what they were before the merge.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(10);

INSERT INTO auth.users (id, email) VALUES
  ('aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111', 'owner@example.com'),
  ('bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222', 'target@example.com'),
  ('cccc3333-cccc-4ccc-8ccc-cccccccc3333', 'other@example.com');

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
   'cccc3333-cccc-4ccc-8ccc-cccccccc3333', 'member', 'active');

-- Owner (linked). Named "Ayaan" in UI fixtures; no PII is written.
INSERT INTO public.participants
  (id, group_id, user_id, type, role, full_name)
VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
   'd5555555-5555-4555-8555-555555555555',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111',
   'member', 'owner', 'Ayaan');

-- The target account's existing participant. Will absorb the duplicate.
INSERT INTO public.participants
  (id, group_id, user_id, type, role, full_name)
VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeee0002',
   'd5555555-5555-4555-8555-555555555555',
   'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222',
   'member', 'member', 'Meera');

-- A third, unrelated member so balances cross-check cleanly.
INSERT INTO public.participants
  (id, group_id, user_id, type, role, full_name)
VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeee0003',
   'd5555555-5555-4555-8555-555555555555',
   'cccc3333-cccc-4ccc-8ccc-cccccccc3333',
   'member', 'member', 'Rohan');

-- Unlinked duplicate with the target's email. Connect will merge this.
INSERT INTO public.participants
  (id, group_id, email, type, role, full_name)
VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1',
   'd5555555-5555-4555-8555-555555555555',
   'target@example.com',
   'member', 'member', 'Meera placeholder');

-- Transaction 1: owner pays 300, split equally 75 four-way.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
VALUES
  (300, 'Dinner', '2026-12-01', 'expense',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111',
   'd5555555-5555-4555-8555-555555555555', 'USD',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001');

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')),
       p, 75
FROM unnest(ARRAY[
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001'::uuid,
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002'::uuid,
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee0003'::uuid,
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1'::uuid
]) AS t(p);

-- Transaction 2: multi-payer — owner 60, duplicate 40 of 100. Split 50/50
-- between duplicate and other. Replace the auto-created single-payer row
-- with the two-row payer set that reflects the real allocation.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
VALUES
  (100, 'Groceries', '2026-12-02', 'expense',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111',
   'd5555555-5555-4555-8555-555555555555', 'USD',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001');

DELETE FROM public.transaction_payers
WHERE transaction_id = currval(pg_get_serial_sequence('public.transactions', 'id'));

INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
VALUES
  (currval(pg_get_serial_sequence('public.transactions', 'id')),
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001', 60),
  (currval(pg_get_serial_sequence('public.transactions', 'id')),
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1', 40);

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
VALUES
  (currval(pg_get_serial_sequence('public.transactions', 'id')),
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1', 50),
  (currval(pg_get_serial_sequence('public.transactions', 'id')),
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0003', 50);

-- Transaction 3: target participant and duplicate both appear in the
-- SAME transaction so the merge exercises its overlap-sum logic.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
VALUES
  (50, 'Coffee', '2026-12-03', 'expense',
   'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222',
   'd5555555-5555-4555-8555-555555555555', 'USD',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002');

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
VALUES
  (currval(pg_get_serial_sequence('public.transactions', 'id')),
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002', 25),
  (currval(pg_get_serial_sequence('public.transactions', 'id')),
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1', 25);

-- Settlement 1: other settles 30 to owner.
INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency,
   created_by)
VALUES
  ('d5555555-5555-4555-8555-555555555555',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0003',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
   30, 'USD',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111');

-- Settlement 2: the unlinked duplicate settles 20 to owner (exercises
-- settlements.from_participant_id rewrite in the merge).
INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency,
   created_by)
VALUES
  ('d5555555-5555-4555-8555-555555555555',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
   20, 'USD',
   'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaa1111');

-- Snapshot pre-connect balances. Net = money paid (payers + settlements_in)
-- minus money owed (splits + settlements_out).
CREATE TEMP TABLE pre_balances AS
SELECT
  p.id AS participant_id,
  (COALESCE((SELECT SUM(amount) FROM public.transaction_payers
             WHERE participant_id = p.id), 0)
   + COALESCE((SELECT SUM(amount) FROM public.settlements
               WHERE to_participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.transaction_splits
               WHERE participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.settlements
               WHERE from_participant_id = p.id), 0))::NUMERIC AS net
FROM public.participants p
WHERE p.group_id = 'd5555555-5555-4555-8555-555555555555';

CREATE TEMP TABLE pre_totals AS
SELECT
  (SELECT COALESCE(SUM(amount), 0) FROM public.transactions
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555')::NUMERIC AS tx_total,
  (SELECT COALESCE(SUM(amount), 0) FROM public.settlements
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555')::NUMERIC AS settle_total,
  (SELECT COALESCE(SUM(amount), 0) FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = 'd5555555-5555-4555-8555-555555555555')::NUMERIC AS split_total;

-- Precondition: balances sum to zero across the ledger.
SELECT is(
  (SELECT COALESCE(SUM(net), 0)::NUMERIC FROM pre_balances),
  0::NUMERIC,
  'precondition: net balances sum to zero before the merge'
);

-- Invoke the production RPC that `/participants/:id/connect` calls.
SELECT public.connect_group_participant(
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1'::uuid,
  'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222'::uuid,
  'member'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.participants
   WHERE id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1'),
  0,
  'the unlinked duplicate is gone after the merge'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.participants
   WHERE group_id = 'd5555555-5555-4555-8555-555555555555'
     AND user_id = 'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbb2222'),
  1,
  'exactly one canonical participant for the target user remains'
);

-- Each remaining participant's net should equal the pre-merge net for the
-- same identity (duplicate net folded into the canonical row).
WITH post AS (
  SELECT
    p.id AS participant_id,
    (COALESCE((SELECT SUM(amount) FROM public.transaction_payers
               WHERE participant_id = p.id), 0)
     + COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE to_participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.transaction_splits
                 WHERE participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE from_participant_id = p.id), 0))::NUMERIC AS net
  FROM public.participants p
  WHERE p.group_id = 'd5555555-5555-4555-8555-555555555555'
)
SELECT is(
  (SELECT net FROM post WHERE participant_id =
     'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001'),
  (SELECT net FROM pre_balances WHERE participant_id =
     'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001'),
  'owner net balance is identical after connect'
);

WITH post AS (
  SELECT
    p.id AS participant_id,
    (COALESCE((SELECT SUM(amount) FROM public.transaction_payers
               WHERE participant_id = p.id), 0)
     + COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE to_participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.transaction_splits
                 WHERE participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE from_participant_id = p.id), 0))::NUMERIC AS net
  FROM public.participants p
  WHERE p.group_id = 'd5555555-5555-4555-8555-555555555555'
)
SELECT is(
  (SELECT net FROM post WHERE participant_id =
     'eeeeeeee-eeee-4eee-8eee-eeeeeeee0003'),
  (SELECT net FROM pre_balances WHERE participant_id =
     'eeeeeeee-eeee-4eee-8eee-eeeeeeee0003'),
  'other members net balance is identical after connect'
);

WITH post AS (
  SELECT
    p.id AS participant_id,
    (COALESCE((SELECT SUM(amount) FROM public.transaction_payers
               WHERE participant_id = p.id), 0)
     + COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE to_participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.transaction_splits
                 WHERE participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE from_participant_id = p.id), 0))::NUMERIC AS net
  FROM public.participants p
  WHERE p.group_id = 'd5555555-5555-4555-8555-555555555555'
)
SELECT is(
  (SELECT net FROM post WHERE participant_id =
     'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002'),
  ((SELECT net FROM pre_balances WHERE participant_id =
      'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002')
   + (SELECT net FROM pre_balances WHERE participant_id =
        'eeeeeeee-eeee-4eee-8eee-eeeeeeee00d1')),
  'canonical net equals pre(canonical) + pre(duplicate)'
);

WITH post AS (
  SELECT
    p.id AS participant_id,
    (COALESCE((SELECT SUM(amount) FROM public.transaction_payers
               WHERE participant_id = p.id), 0)
     + COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE to_participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.transaction_splits
                 WHERE participant_id = p.id), 0)
     - COALESCE((SELECT SUM(amount) FROM public.settlements
                 WHERE from_participant_id = p.id), 0))::NUMERIC AS net
  FROM public.participants p
  WHERE p.group_id = 'd5555555-5555-4555-8555-555555555555'
)
SELECT is(
  (SELECT COALESCE(SUM(net), 0)::NUMERIC FROM post),
  0::NUMERIC,
  'post-connect: net balances still sum to zero'
);

-- Group-wide totals: no transactions, settlements, or split amounts lost.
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
  (SELECT COALESCE(SUM(amount), 0)::NUMERIC
   FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = 'd5555555-5555-4555-8555-555555555555'),
  (SELECT split_total FROM pre_totals),
  'transaction_splits total preserved (overlap sums collapsed)'
);

SELECT * FROM finish();
ROLLBACK;
