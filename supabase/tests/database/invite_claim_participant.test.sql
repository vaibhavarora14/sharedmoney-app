-- Invite links made for one named person, and claiming that person (#701).
--
-- * create_participant_invite_link: active, non-guest members of the group
--   only; only for people without an account; a new link cancels the older
--   pending one; the flag invite_claim must be on.
-- * get_invite_claim_preview: only the allowed fields, and zero rows for
--   generic, unknown, expired, used, cancelled or claimed links, unclaimable
--   targets, a block with the link creator, no signed-in caller, flag off.
-- * claim_invite_participant: refusals (flag off, generic, unknown, expired,
--   used, cancelled, linked target, former target, existing member, linked
--   person without membership, guest, block either way, direct group), then
--   a claim that moves every split, payer and both sides of every settlement
--   to the claimant with group totals and every net unchanged; a claimant
--   with their own email invite row keeps both histories; an `invited`
--   email row as the target; a target that is the claimant's own email
--   invite row; a second claim by the same account in the same group is
--   refused.
-- * "Not me" (redeem_group_invite_link) on a targeted link joins as a new
--   person and leaves the named person untouched.
-- * Client writes of target_participant_id and cross-group targets refused.
--
-- Concurrent claims of one link are serialised by the invitation row lock
-- (FOR UPDATE); a single pgTAP session checks the outcome of that lock: the
-- second claim of a used link is refused. Claims by one account in one group
-- also take a transaction advisory lock keyed on (group, account); this file
-- checks the lock is held after a claim and that a second claim by the same
-- account in the same group is refused (run one after another).

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(97);

-- Accounts
--   O  owner of G1          M  member of G1        X  no group
--   Y  owner of G2          C  claimant            C2 second claimant
--   AM active member of G1  LM left member of G1   GU guest
--   B1 blocked by O         B2 blocks O            E  claimant with an email invite row
--   N  "Not me" redeemer    LU account linked to Tara
--   GM guest, active member of G1 (only for the link-creation guest test)
--   Q  claimant of Quinn (an `invited` email row)
--   R  claimant whose own email invite row (Rhea) is the target
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('a5900000-0000-4000-8000-000000000001', 's9-owner@example.com', false),
  ('a5900000-0000-4000-8000-000000000002', 's9-member@example.com', false),
  ('a5900000-0000-4000-8000-000000000003', 's9-outsider@example.com', false),
  ('a5900000-0000-4000-8000-000000000004', 's9-other-owner@example.com', false),
  ('a5900000-0000-4000-8000-000000000005', 's9-claimant@example.com', false),
  ('a5900000-0000-4000-8000-000000000006', 's9-claimant-two@example.com', false),
  ('a5900000-0000-4000-8000-000000000007', 's9-active@example.com', false),
  ('a5900000-0000-4000-8000-000000000008', 's9-left@example.com', false),
  ('a5900000-0000-4000-8000-000000000009', 's9-guest@example.com', false),
  ('a5900000-0000-4000-8000-00000000000a', 's9-blocked@example.com', false),
  ('a5900000-0000-4000-8000-00000000000b', 's9-blocking@example.com', false),
  ('a5900000-0000-4000-8000-00000000000c', 's9-eclaim@example.com', false),
  ('a5900000-0000-4000-8000-00000000000d', 's9-notme@example.com', false),
  ('a5900000-0000-4000-8000-00000000000e', 's9-linked@example.com', false),
  ('a5900000-0000-4000-8000-00000000000f', 's9-guest-member@example.com', false),
  ('a5900000-0000-4000-8000-000000000010', 's9-quinn-claimant@example.com', false),
  ('a5900000-0000-4000-8000-000000000011', 's9-rhea@example.com', false);

UPDATE auth.users SET is_anonymous = true
WHERE id IN ('a5900000-0000-4000-8000-000000000009',
             'a5900000-0000-4000-8000-00000000000f');

INSERT INTO public.profiles (id, full_name) VALUES
  ('a5900000-0000-4000-8000-000000000001', '  Olivia   Owner ')
ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;

INSERT INTO public.user_blocks (blocker_id, blocked_user_id) VALUES
  ('a5900000-0000-4000-8000-000000000001', 'a5900000-0000-4000-8000-00000000000a'),
  ('a5900000-0000-4000-8000-00000000000b', 'a5900000-0000-4000-8000-000000000001');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b5900000-0000-4000-8000-000000000001', 'Flat S9', 'a5900000-0000-4000-8000-000000000001'),
  ('b5900000-0000-4000-8000-000000000002', 'Other S9', 'a5900000-0000-4000-8000-000000000004');

INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('b5900000-0000-4000-8000-000000000001', 'a5900000-0000-4000-8000-000000000001', 'owner', 'active', NULL),
  ('b5900000-0000-4000-8000-000000000001', 'a5900000-0000-4000-8000-000000000002', 'member', 'active', NULL),
  ('b5900000-0000-4000-8000-000000000001', 'a5900000-0000-4000-8000-000000000007', 'member', 'active', NULL),
  ('b5900000-0000-4000-8000-000000000001', 'a5900000-0000-4000-8000-000000000008', 'member', 'left', now()),
  ('b5900000-0000-4000-8000-000000000002', 'a5900000-0000-4000-8000-000000000004', 'owner', 'active', NULL)
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status, left_at = EXCLUDED.left_at;

-- People without an account in G1 (and one in G2).
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Dev'),
  ('c5900000-0000-4000-8000-000000000002', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Kiran'),
  ('c5900000-0000-4000-8000-000000000004', 'b5900000-0000-4000-8000-000000000001', 'former', 'member', 'Farid'),
  ('c5900000-0000-4000-8000-000000000005', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Tara'),
  ('c5900000-0000-4000-8000-000000000006', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Uma'),
  ('c5900000-0000-4000-8000-000000000007', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Vik'),
  ('c5900000-0000-4000-8000-000000000008', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Wes'),
  ('c5900000-0000-4000-8000-000000000009', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Xena'),
  ('c5900000-0000-4000-8000-00000000000a', 'b5900000-0000-4000-8000-000000000001', 'member', 'member', 'Yara'),
  ('c5900000-0000-4000-8000-00000000000b', 'b5900000-0000-4000-8000-000000000002', 'member', 'member', 'Zed');

-- E's own email invite row in G1 (no account linked yet).
INSERT INTO public.participants (id, group_id, type, role, email) VALUES
  ('c5900000-0000-4000-8000-000000000003', 'b5900000-0000-4000-8000-000000000001',
   'invited', 'member', 's9-eclaim@example.com');

-- Email invite rows in G1: Quinn (claimed by Q, another account) and Rhea
-- (R's own sign-in email; R claims this row through its link).
INSERT INTO public.participants (id, group_id, type, role, full_name, email) VALUES
  ('c5900000-0000-4000-8000-00000000000c', 'b5900000-0000-4000-8000-000000000001',
   'invited', 'member', 'Quinn', 's9-quinn@example.com'),
  ('c5900000-0000-4000-8000-00000000000d', 'b5900000-0000-4000-8000-000000000001',
   'invited', 'member', 'Rhea', 's9-rhea@example.com');

-- G3: a direct ledger owned by O with one name-only person (Pat).
INSERT INTO public.groups (id, name, created_by, kind) VALUES
  ('b5900000-0000-4000-8000-000000000003', 'Pat', 'a5900000-0000-4000-8000-000000000001', 'direct');
INSERT INTO public.direct_group_keys (group_id, owner_user_id, name_key) VALUES
  ('b5900000-0000-4000-8000-000000000003', 'a5900000-0000-4000-8000-000000000001', 's9 pat');
INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('b5900000-0000-4000-8000-000000000003', 'a5900000-0000-4000-8000-000000000001', 'owner', 'active', NULL)
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status, left_at = EXCLUDED.left_at;
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c5900000-0000-4000-8000-00000000000e', 'b5900000-0000-4000-8000-000000000003', 'member', 'member', 'Pat');

CREATE TEMP TABLE s9_pids AS
SELECT
  (SELECT id FROM public.participants
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
     AND user_id = 'a5900000-0000-4000-8000-000000000001') AS o_pid,
  (SELECT id FROM public.participants
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
     AND user_id = 'a5900000-0000-4000-8000-000000000002') AS m_pid,
  'c5900000-0000-4000-8000-000000000001'::uuid AS dev_pid,
  'c5900000-0000-4000-8000-000000000002'::uuid AS kiran_pid,
  'c5900000-0000-4000-8000-000000000003'::uuid AS erow_pid,
  'c5900000-0000-4000-8000-000000000008'::uuid AS wes_pid;

-- Ledger (USD). Net = payers - splits + settlements_from - settlements_to.
-- T1: O pays 300, split O/M/Dev 100 each.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 300, 'Rent share', '2026-12-01', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', o_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 100
FROM s9_pids, LATERAL (VALUES (o_pid), (m_pid), (dev_pid)) AS v(pid);

-- T2: Dev pays 90, split M 45 / Dev 45.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 90, 'Groceries', '2026-12-02', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', dev_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 45
FROM s9_pids, LATERAL (VALUES (m_pid), (dev_pid)) AS v(pid);

-- T3: E's email row pays 60, split email row 30 / O 30.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 60, 'Taxi', '2026-12-03', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', erow_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 30
FROM s9_pids, LATERAL (VALUES (erow_pid), (o_pid)) AS v(pid);

-- T4: Kiran pays 40, split Kiran 20 / M 20.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 40, 'Snacks', '2026-12-04', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', kiran_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 20
FROM s9_pids, LATERAL (VALUES (kiran_pid), (m_pid)) AS v(pid);

-- T5: O pays 50, split Kiran 25 / email row 25 (both end up on E's row).
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 50, 'Movie', '2026-12-05', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', o_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 25
FROM s9_pids, LATERAL (VALUES (kiran_pid), (erow_pid)) AS v(pid);

CREATE TEMP TABLE s9_t5 AS
SELECT currval(pg_get_serial_sequence('public.transactions', 'id'))::bigint AS id;

-- T6: Wes pays 30, split Wes 15 / O 15.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 30, 'Coffee', '2026-12-06', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', wes_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 15
FROM s9_pids, LATERAL (VALUES (wes_pid), (o_pid)) AS v(pid);

-- T7: O pays 24, split Quinn 12 / O 12.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 24, 'Lunch', '2026-12-07', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', o_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 12
FROM s9_pids, LATERAL (VALUES (o_pid), ('c5900000-0000-4000-8000-00000000000c'::uuid)) AS v(pid);

-- T8: O pays 20, split Rhea 10 / O 10.
INSERT INTO public.transactions
  (amount, description, date, type, user_id, group_id, currency, paid_by_participant_id)
SELECT 20, 'Tickets', '2026-12-08', 'expense',
  'a5900000-0000-4000-8000-000000000001', 'b5900000-0000-4000-8000-000000000001', 'USD', o_pid
FROM s9_pids;
INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
SELECT currval(pg_get_serial_sequence('public.transactions', 'id')), pid, 10
FROM s9_pids, LATERAL (VALUES (o_pid), ('c5900000-0000-4000-8000-00000000000d'::uuid)) AS v(pid);

-- Settlements: Dev -> O 20, O -> Dev 10, email row -> O 5, M -> Kiran 7,
-- Quinn -> O 3.
INSERT INTO public.settlements
  (group_id, from_participant_id, to_participant_id, amount, currency, created_by)
SELECT 'b5900000-0000-4000-8000-000000000001', f, t, a, 'USD',
  'a5900000-0000-4000-8000-000000000001'
FROM s9_pids, LATERAL (VALUES
  (dev_pid, o_pid, 20),
  (o_pid, dev_pid, 10),
  (erow_pid, o_pid, 5),
  (m_pid, kiran_pid, 7),
  ('c5900000-0000-4000-8000-00000000000c'::uuid, o_pid, 3)
) AS v(f, t, a);

-- Fire deferred payer triggers, then restore normal deferred timing.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

CREATE TEMP TABLE s9_pre_balances AS
SELECT
  p.id AS participant_id,
  (COALESCE((SELECT SUM(amount) FROM public.transaction_payers WHERE participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.transaction_splits WHERE participant_id = p.id), 0)
   + COALESCE((SELECT SUM(amount) FROM public.settlements WHERE from_participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.settlements WHERE to_participant_id = p.id), 0))::NUMERIC AS net
FROM public.participants p
WHERE p.group_id = 'b5900000-0000-4000-8000-000000000001';

CREATE TEMP TABLE s9_pre_totals AS
SELECT
  (SELECT COALESCE(SUM(amount), 0) FROM public.transactions
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001')::NUMERIC AS tx_total,
  (SELECT COALESCE(SUM(amount), 0) FROM public.settlements
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001')::NUMERIC AS settle_total,
  (SELECT COALESCE(SUM(ts.amount), 0) FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = 'b5900000-0000-4000-8000-000000000001')::NUMERIC AS split_total,
  (SELECT COALESCE(SUM(tp.amount), 0) FROM public.transaction_payers tp
   JOIN public.transactions t ON t.id = tp.transaction_id
   WHERE t.group_id = 'b5900000-0000-4000-8000-000000000001')::NUMERIC AS payer_total;

CREATE TEMP TABLE s9_tok (name TEXT PRIMARY KEY, token TEXT NOT NULL);
GRANT SELECT, INSERT ON s9_tok TO authenticated;
GRANT SELECT ON s9_pids TO authenticated;

-- ---------------------------------------------------------------------------
-- A. Schema, flag, grants
-- ---------------------------------------------------------------------------

-- 1
SELECT is(
  (SELECT enabled FROM public.app_feature_flags WHERE key = 'invite_claim'),
  false,
  'the invite_claim server flag exists and is off'
);

-- 2
SELECT has_column('public', 'group_invitations', 'target_participant_id',
  'group_invitations has target_participant_id');

-- 3-5
SELECT ok(NOT has_function_privilege('anon', 'public.create_participant_invite_link(uuid)', 'EXECUTE'),
  'anon cannot execute create_participant_invite_link');
SELECT ok(NOT has_function_privilege('anon', 'public.get_invite_claim_preview(text)', 'EXECUTE'),
  'anon cannot execute get_invite_claim_preview');
SELECT ok(NOT has_function_privilege('anon', 'public.claim_invite_participant(text)', 'EXECUTE'),
  'anon cannot execute claim_invite_participant');

-- 6
SELECT ok(
  has_function_privilege('authenticated', 'public.create_participant_invite_link(uuid)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.get_invite_claim_preview(text)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.claim_invite_participant(text)', 'EXECUTE'),
  'authenticated can execute the three invite-claim functions'
);

-- 7
SELECT is(
  (SELECT count(*)::int FROM pg_proc
   WHERE oid IN ('public.create_participant_invite_link(uuid)'::regprocedure,
                 'public.get_invite_claim_preview(text)'::regprocedure,
                 'public.claim_invite_participant(text)'::regprocedure)
     AND prosecdef
     AND proconfig = ARRAY['search_path=public, pg_temp']),
  3,
  'the three functions are SECURITY DEFINER with a pinned search_path'
);

-- 8
SELECT is(
  pg_get_function_result('public.get_invite_claim_preview(text)'::regprocedure),
  'TABLE(group_name text, inviter_first_name text, person_name text, member_count bigint, claimable boolean)',
  'the preview returns only group name, inviter first name, person name, member count and claimable'
);

-- ---------------------------------------------------------------------------
-- B. Flag off: no link
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 9
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-000000000001'::uuid)$$,
  '42501', 'invite_claim_disabled',
  'no targeted link while the flag is off'
);

RESET ROLE;
UPDATE public.app_feature_flags SET enabled = true WHERE key = 'invite_claim';

-- ---------------------------------------------------------------------------
-- C. Creating links
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000001","role":"authenticated"}', true);

INSERT INTO s9_tok VALUES
  ('dev1', public.create_participant_invite_link('c5900000-0000-4000-8000-000000000001'::uuid));
INSERT INTO s9_tok VALUES
  ('dev2', public.create_participant_invite_link('c5900000-0000-4000-8000-000000000001'::uuid));
INSERT INTO s9_tok VALUES
  ('tara', public.create_participant_invite_link('c5900000-0000-4000-8000-000000000005'::uuid)),
  ('uma',  public.create_participant_invite_link('c5900000-0000-4000-8000-000000000006'::uuid)),
  ('vik',  public.create_participant_invite_link('c5900000-0000-4000-8000-000000000007'::uuid)),
  ('wes',  public.create_participant_invite_link('c5900000-0000-4000-8000-000000000008'::uuid)),
  ('yara', public.create_participant_invite_link('c5900000-0000-4000-8000-00000000000a'::uuid)),
  ('quinn', public.create_participant_invite_link('c5900000-0000-4000-8000-00000000000c'::uuid)),
  ('rhea', public.create_participant_invite_link('c5900000-0000-4000-8000-00000000000d'::uuid)),
  ('generic', public.create_group_share_link('b5900000-0000-4000-8000-000000000001'::uuid));

-- A plain member (not owner) can also make one.
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000002","role":"authenticated"}', true);
INSERT INTO s9_tok VALUES
  ('kiran', public.create_participant_invite_link('c5900000-0000-4000-8000-000000000002'::uuid));

RESET ROLE;

-- Expired targeted link (server-written row).
INSERT INTO public.group_invitations
  (group_id, email, invited_by, token, status, expires_at, max_uses, target_participant_id)
VALUES ('b5900000-0000-4000-8000-000000000001', NULL, 'a5900000-0000-4000-8000-000000000001',
  repeat('e1', 32), 'pending', CURRENT_TIMESTAMP - INTERVAL '1 day', 1,
  'c5900000-0000-4000-8000-000000000009');
INSERT INTO s9_tok VALUES ('xena_expired', repeat('e1', 32));

-- Targeted link in the direct ledger G3 (server-written row; the RPC refuses
-- to make one, see section C).
INSERT INTO public.group_invitations
  (group_id, email, invited_by, token, status, expires_at, max_uses, target_participant_id)
VALUES ('b5900000-0000-4000-8000-000000000003', NULL, 'a5900000-0000-4000-8000-000000000001',
  repeat('d1', 32), 'pending', CURRENT_TIMESTAMP + INTERVAL '7 days', 1,
  'c5900000-0000-4000-8000-00000000000e');
INSERT INTO s9_tok VALUES ('pat_direct', repeat('d1', 32));

-- 10
SELECT ok(
  (SELECT bool_and(token ~ '^[0-9a-f]{64}$') FROM s9_tok WHERE name <> 'xena_expired'),
  'targeted links use the same 64-hex token format as share links'
);

-- 11
SELECT ok(
  EXISTS (
    SELECT 1 FROM public.group_invitations gi
    WHERE gi.token = (SELECT token FROM s9_tok WHERE name = 'dev2')
      AND gi.target_participant_id = 'c5900000-0000-4000-8000-000000000001'
      AND gi.group_id = 'b5900000-0000-4000-8000-000000000001'
      AND gi.invited_by = 'a5900000-0000-4000-8000-000000000001'
      AND gi.status = 'pending'
      AND gi.max_uses = 1
      AND gi.uses_count = 0
      AND gi.email IS NULL AND gi.phone IS NULL
      AND gi.expires_at BETWEEN CURRENT_TIMESTAMP + INTERVAL '6 days 23 hours'
                            AND CURRENT_TIMESTAMP + INTERVAL '7 days 1 hour'
  ),
  'a targeted link is single use, pending and valid for 7 days'
);

-- 12
SELECT is(
  (SELECT status::text FROM public.group_invitations
   WHERE token = (SELECT token FROM s9_tok WHERE name = 'dev1')),
  'cancelled',
  'a new link for the same person cancels the older pending one'
);

SET LOCAL ROLE authenticated;

-- 13
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-000000000001'::uuid)$$,
  '42501', 'not_allowed',
  'a non-member cannot make a targeted link'
);

-- 14
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000004","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-000000000001'::uuid)$$,
  '42501', 'not_allowed',
  'a member of another group cannot make a targeted link for this group''s person'
);

-- 15
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000008","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-000000000001'::uuid)$$,
  '42501', 'not_allowed',
  'a member who left cannot make a targeted link'
);

-- 16
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-00000000000b'::uuid)$$,
  '42501', 'not_allowed',
  'a member cannot make a link for a person in a group they are not in'
);

-- 17
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link((SELECT m_pid FROM s9_pids))$$,
  'P0001', 'not_claimable',
  'no targeted link for a person who already has an account'
);

-- 18
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-000000000004'::uuid)$$,
  'P0001', 'not_claimable',
  'no targeted link for a former person'
);

-- 19. A guest who is an active member of G1, so only the guest rule refuses.
RESET ROLE;
INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('b5900000-0000-4000-8000-000000000001', 'a5900000-0000-4000-8000-00000000000f', 'member', 'active', NULL)
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status, left_at = EXCLUDED.left_at;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000f","role":"authenticated","is_anonymous":true}', true);
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-000000000001'::uuid)$$,
  '42501', 'not_allowed',
  'a guest who is an active member cannot make a targeted link'
);
-- The guest leaves again so the member counts below are unchanged.
RESET ROLE;
UPDATE public.group_members SET status = 'left', left_at = now()
WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
  AND user_id = 'a5900000-0000-4000-8000-00000000000f';
SET LOCAL ROLE authenticated;

-- 20
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.create_participant_invite_link('c5900000-0000-4000-8000-00000000000e'::uuid)$$,
  'P0001', 'not_claimable',
  'no targeted link for a person in a direct ledger, even for its owner'
);

-- ---------------------------------------------------------------------------
-- D. Client writes and cross-group targets
-- ---------------------------------------------------------------------------

SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 21
SELECT throws_ok(
  $$INSERT INTO public.group_invitations
      (group_id, email, invited_by, token, status, expires_at, max_uses, target_participant_id)
    VALUES ('b5900000-0000-4000-8000-000000000001', NULL,
      'a5900000-0000-4000-8000-000000000001', repeat('c1', 32), 'pending',
      CURRENT_TIMESTAMP + INTERVAL '7 days', 1, 'c5900000-0000-4000-8000-000000000001')$$,
  '42501', 'Permission denied: links for a named person are created by the server',
  'a client cannot insert a targeted invitation row'
);

-- 22
SELECT throws_ok(
  $$UPDATE public.group_invitations
    SET target_participant_id = 'c5900000-0000-4000-8000-000000000005'
    WHERE token = (SELECT token FROM s9_tok WHERE name = 'generic')$$,
  '42501', 'Permission denied: links for a named person are created by the server',
  'a client cannot point a generic link at a person'
);

-- 23
SELECT throws_ok(
  $$UPDATE public.group_invitations
    SET expires_at = expires_at + INTERVAL '30 days'
    WHERE token = (SELECT token FROM s9_tok WHERE name = 'tara')$$,
  '42501', 'Permission denied: a link for a named person can only be cancelled',
  'a client cannot extend a targeted link'
);

-- 24
SELECT lives_ok(
  $$UPDATE public.group_invitations
    SET status = 'cancelled'
    WHERE token = (SELECT token FROM s9_tok WHERE name = 'yara')$$,
  'a group owner can cancel a targeted link'
);

RESET ROLE;

-- 25
SELECT is(
  (SELECT status::text FROM public.group_invitations
   WHERE token = (SELECT token FROM s9_tok WHERE name = 'yara')),
  'cancelled',
  'the cancelled targeted link is saved as cancelled'
);

-- 26
SELECT throws_ok(
  $$INSERT INTO public.group_invitations
      (group_id, email, invited_by, token, status, expires_at, max_uses, target_participant_id)
    VALUES ('b5900000-0000-4000-8000-000000000001', NULL,
      'a5900000-0000-4000-8000-000000000001', repeat('c2', 32), 'pending',
      CURRENT_TIMESTAMP + INTERVAL '7 days', 1, 'c5900000-0000-4000-8000-00000000000b')$$,
  '23503', NULL,
  'even a server write cannot target a person from another group'
);

-- ---------------------------------------------------------------------------
-- E. Preview
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000005","role":"authenticated"}', true);

-- 27
SELECT is(
  (SELECT row(group_name, inviter_first_name, person_name, member_count, claimable)::text
   FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'dev2'))),
  '("Flat S9",Olivia,Dev,3,t)',
  'the preview shows group name, inviter first name, the person''s name and the member count'
);

-- 28
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'generic'))),
  0, 'no claim preview for a generic link');

-- 29
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview(repeat('e1', 32))),
  0, 'no claim preview for an expired link');

-- 30
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'yara'))),
  0, 'no claim preview for a cancelled link');

-- 31
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'dev1'))),
  0, 'no claim preview for a link replaced by a newer one');

-- 32
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview(repeat('0f', 32))),
  0, 'no claim preview for an unknown token');

-- 33
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000007","role":"authenticated"}', true);
SELECT is(
  (SELECT claimable FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'dev2'))),
  false, 'an existing member sees claimable = false');

-- 34
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000009","role":"authenticated","is_anonymous":true}', true);
SELECT is(
  (SELECT claimable FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'dev2'))),
  false, 'a guest sees claimable = false');

-- 35
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'vik'))),
  0, 'no claim preview for someone the link creator blocked');

-- 36
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'vik'))),
  0, 'no claim preview for someone who blocked the link creator');

-- 37
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'dev2'))),
  0, 'no claim preview without a signed-in user');

-- 38-39. Flag off: no preview and no claim.
RESET ROLE;
UPDATE public.app_feature_flags SET enabled = false WHERE key = 'invite_claim';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000005","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'dev2'))),
  0, 'no claim preview while the flag is off');

SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2'))$$,
  'P0001', 'invalid',
  'no claim while the flag is off'
);

RESET ROLE;
UPDATE public.app_feature_flags SET enabled = true WHERE key = 'invite_claim';

-- Tara gets an account elsewhere; Uma becomes former.
UPDATE public.participants SET user_id = 'a5900000-0000-4000-8000-00000000000e'
WHERE id = 'c5900000-0000-4000-8000-000000000005';
UPDATE public.participants SET type = 'former', left_at = now()
WHERE id = 'c5900000-0000-4000-8000-000000000006';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000005","role":"authenticated"}', true);

-- 40
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'tara'))),
  0, 'no claim preview once the person has an account');

-- 41
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'uma'))),
  0, 'no claim preview for a former person');

-- ---------------------------------------------------------------------------
-- F. Claim refusals
-- ---------------------------------------------------------------------------

-- 42
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000009","role":"authenticated","is_anonymous":true}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2'))$$,
  '42501', 'GUEST_SIGNIN_REQUIRED',
  'a guest cannot claim'
);

-- 43
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2'))$$,
  '42501', 'not_authenticated',
  'claim needs a signed-in user'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000005","role":"authenticated"}', true);

-- 44
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'generic'))$$,
  'P0001', 'invalid', 'a generic link cannot be claimed');

-- 45
SELECT throws_ok(
  $$SELECT public.claim_invite_participant(repeat('0f', 32))$$,
  'P0001', 'invalid', 'an unknown token cannot be claimed');

-- 46
SELECT is(
  public.claim_invite_participant(repeat('e1', 32)),
  '{"status":"expired"}'::jsonb,
  'an expired link returns expired'
);

-- 47
SELECT throws_ok(
  $$SELECT public.claim_invite_participant(repeat('e1', 32))$$,
  'P0001', 'used', 'an expired link stays refused after it was marked');

-- 48
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev1'))$$,
  'P0001', 'used', 'a replaced (cancelled) link cannot be claimed');

-- 49
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'yara'))$$,
  'P0001', 'used', 'a cancelled link cannot be claimed');

-- 50
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'tara'))$$,
  'P0001', 'not_claimable', 'a person who already has an account cannot be claimed');

-- 51
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'uma'))$$,
  'P0001', 'not_claimable', 'a former person cannot be claimed');

-- 52
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000007","role":"authenticated"}', true);
SELECT is(
  public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2')),
  jsonb_build_object('status', 'already_member', 'group_id', 'b5900000-0000-4000-8000-000000000001'),
  'an active member gets already_member and the group'
);

-- 53
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000008","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2'))$$,
  'P0001', 'already_member', 'a member who left cannot claim another person');

-- 54. LU is linked to Tara in G1 but has no membership row.
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000e","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2'))$$,
  'P0001', 'already_member',
  'an account linked to a person in the group, with no membership row, cannot claim another person');

-- 55
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000006","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'pat_direct'))$$,
  'P0001', 'not_claimable', 'a targeted link in a direct ledger cannot be claimed');

-- 56
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'vik'))$$,
  'P0001', 'not_claimable', 'someone the link creator blocked cannot claim');

-- 57
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'vik'))$$,
  'P0001', 'not_claimable', 'someone who blocked the link creator cannot claim');

RESET ROLE;

-- 58
SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
     AND user_id IN ('a5900000-0000-4000-8000-000000000005',
                     'a5900000-0000-4000-8000-000000000006',
                     'a5900000-0000-4000-8000-00000000000e',
                     'a5900000-0000-4000-8000-000000000009',
                     'a5900000-0000-4000-8000-00000000000a',
                     'a5900000-0000-4000-8000-00000000000b')),
  0,
  'refused claims added no membership'
);

-- 59
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE id IN ('c5900000-0000-4000-8000-000000000001',
                'c5900000-0000-4000-8000-000000000007')
     AND user_id IS NULL),
  2,
  'refused claims linked nobody'
);

-- 60
SELECT is(
  (SELECT row(status, uses_count)::text FROM public.group_invitations
   WHERE token = (SELECT token FROM s9_tok WHERE name = 'dev2')),
  '(pending,0)',
  'refused claims did not use the link'
);

-- ---------------------------------------------------------------------------
-- G. C claims Dev
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000005","role":"authenticated"}', true);

-- 61
SELECT is(
  public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2')),
  jsonb_build_object('status', 'claimed', 'group_id', 'b5900000-0000-4000-8000-000000000001'),
  'the claim succeeds and returns the group'
);

RESET ROLE;

-- 62. The claim took a transaction advisory lock keyed on (group, account);
-- it is held until the transaction ends.
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.locktype = 'advisory'
      AND l.pid = pg_backend_pid()
      AND l.granted
      AND ((l.classid::bigint << 32) | l.objid::bigint)
          = hashtextextended('b5900000-0000-4000-8000-000000000001' || ':'
                             || 'a5900000-0000-4000-8000-000000000005', 0)
  ),
  'the claim holds the (group, account) advisory lock'
);

SET LOCAL ROLE authenticated;

-- 63. The same account then claims a second person in the same group.
SELECT is(
  public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'vik')),
  jsonb_build_object('status', 'already_member', 'group_id', 'b5900000-0000-4000-8000-000000000001'),
  'a second claim by the same account in the same group is refused (already_member)'
);

RESET ROLE;

-- 64
SELECT ok(
  EXISTS (SELECT 1 FROM public.participants
          WHERE id = 'c5900000-0000-4000-8000-000000000007' AND user_id IS NULL)
  AND (SELECT row(status, uses_count)::text FROM public.group_invitations
       WHERE token = (SELECT token FROM s9_tok WHERE name = 'vik')) = '(pending,0)',
  'the refused second claim left that person and that link untouched'
);

SET LOCAL ROLE authenticated;

-- 65
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000006","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2'))$$,
  'P0001', 'used', 'a second claim of the same link is refused');

-- 66
SELECT is(
  (SELECT count(*)::int FROM public.get_invite_claim_preview((SELECT token FROM s9_tok WHERE name = 'dev2'))),
  0, 'no claim preview for a claimed link');

-- 67
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000005","role":"authenticated"}', true);
SELECT is(
  public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'dev2'))->>'status',
  'already_member',
  'the claimant opening the link again gets already_member'
);

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- 68
SELECT is(
  (SELECT count(*)::int FROM public.participants WHERE id = 'c5900000-0000-4000-8000-000000000001'),
  0, 'the claimed name row is gone (no duplicate left)');

-- 69
SELECT is(
  (SELECT (SELECT count(*) FROM public.transaction_splits WHERE participant_id = 'c5900000-0000-4000-8000-000000000001')
        + (SELECT count(*) FROM public.transaction_payers WHERE participant_id = 'c5900000-0000-4000-8000-000000000001')
        + (SELECT count(*) FROM public.transactions WHERE paid_by_participant_id = 'c5900000-0000-4000-8000-000000000001')
        + (SELECT count(*) FROM public.settlements
           WHERE from_participant_id = 'c5900000-0000-4000-8000-000000000001'
              OR to_participant_id = 'c5900000-0000-4000-8000-000000000001'))::int,
  0,
  'no split, payer or settlement still points at the claimed name row'
);

-- 70
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
     AND user_id = 'a5900000-0000-4000-8000-000000000005'
     AND type = 'member'),
  1, 'the claimant has exactly one person row in the group');

-- 71
SELECT is(
  (SELECT row(role, status)::text FROM public.group_members
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
     AND user_id = 'a5900000-0000-4000-8000-000000000005'),
  '(member,active)', 'the claimant is an active member');

-- 72
SELECT ok(
  EXISTS (
    SELECT 1 FROM public.group_invitations gi
    JOIN public.participants p ON p.id = gi.target_participant_id
    WHERE gi.token = (SELECT token FROM s9_tok WHERE name = 'dev2')
      AND gi.status = 'accepted'
      AND gi.uses_count = 1
      AND gi.accepted_by = 'a5900000-0000-4000-8000-000000000005'
      AND gi.accepted_at IS NOT NULL
      AND p.user_id = 'a5900000-0000-4000-8000-000000000005'
  ),
  'the link is marked used by the claimant and now points at their row'
);

-- 73
SELECT ok(
  EXISTS (SELECT 1 FROM public.participants
          WHERE id = 'c5900000-0000-4000-8000-000000000007' AND user_id IS NULL),
  'other people in the group are untouched'
);

-- ---------------------------------------------------------------------------
-- H. E (with an unlinked email invite row) claims Kiran
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000c","role":"authenticated"}', true);

-- 74
SELECT is(
  public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'kiran'))->>'status',
  'claimed',
  'a claimant with an email invite row in the group can claim a name'
);

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- 75
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE id IN ('c5900000-0000-4000-8000-000000000002', 'c5900000-0000-4000-8000-000000000003')),
  0, 'both the name row and the email invite row are folded into the account');

-- 76
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
     AND user_id = 'a5900000-0000-4000-8000-00000000000c'),
  1, 'the claimant has exactly one person row');

-- 77
SELECT is(
  (SELECT ts.amount::numeric FROM public.transaction_splits ts
   JOIN public.participants p ON p.id = ts.participant_id
   WHERE ts.transaction_id = (SELECT id FROM s9_t5)
     AND p.user_id = 'a5900000-0000-4000-8000-00000000000c'),
  50::numeric,
  'a bill both rows were on now has one split with the summed amount'
);

-- ---------------------------------------------------------------------------
-- H2. Q claims Quinn (an `invited` email row); R claims Rhea (R's own email
--     invite row)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000010","role":"authenticated"}', true);

-- 78
SELECT is(
  public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'quinn')),
  jsonb_build_object('status', 'claimed', 'group_id', 'b5900000-0000-4000-8000-000000000001'),
  'an invited email row can be claimed by another account'
);

-- 79. R's own email invite row: sync_participant_state folds that row into
-- R's new account row first, and the link row is deleted with it (ON DELETE
-- CASCADE). The call still returns claimed.
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000011","role":"authenticated"}', true);
SELECT is(
  public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'rhea')),
  jsonb_build_object('status', 'claimed', 'group_id', 'b5900000-0000-4000-8000-000000000001'),
  'claiming one''s own email invite row returns claimed'
);

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- 80
SELECT ok(
  NOT EXISTS (SELECT 1 FROM public.participants WHERE id = 'c5900000-0000-4000-8000-00000000000c')
  AND (SELECT count(*) FROM public.participants
       WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
         AND user_id = 'a5900000-0000-4000-8000-000000000010'
         AND type = 'member') = 1,
  'the Quinn row is folded into Q''s single account row'
);

-- 81
SELECT ok(
  NOT EXISTS (SELECT 1 FROM public.participants WHERE id = 'c5900000-0000-4000-8000-00000000000d')
  AND (SELECT count(*) FROM public.participants
       WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
         AND user_id = 'a5900000-0000-4000-8000-000000000011'
         AND type = 'member') = 1,
  'the Rhea row is folded into R''s single account row'
);

-- 82
SELECT is(
  (SELECT count(*)::int FROM public.group_invitations
   WHERE token = (SELECT token FROM s9_tok WHERE name = 'rhea')),
  0,
  'the link for one''s own email invite row is deleted with that row'
);

-- ---------------------------------------------------------------------------
-- I. "Not me": redeem on a targeted link
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-00000000000d","role":"authenticated"}', true);

-- 83
SELECT is(
  public.redeem_group_invite_link((SELECT token FROM s9_tok WHERE name = 'wes'))->>'status',
  'joined',
  '"Not me" redeems the targeted link and joins as today'
);

-- 84
SELECT set_config('request.jwt.claims',
  '{"sub":"a5900000-0000-4000-8000-000000000006","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.claim_invite_participant((SELECT token FROM s9_tok WHERE name = 'wes'))$$,
  'P0001', 'used', 'a link used by "Not me" cannot be claimed afterwards');

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

-- 85
SELECT ok(
  EXISTS (SELECT 1 FROM public.participants
          WHERE id = 'c5900000-0000-4000-8000-000000000008'
            AND user_id IS NULL AND type = 'member' AND full_name = 'Wes'),
  'after "Not me" the named person is still a name with no account'
);

-- 86
SELECT ok(
  EXISTS (SELECT 1 FROM public.participants
          WHERE group_id = 'b5900000-0000-4000-8000-000000000001'
            AND user_id = 'a5900000-0000-4000-8000-00000000000d'
            AND id <> 'c5900000-0000-4000-8000-000000000008'),
  'after "Not me" the redeemer is a new, separate person'
);

-- ---------------------------------------------------------------------------
-- J. Totals and nets
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE s9_post_balances AS
SELECT
  p.id AS participant_id,
  p.user_id,
  (COALESCE((SELECT SUM(amount) FROM public.transaction_payers WHERE participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.transaction_splits WHERE participant_id = p.id), 0)
   + COALESCE((SELECT SUM(amount) FROM public.settlements WHERE from_participant_id = p.id), 0)
   - COALESCE((SELECT SUM(amount) FROM public.settlements WHERE to_participant_id = p.id), 0))::NUMERIC AS net
FROM public.participants p
WHERE p.group_id = 'b5900000-0000-4000-8000-000000000001';

-- 87
SELECT is(
  (SELECT net FROM s9_post_balances WHERE user_id = 'a5900000-0000-4000-8000-000000000005'),
  (SELECT net FROM s9_pre_balances WHERE participant_id = 'c5900000-0000-4000-8000-000000000001'),
  'the claimant''s net is exactly Dev''s net before the claim'
);

-- 88
SELECT is(
  (SELECT net FROM s9_post_balances WHERE user_id = 'a5900000-0000-4000-8000-00000000000c'),
  (SELECT sum(net) FROM s9_pre_balances
   WHERE participant_id IN ('c5900000-0000-4000-8000-000000000002',
                            'c5900000-0000-4000-8000-000000000003')),
  'the email-row claimant''s net is Kiran''s net plus their email row''s net'
);

-- 89
SELECT is(
  (SELECT net FROM s9_post_balances WHERE user_id = 'a5900000-0000-4000-8000-000000000010'),
  (SELECT net FROM s9_pre_balances WHERE participant_id = 'c5900000-0000-4000-8000-00000000000c'),
  'Q''s net is exactly Quinn''s net before the claim'
);

-- 90
SELECT is(
  (SELECT net FROM s9_post_balances WHERE user_id = 'a5900000-0000-4000-8000-000000000011'),
  (SELECT net FROM s9_pre_balances WHERE participant_id = 'c5900000-0000-4000-8000-00000000000d'),
  'R''s net is exactly the Rhea row''s net before the claim'
);

-- 91
SELECT is(
  (SELECT net FROM s9_post_balances, s9_pids WHERE participant_id = o_pid),
  (SELECT net FROM s9_pre_balances, s9_pids WHERE participant_id = o_pid),
  'the owner''s net is unchanged'
);

-- 92
SELECT is(
  (SELECT net FROM s9_post_balances, s9_pids WHERE participant_id = m_pid),
  (SELECT net FROM s9_pre_balances, s9_pids WHERE participant_id = m_pid),
  'the member''s net is unchanged'
);

-- 93
SELECT is(
  (SELECT net FROM s9_post_balances WHERE participant_id = 'c5900000-0000-4000-8000-000000000008'),
  (SELECT net FROM s9_pre_balances WHERE participant_id = 'c5900000-0000-4000-8000-000000000008'),
  'the "Not me" person''s net is unchanged'
);

-- 94
SELECT is(
  (SELECT COALESCE(SUM(net), 0)::NUMERIC FROM s9_post_balances),
  0::NUMERIC,
  'nets still sum to zero'
);

-- 95
SELECT is(
  (SELECT row(
     (SELECT COALESCE(SUM(amount), 0) FROM public.transactions
      WHERE group_id = 'b5900000-0000-4000-8000-000000000001')::NUMERIC,
     (SELECT COALESCE(SUM(amount), 0) FROM public.settlements
      WHERE group_id = 'b5900000-0000-4000-8000-000000000001')::NUMERIC)::text),
  (SELECT row(tx_total, settle_total)::text FROM s9_pre_totals),
  'transaction and settlement totals are unchanged'
);

-- 96
SELECT is(
  (SELECT COALESCE(SUM(ts.amount), 0)::NUMERIC FROM public.transaction_splits ts
   JOIN public.transactions t ON t.id = ts.transaction_id
   WHERE t.group_id = 'b5900000-0000-4000-8000-000000000001'),
  (SELECT split_total FROM s9_pre_totals),
  'split total is unchanged'
);

-- 97
SELECT is(
  (SELECT COALESCE(SUM(tp.amount), 0)::NUMERIC FROM public.transaction_payers tp
   JOIN public.transactions t ON t.id = tp.transaction_id
   WHERE t.group_id = 'b5900000-0000-4000-8000-000000000001'),
  (SELECT payer_total FROM s9_pre_totals),
  'payer total is unchanged'
);

SELECT * FROM finish();
ROLLBACK;
