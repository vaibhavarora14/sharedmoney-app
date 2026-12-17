-- Phone numbers match an account only through its confirmed sign-in number.
--
-- An account's confirmed sign-in number is auth.users.phone with
-- phone_confirmed_at set (WhatsApp sign-in creates accounts this way). A
-- number saved only on the profile (profiles.phone) is not used to find or
-- link an account.
--
-- Paths covered (each with a confirmed number that still matches, numbers
-- that are not confirmed for the account, and the email path unchanged):
--   1. accept_phone_invite_for_existing_user
--   2. add_group_member
--   3. connect_group_participant (typed and saved phone)
--   4. create_or_get_direct_group
--   5. get_user_id_by_confirmed_phone (lookup used by the edge functions)
--
-- Accounts (all synthetic):
--   O  owner/caller                     e5..01
--   A  profile +919822000001, no sign-in number              e5..02
--   B  profile +919822000002, signed in with +919822000099   e5..03
--   U  profile and sign-in number +919822000003, not confirmed e5..04
--   C1 confirmed 919822000011 (path 1)  e5..11
--   D1 confirmed +919822000012, no profile phone (path 1)    e5..12
--   C2 confirmed 919822000021 (path 2)  e5..21
--   E2 email account (path 2)           e5..22
--   C3 confirmed 919822000031 (path 3, typed)                e5..31
--   D3 confirmed 919822000032, no profile phone (path 3, saved) e5..32
--   E3 email account (path 3)           e5..33
--   C4 confirmed 919822000041 (path 4)  e5..41
--   E4 email account (path 4)           e5..42
-- The sign-in number is stored both without and with a leading '+', as the
-- auth service may store either.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(51);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('e5000000-0000-4000-8000-000000000001', 'pm-owner@example.com', false),
  ('e5000000-0000-4000-8000-000000000002', 'pm-a@example.com', false),
  ('e5000000-0000-4000-8000-000000000003', 'pm-b@example.com', false),
  ('e5000000-0000-4000-8000-000000000004', 'pm-u@example.com', false),
  ('e5000000-0000-4000-8000-000000000011', 'pm-c1@example.com', false),
  ('e5000000-0000-4000-8000-000000000012', 'pm-d1@example.com', false),
  ('e5000000-0000-4000-8000-000000000021', 'pm-c2@example.com', false),
  ('e5000000-0000-4000-8000-000000000022', 'pm-e2@example.com', false),
  ('e5000000-0000-4000-8000-000000000031', 'pm-c3@example.com', false),
  ('e5000000-0000-4000-8000-000000000032', 'pm-d3@example.com', false),
  ('e5000000-0000-4000-8000-000000000033', 'pm-e3@example.com', false),
  ('e5000000-0000-4000-8000-000000000041', 'pm-c4@example.com', false),
  ('e5000000-0000-4000-8000-000000000042', 'pm-e4@example.com', false);

-- Sign-in numbers.
UPDATE auth.users u
SET phone = v.phone, phone_confirmed_at = v.confirmed_at
FROM (VALUES
  ('e5000000-0000-4000-8000-000000000003'::uuid, '919822000099', now()),
  ('e5000000-0000-4000-8000-000000000004'::uuid, '919822000003', NULL::timestamptz),
  ('e5000000-0000-4000-8000-000000000011'::uuid, '919822000011', now()),
  ('e5000000-0000-4000-8000-000000000012'::uuid, '+919822000012', now()),
  ('e5000000-0000-4000-8000-000000000021'::uuid, '919822000021', now()),
  ('e5000000-0000-4000-8000-000000000031'::uuid, '919822000031', now()),
  ('e5000000-0000-4000-8000-000000000032'::uuid, '919822000032', now()),
  ('e5000000-0000-4000-8000-000000000041'::uuid, '919822000041', now())
) AS v(id, phone, confirmed_at)
WHERE u.id = v.id;

-- Profile phones (E.164, as the profile function saves them).
INSERT INTO public.profiles (id, phone) VALUES
  ('e5000000-0000-4000-8000-000000000002', '+919822000001'),
  ('e5000000-0000-4000-8000-000000000003', '+919822000002'),
  ('e5000000-0000-4000-8000-000000000004', '+919822000003'),
  ('e5000000-0000-4000-8000-000000000011', '+919822000011'),
  ('e5000000-0000-4000-8000-000000000021', '+919822000021'),
  ('e5000000-0000-4000-8000-000000000031', '+919822000031'),
  ('e5000000-0000-4000-8000-000000000041', '+919822000041')
ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone;

-- Groups created by O (the creator trigger adds O's owner row).
INSERT INTO public.groups (id, name, created_by) VALUES
  ('f5000000-0000-4000-8000-000000000001', 'Phone match invites', 'e5000000-0000-4000-8000-000000000001'),
  ('f5000000-0000-4000-8000-000000000002', 'Phone match add', 'e5000000-0000-4000-8000-000000000001'),
  ('f5000000-0000-4000-8000-000000000003', 'Phone match connect', 'e5000000-0000-4000-8000-000000000001');

-- Pending phone invitations in group 1 (the insert trigger adds placeholders).
INSERT INTO public.group_invitations (id, group_id, phone, invited_by, status, token) VALUES
  ('c5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001', '+919822000001', 'e5000000-0000-4000-8000-000000000001', 'pending', 'pm-tok-1'),
  ('c5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', '+919822000002', 'e5000000-0000-4000-8000-000000000001', 'pending', 'pm-tok-2'),
  ('c5000000-0000-4000-8000-000000000003', 'f5000000-0000-4000-8000-000000000001', '+919822000003', 'e5000000-0000-4000-8000-000000000001', 'pending', 'pm-tok-3'),
  ('c5000000-0000-4000-8000-000000000011', 'f5000000-0000-4000-8000-000000000001', '+919822000011', 'e5000000-0000-4000-8000-000000000001', 'pending', 'pm-tok-11'),
  ('c5000000-0000-4000-8000-000000000012', 'f5000000-0000-4000-8000-000000000001', '+919822000012', 'e5000000-0000-4000-8000-000000000001', 'pending', 'pm-tok-12');

-- People in group 3 for the connect path.
INSERT INTO public.participants (id, group_id, type, role, full_name, phone) VALUES
  ('d5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000003', 'member', 'member', 'Typed A', NULL),
  ('d5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000003', 'member', 'member', 'Saved A', '+919822000001'),
  ('d5000000-0000-4000-8000-000000000003', 'f5000000-0000-4000-8000-000000000003', 'member', 'member', 'Typed B', NULL),
  ('d5000000-0000-4000-8000-000000000004', 'f5000000-0000-4000-8000-000000000003', 'member', 'member', 'Saved U', '+919822000003'),
  ('d5000000-0000-4000-8000-000000000031', 'f5000000-0000-4000-8000-000000000003', 'member', 'member', 'Typed C3', NULL),
  ('d5000000-0000-4000-8000-000000000032', 'f5000000-0000-4000-8000-000000000003', 'member', 'member', 'Saved D3', '+919822000032'),
  ('d5000000-0000-4000-8000-000000000033', 'f5000000-0000-4000-8000-000000000003', 'member', 'member', 'Typed E3', NULL);

-- Fingerprint of every row a refused call could touch.
CREATE FUNCTION pg_temp.state() RETURNS TEXT LANGUAGE sql AS $$
  SELECT md5(
    COALESCE((SELECT string_agg(gi::text, '|' ORDER BY gi.id) FROM public.group_invitations gi
              WHERE gi.group_id::text LIKE 'f5000000-%'), '')
    || '#' ||
    COALESCE((SELECT string_agg(p::text, '|' ORDER BY p.id) FROM public.participants p
              WHERE p.group_id::text LIKE 'f5000000-%'), '')
    || '#' ||
    COALESCE((SELECT string_agg(gm::text, '|' ORDER BY gm.id) FROM public.group_members gm
              WHERE gm.group_id::text LIKE 'f5000000-%'), '')
    || '#' ||
    COALESCE((SELECT count(*)::text FROM public.groups g
              WHERE g.created_by = 'e5000000-0000-4000-8000-000000000001'), '')
  );
$$;
CREATE TEMP TABLE state_before AS SELECT pg_temp.state() AS s;

-- Lookup through dynamic SQL so this file also runs where the function is
-- not defined yet ('missing').
CREATE FUNCTION pg_temp.lookup(p TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
  r TEXT;
BEGIN
  EXECUTE 'SELECT public.get_user_id_by_confirmed_phone($1)::text' INTO r USING p;
  RETURN COALESCE(r, 'none');
EXCEPTION WHEN undefined_function THEN
  RETURN 'missing';
END;
$$;

-- Act as O.
CREATE FUNCTION pg_temp.as_owner() RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    '{"sub":"e5000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
$$;

-- ---------------------------------------------------------------------------
-- 1. accept_phone_invite_for_existing_user
-- ---------------------------------------------------------------------------

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'f5000000-0000-4000-8000-000000000001', 'c5000000-0000-4000-8000-000000000001',
      'e5000000-0000-4000-8000-000000000002', 'member')$$,
  '22023', NULL,
  'invite: a number saved only on the profile does not accept the invitation'
);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'f5000000-0000-4000-8000-000000000001', 'c5000000-0000-4000-8000-000000000002',
      'e5000000-0000-4000-8000-000000000003', 'member')$$,
  '22023', NULL,
  'invite: a profile number that differs from the sign-in number does not accept'
);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'f5000000-0000-4000-8000-000000000001', 'c5000000-0000-4000-8000-000000000003',
      'e5000000-0000-4000-8000-000000000004', 'member')$$,
  '22023', NULL,
  'invite: a sign-in number that is not confirmed does not accept'
);

RESET ROLE;

SELECT is(
  (SELECT string_agg(status, ',' ORDER BY id) FROM public.group_invitations
   WHERE id IN ('c5000000-0000-4000-8000-000000000001',
                'c5000000-0000-4000-8000-000000000002',
                'c5000000-0000-4000-8000-000000000003')),
  'pending,pending,pending',
  'invite: those invitations stay pending'
);
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'f5000000-0000-4000-8000-000000000001'
     AND phone IN ('+919822000001', '+919822000002', '+919822000003')
     AND type = 'invited' AND user_id IS NULL),
  3,
  'invite: their invited people stay unlinked'
);
SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'f5000000-0000-4000-8000-000000000001'
     AND user_id IN ('e5000000-0000-4000-8000-000000000002',
                     'e5000000-0000-4000-8000-000000000003',
                     'e5000000-0000-4000-8000-000000000004')),
  0,
  'invite: those accounts are not added to the group'
);

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT is(
  public.accept_phone_invite_for_existing_user(
    'f5000000-0000-4000-8000-000000000001', 'c5000000-0000-4000-8000-000000000011',
    'e5000000-0000-4000-8000-000000000011', 'member') ->> 'user_id',
  'e5000000-0000-4000-8000-000000000011',
  'invite: a confirmed sign-in number accepts the invitation'
);
SELECT lives_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'f5000000-0000-4000-8000-000000000001', 'c5000000-0000-4000-8000-000000000012',
      'e5000000-0000-4000-8000-000000000012', 'member')$$,
  'invite: a confirmed sign-in number stored with + accepts, with no profile phone'
);

RESET ROLE;

SELECT is(
  (SELECT string_agg(status || '/' || accepted_by::text, ',' ORDER BY id) FROM public.group_invitations
   WHERE id IN ('c5000000-0000-4000-8000-000000000011', 'c5000000-0000-4000-8000-000000000012')),
  'accepted/e5000000-0000-4000-8000-000000000011,accepted/e5000000-0000-4000-8000-000000000012',
  'invite: both confirmed invitations are accepted by their accounts'
);
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'f5000000-0000-4000-8000-000000000001'
     AND user_id IN ('e5000000-0000-4000-8000-000000000011', 'e5000000-0000-4000-8000-000000000012')),
  2,
  'invite: both confirmed accounts are linked to a person in the group'
);

-- ---------------------------------------------------------------------------
-- 2. add_group_member
-- ---------------------------------------------------------------------------

DELETE FROM state_before;
INSERT INTO state_before SELECT pg_temp.state();

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$SELECT public.add_group_member('f5000000-0000-4000-8000-000000000002',
      'e5000000-0000-4000-8000-000000000002', 'member', NULL, '+919822000001')$$,
  '42501', NULL,
  'add: a number saved only on the profile does not add the account'
);
SELECT throws_ok(
  $$SELECT public.add_group_member('f5000000-0000-4000-8000-000000000002',
      'e5000000-0000-4000-8000-000000000003', 'member', NULL, '+919822000002')$$,
  '42501', NULL,
  'add: a profile number that differs from the sign-in number does not add'
);
SELECT throws_ok(
  $$SELECT public.add_group_member('f5000000-0000-4000-8000-000000000002',
      'e5000000-0000-4000-8000-000000000004', 'member', NULL, '+919822000003')$$,
  '42501', NULL,
  'add: a sign-in number that is not confirmed does not add'
);

RESET ROLE;

SELECT is(
  (SELECT pg_temp.state()), (SELECT s FROM state_before),
  'add: refused adds change nothing'
);

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT is(
  (SELECT (public.add_group_member('f5000000-0000-4000-8000-000000000002',
      'e5000000-0000-4000-8000-000000000021', 'member', NULL, '+919822000021')).user_id::text),
  'e5000000-0000-4000-8000-000000000021',
  'add: a confirmed sign-in number adds the account'
);
SELECT is(
  (SELECT (public.add_group_member('f5000000-0000-4000-8000-000000000002',
      'e5000000-0000-4000-8000-000000000022', 'member', 'PM-E2@example.com', NULL)).user_id::text),
  'e5000000-0000-4000-8000-000000000022',
  'add: the email path is unchanged'
);

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 3. connect_group_participant
-- ---------------------------------------------------------------------------

DELETE FROM state_before;
INSERT INTO state_before SELECT pg_temp.state();

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$SELECT public.connect_group_participant('d5000000-0000-4000-8000-000000000001',
      'e5000000-0000-4000-8000-000000000002', 'member', NULL, '+919822000001')$$,
  '42501', NULL,
  'connect: a typed number saved only on the profile does not connect'
);
SELECT throws_ok(
  $$SELECT public.connect_group_participant('d5000000-0000-4000-8000-000000000002',
      'e5000000-0000-4000-8000-000000000002')$$,
  '42501', NULL,
  'connect: a saved number that is only on the profile does not connect'
);
SELECT throws_ok(
  $$SELECT public.connect_group_participant('d5000000-0000-4000-8000-000000000003',
      'e5000000-0000-4000-8000-000000000003', 'member', NULL, '+919822000002')$$,
  '42501', NULL,
  'connect: a profile number that differs from the sign-in number does not connect'
);
SELECT throws_ok(
  $$SELECT public.connect_group_participant('d5000000-0000-4000-8000-000000000004',
      'e5000000-0000-4000-8000-000000000004')$$,
  '42501', NULL,
  'connect: a sign-in number that is not confirmed does not connect'
);

RESET ROLE;

SELECT is(
  (SELECT pg_temp.state()), (SELECT s FROM state_before),
  'connect: refused connects change nothing'
);

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT lives_ok(
  $$SELECT public.connect_group_participant('d5000000-0000-4000-8000-000000000031',
      'e5000000-0000-4000-8000-000000000031', 'member', NULL, '+919822000031')$$,
  'connect: a typed confirmed sign-in number connects'
);
SELECT lives_ok(
  $$SELECT public.connect_group_participant('d5000000-0000-4000-8000-000000000032',
      'e5000000-0000-4000-8000-000000000032')$$,
  'connect: a saved confirmed sign-in number connects, with no profile phone'
);
SELECT lives_ok(
  $$SELECT public.connect_group_participant('d5000000-0000-4000-8000-000000000033',
      'e5000000-0000-4000-8000-000000000033', 'member', 'pm-e3@example.com', NULL)$$,
  'connect: the email path is unchanged'
);

RESET ROLE;

-- Connecting may merge the person into a new canonical row, so check by account.
SELECT is(
  (SELECT count(DISTINCT p.user_id)::int
   FROM public.participants p
   JOIN public.group_members gm
     ON gm.group_id = p.group_id AND gm.user_id = p.user_id AND gm.status = 'active'
   WHERE p.group_id = 'f5000000-0000-4000-8000-000000000003'
     AND p.user_id IN ('e5000000-0000-4000-8000-000000000031',
                       'e5000000-0000-4000-8000-000000000032',
                       'e5000000-0000-4000-8000-000000000033')),
  3,
  'connect: the three allowed connects are linked and active members'
);

-- ---------------------------------------------------------------------------
-- 4. create_or_get_direct_group
-- ---------------------------------------------------------------------------

DELETE FROM state_before;
INSERT INTO state_before SELECT pg_temp.state();

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$SELECT public.create_or_get_direct_group('e5000000-0000-4000-8000-000000000002', NULL, NULL, '+919822000001')$$,
  '42501', NULL,
  'direct: a number saved only on the profile does not open a ledger'
);
SELECT throws_ok(
  $$SELECT public.create_or_get_direct_group('e5000000-0000-4000-8000-000000000004', NULL, NULL, '+919822000003')$$,
  '42501', NULL,
  'direct: a sign-in number that is not confirmed does not open a ledger'
);

RESET ROLE;

SELECT is(
  (SELECT pg_temp.state()), (SELECT s FROM state_before),
  'direct: refused ledgers change nothing'
);

SELECT pg_temp.as_owner();
SET LOCAL ROLE authenticated;

SELECT is(
  public.create_or_get_direct_group('e5000000-0000-4000-8000-000000000041', NULL, NULL, '+919822000041') ->> 'created',
  'true',
  'direct: a confirmed sign-in number opens a ledger'
);
SELECT is(
  public.create_or_get_direct_group('e5000000-0000-4000-8000-000000000042', NULL, 'pm-e4@example.com', NULL) ->> 'created',
  'true',
  'direct: the email path is unchanged'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- 5. get_user_id_by_confirmed_phone (edge lookup)
-- ---------------------------------------------------------------------------

SELECT ok(
  EXISTS (SELECT 1 FROM pg_proc
          WHERE oid = to_regprocedure('public.get_user_id_by_confirmed_phone(text)')),
  'lookup: get_user_id_by_confirmed_phone(text) exists'
);
SELECT ok(
  COALESCE((SELECT prosecdef FROM pg_proc
            WHERE oid = to_regprocedure('public.get_user_id_by_confirmed_phone(text)')), false),
  'lookup: SECURITY DEFINER'
);
SELECT ok(
  COALESCE((SELECT 'search_path=public, pg_temp' = ANY (proconfig) FROM pg_proc
            WHERE oid = to_regprocedure('public.get_user_id_by_confirmed_phone(text)')), false),
  'lookup: pins search_path'
);
SELECT ok(
  COALESCE(has_function_privilege('service_role',
    to_regprocedure('public.get_user_id_by_confirmed_phone(text)'), 'EXECUTE'), false),
  'lookup: service_role can execute'
);
SELECT ok(
  to_regprocedure('public.get_user_id_by_confirmed_phone(text)') IS NOT NULL
  AND NOT has_function_privilege('authenticated',
    to_regprocedure('public.get_user_id_by_confirmed_phone(text)'), 'EXECUTE')
  AND NOT has_function_privilege('anon',
    to_regprocedure('public.get_user_id_by_confirmed_phone(text)'), 'EXECUTE'),
  'lookup: authenticated and anon cannot execute'
);
SELECT ok(
  to_regprocedure('public.get_user_id_by_confirmed_phone(text)') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
    WHERE p.oid = to_regprocedure('public.get_user_id_by_confirmed_phone(text)')
      AND a.grantee = 0
  ),
  'lookup: PUBLIC has no EXECUTE'
);
SELECT ok(
  to_regprocedure('public.user_has_confirmed_phone(uuid, text)') IS NOT NULL
  AND NOT has_function_privilege('anon',
    to_regprocedure('public.user_has_confirmed_phone(uuid, text)'), 'EXECUTE')
  AND NOT has_function_privilege('authenticated',
    to_regprocedure('public.user_has_confirmed_phone(uuid, text)'), 'EXECUTE')
  AND NOT has_function_privilege('service_role',
    to_regprocedure('public.user_has_confirmed_phone(uuid, text)'), 'EXECUTE'),
  'helper: no client role can execute user_has_confirmed_phone'
);

SELECT is(pg_temp.lookup('+919822000011'), 'e5000000-0000-4000-8000-000000000011',
  'lookup: finds a confirmed number stored without +');
SELECT is(pg_temp.lookup('+919822000012'), 'e5000000-0000-4000-8000-000000000012',
  'lookup: finds a confirmed number stored with +');
SELECT is(pg_temp.lookup(' +91 98220 00011 '), 'e5000000-0000-4000-8000-000000000011',
  'lookup: ignores spaces in the input');
SELECT is(pg_temp.lookup('+919822000099'), 'e5000000-0000-4000-8000-000000000003',
  'lookup: finds an account by its confirmed number, not its profile number');
SELECT is(pg_temp.lookup('+919822000001'), 'none',
  'lookup: a number saved only on a profile finds no account');
SELECT is(pg_temp.lookup('+919822000002'), 'none',
  'lookup: a profile number that differs from the sign-in number finds no account');
SELECT is(pg_temp.lookup('+919822000003'), 'none',
  'lookup: a sign-in number that is not confirmed finds no account');
SELECT is(pg_temp.lookup(''), 'none', 'lookup: blank input finds no account');
SELECT is(pg_temp.lookup(NULL), 'none', 'lookup: NULL input finds no account');

-- ---------------------------------------------------------------------------
-- Signatures and grants of the changed functions stay the same
-- ---------------------------------------------------------------------------

SELECT ok(
  has_function_privilege('authenticated',
    'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)', 'EXECUTE'),
  'grants: accept_phone_invite_for_existing_user unchanged'
);
SELECT ok(
  has_function_privilege('authenticated',
    'public.add_group_member(uuid, uuid, text, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.add_group_member(uuid, uuid, text, text, text)', 'EXECUTE'),
  'grants: add_group_member unchanged'
);
SELECT ok(
  has_function_privilege('authenticated',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE')
  AND has_function_privilege('service_role',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE'),
  'grants: connect_group_participant unchanged'
);
SELECT ok(
  has_function_privilege('authenticated',
    'public.create_or_get_direct_group(uuid, text, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.create_or_get_direct_group(uuid, text, text, text)', 'EXECUTE'),
  'grants: create_or_get_direct_group unchanged'
);
SELECT ok(
  (SELECT bool_and(prosecdef AND 'search_path=public, pg_temp' = ANY (proconfig))
   FROM pg_proc
   WHERE oid IN (
     'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)'::regprocedure,
     'public.add_group_member(uuid, uuid, text, text, text)'::regprocedure,
     'public.connect_group_participant(uuid, uuid, text, text, text)'::regprocedure,
     'public.create_or_get_direct_group(uuid, text, text, text)'::regprocedure)),
  'changed functions stay SECURITY DEFINER with a pinned search_path'
);

SELECT * FROM finish();
ROLLBACK;
