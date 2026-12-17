-- Hidden one-off ledgers (groups.kind = 'oneoff'): create_oneoff_group,
-- promote_oneoff_group, the roster key, kind changes, the guest group cap,
-- and balances before and after "Keep them as a group".
--
-- The oneoff_groups flag is turned on only inside this test transaction.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(46);

-- O owner, K Kabir, R Riya, X outsider, G guest.
INSERT INTO auth.users (id, email)
VALUES
  ('e1111111-1111-4111-8111-111111111111', 'owner@example.com'),
  ('e2222222-2222-4222-8222-222222222222', 'kabir@example.com'),
  ('e3333333-3333-4333-8333-333333333333', 'riya@example.com'),
  ('e4444444-4444-4444-8444-444444444444', 'outsider@example.com');

-- Guests are created as normal rows and then marked anonymous (inserting an
-- anonymous row needs a guest-start ticket).
INSERT INTO auth.users (id, email)
VALUES ('e5555555-5555-4555-8555-555555555555', NULL);
UPDATE auth.users SET is_anonymous = true
WHERE id = 'e5555555-5555-4555-8555-555555555555';

-- P8 has the number only on the profile; P9 has it as the confirmed sign-in
-- number (auth.users.phone with phone_confirmed_at set). Neither shares a
-- group with the owner.
INSERT INTO auth.users (id, email)
VALUES
  ('ea000000-0000-4000-8000-000000000008', 'profile-phone@example.com'),
  ('ea000000-0000-4000-8000-000000000009', 'signin-phone@example.com');
INSERT INTO public.profiles (id, phone)
VALUES ('ea000000-0000-4000-8000-000000000008', '+919811000066')
ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone;
UPDATE auth.users SET phone = '919811000077', phone_confirmed_at = now()
WHERE id = 'ea000000-0000-4000-8000-000000000009';

-- ---------------------------------------------------------------------------
-- Shape and privileges
-- ---------------------------------------------------------------------------

SELECT ok(
  has_function_privilege('authenticated', 'public.create_oneoff_group(jsonb)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.promote_oneoff_group(uuid, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.create_oneoff_group(jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.promote_oneoff_group(uuid, text)', 'EXECUTE'),
  'only signed-in users can open or keep a one-off ledger'
);

SELECT is(
  (
    SELECT count(*)
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('create_oneoff_group', 'promote_oneoff_group')
      AND p.prosecdef
      AND 'search_path=public, pg_temp' = ANY (COALESCE(p.proconfig, ARRAY[]::text[]))
  ),
  2::bigint,
  'both one-off functions are security definer with a pinned search_path'
);

SELECT is(
  (SELECT enabled FROM public.app_feature_flags WHERE key = 'oneoff_groups'),
  false,
  'the oneoff_groups flag ships off'
);

SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.oneoff_group_keys'::regclass)
  AND NOT has_table_privilege('authenticated', 'public.oneoff_group_keys', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.oneoff_group_keys', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.oneoff_group_keys', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.oneoff_group_keys', 'DELETE')
  AND NOT has_table_privilege('anon', 'public.oneoff_group_keys', 'SELECT'),
  'roster keys enforce RLS and clients have no table access'
);

-- ---------------------------------------------------------------------------
-- Flag off
-- ---------------------------------------------------------------------------

SELECT set_config('request.jwt.claim.sub', 'e1111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"name": "Asha"}, {"name": "Dev"}]'::jsonb)$$,
  'P0001',
  'One-off bills are not available yet',
  'create_oneoff_group is off while the flag is off'
);
SELECT throws_ok(
  $$SELECT public.promote_oneoff_group('e9999999-9999-4999-8999-999999999999', 'Trip')$$,
  'P0001',
  'One-off bills are not available yet',
  'promote_oneoff_group is off while the flag is off'
);
RESET ROLE;

UPDATE public.app_feature_flags SET enabled = true WHERE key = 'oneoff_groups';

SELECT set_config('request.jwt.claim.sub', '', true);
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"name": "Asha"}, {"name": "Dev"}]'::jsonb)$$,
  'P0001',
  'Not authenticated',
  'a signed-out call cannot open a one-off ledger'
);

-- ---------------------------------------------------------------------------
-- Create and reuse
-- ---------------------------------------------------------------------------

SELECT set_config('request.jwt.claim.sub', 'e1111111-1111-4111-8111-111111111111', true);

SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.g1_result',
  public.create_oneoff_group(
    '[{"user_id": "e2222222-2222-4222-8222-222222222222", "name": "Kabir Shah", "email": "kabir@example.com"},
      {"name": "Asha"},
      {"name": "Dev  Rao"}]'::jsonb
  )::text,
  true
);
RESET ROLE;
SELECT set_config('test.g1', current_setting('test.g1_result')::jsonb ->> 'group_id', true);

SELECT is(
  (current_setting('test.g1_result')::jsonb ->> 'created')::boolean,
  true,
  'the first bill with these people creates a one-off ledger'
);

SELECT is(
  (SELECT kind || ' / ' || name FROM public.groups WHERE id = current_setting('test.g1')::uuid),
  'oneoff / Kabir, Asha +1',
  'the ledger is hidden (oneoff) and named after the first two people'
);

SELECT is(
  (
    SELECT array_agg(user_id::text ORDER BY user_id)
    FROM public.group_members
    WHERE group_id = current_setting('test.g1')::uuid
      AND status = 'active'
  ),
  ARRAY['e1111111-1111-4111-8111-111111111111', 'e2222222-2222-4222-8222-222222222222'],
  'the caller and the account are active members'
);

SELECT is(
  (
    SELECT array_agg(full_name::text ORDER BY full_name)
    FROM public.participants
    WHERE group_id = current_setting('test.g1')::uuid
      AND user_id IS NULL
  ),
  ARRAY['Asha', 'Dev Rao'],
  'people without accounts are participants with their names'
);

SELECT is(
  (SELECT count(*) FROM public.participants WHERE group_id = current_setting('test.g1')::uuid),
  4::bigint,
  'the ledger has one participant per person'
);

SELECT is(
  (
    SELECT owner_user_id::text || ' / ' || cardinality(roster)::text
    FROM public.oneoff_group_keys
    WHERE group_id = current_setting('test.g1')::uuid
  ),
  'e1111111-1111-4111-8111-111111111111 / 4',
  'a roster with name-only people is scoped to the caller'
);

SET LOCAL ROLE authenticated;
SELECT is(
  public.create_oneoff_group(
    '[{"name": "  dev rao "}, {"name": "ASHA"}, {"user_id": "e2222222-2222-4222-8222-222222222222"}]'::jsonb
  ),
  jsonb_build_object('group_id', current_setting('test.g1')::uuid, 'created', false),
  'the same roster in another order, case and spacing reuses the ledger'
);

SELECT isnt(
  public.create_oneoff_group(
    '[{"user_id": "e2222222-2222-4222-8222-222222222222"}, {"name": "Asha"}, {"name": "Meera"}]'::jsonb
  ) ->> 'group_id',
  current_setting('test.g1'),
  'a different roster opens a different ledger'
);

SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"name": "Asha"}, {"name": "asha"}]'::jsonb)$$,
  '22023',
  'Pick at least two people',
  'the same person twice does not count as two people'
);

SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"user_id": "e1111111-1111-4111-8111-111111111111"}, {"name": "Asha"}]'::jsonb)$$,
  'P0001',
  'Pick someone else',
  'the caller cannot add themselves'
);

SELECT is(
  (
    public.create_oneoff_group(
      '[{"user_id": "ea000000-0000-4000-8000-000000000009", "phone": "+919811000077"}, {"name": "Asha"}]'::jsonb
    ) ->> 'created'
  )::boolean,
  true,
  'an account can be added by its confirmed sign-in number'
);

SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"user_id": "ea000000-0000-4000-8000-000000000008", "phone": "+919811000066"}, {"name": "Asha"}]'::jsonb)$$,
  '42501',
  'Could not add one of these people',
  'a number saved only on the profile does not identify an account'
);
RESET ROLE;

-- Kabir lists the same people (the owner, Asha, Dev Rao): with name-only
-- people the key is scoped to the caller, so Kabir gets his own ledger.
SELECT set_config('request.jwt.claim.sub', 'e2222222-2222-4222-8222-222222222222', true);
SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.gk_result',
  public.create_oneoff_group(
    '[{"user_id": "e1111111-1111-4111-8111-111111111111", "email": "owner@example.com"},
      {"name": "Asha"},
      {"name": "Dev Rao"}]'::jsonb
  )::text,
  true
);
RESET ROLE;

SELECT ok(
  (current_setting('test.gk_result')::jsonb ->> 'created')::boolean
  AND (current_setting('test.gk_result')::jsonb ->> 'group_id') <> current_setting('test.g1'),
  'another owner''s name-only roster does not reuse the ledger'
);

-- Accounts only: one ledger whoever opens it.
SELECT set_config('request.jwt.claim.sub', 'e1111111-1111-4111-8111-111111111111', true);
SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.g3',
  public.create_oneoff_group(
    '[{"user_id": "e2222222-2222-4222-8222-222222222222", "email": "kabir@example.com"},
      {"user_id": "e3333333-3333-4333-8333-333333333333", "email": "riya@example.com"}]'::jsonb
  ) ->> 'group_id',
  true
);
RESET ROLE;

SELECT is(
  (SELECT owner_user_id FROM public.oneoff_group_keys WHERE group_id = current_setting('test.g3')::uuid),
  NULL,
  'an all-accounts roster is not scoped to an owner'
);

SELECT set_config('request.jwt.claim.sub', 'e2222222-2222-4222-8222-222222222222', true);
SET LOCAL ROLE authenticated;
SELECT is(
  public.create_oneoff_group(
    '[{"user_id": "e3333333-3333-4333-8333-333333333333"}, {"user_id": "e1111111-1111-4111-8111-111111111111"}]'::jsonb
  ),
  jsonb_build_object('group_id', current_setting('test.g3')::uuid, 'created', false),
  'another member opening the same accounts reuses the ledger'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Who can promote or reuse
-- ---------------------------------------------------------------------------

SELECT set_config('request.jwt.claim.sub', 'e4444444-4444-4444-8444-444444444444', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  format('SELECT public.promote_oneoff_group(%L, %L)', current_setting('test.g3'), 'Flat'),
  '42501',
  'Only people in this ledger can keep it as a group',
  'a non-member cannot promote a ledger'
);
RESET ROLE;

UPDATE public.group_members
SET status = 'left'
WHERE group_id = current_setting('test.g3')::uuid
  AND user_id = 'e3333333-3333-4333-8333-333333333333';

SELECT set_config('request.jwt.claim.sub', 'e3333333-3333-4333-8333-333333333333', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  format('SELECT public.promote_oneoff_group(%L, %L)', current_setting('test.g3'), 'Flat'),
  '42501',
  'Only people in this ledger can keep it as a group',
  'a former member cannot promote a ledger'
);
SELECT ok(
  (
    SELECT (r ->> 'created')::boolean AND (r ->> 'group_id') <> current_setting('test.g3')
    FROM (
      SELECT public.create_oneoff_group(
        '[{"user_id": "e1111111-1111-4111-8111-111111111111"}, {"user_id": "e2222222-2222-4222-8222-222222222222"}]'::jsonb
      ) AS r
    ) AS created
  ),
  'a former member does not reuse the ledger they left: a fresh one opens'
);
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', 'e1111111-1111-4111-8111-111111111111', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  format('UPDATE public.groups SET kind = %L WHERE id = %L', 'standard', current_setting('test.g3')),
  '42501',
  'Use promote_oneoff_group to keep a one-off ledger as a group',
  'a client update cannot change the kind directly'
);

-- ---------------------------------------------------------------------------
-- Roster keys are not readable or writable by clients
-- ---------------------------------------------------------------------------

SELECT throws_ok(
  $$SELECT count(*) FROM public.oneoff_group_keys$$,
  '42501',
  NULL,
  'a signed-in user cannot read roster keys'
);
SELECT throws_ok(
  format(
    'INSERT INTO public.oneoff_group_keys (group_id, owner_user_id, roster, roster_key) VALUES (%L, NULL, ARRAY[%L, %L, %L], %L)',
    current_setting('test.g3'), 'u:a', 'u:b', 'u:c', repeat('a', 64)
  ),
  '42501',
  NULL,
  'a signed-in user cannot insert roster keys'
);
SELECT throws_ok(
  $$UPDATE public.oneoff_group_keys SET owner_user_id = NULL$$,
  '42501',
  NULL,
  'a signed-in user cannot update roster keys'
);
SELECT throws_ok(
  $$DELETE FROM public.oneoff_group_keys$$,
  '42501',
  NULL,
  'a signed-in user cannot delete roster keys'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Kind changes other than oneoff -> standard stay blocked
-- ---------------------------------------------------------------------------

INSERT INTO public.groups (id, name, created_by, kind)
VALUES (
  'e6666666-6666-4666-8666-666666666666',
  'Goa trip',
  'e1111111-1111-4111-8111-111111111111',
  'standard'
);

SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.gd',
  public.create_or_get_direct_group(NULL, 'Kabir', NULL, NULL) ->> 'group_id',
  true
);
RESET ROLE;

SELECT throws_ok(
  $$UPDATE public.groups SET kind = 'oneoff' WHERE id = 'e6666666-6666-4666-8666-666666666666'$$,
  'P0001',
  'group kind cannot change',
  'a standard group cannot become a one-off ledger'
);
SELECT throws_ok(
  $$UPDATE public.groups SET kind = 'direct' WHERE id = 'e6666666-6666-4666-8666-666666666666'$$,
  'P0001',
  'group kind cannot change',
  'a standard group cannot become a direct ledger'
);
SELECT throws_ok(
  format('UPDATE public.groups SET kind = %L WHERE id = %L', 'standard', current_setting('test.gd')),
  'P0001',
  'group kind cannot change',
  'a direct ledger cannot become a standard group'
);
SELECT throws_ok(
  format('UPDATE public.groups SET kind = %L WHERE id = %L', 'oneoff', current_setting('test.gd')),
  'P0001',
  'group kind cannot change',
  'a direct ledger cannot become a one-off ledger'
);

DO $$
BEGIN
  SET CONSTRAINTS oneoff_group_requires_key IMMEDIATE;
  BEGIN
    INSERT INTO public.groups (name, created_by, kind)
    VALUES ('Nope', 'e1111111-1111-4111-8111-111111111111', 'oneoff');
    RAISE EXCEPTION 'oneoff insert was allowed';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM NOT LIKE '%create_oneoff_group%' THEN
        RAISE;
      END IF;
  END;
  SET CONSTRAINTS oneoff_group_requires_key DEFERRED;
END;
$$;

SELECT pass('a one-off ledger without a key is rejected');

-- ---------------------------------------------------------------------------
-- Balances before and after "Keep them as a group"
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE test_pids AS
SELECT
  (SELECT id FROM public.participants
   WHERE group_id = current_setting('test.g1')::uuid
     AND user_id = 'e1111111-1111-4111-8111-111111111111') AS owner_pid,
  (SELECT id FROM public.participants
   WHERE group_id = current_setting('test.g1')::uuid
     AND user_id = 'e2222222-2222-4222-8222-222222222222') AS kabir_pid,
  (SELECT id FROM public.participants
   WHERE group_id = current_setting('test.g1')::uuid
     AND user_id IS NULL AND full_name = 'Asha') AS asha_pid,
  (SELECT id FROM public.participants
   WHERE group_id = current_setting('test.g1')::uuid
     AND user_id IS NULL AND full_name = 'Dev Rao') AS dev_pid;

-- Expense 1: the owner pays 300, split 75 four ways.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
SELECT
  300, 'Dinner', '2026-12-10', 'expense',
  'e1111111-1111-4111-8111-111111111111',
  current_setting('test.g1')::uuid, 'INR',
  owner_pid
FROM test_pids;

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 75
FROM test_pids,
LATERAL (VALUES (owner_pid), (kabir_pid), (asha_pid), (dev_pid)) AS v(pid);

-- Expense 2: Kabir 50 and Asha 40 pay 90, split 30 between owner, Kabir, Dev.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency,
   paid_by_participant_id)
SELECT
  90, 'Cab', '2026-12-11', 'expense',
  'e2222222-2222-4222-8222-222222222222',
  current_setting('test.g1')::uuid, 'INR',
  kabir_pid
FROM test_pids;

INSERT INTO public.transaction_payers (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, amt
FROM test_pids,
LATERAL (VALUES (kabir_pid, 50), (asha_pid, 40)) AS v(pid, amt);

INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 30
FROM test_pids,
LATERAL (VALUES (owner_pid), (kabir_pid), (dev_pid)) AS v(pid);

-- Settlement: Dev pays the owner 50.
INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency,
   created_by)
SELECT
  current_setting('test.g1')::uuid,
  dev_pid, owner_pid, 50, 'INR',
  'e1111111-1111-4111-8111-111111111111'
FROM test_pids;

-- Fire deferred triggers before the snapshot, then restore deferred mode.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- Net = payers - splits + settlements_from - settlements_to (the same rule as
-- the connect_group_participant balance test).
CREATE TEMP VIEW live_balances AS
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
WHERE p.group_id = current_setting('test.g1')::uuid;

CREATE TEMP VIEW live_totals AS
SELECT
  (SELECT count(*) FROM public.transactions
   WHERE group_id = current_setting('test.g1')::uuid) AS tx_count,
  (SELECT COALESCE(SUM(amount), 0) FROM public.transactions
   WHERE group_id = current_setting('test.g1')::uuid)::NUMERIC AS tx_total,
  (SELECT count(*) FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = current_setting('test.g1')::uuid) AS split_count,
  (SELECT COALESCE(SUM(ts.amount), 0) FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = current_setting('test.g1')::uuid)::NUMERIC AS split_total,
  (SELECT count(*) FROM public.transaction_payers tp
   JOIN public.transactions t ON t.id = tp.transaction_id
   WHERE t.group_id = current_setting('test.g1')::uuid) AS payer_count,
  (SELECT COALESCE(SUM(tp.amount), 0) FROM public.transaction_payers tp
   JOIN public.transactions t ON t.id = tp.transaction_id
   WHERE t.group_id = current_setting('test.g1')::uuid)::NUMERIC AS payer_total,
  (SELECT count(*) FROM public.settlements
   WHERE group_id = current_setting('test.g1')::uuid) AS settle_count,
  (SELECT COALESCE(SUM(amount), 0) FROM public.settlements
   WHERE group_id = current_setting('test.g1')::uuid)::NUMERIC AS settle_total,
  (SELECT count(*) FROM public.participants
   WHERE group_id = current_setting('test.g1')::uuid) AS participant_count;

CREATE TEMP TABLE pre_balances AS SELECT * FROM live_balances;
CREATE TEMP TABLE pre_totals AS SELECT * FROM live_totals;

SELECT ok(
  (SELECT SUM(net) FROM pre_balances) = 0
  AND (SELECT count(*) FROM pre_balances WHERE net <> 0) > 0
  AND (SELECT tx_count FROM pre_totals) = 2
  AND (SELECT settle_count FROM pre_totals) = 1,
  'precondition: the ledger has expenses, a settlement and open balances'
);

SET LOCAL ROLE authenticated;
SELECT is(
  public.promote_oneoff_group(current_setting('test.g1')::uuid, '  Goa trip  '),
  jsonb_build_object('group_id', current_setting('test.g1')::uuid, 'kind', 'standard', 'name', 'Goa trip'),
  'a member can keep the people as a group'
);
RESET ROLE;

SELECT is(
  (SELECT kind || ' / ' || name FROM public.groups WHERE id = current_setting('test.g1')::uuid),
  'standard / Goa trip',
  'the same group row is renamed and becomes a standard group'
);

SELECT is_empty(
  $$SELECT 1 FROM public.oneoff_group_keys WHERE group_id = current_setting('test.g1')::uuid$$,
  'promoting releases the roster key'
);

SELECT is_empty(
  $$
    (SELECT participant_id, net FROM pre_balances
     EXCEPT SELECT participant_id, net FROM live_balances)
    UNION ALL
    (SELECT participant_id, net FROM live_balances
     EXCEPT SELECT participant_id, net FROM pre_balances)
  $$,
  'every person''s balance is the same after promoting'
);

SELECT is_empty(
  $$
    (SELECT * FROM pre_totals EXCEPT SELECT * FROM live_totals)
    UNION ALL
    (SELECT * FROM live_totals EXCEPT SELECT * FROM pre_totals)
  $$,
  'row counts and amounts are the same after promoting'
);

SET LOCAL ROLE authenticated;
SELECT throws_ok(
  format('SELECT public.promote_oneoff_group(%L, %L)', current_setting('test.g1'), 'Again'),
  '22023',
  'This is already a group',
  'a standard group cannot be promoted again'
);

SELECT ok(
  (
    SELECT (r ->> 'created')::boolean AND (r ->> 'group_id') <> current_setting('test.g1')
    FROM (
      SELECT public.create_oneoff_group(
        '[{"user_id": "e2222222-2222-4222-8222-222222222222"}, {"name": "Asha"}, {"name": "Dev Rao"}]'::jsonb
      ) AS r
    ) AS created
  ),
  'after promoting, the same people on a new bill get a fresh hidden ledger'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Guest group cap: one-off ledgers are hidden, like direct ledgers
-- ---------------------------------------------------------------------------

SELECT set_config('request.jwt.claim.sub', 'e5555555-5555-4555-8555-555555555555', true);
SELECT set_config(
  'request.jwt.claims',
  '{"sub": "e5555555-5555-4555-8555-555555555555", "role": "authenticated", "is_anonymous": true}',
  true
);

INSERT INTO public.groups (name, created_by, kind)
SELECT 'Guest group ' || n, 'e5555555-5555-4555-8555-555555555555', 'standard'
FROM generate_series(1, 5) AS n;

SELECT throws_ok(
  $$INSERT INTO public.groups (name, created_by, kind) VALUES ('Sixth', 'e5555555-5555-4555-8555-555555555555', 'standard')$$,
  'P0001',
  'GUEST_GROUP_CAP',
  'a guest with five groups cannot add a sixth'
);

SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.gg_result',
  public.create_oneoff_group('[{"name": "Asha"}, {"name": "Dev"}]'::jsonb)::text,
  true
);
RESET ROLE;

SELECT is(
  (current_setting('test.gg_result')::jsonb ->> 'created')::boolean,
  true,
  'a one-off ledger does not use up a guest''s groups, like a direct ledger'
);

SET LOCAL ROLE authenticated;
SELECT throws_ok(
  format(
    'SELECT public.promote_oneoff_group(%L, %L)',
    current_setting('test.gg_result')::jsonb ->> 'group_id',
    'Sixth'
  ),
  'P0001',
  'GUEST_GROUP_CAP',
  'keeping it as a group counts against the guest cap'
);
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
