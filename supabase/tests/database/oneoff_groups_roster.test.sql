-- Hidden one-off ledgers, part 2: reuse only while the people still match the
-- roster, guest key reassignment for one-off keys, list_my_visible_groups, and
-- the create_oneoff_group input and account checks.
--
-- The oneoff_groups flag is turned on only inside this test transaction.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

-- O owner, K Kabir, R Riya, M Meera, X outsider, B blocked, P permanent
-- account for guest conversion, G1/G2/G3 guests (G3 has an email so only the
-- guest rule refuses it).
INSERT INTO auth.users (id, email)
VALUES
  ('a1111111-1111-4111-8111-111111111111', 'owner@example.com'),
  ('a2222222-2222-4222-8222-222222222222', 'kabir@example.com'),
  ('a3333333-3333-4333-8333-333333333333', 'riya@example.com'),
  ('a4444444-4444-4444-8444-444444444444', 'meera@example.com'),
  ('a5555555-5555-4555-8555-555555555555', 'outsider@example.com'),
  ('a6666666-6666-4666-8666-666666666666', 'blocked@example.com'),
  ('a7777777-7777-4777-8777-777777777777', 'perm@example.com');

-- Guests are created as normal rows and then marked anonymous (inserting an
-- anonymous row needs a guest-start ticket).
INSERT INTO auth.users (id, email)
VALUES
  ('b1111111-1111-4111-8111-111111111111', NULL),
  ('b2222222-2222-4222-8222-222222222222', NULL),
  ('b3333333-3333-4333-8333-333333333333', 'guest@example.com');
UPDATE auth.users SET is_anonymous = true
WHERE id IN (
  'b1111111-1111-4111-8111-111111111111',
  'b2222222-2222-4222-8222-222222222222',
  'b3333333-3333-4333-8333-333333333333'
);

INSERT INTO public.user_blocks (blocker_id, blocked_user_id)
VALUES ('a1111111-1111-4111-8111-111111111111', 'a6666666-6666-4666-8666-666666666666');

UPDATE public.app_feature_flags SET enabled = true WHERE key = 'oneoff_groups';

SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', 'a1111111-1111-4111-8111-111111111111', true);

-- ---------------------------------------------------------------------------
-- Reuse only while the people still match
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.ga',
  public.create_oneoff_group(
    '[{"user_id": "a2222222-2222-4222-8222-222222222222", "email": "kabir@example.com"},
      {"user_id": "a3333333-3333-4333-8333-333333333333", "email": "riya@example.com"}]'::jsonb
  ) ->> 'group_id',
  true
);
SELECT is(
  public.create_oneoff_group(
    '[{"user_id": "a3333333-3333-4333-8333-333333333333"}, {"user_id": "a2222222-2222-4222-8222-222222222222"}]'::jsonb
  ),
  jsonb_build_object('group_id', current_setting('test.ga')::uuid, 'created', false),
  'unchanged people: the ledger is reused'
);
RESET ROLE;

-- Riya leaves the ledger.
UPDATE public.group_members
SET status = 'left'
WHERE group_id = current_setting('test.ga')::uuid
  AND user_id = 'a3333333-3333-4333-8333-333333333333';

SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.gb_result',
  public.create_oneoff_group(
    '[{"user_id": "a2222222-2222-4222-8222-222222222222"}, {"user_id": "a3333333-3333-4333-8333-333333333333"}]'::jsonb
  )::text,
  true
);
RESET ROLE;
SELECT set_config('test.gb', current_setting('test.gb_result')::jsonb ->> 'group_id', true);

SELECT ok(
  (current_setting('test.gb_result')::jsonb ->> 'created')::boolean
  AND current_setting('test.gb') <> current_setting('test.ga'),
  'a member left: the next bill opens a fresh ledger'
);

SELECT ok(
  (SELECT released_at IS NOT NULL FROM public.oneoff_group_keys WHERE group_id = current_setting('test.ga')::uuid)
  AND (SELECT released_at IS NULL FROM public.oneoff_group_keys WHERE group_id = current_setting('test.gb')::uuid)
  AND (SELECT kind FROM public.groups WHERE id = current_setting('test.ga')::uuid) = 'oneoff',
  'the old key is released and the old ledger stays a hidden ledger'
);

SELECT is(
  (
    SELECT array_agg(user_id::text ORDER BY user_id)
    FROM public.group_members
    WHERE group_id = current_setting('test.gb')::uuid
      AND status = 'active'
  ),
  ARRAY[
    'a1111111-1111-4111-8111-111111111111',
    'a2222222-2222-4222-8222-222222222222',
    'a3333333-3333-4333-8333-333333333333'
  ],
  'the fresh ledger has everyone on the roster as active members'
);

SET LOCAL ROLE authenticated;
SELECT is(
  public.create_oneoff_group(
    '[{"user_id": "a2222222-2222-4222-8222-222222222222"}, {"user_id": "a3333333-3333-4333-8333-333333333333"}]'::jsonb
  ),
  jsonb_build_object('group_id', current_setting('test.gb')::uuid, 'created', false),
  'the fresh ledger is reused for the next bill'
);

-- Meera is added to the fresh ledger through the checked path.
SELECT lives_ok(
  format(
    'SELECT public.add_group_member(%L, %L, %L, %L, NULL)',
    current_setting('test.gb'), 'a4444444-4444-4444-8444-444444444444', 'member', 'meera@example.com'
  ),
  'precondition: the owner adds Meera to the ledger'
);

SELECT set_config(
  'test.gc_result',
  public.create_oneoff_group(
    '[{"user_id": "a2222222-2222-4222-8222-222222222222"}, {"user_id": "a3333333-3333-4333-8333-333333333333"}]'::jsonb
  )::text,
  true
);
RESET ROLE;

SELECT ok(
  (current_setting('test.gc_result')::jsonb ->> 'created')::boolean
  AND (current_setting('test.gc_result')::jsonb ->> 'group_id') <> current_setting('test.gb')
  AND (SELECT released_at IS NOT NULL FROM public.oneoff_group_keys WHERE group_id = current_setting('test.gb')::uuid),
  'someone was added: the key is released and a fresh ledger opens'
);

-- Name-only people: a removed participant and an added one.
SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.gn',
  public.create_oneoff_group('[{"name": "Asha"}, {"name": "Dev", "email": "dev@example.com"}]'::jsonb) ->> 'group_id',
  true
);
SELECT is(
  public.create_oneoff_group('[{"name": "dev", "email": "DEV@example.com"}, {"name": " asha "}]'::jsonb),
  jsonb_build_object('group_id', current_setting('test.gn')::uuid, 'created', false),
  'unchanged name-only people: the ledger is reused'
);
RESET ROLE;

INSERT INTO public.participants (group_id, user_id, type, role, full_name)
VALUES (current_setting('test.gn')::uuid, NULL, 'member', 'member', 'Zoya');

SET LOCAL ROLE authenticated;
SELECT ok(
  (
    SELECT (r ->> 'created')::boolean AND (r ->> 'group_id') <> current_setting('test.gn')
    FROM (
      SELECT public.create_oneoff_group('[{"name": "Asha"}, {"name": "Dev", "email": "dev@example.com"}]'::jsonb) AS r
    ) AS created
  ),
  'a person without an account was added: a fresh ledger opens'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- list_my_visible_groups never lists one-off ledgers
-- ---------------------------------------------------------------------------

INSERT INTO public.groups (id, name, created_by, kind)
VALUES ('c1111111-1111-4111-8111-111111111111', 'Flat', 'a1111111-1111-4111-8111-111111111111', 'standard');

SET LOCAL ROLE authenticated;
SELECT ok(
  EXISTS (SELECT 1 FROM public.list_my_visible_groups(false) WHERE id = 'c1111111-1111-4111-8111-111111111111'),
  'precondition: a standard group is listed'
);
SELECT is(
  (SELECT count(*) FROM public.list_my_visible_groups(false) WHERE kind = 'oneoff'),
  0::bigint,
  'one-off ledgers are not listed'
);
SELECT is(
  (SELECT count(*) FROM public.list_my_visible_groups(true) WHERE kind = 'oneoff'),
  0::bigint,
  'one-off ledgers are not listed even when direct ledgers are asked for'
);

-- ---------------------------------------------------------------------------
-- Input and account checks
-- ---------------------------------------------------------------------------

SELECT throws_ok(
  format(
    'SELECT public.create_oneoff_group(%L::jsonb)',
    (SELECT jsonb_agg(jsonb_build_object('name', 'Person ' || n)) FROM generate_series(1, 21) AS n)::text
  ),
  '22023',
  'Pick 20 people or fewer',
  'more than 20 people is refused'
);
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"name": "Asha", "email": "not-an-email"}, {"name": "Dev"}]'::jsonb)$$,
  'P0001',
  'Enter a valid email like name@example.com.',
  'a bad email is refused'
);
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"name": "Asha", "phone": "12345"}, {"name": "Dev"}]'::jsonb)$$,
  'P0001',
  'Enter a valid phone number with area code.',
  'a bad phone number is refused'
);
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"user_id": "d0000000-0000-4000-8000-000000000000"}, {"name": "Dev"}]'::jsonb)$$,
  'P0001',
  'That person does not have an account',
  'an unknown account is refused'
);
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"user_id": "b3333333-3333-4333-8333-333333333333", "email": "guest@example.com"}, {"name": "Dev"}]'::jsonb)$$,
  '42501',
  'Could not add one of these people',
  'a guest account is refused'
);
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"user_id": "a6666666-6666-4666-8666-666666666666", "email": "blocked@example.com"}, {"name": "Dev"}]'::jsonb)$$,
  '42501',
  'Could not add one of these people',
  'a blocked account is refused'
);
SELECT throws_ok(
  $$SELECT public.create_oneoff_group('[{"user_id": "a5555555-5555-4555-8555-555555555555", "email": "someone-else@example.com"}, {"name": "Dev"}]'::jsonb)$$,
  '42501',
  'Could not add one of these people',
  'an account whose contact does not match is refused'
);
SELECT throws_ok(
  $$SELECT public.create_or_get_direct_group('a5555555-5555-4555-8555-555555555555', NULL, 'someone-else@example.com', NULL)$$,
  '42501',
  NULL,
  'the direct ledger path refuses the same mismatch with the same error class'
);
SELECT is(
  (SELECT count(*) FROM public.groups WHERE created_by = 'a1111111-1111-4111-8111-111111111111' AND kind = 'oneoff'),
  5::bigint,
  'refused calls create no ledger'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Guest conversion: one-off keys move to the permanent account
-- ---------------------------------------------------------------------------

-- The permanent account already has a ledger with Asha and Dev.
SELECT set_config('request.jwt.claim.sub', 'a7777777-7777-4777-8777-777777777777', true);
SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.gp',
  public.create_oneoff_group('[{"name": "Asha"}, {"name": "Dev"}]'::jsonb) ->> 'group_id',
  true
);
RESET ROLE;

-- Guest 1: Asha and Meera (no collision); and Kabir with the permanent
-- account itself (the roster shrinks once the guest becomes that account).
SELECT set_config('request.jwt.claim.sub', 'b1111111-1111-4111-8111-111111111111', true);
SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.g1',
  public.create_oneoff_group('[{"name": "Asha"}, {"name": "Meera"}]'::jsonb) ->> 'group_id',
  true
);
SELECT set_config(
  'test.g1s',
  public.create_oneoff_group(
    '[{"user_id": "a7777777-7777-4777-8777-777777777777", "email": "perm@example.com"},
      {"user_id": "a2222222-2222-4222-8222-222222222222", "email": "kabir@example.com"}]'::jsonb
  ) ->> 'group_id',
  true
);
RESET ROLE;

-- Guest 2: Asha and Dev (collides with the permanent account's ledger).
SELECT set_config('request.jwt.claim.sub', 'b2222222-2222-4222-8222-222222222222', true);
SET LOCAL ROLE authenticated;
SELECT set_config(
  'test.g2',
  public.create_oneoff_group('[{"name": "Asha"}, {"name": "Dev"}]'::jsonb) ->> 'group_id',
  true
);
RESET ROLE;

SELECT public.reassign_guest_direct_keys(
  'b1111111-1111-4111-8111-111111111111',
  'a7777777-7777-4777-8777-777777777777',
  ARRAY[]::uuid[]
);

SELECT is(
  (
    SELECT owner_user_id::text || ' / ' || array_to_string(roster, ',')
    FROM public.oneoff_group_keys
    WHERE group_id = current_setting('test.g1')::uuid
  ),
  'a7777777-7777-4777-8777-777777777777 / n:asha,n:meera,u:a7777777-7777-4777-8777-777777777777',
  'a guest key moves to the permanent account and its roster token is replaced'
);
SELECT ok(
  (
    SELECT roster_key = public.oneoff_roster_key(roster) AND released_at IS NULL
    FROM public.oneoff_group_keys
    WHERE group_id = current_setting('test.g1')::uuid
  ),
  'the moved key is recomputed and still live'
);

SELECT ok(
  (
    SELECT roster_key = 'guest:' || group_id::text
      AND released_at IS NOT NULL
      AND cardinality(roster) = 3
    FROM public.oneoff_group_keys
    WHERE group_id = current_setting('test.g1s')::uuid
  ),
  'a roster that would lose a person keeps a released guest key'
);

SELECT public.reassign_guest_direct_keys(
  'b2222222-2222-4222-8222-222222222222',
  'a7777777-7777-4777-8777-777777777777',
  ARRAY[]::uuid[]
);

SELECT ok(
  (
    SELECT roster_key = 'guest:' || group_id::text
      AND released_at IS NOT NULL
      AND owner_user_id = 'a7777777-7777-4777-8777-777777777777'
    FROM public.oneoff_group_keys
    WHERE group_id = current_setting('test.g2')::uuid
  ),
  'a key that collides with the permanent account''s key is released'
);
SELECT ok(
  (
    SELECT released_at IS NULL AND roster_key ~ '^[0-9a-f]{64}$'
    FROM public.oneoff_group_keys
    WHERE group_id = current_setting('test.gp')::uuid
  ),
  'the permanent account''s own key is untouched'
);

SELECT set_config('request.jwt.claim.sub', 'a7777777-7777-4777-8777-777777777777', true);
SET LOCAL ROLE authenticated;
SELECT is(
  public.create_oneoff_group('[{"name": "asha"}, {"name": "dev"}]'::jsonb),
  jsonb_build_object('group_id', current_setting('test.gp')::uuid, 'created', false),
  'after the merge the permanent account still reuses its own ledger'
);
RESET ROLE;

-- Released keys only move their owner on a later conversion.
UPDATE public.oneoff_group_keys
SET owner_user_id = 'b3333333-3333-4333-8333-333333333333'
WHERE group_id = current_setting('test.ga')::uuid;

SELECT public.reassign_guest_direct_keys(
  'b3333333-3333-4333-8333-333333333333',
  'a7777777-7777-4777-8777-777777777777',
  NULL
);

SELECT ok(
  (
    SELECT owner_user_id = 'a7777777-7777-4777-8777-777777777777'
      AND released_at IS NOT NULL
      AND roster_key ~ '^[0-9a-f]{64}$'
    FROM public.oneoff_group_keys
    WHERE group_id = current_setting('test.ga')::uuid
  ),
  'a released key keeps its release and only changes owner'
);

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.oneoff_group_matches_roster(uuid, text[])', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.oneoff_group_matches_roster(uuid, text[])', 'EXECUTE'),
  'clients cannot call the roster match helper'
);

SELECT * FROM finish();
ROLLBACK;
