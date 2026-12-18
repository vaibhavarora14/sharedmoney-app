-- The name a targeted link was claimed for (#737, part of #701).
--
-- * group_invitations.claimed_person_name exists, TEXT and nullable.
-- * claim_invite_participant stores the person's trimmed name on the
--   accepted link; a name that looks like an email or a phone number is
--   stored as NULL. Other links of the same person keep NULL.
-- * "Not me" (redeem_group_invite_link) leaves it NULL and the person
--   untouched.
-- * The claim still moves the person's splits and payments to the claimant
--   with every net unchanged.
-- * claimed_person_name is server-set, like target_participant_id: a client
--   cannot set it on insert or change it on update (42501), on any row.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(22);

-- Accounts: O owner of G; C1, C2, C3 claimants; N "Not me" redeemer.
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('a7370000-0000-4000-8000-000000000001', 's737-owner@example.com', false),
  ('a7370000-0000-4000-8000-000000000002', 's737-claimant-one@example.com', false),
  ('a7370000-0000-4000-8000-000000000003', 's737-claimant-two@example.com', false),
  ('a7370000-0000-4000-8000-000000000004', 's737-claimant-three@example.com', false),
  ('a7370000-0000-4000-8000-000000000005', 's737-notme@example.com', false);

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b7370000-0000-4000-8000-000000000001', 'Flat 737', 'a7370000-0000-4000-8000-000000000001');

INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('b7370000-0000-4000-8000-000000000001', 'a7370000-0000-4000-8000-000000000001', 'owner', 'active', NULL)
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status, left_at = EXCLUDED.left_at;

-- People without an account: a name with spaces around it, an email-like
-- name, a phone-like name, and Dev (redeemed with "Not me").
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c7370000-0000-4000-8000-000000000001', 'b7370000-0000-4000-8000-000000000001', 'member', 'member', '  Ravi Kumar '),
  ('c7370000-0000-4000-8000-000000000002', 'b7370000-0000-4000-8000-000000000001', 'member', 'member', 'ravi.k@example.com'),
  ('c7370000-0000-4000-8000-000000000003', 'b7370000-0000-4000-8000-000000000001', 'member', 'member', '+91 98765 43210'),
  ('c7370000-0000-4000-8000-000000000004', 'b7370000-0000-4000-8000-000000000001', 'member', 'member', 'Dev');

CREATE TEMP TABLE s737_pids AS
SELECT
  (SELECT id FROM public.participants
   WHERE group_id = 'b7370000-0000-4000-8000-000000000001'
     AND user_id = 'a7370000-0000-4000-8000-000000000001') AS o_pid,
  'c7370000-0000-4000-8000-000000000001'::uuid AS ravi_pid;

-- Ledger (USD): O pays 200, split O / Ravi 100 each; Ravi pays 60, split
-- Ravi / O 30 each; Ravi pays O back 20.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 200, 'Rent share', '2026-12-01', 'expense',
  'a7370000-0000-4000-8000-000000000001', 'b7370000-0000-4000-8000-000000000001', 'USD', o_pid
FROM s737_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 100
FROM s737_pids, LATERAL (VALUES (o_pid), (ravi_pid)) AS v(pid);

INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 60, 'Groceries', '2026-12-02', 'expense',
  'a7370000-0000-4000-8000-000000000001', 'b7370000-0000-4000-8000-000000000001', 'USD', ravi_pid
FROM s737_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 30
FROM s737_pids, LATERAL (VALUES (o_pid), (ravi_pid)) AS v(pid);

INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency, created_by)
SELECT 'b7370000-0000-4000-8000-000000000001', ravi_pid, o_pid, 20, 'USD',
  'a7370000-0000-4000-8000-000000000001'
FROM s737_pids;

-- Net per participant = payers - splits + settlements_from - settlements_to.
CREATE TEMP VIEW s737_net AS
SELECT p.id,
  (COALESCE((SELECT SUM(tp.amount) FROM public.transaction_payers tp WHERE tp.participant_id = p.id), 0)
   - COALESCE((SELECT SUM(ts.amount) FROM public.transaction_splits ts WHERE ts.participant_id = p.id), 0)
   + COALESCE((SELECT SUM(s.amount) FROM public.settlements s WHERE s.from_participant_id = p.id), 0)
   - COALESCE((SELECT SUM(s.amount) FROM public.settlements s WHERE s.to_participant_id = p.id), 0))::NUMERIC AS net
FROM public.participants p
WHERE p.group_id = 'b7370000-0000-4000-8000-000000000001';

CREATE TEMP TABLE s737_pre AS
SELECT
  (SELECT net FROM s737_net, s737_pids WHERE s737_net.id = s737_pids.ravi_pid) AS ravi_net,
  (SELECT net FROM s737_net, s737_pids WHERE s737_net.id = s737_pids.o_pid) AS o_net;

CREATE TEMP TABLE s737_tok (name TEXT PRIMARY KEY, token TEXT NOT NULL);
GRANT SELECT, INSERT ON s737_tok TO authenticated;
GRANT SELECT ON s737_pids TO authenticated;

UPDATE public.app_feature_flags SET enabled = true WHERE key = 'invite_claim';

-- ---------------------------------------------------------------------------
-- A. Schema
-- ---------------------------------------------------------------------------

-- 1
SELECT has_column('public', 'group_invitations', 'claimed_person_name',
  'group_invitations has claimed_person_name');
-- 2
SELECT col_type_is('public', 'group_invitations', 'claimed_person_name', 'text',
  'claimed_person_name is TEXT');
-- 3
SELECT col_is_null('public', 'group_invitations', 'claimed_person_name',
  'claimed_person_name is nullable');
-- 4
SELECT col_hasnt_default('public', 'group_invitations', 'claimed_person_name',
  'claimed_person_name has no default');

-- ---------------------------------------------------------------------------
-- B. Links
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7370000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- An older Ravi link, cancelled by the newer one.
INSERT INTO s737_tok VALUES
  ('ravi_old', public.create_participant_invite_link('c7370000-0000-4000-8000-000000000001'::uuid));
INSERT INTO s737_tok VALUES
  ('ravi', public.create_participant_invite_link('c7370000-0000-4000-8000-000000000001'::uuid)),
  ('email_like', public.create_participant_invite_link('c7370000-0000-4000-8000-000000000002'::uuid)),
  ('phone_like', public.create_participant_invite_link('c7370000-0000-4000-8000-000000000003'::uuid)),
  ('dev', public.create_participant_invite_link('c7370000-0000-4000-8000-000000000004'::uuid)),
  ('generic', public.create_group_share_link('b7370000-0000-4000-8000-000000000001'::uuid));

RESET ROLE;

-- 5
SELECT is(
  (SELECT count(*)::int FROM public.group_invitations
   WHERE group_id = 'b7370000-0000-4000-8000-000000000001'
     AND claimed_person_name IS NOT NULL),
  0,
  'new links have no claimed name'
);

-- ---------------------------------------------------------------------------
-- C. Claims
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;

SELECT set_config('request.jwt.claims',
  '{"sub":"a7370000-0000-4000-8000-000000000002","role":"authenticated"}', true);
-- 6
SELECT is(
  public.claim_invite_participant((SELECT token FROM s737_tok WHERE name = 'ravi')),
  jsonb_build_object('status', 'claimed', 'group_id', 'b7370000-0000-4000-8000-000000000001'),
  'the claim of Ravi succeeds with the same result as before'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"a7370000-0000-4000-8000-000000000003","role":"authenticated"}', true);
-- 7
SELECT is(
  public.claim_invite_participant((SELECT token FROM s737_tok WHERE name = 'email_like'))->>'status',
  'claimed',
  'the claim of an email-like name succeeds'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"a7370000-0000-4000-8000-000000000004","role":"authenticated"}', true);
-- 8
SELECT is(
  public.claim_invite_participant((SELECT token FROM s737_tok WHERE name = 'phone_like'))->>'status',
  'claimed',
  'the claim of a phone-like name succeeds'
);

-- "Not me": N redeems Dev's link as a normal join.
SELECT set_config('request.jwt.claims',
  '{"sub":"a7370000-0000-4000-8000-000000000005","role":"authenticated"}', true);
-- 9
SELECT is(
  public.redeem_group_invite_link((SELECT token FROM s737_tok WHERE name = 'dev'))->>'status',
  'joined',
  '"Not me" redeems the link as a normal join'
);

RESET ROLE;

-- 10
SELECT is(
  (SELECT row(status, claimed_person_name,
              target_participant_id = (SELECT id FROM public.participants
                                       WHERE group_id = 'b7370000-0000-4000-8000-000000000001'
                                         AND user_id = 'a7370000-0000-4000-8000-000000000002'))::text
   FROM public.group_invitations
   WHERE token = (SELECT token FROM s737_tok WHERE name = 'ravi')),
  '(accepted,"Ravi Kumar",t)',
  'the claimed link stores the trimmed name and points at the claimant'
);

-- 11
SELECT is(
  (SELECT row(status, claimed_person_name IS NULL)::text FROM public.group_invitations
   WHERE token = (SELECT token FROM s737_tok WHERE name = 'ravi_old')),
  '(cancelled,t)',
  'an older link for the same person keeps no claimed name'
);

-- 12
SELECT is(
  (SELECT row(status, claimed_person_name IS NULL)::text FROM public.group_invitations
   WHERE token = (SELECT token FROM s737_tok WHERE name = 'email_like')),
  '(accepted,t)',
  'an email-like name is stored as NULL'
);

-- 13
SELECT is(
  (SELECT row(status, claimed_person_name IS NULL)::text FROM public.group_invitations
   WHERE token = (SELECT token FROM s737_tok WHERE name = 'phone_like')),
  '(accepted,t)',
  'a phone-like name is stored as NULL'
);

-- 14
SELECT is(
  (SELECT row(status, claimed_person_name IS NULL,
              target_participant_id = 'c7370000-0000-4000-8000-000000000004'::uuid)::text
   FROM public.group_invitations
   WHERE token = (SELECT token FROM s737_tok WHERE name = 'dev')),
  '(accepted,t,t)',
  '"Not me" leaves the claimed name NULL and the link on Dev'
);

-- 15
SELECT ok(
  EXISTS (SELECT 1 FROM public.participants
          WHERE id = 'c7370000-0000-4000-8000-000000000004'
            AND user_id IS NULL AND type = 'member' AND full_name = 'Dev'),
  '"Not me" leaves Dev as a name-only person'
);

-- 16
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE id = 'c7370000-0000-4000-8000-000000000001'),
  0,
  'Ravi''s row was merged into the claimant'
);

-- 17
SELECT is(
  (SELECT row(
     (SELECT net FROM s737_net n JOIN public.participants p ON p.id = n.id
      WHERE p.user_id = 'a7370000-0000-4000-8000-000000000002'),
     (SELECT net FROM s737_net, s737_pids WHERE s737_net.id = s737_pids.o_pid))::text),
  (SELECT row(ravi_net, o_net)::text FROM s737_pre),
  'the claimant carries Ravi''s net, and the owner''s net is unchanged'
);

-- ---------------------------------------------------------------------------
-- D. Client writes of claimed_person_name
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7370000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 18
SELECT throws_ok(
  $$INSERT INTO public.group_invitations
      (group_id, email, invited_by, token, status, expires_at, max_uses, claimed_person_name)
    VALUES ('b7370000-0000-4000-8000-000000000001', NULL,
      'a7370000-0000-4000-8000-000000000001', repeat('7a', 32), 'pending',
      CURRENT_TIMESTAMP + INTERVAL '7 days', 1, 'Someone')$$,
  '42501', 'Permission denied: the claimed name is set by the server',
  'a client cannot insert a row with a claimed name'
);

-- 19
SELECT throws_ok(
  $$UPDATE public.group_invitations
    SET claimed_person_name = 'Someone else'
    WHERE token = (SELECT token FROM s737_tok WHERE name = 'ravi')$$,
  '42501', 'Permission denied: the claimed name is set by the server',
  'a client cannot change the claimed name of a claimed link'
);

-- 20
SELECT throws_ok(
  $$UPDATE public.group_invitations
    SET claimed_person_name = 'Someone'
    WHERE token = (SELECT token FROM s737_tok WHERE name = 'generic')$$,
  '42501', 'Permission denied: the claimed name is set by the server',
  'a client cannot set a claimed name on a generic link'
);

-- 21
SELECT throws_ok(
  $$UPDATE public.group_invitations
    SET claimed_person_name = NULL
    WHERE token = (SELECT token FROM s737_tok WHERE name = 'ravi')$$,
  '42501', 'Permission denied: the claimed name is set by the server',
  'a client cannot clear the claimed name of a claimed link'
);

RESET ROLE;

-- 22
SELECT is(
  (SELECT claimed_person_name FROM public.group_invitations
   WHERE token = (SELECT token FROM s737_tok WHERE name = 'ravi')),
  'Ravi Kumar',
  'the claimed name is unchanged after the refused writes'
);

SELECT * FROM finish();
ROLLBACK;
