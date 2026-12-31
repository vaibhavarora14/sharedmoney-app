-- groups.people_count (#827): the stored count equals the group's non-former
-- participants after every roster path, and clients cannot write it.
--
-- pg_temp.counted(group, n) is true when the stored count is n and the roster
-- agrees, so each step checks both.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(59);

CREATE FUNCTION pg_temp.counted(p_group uuid, p_expected integer) RETURNS boolean
LANGUAGE sql AS $$
  SELECT g.people_count = p_expected
     AND p_expected = (SELECT count(*) FROM public.participants p
                       WHERE p.group_id = g.id AND p.type <> 'former')
  FROM public.groups g WHERE g.id = p_group;
$$;

CREATE FUNCTION pg_temp.act_as(p_user uuid) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
         set_config('request.jwt.claim.role',
                    CASE WHEN p_user IS NULL THEN '' ELSE 'authenticated' END, true);
$$;

-- 01 owner, 02 member, 03 email invitee, 04 joins later, 05 claims a seat,
-- 06 connected account, 07 removed at the auth level, 08 permanent account,
-- 09 and 0a guests.
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT ('82700000-0000-4000-8000-0000000000' || n)::uuid, 'pc-' || n || '@example.com', now()
FROM unnest(ARRAY['01','02','03','04','05','06','07','08']) n;
INSERT INTO auth.users (id, email) VALUES
  ('82700000-0000-4000-8000-000000000009', NULL),
  ('82700000-0000-4000-8000-00000000000a', NULL);
UPDATE auth.users SET is_anonymous = true
WHERE id IN ('82700000-0000-4000-8000-000000000009', '82700000-0000-4000-8000-00000000000a');

UPDATE public.app_feature_flags SET enabled = true WHERE key IN ('oneoff_groups', 'invite_claim');

SELECT is_empty('SELECT * FROM public.group_people_count_drift()',
  'every existing group matches its roster after the migrations');

-- ---------------------------------------------------------------------------
-- Adding, inviting, accepting, leaving, re-joining
-- ---------------------------------------------------------------------------

INSERT INTO public.groups (id, name, created_by) VALUES
  ('82710000-0000-4000-8000-000000000001', 'Goa', '82700000-0000-4000-8000-000000000001');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 1), 'a new group counts its creator');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('82710000-0000-4000-8000-000000000001', '82700000-0000-4000-8000-000000000002', 'member', 'active');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 2), 'an account is counted once across both tables');

SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('82720000-0000-4000-8000-000000000001', '82710000-0000-4000-8000-000000000001', 'member', 'member', 'Tara');
RESET ROLE;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 3), 'a client adds a name-only person');

INSERT INTO public.group_invitations (id, group_id, email, invited_by, token) VALUES
  ('82730000-0000-4000-8000-000000000001', '82710000-0000-4000-8000-000000000001',
   'pc-03@example.com', '82700000-0000-4000-8000-000000000001', repeat('a1', 32));
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 4), 'an email invite counts');

INSERT INTO public.participants (id, group_id, type, role, full_name, phone) VALUES
  ('82720000-0000-4000-8000-000000000002', '82710000-0000-4000-8000-000000000001', 'invited', 'member', 'Vik', '+919800000001');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'a phone invite counts');

SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT ok(public.accept_group_invitation('82730000-0000-4000-8000-000000000001', '82700000-0000-4000-8000-000000000003'),
  'the invite is accepted');
RESET ROLE;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'accepting an invite does not change the count');

UPDATE public.group_members SET status = 'left', left_at = now()
WHERE group_id = '82710000-0000-4000-8000-000000000001' AND user_id = '82700000-0000-4000-8000-000000000002';
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 4), 'a person who leaves is not counted');
UPDATE public.group_members SET status = 'active', left_at = NULL
WHERE group_id = '82710000-0000-4000-8000-000000000001' AND user_id = '82700000-0000-4000-8000-000000000002';
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'a person who re-joins is counted again');

SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
DELETE FROM public.participants WHERE id = '82720000-0000-4000-8000-000000000002';
RESET ROLE;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 4), 'a removed invite is not counted');

UPDATE public.participants SET full_name = 'Tara K', updated_at = now()
WHERE id = '82720000-0000-4000-8000-000000000001';
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 4), 'a rename does not change the count');

-- ---------------------------------------------------------------------------
-- Claiming and connecting seats
-- ---------------------------------------------------------------------------

SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT set_config('test.claim', public.create_participant_invite_link('82720000-0000-4000-8000-000000000001'), true);
SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000005');
SELECT lives_ok($$SELECT public.claim_invite_participant(current_setting('test.claim'))$$, 'a person claims their seat');
RESET ROLE;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 4), 'claiming a seat does not change the count');

INSERT INTO public.participants (id, group_id, email, type, role, full_name) VALUES
  ('82720000-0000-4000-8000-000000000003', '82710000-0000-4000-8000-000000000001', 'pc-06@example.com', 'invited', 'member', 'Isha');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'another invited person is added');
SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000001');
SELECT lives_ok(
  $$SELECT public.connect_group_participant('82720000-0000-4000-8000-000000000003', '82700000-0000-4000-8000-000000000006')$$,
  'an invited person is connected to an account');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'connecting the same row does not change the count');

INSERT INTO public.participants (id, group_id, email, type, role, full_name) VALUES
  ('82720000-0000-4000-8000-000000000004', '82710000-0000-4000-8000-000000000001', 'pc-06@example.com', 'invited', 'member', 'Isha dup');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 6), 'a duplicate row counts while it exists');
SELECT lives_ok(
  $$SELECT public.connect_group_participant('82720000-0000-4000-8000-000000000004', '82700000-0000-4000-8000-000000000006')$$,
  'the duplicate is merged into the account');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'merging a duplicate removes its seat');

INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('82720000-0000-4000-8000-000000000005', '82710000-0000-4000-8000-000000000001', 'member', 'member', 'Copy');
SELECT public.merge_participant_into_canonical(
  (SELECT id FROM public.participants WHERE group_id = '82710000-0000-4000-8000-000000000001'
     AND user_id = '82700000-0000-4000-8000-000000000006'),
  '82720000-0000-4000-8000-000000000005');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'a direct merge adds and removes one seat');

-- ---------------------------------------------------------------------------
-- Upserts and multi-row, multi-group statements
-- ---------------------------------------------------------------------------

INSERT INTO public.groups (id, name, created_by) VALUES
  ('82710000-0000-4000-8000-000000000002', 'Flat', '82700000-0000-4000-8000-000000000002'),
  ('82710000-0000-4000-8000-000000000003', 'Office', '82700000-0000-4000-8000-000000000002');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 1)
      AND pg_temp.counted('82710000-0000-4000-8000-000000000003', 1), 'two groups made in one statement');

INSERT INTO public.participants (group_id, user_id, type, role) VALUES
  ('82710000-0000-4000-8000-000000000002', '82700000-0000-4000-8000-000000000002', 'former', 'member'),
  ('82710000-0000-4000-8000-000000000002', '82700000-0000-4000-8000-000000000004', 'member', 'member')
ON CONFLICT (group_id, user_id) DO UPDATE SET type = EXCLUDED.type;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 1), 'an upsert that updates one row and inserts another');
INSERT INTO public.participants (group_id, user_id, type, role) VALUES
  ('82710000-0000-4000-8000-000000000002', '82700000-0000-4000-8000-000000000002', 'member', 'member')
ON CONFLICT (group_id, user_id) DO UPDATE SET type = EXCLUDED.type;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 2), 'an upsert that turns a former row back');
INSERT INTO public.participants (group_id, user_id, type, role) VALUES
  ('82710000-0000-4000-8000-000000000002', '82700000-0000-4000-8000-000000000002', 'former', 'member')
ON CONFLICT (group_id, user_id) DO NOTHING;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 2), 'an upsert that does nothing');

INSERT INTO public.participants (group_id, type, role, full_name)
SELECT g, t, 'member', 'P' || n
FROM unnest(ARRAY['82710000-0000-4000-8000-000000000002', '82710000-0000-4000-8000-000000000003']::uuid[]) g,
     (VALUES (1, 'member'), (2, 'member'), (3, 'former')) v(n, t);
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 4)
      AND pg_temp.counted('82710000-0000-4000-8000-000000000003', 3), 'one insert across two groups skips former rows');

UPDATE public.participants SET group_id = '82710000-0000-4000-8000-000000000003', full_name = 'Moved'
WHERE group_id = '82710000-0000-4000-8000-000000000002' AND full_name = 'P1';
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 3)
      AND pg_temp.counted('82710000-0000-4000-8000-000000000003', 4), 'a row moved to another group');

UPDATE public.participants SET type = CASE full_name WHEN 'P1' THEN 'former' ELSE 'member' END
WHERE group_id = '82710000-0000-4000-8000-000000000003' AND full_name IN ('P1', 'P3');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000003', 4), 'one update that removes one person and adds another');

DELETE FROM public.participants
WHERE full_name IN ('P2', 'P3') AND user_id IS NULL
  AND group_id IN ('82710000-0000-4000-8000-000000000002', '82710000-0000-4000-8000-000000000003');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 2)
      AND pg_temp.counted('82710000-0000-4000-8000-000000000003', 2), 'one delete across two groups');

UPDATE public.participants SET type = 'member' WHERE false;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000003', 2), 'a statement that touches no rows');

-- ---------------------------------------------------------------------------
-- Account deletion
-- ---------------------------------------------------------------------------

INSERT INTO public.group_members (group_id, user_id, role, status)
SELECT g, '82700000-0000-4000-8000-000000000007', 'member', 'active'
FROM unnest(ARRAY['82710000-0000-4000-8000-000000000001', '82710000-0000-4000-8000-000000000003']::uuid[]) g;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 6)
      AND pg_temp.counted('82710000-0000-4000-8000-000000000003', 3), 'an account joins two groups');

-- The same update delete-account runs across all of the account's groups.
UPDATE public.participants
SET type = 'former', user_id = NULL, email = NULL, full_name = 'Deleted account', left_at = now()
WHERE user_id = '82700000-0000-4000-8000-000000000004';
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 1), 'account deletion in the app stops counting the person');
UPDATE public.participants
SET type = 'former', user_id = NULL, email = NULL, full_name = 'Deleted account', left_at = now()
WHERE user_id = '82700000-0000-4000-8000-000000000006';
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'account deletion in a larger group');

UPDATE public.participants SET full_name = 'Neel' WHERE user_id = '82700000-0000-4000-8000-000000000007';
DELETE FROM auth.users WHERE id = '82700000-0000-4000-8000-000000000007';
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5)
      AND pg_temp.counted('82710000-0000-4000-8000-000000000003', 3),
  'an auth-level removal leaves a name-only seat that still counts');

-- ---------------------------------------------------------------------------
-- Guest merge
-- ---------------------------------------------------------------------------

INSERT INTO public.groups (id, name, created_by) VALUES
  ('82710000-0000-4000-8000-000000000004', 'Guest trip', '82700000-0000-4000-8000-000000000009'),
  ('82710000-0000-4000-8000-000000000005', 'Shared trip', '82700000-0000-4000-8000-00000000000a');
INSERT INTO public.participants (group_id, type, role, full_name) VALUES
  ('82710000-0000-4000-8000-000000000004', 'member', 'member', 'A'),
  ('82710000-0000-4000-8000-000000000004', 'member', 'member', 'B'),
  ('82710000-0000-4000-8000-000000000005', 'member', 'member', 'A');
INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('82710000-0000-4000-8000-000000000005', '82700000-0000-4000-8000-000000000008', 'member', 'active');
UPDATE public.participants SET full_name = 'Guest' WHERE user_id = '82700000-0000-4000-8000-00000000000a';
INSERT INTO public.guest_merge_tokens (token_hash, guest_user_id, expires_at) VALUES
  (public.guest_token_hash('pc-merge-one'), '82700000-0000-4000-8000-000000000009', now() + interval '1 hour'),
  (public.guest_token_hash('pc-merge-two'), '82700000-0000-4000-8000-00000000000a', now() + interval '1 hour');

SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000008');
SELECT lives_ok($$SELECT public.merge_guest_into_user('82700000-0000-4000-8000-000000000009', 'pc-merge-one')$$,
  'a guest merges into an account outside the group');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000004', 3), 'the guest seat becomes the account seat');
SELECT lives_ok($$SELECT public.merge_guest_into_user('82700000-0000-4000-8000-00000000000a', 'pc-merge-two')$$,
  'a guest merges into an account already in the group');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000005', 3), 'the guest seat stays as a name-only seat');

-- ---------------------------------------------------------------------------
-- Direct and one-off ledgers
-- ---------------------------------------------------------------------------

SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SELECT set_config('test.direct', public.create_or_get_direct_group(NULL, 'Kabir', NULL, NULL) ->> 'group_id', true);
RESET ROLE;
SELECT ok(pg_temp.counted(current_setting('test.direct')::uuid, 2), 'a direct ledger counts both people');
SELECT pg_temp.act_as(NULL);
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      (SELECT id FROM public.participants WHERE group_id = current_setting('test.direct')::uuid AND user_id IS NULL),
      '82700000-0000-4000-8000-000000000008')$$,
  'the name-only person in a direct ledger is linked to an account');
SELECT ok(pg_temp.counted(current_setting('test.direct')::uuid, 2), 'relinking a direct ledger does not change the count');
SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000001');

SET LOCAL ROLE authenticated;
SELECT set_config('test.oneoff', public.create_oneoff_group(
  '[{"user_id": "82700000-0000-4000-8000-000000000002", "email": "pc-02@example.com"},
    {"user_id": "82700000-0000-4000-8000-000000000008", "email": "pc-08@example.com"}]'::jsonb) ->> 'group_id', true);
RESET ROLE;
SELECT ok(pg_temp.counted(current_setting('test.oneoff')::uuid, 3), 'a one-off ledger counts its roster');
SET LOCAL ROLE authenticated;
SELECT is(public.create_oneoff_group(
  '[{"user_id": "82700000-0000-4000-8000-000000000008"}, {"user_id": "82700000-0000-4000-8000-000000000002"}]'::jsonb) ->> 'group_id',
  current_setting('test.oneoff'), 'the one-off ledger is reused');
RESET ROLE;
SELECT ok(pg_temp.counted(current_setting('test.oneoff')::uuid, 3), 'reuse does not change the count');
SET LOCAL ROLE authenticated;
SELECT lives_ok($$SELECT public.promote_oneoff_group(current_setting('test.oneoff')::uuid, 'Dinner club')$$,
  'the one-off ledger becomes a group');
RESET ROLE;
SELECT ok(pg_temp.counted(current_setting('test.oneoff')::uuid, 3), 'promotion does not change the count');

-- ---------------------------------------------------------------------------
-- Clients cannot write the count
-- ---------------------------------------------------------------------------

SELECT pg_temp.act_as('82700000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
UPDATE public.groups SET people_count = 99, name = 'Goa 2027' WHERE id = '82710000-0000-4000-8000-000000000001';
INSERT INTO public.groups (id, name, created_by, people_count) VALUES
  ('82710000-0000-4000-8000-000000000006', 'Padded', '82700000-0000-4000-8000-000000000001', 50);
RESET ROLE;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'a client update of people_count is ignored');
SELECT is((SELECT name FROM public.groups WHERE id = '82710000-0000-4000-8000-000000000001')::text, 'Goa 2027',
  'the rest of that update is saved');
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000006', 1), 'a client insert of people_count is ignored');
SELECT is(
  (SELECT array_agg(p.proname::text ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('guard_group_people_count', 'apply_group_people_count', 'reset_group_people_count',
                       'group_people_count_drift', 'recount_group_people')
     AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
     AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')),
  ARRAY['apply_group_people_count', 'group_people_count_drift', 'guard_group_people_count',
        'recount_group_people', 'reset_group_people_count'],
  'clients cannot run any of the new functions');
SELECT ok(has_function_privilege('service_role', 'public.group_people_count_drift()', 'EXECUTE')
      AND has_function_privilege('service_role', 'public.recount_group_people(uuid[])', 'EXECUTE'),
  'the service role can check and repair');

-- ---------------------------------------------------------------------------
-- Drift check, repair, truncate
-- ---------------------------------------------------------------------------

SELECT is_empty('SELECT * FROM public.group_people_count_drift()', 'no drift after every roster path');

UPDATE public.groups SET people_count = 42 WHERE id = '82710000-0000-4000-8000-000000000001';
UPDATE public.groups SET people_count = -1 WHERE id = '82710000-0000-4000-8000-000000000002';
SELECT results_eq(
  'SELECT * FROM public.group_people_count_drift() ORDER BY group_id',
  $$VALUES ('82710000-0000-4000-8000-000000000001'::uuid, 42, 5),
           ('82710000-0000-4000-8000-000000000002'::uuid, -1, 1)$$,
  'the drift check reports stored and actual counts');

SET LOCAL ROLE service_role;
SELECT public.recount_group_people(ARRAY['82710000-0000-4000-8000-000000000001']::uuid[]);
RESET ROLE;
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000001', 5), 'repair fixes the named group');
SELECT results_eq('SELECT group_id FROM public.group_people_count_drift()',
  $$VALUES ('82710000-0000-4000-8000-000000000002'::uuid)$$, 'repair leaves other groups alone');

UPDATE public.participants SET type = 'former', full_name = 'Gone'
WHERE group_id = '82710000-0000-4000-8000-000000000002';
SELECT public.recount_group_people(ARRAY['82710000-0000-4000-8000-000000000002']::uuid[]);
SELECT ok(pg_temp.counted('82710000-0000-4000-8000-000000000002', 0), 'repair sets a group with only former people to 0');
SELECT is_empty('SELECT * FROM public.group_people_count_drift()', 'no drift after repair');

SET LOCAL client_min_messages = warning;
TRUNCATE public.participants CASCADE;
SELECT is((SELECT count(*) FROM public.groups WHERE people_count <> 0), 0::bigint, 'truncating the roster resets every count');
SELECT is_empty('SELECT * FROM public.group_people_count_drift()', 'no drift after truncate');

SELECT * FROM finish();
ROLLBACK;
