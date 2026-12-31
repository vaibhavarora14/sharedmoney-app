-- Receipt audience for one-off bills (#826): receipts on a bill made in a
-- one-off ledger stay with the people of that ledger after it becomes a named
-- group, and ordinary group receipts work as before.
--
-- The oneoff_groups and invite_claim flags are on only inside this test
-- transaction.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(75);

-- O owner, K Kabir, L later joiner, A Asha's account, D Dev's account,
-- M Meera's account, G guest, P the guest's permanent account.
INSERT INTO auth.users (id, email) VALUES
  ('82600000-0000-4000-8000-000000000001', 'ra-owner@example.com'),
  ('82600000-0000-4000-8000-000000000002', 'ra-kabir@example.com'),
  ('82600000-0000-4000-8000-000000000003', 'ra-later@example.com'),
  ('82600000-0000-4000-8000-000000000004', 'ra-asha@example.com'),
  ('82600000-0000-4000-8000-000000000005', 'ra-dev@example.com'),
  ('82600000-0000-4000-8000-000000000006', 'ra-meera@example.com'),
  ('82600000-0000-4000-8000-000000000007', NULL),
  ('82600000-0000-4000-8000-000000000008', 'ra-permanent@example.com');

-- Newer Storage versions refuse SQL deletes of files unless this is set; the
-- receipt row's delete trigger removes its file that way.
SELECT set_config('storage.allow_delete_query', 'true', true);

UPDATE public.app_feature_flags SET enabled = true WHERE key IN ('oneoff_groups', 'invite_claim');

CREATE FUNCTION pg_temp.act_as(p_user text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', p_user, true),
         set_config('request.jwt.claim.role', 'authenticated', true),
         set_config('request.jwt.claims',
           CASE WHEN p_user = '' THEN '' ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
$$;

-- Runs one statement and returns the number of rows it touched or returned.
CREATE FUNCTION pg_temp.n(p_sql text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v integer;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS v = ROW_COUNT;
  RETURN v;
END;
$$;

CREATE FUNCTION pg_temp.path(p_group text, p_tx text, p_n integer) RETURNS text LANGUAGE sql AS $$
  SELECT p_group || '/' || p_tx || '/' || 'f8260000-0000-4000-8000-' || lpad(p_n::text, 12, '0') || '.jpg';
$$;

-- The app's own steps: upload the file, then INSERT ... RETURNING the row.
CREATE FUNCTION pg_temp.attach(p_group text, p_tx text, p_n integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v integer;
BEGIN
  INSERT INTO storage.objects (bucket_id, name) VALUES ('expense-receipts', pg_temp.path(p_group, p_tx, p_n));
  INSERT INTO public.transaction_receipts (transaction_id, group_id, storage_path, content_type, created_by, audience_restricted)
  VALUES (p_tx::integer, p_group::uuid, pg_temp.path(p_group, p_tx, p_n), 'image/jpeg', auth.uid(), false)
  RETURNING transaction_id INTO v;
  RETURN v;
END;
$$;

CREATE FUNCTION pg_temp.bill(p_group text, p_user text, p_label text) RETURNS text LANGUAGE sql AS $$
  INSERT INTO public.transactions (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
  SELECT 30, p_label, '2027-01-01', 'expense', p_user::uuid, p_group::uuid, 'USD', p.id
  FROM public.participants p
  WHERE p.group_id = p_group::uuid AND p.user_id = p_user::uuid
  RETURNING id::text;
$$;

CREATE FUNCTION pg_temp.receipts(p_tx text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM public.transaction_receipts WHERE transaction_id = p_tx::integer;
$$;

CREATE FUNCTION pg_temp.files(p_tx text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM storage.objects
  WHERE bucket_id = 'expense-receipts' AND name LIKE '%/' || p_tx || '/%';
$$;

-- ---------------------------------------------------------------------------
-- Shape and privileges
-- ---------------------------------------------------------------------------

SELECT ok(
  (SELECT bool_and(relrowsecurity) FROM pg_class
   WHERE oid IN ('public.oneoff_bill_origins'::regclass, 'public.oneoff_bill_receipt_baselines'::regclass))
  AND NOT EXISTS (
    SELECT 1
    FROM unnest(ARRAY['public.oneoff_bill_origins', 'public.oneoff_bill_receipt_baselines']) t,
         unnest(ARRAY['anon', 'authenticated']) r,
         unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
    WHERE has_table_privilege(r, t, p)
  ),
  'clients have no access to the audience tables'
);
SELECT is(
  (
    SELECT array_agg(p.proname::text ORDER BY p.proname)
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN (
        'is_in_oneoff_bill_audience', 'capture_oneoff_bill_receipt_audience',
        'capture_oneoff_ledger_receipt_audience', 'link_receipt_audience_seat',
        'release_unvouched_receipt_seat', 'record_oneoff_bill_origin',
        'set_transaction_receipt_audience', 'sync_receipt_audience_seat',
        'enforce_transaction_receipt_limit', 'merge_participant_into_canonical',
        'repair_participant_duplicates'
      )
      AND (has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('anon', p.oid, 'EXECUTE'))
  ),
  NULL,
  'internal functions cannot be called by clients'
);
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.transaction_receipts', 'UPDATE')
  AND NOT has_function_privilege('anon', 'public.can_read_expense_receipt_object(text)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.can_read_expense_receipt_object(text)', 'EXECUTE'),
  'receipts have no client update and the policy helpers are for signed-in users'
);

-- ---------------------------------------------------------------------------
-- A one-off ledger: O, K, and three people without accounts
-- ---------------------------------------------------------------------------

SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT set_config('t.g', public.create_oneoff_group(
  '[{"user_id": "82600000-0000-4000-8000-000000000002", "email": "ra-kabir@example.com"},
    {"name": "Asha"}, {"name": "Dev"}, {"name": "Meera", "email": "ra-meera@example.com"}]'::jsonb
) ->> 'group_id', true);
SELECT set_config('t.b1', pg_temp.bill(current_setting('t.g'), '82600000-0000-4000-8000-000000000001', 'Dinner'), true);
SELECT set_config('t.b2', pg_temp.bill(current_setting('t.g'), '82600000-0000-4000-8000-000000000001', 'Cab'), true);
SELECT is(
  pg_temp.attach(current_setting('t.g'), current_setting('t.b1'), 1),
  current_setting('t.b1')::integer,
  'the bill''s creator uploads a receipt and gets the row back'
);
RESET ROLE;

SELECT is(
  (SELECT audience_restricted FROM public.transaction_receipts WHERE transaction_id = current_setting('t.b1')::integer),
  true,
  'the server marks the receipt, whatever the client sent'
);
SELECT is(
  (SELECT count(*)::integer || ' / ' || count(user_id) || ' / ' || count(participant_id)
   FROM public.oneoff_bill_receipt_baselines WHERE transaction_id = current_setting('t.b1')::integer),
  '5 / 2 / 3',
  'the bill lists two accounts and three people without one'
);

SAVEPOINT roster;
UPDATE public.participants SET type = 'former', left_at = now()
WHERE group_id = current_setting('t.g')::uuid AND full_name = 'Dev';
INSERT INTO public.transactions (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 5, 'Snacks', '2027-01-01', 'expense', '82600000-0000-4000-8000-000000000004', p.group_id, 'USD', p.id
FROM public.participants p
WHERE p.group_id = current_setting('t.g')::uuid AND p.user_id = '82600000-0000-4000-8000-000000000001';
SELECT is(
  (SELECT count(*)::integer || ' / ' || count(b.participant_id) || ' / '
      || count(*) FILTER (WHERE b.user_id = '82600000-0000-4000-8000-000000000004')
   FROM public.oneoff_bill_receipt_baselines b JOIN public.transactions t ON t.id = b.transaction_id
   WHERE t.group_id = current_setting('t.g')::uuid AND t.description = 'Snacks'),
  '5 / 2 / 1',
  'a bill leaves out a former person and includes whoever created it'
);
ROLLBACK TO SAVEPOINT roster;

SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000002');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b1')) || ' / ' || pg_temp.files(current_setting('t.b1')),
  '1 / 1', 'another person on the bill sees the receipt and its file');

-- ---------------------------------------------------------------------------
-- The ledger becomes a group; bills missing a list are filled in
-- ---------------------------------------------------------------------------

RESET ROLE;
DELETE FROM public.oneoff_bill_origins WHERE transaction_id = current_setting('t.b1')::integer;
DELETE FROM public.oneoff_bill_receipt_baselines WHERE transaction_id = current_setting('t.b1')::integer;
UPDATE public.transaction_receipts SET audience_restricted = false WHERE transaction_id = current_setting('t.b1')::integer;

SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT lives_ok(
  format('SELECT public.promote_oneoff_group(%L, %L)', current_setting('t.g'), 'Goa'),
  'the ledger is kept as a named group'
);
RESET ROLE;
SELECT is(
  (SELECT r.audience_restricted::text || ' / ' || (
     SELECT count(*) FROM public.oneoff_bill_receipt_baselines b WHERE b.transaction_id = r.transaction_id)
   FROM public.transaction_receipts r WHERE r.transaction_id = current_setting('t.b1')::integer),
  'true / 5',
  'keeping the ledger fills in a missing list and marks its receipts'
);

INSERT INTO public.group_members (group_id, user_id, role, status)
VALUES (current_setting('t.g')::uuid, '82600000-0000-4000-8000-000000000003', 'member', 'active');

SELECT set_config('t.b3', pg_temp.bill(current_setting('t.g'), '82600000-0000-4000-8000-000000000001', 'Hotel'), true);

SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT count(*)::integer FROM public.transactions WHERE id = current_setting('t.b1')::integer),
  1, 'someone who joins later sees the earlier bill');
SELECT is(pg_temp.receipts(current_setting('t.b1')), 0, 'but not its receipts');
SELECT is(pg_temp.files(current_setting('t.b1')), 0, 'or its files');
SELECT is(
  pg_temp.n(format('DELETE FROM public.transaction_receipts WHERE transaction_id = %s', current_setting('t.b1'))),
  0, 'and cannot delete its receipts');
SELECT ok(
  NOT public.can_delete_expense_receipt_object(pg_temp.path(current_setting('t.g'), current_setting('t.b1'), 1)),
  'or its files');
SELECT throws_ok(
  format('INSERT INTO storage.objects (bucket_id, name) VALUES (%L, %L)', 'expense-receipts',
    pg_temp.path(current_setting('t.g'), current_setting('t.b1'), 2)),
  '42501', NULL, 'they cannot upload a file to the earlier bill');
SELECT throws_ok(
  format('INSERT INTO public.transaction_receipts (transaction_id, group_id, storage_path, content_type, created_by)
          VALUES (%s, %L, %L, %L, auth.uid())', current_setting('t.b1'), current_setting('t.g'),
    pg_temp.path(current_setting('t.g'), current_setting('t.b1'), 2), 'image/jpeg'),
  '42501', 'Permission denied: you cannot attach receipts to this bill',
  'or attach a receipt to it');
SELECT throws_ok(
  format('INSERT INTO public.transaction_receipts (transaction_id, group_id, storage_path, content_type, created_by)
          VALUES (%s, %L, %L, %L, auth.uid())', current_setting('t.b3'), current_setting('t.g'),
    pg_temp.path(current_setting('t.g'), current_setting('t.b1'), 3), 'image/jpeg'),
  '42501', 'Receipt file does not belong to this bill',
  'or attach a file from its folder to a newer bill');
SELECT throws_ok(
  format('UPDATE public.transactions SET group_id = NULL WHERE id = %s', current_setting('t.b1')),
  '42501', NULL, 'the earlier bill cannot be moved out of the group');

-- A bill made after the ledger became a group is an ordinary group bill.
SELECT is(pg_temp.attach(current_setting('t.g'), current_setting('t.b3'), 4), current_setting('t.b3')::integer,
  'they can attach a receipt to a bill made after the change');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000002');
SELECT is(pg_temp.receipts(current_setting('t.b3')) || ' / ' || pg_temp.files(current_setting('t.b3')), '1 / 1',
  'and everyone in the group sees it');
RESET ROLE;
SELECT is(
  (SELECT audience_restricted::text || ' / ' || (SELECT count(*) FROM public.oneoff_bill_origins WHERE transaction_id = current_setting('t.b3')::integer)
   FROM public.transaction_receipts WHERE transaction_id = current_setting('t.b3')::integer),
  'false / 0', 'it has no audience list');

-- An upload retried after the change.
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000002');
SET LOCAL ROLE authenticated;
INSERT INTO storage.objects (bucket_id, name)
VALUES ('expense-receipts', pg_temp.path(current_setting('t.g'), current_setting('t.b1'), 5));
SELECT ok(public.can_read_expense_receipt_object(pg_temp.path(current_setting('t.g'), current_setting('t.b1'), 5)),
  'an original person can read back a file before its row is saved');
SELECT ok(NOT public.can_read_expense_receipt_object(pg_temp.path('82600000-0000-4000-8000-0000000000ff', current_setting('t.b1'), 5)),
  'a path that names another group is refused');
SELECT is(pg_temp.attach(current_setting('t.g'), current_setting('t.b2'), 6), current_setting('t.b2')::integer,
  'a late upload to an earlier bill works for an original person');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SELECT ok(NOT public.can_read_expense_receipt_object(pg_temp.path(current_setting('t.g'), current_setting('t.b1'), 5)),
  'a later joiner cannot read that file');
SELECT is(pg_temp.receipts(current_setting('t.b2')), 0, 'or see the late receipt');
RESET ROLE;
SELECT is(
  (SELECT audience_restricted FROM public.transaction_receipts WHERE transaction_id = current_setting('t.b2')::integer),
  true, 'the late receipt is marked too');

-- The limit counts all receipts.
INSERT INTO public.transaction_receipts (transaction_id, group_id, storage_path, content_type, created_by)
SELECT current_setting('t.b2')::integer, current_setting('t.g')::uuid,
       pg_temp.path(current_setting('t.g'), current_setting('t.b2'), 100 + i), 'image/jpeg', '82600000-0000-4000-8000-000000000001'
FROM generate_series(1, 7) i;
SELECT throws_ok(
  format('INSERT INTO public.transaction_receipts (transaction_id, group_id, storage_path, content_type, created_by)
          VALUES (%s, %L, %L, %L, %L)', current_setting('t.b2'), current_setting('t.g'),
    pg_temp.path(current_setting('t.g'), current_setting('t.b2'), 120), 'image/jpeg', '82600000-0000-4000-8000-000000000001'),
  'P0001', 'A transaction can have at most 8 receipts', 'a bill still has at most 8 receipts');
SELECT ok((SELECT prosecdef FROM pg_proc WHERE oid = 'public.enforce_transaction_receipt_limit()'::regprocedure),
  'the limit counts every receipt, not only those the caller sees');

-- ---------------------------------------------------------------------------
-- People without an account who get one
-- ---------------------------------------------------------------------------

SELECT set_config('t.asha', (SELECT id::text FROM public.participants WHERE group_id = current_setting('t.g')::uuid AND full_name = 'Asha'), true);
SELECT set_config('t.dev', (SELECT id::text FROM public.participants WHERE group_id = current_setting('t.g')::uuid AND full_name = 'Dev'), true);
SELECT set_config('t.meera', (SELECT id::text FROM public.participants WHERE group_id = current_setting('t.g')::uuid AND full_name = 'Meera'), true);

-- Asha claims her place through a link made by the owner.
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT set_config('t.link', (public.create_participant_invite_link(current_setting('t.asha')::uuid))::text, true);
RESET ROLE;
SELECT set_config('t.token', (SELECT token::text FROM public.group_invitations
  WHERE target_participant_id = current_setting('t.asha')::uuid AND status = 'pending'), true);
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000004');
SET LOCAL ROLE authenticated;
SELECT is(public.claim_invite_participant(current_setting('t.token')) ->> 'status', 'claimed', 'Asha claims her place');
SELECT is(pg_temp.receipts(current_setting('t.b1')) || ' / ' || pg_temp.files(current_setting('t.b1')), '1 / 2',
  'and sees the earlier receipts and files');
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM public.oneoff_bill_receipt_baselines WHERE participant_id = current_setting('t.asha')::uuid),
  0, 'her place moved to her account');

-- Meera's saved email matches her account when she joins.
SELECT pg_temp.act_as('');
INSERT INTO public.group_members (group_id, user_id, role, status)
VALUES (current_setting('t.g')::uuid, '82600000-0000-4000-8000-000000000006', 'member', 'active');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000006');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b1')), 1, 'Meera joins with her saved email and sees the earlier receipts');
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM public.participants WHERE id = current_setting('t.meera')::uuid),
  0, 'her two rows became one');

-- A later joiner links Dev's place: the place moves, earlier receipts do not.
SAVEPOINT self_link;
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT lives_ok(
  format('SELECT public.connect_group_participant(%L, %L)', current_setting('t.dev'), '82600000-0000-4000-8000-000000000003'),
  'a later joiner can still connect a person');
SELECT is(pg_temp.receipts(current_setting('t.b1')) || ' / ' || pg_temp.files(current_setting('t.b1')), '0 / 0',
  'which does not open earlier receipts');
RESET ROLE;
ROLLBACK TO SAVEPOINT self_link;

-- A link made by a later joiner.
SAVEPOINT later_link;
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT set_config('t.link', (public.create_participant_invite_link(current_setting('t.dev')::uuid))::text, true);
RESET ROLE;
SELECT set_config('t.token', (SELECT token::text FROM public.group_invitations
  WHERE target_participant_id = current_setting('t.dev')::uuid AND status = 'pending'), true);
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000005');
SET LOCAL ROLE authenticated;
SELECT is(public.claim_invite_participant(current_setting('t.token')) ->> 'status', 'claimed', 'a link made by a later joiner can be claimed');
SELECT is(pg_temp.receipts(current_setting('t.b1')), 0, 'and does not open earlier receipts');
RESET ROLE;
ROLLBACK TO SAVEPOINT later_link;

-- A contact saved by a later joiner, then one saved by an original person.
SAVEPOINT contact;
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT is(
  pg_temp.n(format('UPDATE public.participants SET email = %L WHERE id = %L', 'ra-dev@example.com', current_setting('t.dev'))),
  1, 'a later joiner can save a contact for a person');
RESET ROLE;
SELECT pg_temp.act_as('');
INSERT INTO public.group_members (group_id, user_id, role, status)
VALUES (current_setting('t.g')::uuid, '82600000-0000-4000-8000-000000000005', 'member', 'active');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000005');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b1')), 0, 'the account with that contact does not see earlier receipts');
RESET ROLE;
ROLLBACK TO SAVEPOINT contact;

SAVEPOINT contact_phone;
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
UPDATE public.participants SET phone = '+919811000826' WHERE id = current_setting('t.dev')::uuid;
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM public.oneoff_bill_receipt_baselines WHERE participant_id = current_setting('t.dev')::uuid),
  0, 'the same goes for a phone number');
ROLLBACK TO SAVEPOINT contact_phone;

-- Rows that share a saved email, but not an account's own email.
SAVEPOINT same_email;
SELECT pg_temp.act_as('');
INSERT INTO public.participants (id, group_id, type, role, full_name, email) VALUES
  ('82620000-0000-4000-8000-000000000011', current_setting('t.g')::uuid, 'member', 'member', 'Noor', 'ra-noor@example.com');
INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, participant_id)
VALUES (current_setting('t.b1')::integer, current_setting('t.g')::uuid, '82620000-0000-4000-8000-000000000011');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
UPDATE public.participants SET type = 'former', email = 'RA-Noor@example.com'
WHERE group_id = current_setting('t.g')::uuid AND user_id = auth.uid();
INSERT INTO public.participants (id, group_id, type, role, full_name, email) VALUES
  ('82620000-0000-4000-8000-000000000012', current_setting('t.g')::uuid, 'member', 'member', 'N', 'ra-noor@Example.com');
SELECT public.connect_group_participant('82620000-0000-4000-8000-000000000012', '82600000-0000-4000-8000-000000000002');
SELECT is(pg_temp.receipts(current_setting('t.b1')) || ' / ' || pg_temp.files(current_setting('t.b1')), '0 / 0',
  'a matching saved email alone does not open earlier receipts');
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM public.participants WHERE id = '82620000-0000-4000-8000-000000000011'),
  0, 'though the rows did become one');
ROLLBACK TO SAVEPOINT same_email;

-- An original person connects someone whose saved email is also on another row.
SAVEPOINT chosen_account;
SELECT pg_temp.act_as('');
INSERT INTO public.participants (id, group_id, type, role, full_name, email) VALUES
  ('82620000-0000-4000-8000-000000000013', current_setting('t.g')::uuid, 'member', 'member', 'Noor', 'ra-noor@example.com');
INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, participant_id)
VALUES (current_setting('t.b1')::integer, current_setting('t.g')::uuid, '82620000-0000-4000-8000-000000000013');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
UPDATE public.participants SET type = 'former', email = 'RA-Noor@example.com'
WHERE group_id = current_setting('t.g')::uuid AND user_id = auth.uid();
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SELECT public.connect_group_participant('82620000-0000-4000-8000-000000000013', '82600000-0000-4000-8000-000000000005',
  'member', 'ra-dev@example.com');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000005');
SELECT is(pg_temp.receipts(current_setting('t.b1')), 1, 'the account an original person chose sees earlier receipts');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SELECT is(pg_temp.receipts(current_setting('t.b1')) || ' / ' || pg_temp.files(current_setting('t.b1')), '0 / 0',
  'and the other row''s account does not');
RESET ROLE;
ROLLBACK TO SAVEPOINT chosen_account;

SAVEPOINT contact2;
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT is(
  pg_temp.n(format('UPDATE public.participants SET email = %L WHERE id = %L', 'ra-dev@example.com', current_setting('t.dev'))),
  1, 'an original person can save a contact');
RESET ROLE;
SELECT pg_temp.act_as('');
INSERT INTO public.group_members (group_id, user_id, role, status)
VALUES (current_setting('t.g')::uuid, '82600000-0000-4000-8000-000000000005', 'member', 'active');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000005');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b1')), 1, 'the account with that contact sees earlier receipts');
RESET ROLE;
ROLLBACK TO SAVEPOINT contact2;

-- Connecting Dev's account, when that account is already on the list.
SELECT pg_temp.act_as('');
INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, user_id)
VALUES (current_setting('t.b1')::integer, current_setting('t.g')::uuid, '82600000-0000-4000-8000-000000000005');
SELECT lives_ok(
  format('UPDATE public.participants SET user_id = %L WHERE id = %L',
    '82600000-0000-4000-8000-000000000005', current_setting('t.dev')),
  'linking a person whose account is already on the list works');
SELECT is(
  (SELECT count(*)::integer || ' / ' || count(participant_id) FROM public.oneoff_bill_receipt_baselines
   WHERE transaction_id = current_setting('t.b1')::integer
     AND (user_id = '82600000-0000-4000-8000-000000000005' OR participant_id = current_setting('t.dev')::uuid)),
  '1 / 0', 'and leaves one place');

-- Two people without an account merged into one.
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('82620000-0000-4000-8000-000000000001', current_setting('t.g')::uuid, 'member', 'member', 'Ravi'),
  ('82620000-0000-4000-8000-000000000002', current_setting('t.g')::uuid, 'member', 'member', 'Ravi S');
INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, participant_id) VALUES
  (current_setting('t.b1')::integer, current_setting('t.g')::uuid, '82620000-0000-4000-8000-000000000001'),
  (current_setting('t.b1')::integer, current_setting('t.g')::uuid, '82620000-0000-4000-8000-000000000002'),
  (current_setting('t.b2')::integer, current_setting('t.g')::uuid, '82620000-0000-4000-8000-000000000002');
SELECT public.merge_participant_into_canonical('82620000-0000-4000-8000-000000000001', '82620000-0000-4000-8000-000000000002');
SELECT is(
  (SELECT count(*)::integer FROM public.oneoff_bill_receipt_baselines WHERE participant_id = '82620000-0000-4000-8000-000000000001'),
  2, 'merging two people without accounts keeps one place per bill');

-- ---------------------------------------------------------------------------
-- Leaving, removal and account deletion
-- ---------------------------------------------------------------------------

DELETE FROM public.participants WHERE group_id = current_setting('t.g')::uuid AND user_id = '82600000-0000-4000-8000-000000000004';
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000004');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b1')), 1, 'losing the person row does not remove an account''s place');
RESET ROLE;

SELECT pg_temp.act_as('');
DELETE FROM public.group_members WHERE group_id = current_setting('t.g')::uuid AND user_id = '82600000-0000-4000-8000-000000000002';
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000002');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b1')) || ' / ' || pg_temp.files(current_setting('t.b1')), '0 / 0',
  'an original person without group access sees no receipts or files');
SELECT ok(
  NOT public.can_write_transaction_receipt(current_setting('t.b1')::integer, current_setting('t.g')::uuid),
  'and cannot add one');
RESET ROLE;

-- The delete-account steps, then a full delete.
SELECT pg_temp.act_as('');
UPDATE public.participants
SET type = 'former', user_id = NULL, email = NULL, full_name = 'Deleted account', left_at = now()
WHERE user_id = '82600000-0000-4000-8000-000000000006';
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '82600000-0000-4000-8000-000000000006'$$,
  'an account on a list can be deleted');
SELECT is(
  (SELECT count(*)::integer FROM public.oneoff_bill_receipt_baselines b
   JOIN public.participants p ON p.id = b.participant_id WHERE p.type = 'former'),
  0, 'and leaves no place behind for the former person');

-- ---------------------------------------------------------------------------
-- A guest who signs in to an account that is already in the group
-- ---------------------------------------------------------------------------

UPDATE auth.users SET is_anonymous = true WHERE id = '82600000-0000-4000-8000-000000000007';
INSERT INTO public.groups (id, name, created_by, kind)
VALUES ('82610000-0000-4000-8000-000000000002', 'Guest ledger', '82600000-0000-4000-8000-000000000001', 'oneoff');
INSERT INTO public.oneoff_group_keys (group_id, owner_user_id, roster, roster_key)
VALUES ('82610000-0000-4000-8000-000000000002', NULL,
  ARRAY['u:82600000-0000-4000-8000-000000000001', 'u:82600000-0000-4000-8000-000000000007', 'u:x'], repeat('8', 64));
INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('82610000-0000-4000-8000-000000000002', '82600000-0000-4000-8000-000000000007', 'member', 'active');
UPDATE public.participants SET full_name = 'Guest'
WHERE group_id = '82610000-0000-4000-8000-000000000002' AND user_id = '82600000-0000-4000-8000-000000000007';
SELECT set_config('t.b4', pg_temp.bill('82610000-0000-4000-8000-000000000002', '82600000-0000-4000-8000-000000000001', 'Tea'), true);
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.attach('82610000-0000-4000-8000-000000000002', current_setting('t.b4'), 7), current_setting('t.b4')::integer,
  'a receipt on the guest''s bill');
RESET ROLE;
SELECT pg_temp.act_as('');
INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('82610000-0000-4000-8000-000000000002', '82600000-0000-4000-8000-000000000008', 'member', 'active');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000008');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b4')), 0, 'someone added after the bill does not see its receipt, before any change to a group');
RESET ROLE;
INSERT INTO public.guest_merge_tokens (token_hash, guest_user_id, expires_at)
VALUES (public.guest_token_hash('ra-token'), '82600000-0000-4000-8000-000000000007', now() + interval '1 hour');
SET LOCAL ROLE authenticated;
SELECT lives_ok($$SELECT public.merge_guest_into_user('82600000-0000-4000-8000-000000000007', 'ra-token')$$,
  'the guest''s account is merged');
SELECT is(pg_temp.receipts(current_setting('t.b4')), 1, 'the permanent account keeps the guest''s access');
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM public.oneoff_bill_receipt_baselines
   WHERE transaction_id = current_setting('t.b4')::integer AND (participant_id IS NOT NULL OR user_id = '82600000-0000-4000-8000-000000000007')),
  0, 'and nothing is left for the guest');

-- ---------------------------------------------------------------------------
-- Ordinary groups and direct ledgers
-- ---------------------------------------------------------------------------

SELECT pg_temp.act_as('');
INSERT INTO public.groups (id, name, created_by) VALUES
  ('82610000-0000-4000-8000-000000000003', 'Flat', '82600000-0000-4000-8000-000000000001');
INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('82610000-0000-4000-8000-000000000003', '82600000-0000-4000-8000-000000000001', 'owner', 'active')
ON CONFLICT (group_id, user_id) DO NOTHING;
SELECT set_config('t.b5', pg_temp.bill('82610000-0000-4000-8000-000000000003', '82600000-0000-4000-8000-000000000001', 'Rent'), true);
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.attach('82610000-0000-4000-8000-000000000003', current_setting('t.b5'), 8), current_setting('t.b5')::integer,
  'an ordinary group receipt is saved as before');
SELECT set_config('t.gd', public.create_or_get_direct_group(NULL, 'Kiran', NULL, NULL) ->> 'group_id', true);
SELECT set_config('t.b6', pg_temp.bill(current_setting('t.gd'), '82600000-0000-4000-8000-000000000001', 'Lunch'), true);
SELECT is(pg_temp.attach(current_setting('t.gd'), current_setting('t.b6'), 9), current_setting('t.b6')::integer,
  'a direct ledger receipt is saved as before');
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM public.oneoff_bill_origins
   WHERE transaction_id IN (current_setting('t.b5')::integer, current_setting('t.b6')::integer))
  + (SELECT count(*)::integer FROM public.transaction_receipts
     WHERE audience_restricted AND transaction_id IN (current_setting('t.b5')::integer, current_setting('t.b6')::integer)),
  0, 'neither gets an audience list');

SELECT pg_temp.act_as('');
INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('82610000-0000-4000-8000-000000000003', '82600000-0000-4000-8000-000000000003', 'member', 'active', NULL);
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b5')) || ' / ' || pg_temp.files(current_setting('t.b5')), '1 / 1',
  'someone who joins an ordinary group sees its receipts');
SELECT is(
  pg_temp.n(format('DELETE FROM public.transaction_receipts WHERE transaction_id = %s', current_setting('t.b5'))),
  1, 'and can delete them, as before');
RESET ROLE;

SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.attach('82610000-0000-4000-8000-000000000003', current_setting('t.b5'), 11), current_setting('t.b5')::integer,
  'another ordinary receipt');
SELECT throws_ok(
  format('INSERT INTO public.transaction_receipts (transaction_id, group_id, storage_path, content_type, created_by)
          VALUES (%s, %L, %L, %L, auth.uid())', current_setting('t.b5'), '82610000-0000-4000-8000-000000000003',
    pg_temp.path(current_setting('t.gd'), current_setting('t.b6'), 12), 'image/jpeg'),
  '42501', 'Receipt file does not belong to this bill', 'a receipt names a file in its own bill''s folder');
RESET ROLE;
SAVEPOINT left_member;
SELECT pg_temp.act_as('');
UPDATE public.group_members SET status = 'left', left_at = now()
WHERE group_id = '82610000-0000-4000-8000-000000000003' AND user_id = '82600000-0000-4000-8000-000000000003';
UPDATE public.group_members SET status = 'left', left_at = now()
WHERE group_id = '82610000-0000-4000-8000-000000000002' AND user_id = '82600000-0000-4000-8000-000000000008';
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT ok(
  pg_temp.receipts(current_setting('t.b5')) = 1
  AND NOT public.can_write_transaction_receipt(current_setting('t.b5')::integer, '82610000-0000-4000-8000-000000000003')
  AND NOT public.can_delete_expense_receipt_object(pg_temp.path('82610000-0000-4000-8000-000000000003', current_setting('t.b5'), 11))
  AND pg_temp.n(format('DELETE FROM public.transaction_receipts WHERE transaction_id = %s', current_setting('t.b5'))) = 0,
  'someone who left an ordinary group can read but not add or delete, as before');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000008');
SELECT ok(
  pg_temp.receipts(current_setting('t.b4')) = 1
  AND NOT public.can_write_transaction_receipt(current_setting('t.b4')::integer, '82610000-0000-4000-8000-000000000002')
  AND NOT public.can_delete_expense_receipt_object(pg_temp.path('82610000-0000-4000-8000-000000000002', current_setting('t.b4'), 7))
  AND pg_temp.n(format('DELETE FROM public.transaction_receipts WHERE transaction_id = %s', current_setting('t.b4'))) = 0,
  'the same for someone on a one-off bill');
RESET ROLE;
ROLLBACK TO SAVEPOINT left_member;
DELETE FROM public.transaction_receipts WHERE transaction_id = current_setting('t.b5')::integer;

-- An ordinary bill moved into a one-off ledger takes that ledger's people.
SELECT pg_temp.act_as('');
INSERT INTO public.transaction_receipts (transaction_id, group_id, storage_path, content_type, created_by)
VALUES (current_setting('t.b5')::integer, '82610000-0000-4000-8000-000000000003',
  pg_temp.path('82610000-0000-4000-8000-000000000003', current_setting('t.b5'), 10), 'image/jpeg', '82600000-0000-4000-8000-000000000001');
UPDATE public.transactions SET group_id = '82610000-0000-4000-8000-000000000002' WHERE id = current_setting('t.b5')::integer;
SELECT is(
  (SELECT audience_restricted FROM public.transaction_receipts WHERE transaction_id = current_setting('t.b5')::integer),
  true, 'moving an ordinary bill into a one-off ledger marks its receipts');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.receipts(current_setting('t.b5')), 0, 'and people outside that ledger no longer see them');
SELECT pg_temp.act_as('82600000-0000-4000-8000-000000000001');
SELECT is(pg_temp.receipts(current_setting('t.b5')), 1, 'while its people do');

-- ---------------------------------------------------------------------------
-- Deleting a bill
-- ---------------------------------------------------------------------------

RESET ROLE;
SELECT pg_temp.act_as('');
SELECT lives_ok(format('DELETE FROM public.transactions WHERE id = %s', current_setting('t.b1')), 'an earlier bill can be deleted');
SELECT is(
  (SELECT count(*)::integer FROM public.oneoff_bill_receipt_baselines WHERE transaction_id = current_setting('t.b1')::integer),
  0, 'with its audience list');

SELECT * FROM finish();
ROLLBACK;
