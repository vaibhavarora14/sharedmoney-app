BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(30);

-- People: viewer, a friend, a user the viewer blocked, an outsider and a
-- user who is only in the viewer's former group.
INSERT INTO auth.users (id, email)
VALUES
  ('a0000000-0000-4000-8000-000000000001', 'viewer-s6@example.com'),
  ('a0000000-0000-4000-8000-000000000002', 'friend-s6@example.com'),
  ('a0000000-0000-4000-8000-000000000003', 'blocked-s6@example.com'),
  ('a0000000-0000-4000-8000-000000000004', 'outsider-s6@example.com'),
  ('a0000000-0000-4000-8000-000000000005', 'former-only-s6@example.com');

-- Groups: two active (one standard, one direct), one archived (still active),
-- one former, one hidden, one the viewer never joined.
INSERT INTO public.groups (id, name, created_by, kind)
VALUES
  ('b0000000-0000-4000-8000-000000000001', 'S6 Flat', 'a0000000-0000-4000-8000-000000000001', 'standard'),
  ('b0000000-0000-4000-8000-000000000002', 'S6 direct ledger', 'a0000000-0000-4000-8000-000000000001', 'direct'),
  ('b0000000-0000-4000-8000-000000000003', 'S6 Archived', 'a0000000-0000-4000-8000-000000000001', 'standard'),
  ('b0000000-0000-4000-8000-000000000004', 'S6 Former', 'a0000000-0000-4000-8000-000000000005', 'standard'),
  ('b0000000-0000-4000-8000-000000000005', 'S6 Hidden', 'a0000000-0000-4000-8000-000000000001', 'standard'),
  ('b0000000-0000-4000-8000-000000000006', 'S6 Outsider', 'a0000000-0000-4000-8000-000000000004', 'standard');

INSERT INTO public.direct_group_keys (group_id, user_low, user_high)
VALUES (
  'b0000000-0000-4000-8000-000000000002',
  'a0000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-000000000002'
);

INSERT INTO public.group_members (group_id, user_id, role, status)
VALUES
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 'member', 'active'),
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'member', 'active'),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'member', 'active'),
  ('b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000005', 'owner', 'active'),
  ('b0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000001', 'member', 'active'),
  ('b0000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b0000000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-000000000004', 'owner', 'active')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role,
    status = EXCLUDED.status;

-- The viewer left the former group, archived one group and hid another.
UPDATE public.group_members SET status = 'left'
WHERE group_id = 'b0000000-0000-4000-8000-000000000004'
  AND user_id = 'a0000000-0000-4000-8000-000000000001';
UPDATE public.group_members SET archived_at = now()
WHERE group_id = 'b0000000-0000-4000-8000-000000000003'
  AND user_id = 'a0000000-0000-4000-8000-000000000001';
UPDATE public.group_members SET hidden_at = now()
WHERE group_id = 'b0000000-0000-4000-8000-000000000005'
  AND user_id = 'a0000000-0000-4000-8000-000000000001';

INSERT INTO public.participants (group_id, user_id, type, role)
SELECT gm.group_id, gm.user_id, 'member', gm.role
FROM public.group_members gm
WHERE gm.group_id::text LIKE 'b0000000-0000-4000-8000-00000000000_'
ON CONFLICT (group_id, user_id) DO NOTHING;

INSERT INTO public.user_blocks (blocker_id, blocked_user_id)
VALUES ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003');

-- History rows. c...01-03 and c...06 share one changed_at (ties across groups).
INSERT INTO public.transaction_history
  (id, activity_type, group_id, action, changed_by, changed_at, changes, snapshot)
VALUES
  ('c0000000-0000-4000-8000-000000000001', 'transaction', 'b0000000-0000-4000-8000-000000000001', 'created', 'a0000000-0000-4000-8000-000000000002', '2026-12-10 10:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000002', 'settlement',  'b0000000-0000-4000-8000-000000000001', 'created', 'a0000000-0000-4000-8000-000000000002', '2026-12-10 10:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000003', 'transaction', 'b0000000-0000-4000-8000-000000000001', 'updated', 'a0000000-0000-4000-8000-000000000001', '2026-12-10 10:00:00', '{"action":"updated"}', '{}'),
  ('c0000000-0000-4000-8000-000000000004', 'transaction', 'b0000000-0000-4000-8000-000000000001', 'created', 'a0000000-0000-4000-8000-000000000003', '2026-12-09 09:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000005', 'transaction', 'b0000000-0000-4000-8000-000000000001', 'deleted', 'a0000000-0000-4000-8000-000000000002', '2026-12-08 08:00:00', '{"action":"deleted"}', '{}'),
  ('c0000000-0000-4000-8000-000000000006', 'settlement',  'b0000000-0000-4000-8000-000000000002', 'created', 'a0000000-0000-4000-8000-000000000002', '2026-12-10 10:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000007', 'transaction', 'b0000000-0000-4000-8000-000000000002', 'created', 'a0000000-0000-4000-8000-000000000001', '2026-12-09 12:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000008', 'transaction', 'b0000000-0000-4000-8000-000000000003', 'created', 'a0000000-0000-4000-8000-000000000001', '2026-12-07 07:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000009', 'transaction', 'b0000000-0000-4000-8000-000000000004', 'created', 'a0000000-0000-4000-8000-000000000005', '2026-12-11 11:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000010', 'transaction', 'b0000000-0000-4000-8000-000000000004', 'created', 'a0000000-0000-4000-8000-000000000001', '2026-12-01 01:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000011', 'transaction', 'b0000000-0000-4000-8000-000000000005', 'created', 'a0000000-0000-4000-8000-000000000001', '2026-12-11 11:00:00', '{"action":"created"}', '{}'),
  ('c0000000-0000-4000-8000-000000000012', 'transaction', 'b0000000-0000-4000-8000-000000000006', 'created', 'a0000000-0000-4000-8000-000000000004', '2026-12-11 11:00:00', '{"action":"created"}', '{}');

-- Ids of a history page, in returned order (last digits only, for readability).
CREATE FUNCTION pg_temp.page_ids(p jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(right(e->>'id', 2) ORDER BY ord), ARRAY[]::text[])
  FROM jsonb_array_elements(p) WITH ORDINALITY AS t(e, ord)
$$;

-- Function shape: SECURITY DEFINER, pinned search_path, no anon or PUBLIC.
SELECT ok(
  (SELECT prosecdef FROM pg_proc WHERE oid = 'public.get_my_activity_page(integer, timestamp, uuid, text)'::regprocedure),
  'get_my_activity_page is SECURITY DEFINER'
);
SELECT ok(
  (SELECT 'search_path=public, pg_temp' = ANY (proconfig) FROM pg_proc
   WHERE oid = 'public.get_my_activity_page(integer, timestamp, uuid, text)'::regprocedure),
  'get_my_activity_page pins search_path'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.get_my_activity_page(integer, timestamp, uuid, text)', 'EXECUTE'),
  'anon cannot execute get_my_activity_page'
);
SELECT ok(
  has_function_privilege('authenticated', 'public.get_my_activity_page(integer, timestamp, uuid, text)', 'EXECUTE'),
  'authenticated (including guest sessions) can execute get_my_activity_page'
);

-- anon role is refused.
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$ SELECT * FROM public.get_my_activity_page(10, NULL, NULL, 'all') $$,
  '42501',
  NULL,
  'anon calls are refused'
);
RESET ROLE;

-- Authenticated role without a user id is refused.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '{}', true);
SELECT throws_ok(
  $$ SELECT * FROM public.get_my_activity_page(10, NULL, NULL, 'all') $$,
  'P0001',
  'not authenticated',
  'a call without a user is refused'
);

SELECT set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true);
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}',
  true
);

-- Full feed: two active groups and the archived group merged newest first,
-- ties ordered by id. Former, hidden, never-joined and blocked rows are out.
SELECT is(
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'all'))),
  ARRAY['06', '03', '02', '01', '07', '05', '08'],
  'rows from the active groups (incl. direct and archived) merge newest first, ties by id'
);
SELECT is(
  (SELECT has_more FROM public.get_my_activity_page(100, NULL, NULL, 'all')),
  false,
  'no more rows after the full feed'
);
SELECT ok(
  NOT ((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'all'))
    @> '[{"group_id":"b0000000-0000-4000-8000-000000000004"}]'),
  'a former group is excluded, including rows from when the viewer was a member'
);
SELECT ok(
  NOT ((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'all'))
    @> '[{"group_id":"b0000000-0000-4000-8000-000000000005"}]'),
  'a hidden group is excluded'
);
SELECT ok(
  NOT ((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'all'))
    @> '[{"group_id":"b0000000-0000-4000-8000-000000000006"}]'),
  'a group the viewer never joined is excluded'
);
SELECT ok(
  NOT ((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'all'))
    @> '[{"changed_by":"a0000000-0000-4000-8000-000000000003"}]'),
  'rows changed by a blocked user are excluded'
);

-- Kind filter.
SELECT is(
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'bills'))),
  ARRAY['03', '01', '07', '05', '08'],
  'bills returns only transaction rows'
);
SELECT is(
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'payments'))),
  ARRAY['06', '02'],
  'payments returns only settlement rows'
);
SELECT throws_ok(
  $$ SELECT * FROM public.get_my_activity_page(10, NULL, NULL, 'needs_you') $$,
  '22023',
  'invalid kind',
  'an unknown kind is rejected'
);
SELECT throws_ok(
  $$ SELECT * FROM public.get_my_activity_page(10, '2026-12-10 10:00:00', NULL, 'all') $$,
  '22023',
  'invalid cursor',
  'half a cursor is rejected'
);

-- Keyset pagination across three pages of three, through the tie at 10:00.
SELECT is(
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(3, NULL, NULL, 'all'))),
  ARRAY['06', '03', '02'],
  'page 1'
);
SELECT is(
  (SELECT has_more FROM public.get_my_activity_page(3, NULL, NULL, 'all')),
  true,
  'page 1 has more'
);
SELECT is(
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(
    3, '2026-12-10 10:00:00', 'c0000000-0000-4000-8000-000000000002', 'all'))),
  ARRAY['01', '07', '05'],
  'page 2 continues inside the tie without a duplicate or a gap'
);
SELECT is(
  (SELECT has_more FROM public.get_my_activity_page(
    3, '2026-12-10 10:00:00', 'c0000000-0000-4000-8000-000000000002', 'all')),
  true,
  'page 2 has more'
);
SELECT is(
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(
    3, '2026-12-08 08:00:00', 'c0000000-0000-4000-8000-000000000005', 'all'))),
  ARRAY['08'],
  'page 3 is the last row'
);
SELECT is(
  (SELECT has_more FROM public.get_my_activity_page(
    3, '2026-12-08 08:00:00', 'c0000000-0000-4000-8000-000000000005', 'all')),
  false,
  'page 3 is the end'
);
SELECT is(
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(3, NULL, NULL, 'all')))
    || pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(
      3, '2026-12-10 10:00:00', 'c0000000-0000-4000-8000-000000000002', 'all')))
    || pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(
      3, '2026-12-08 08:00:00', 'c0000000-0000-4000-8000-000000000005', 'all'))),
  pg_temp.page_ids((SELECT history FROM public.get_my_activity_page(100, NULL, NULL, 'all'))),
  'three pages together equal the full feed: no duplicates, no gaps'
);

-- Limit clamp: below 1 becomes 1; NULL becomes the default.
SELECT is(
  jsonb_array_length((SELECT history FROM public.get_my_activity_page(0, NULL, NULL, 'all'))),
  1,
  'a limit below 1 is clamped to 1'
);
SELECT is(
  jsonb_array_length((SELECT history FROM public.get_my_activity_page(NULL, NULL, NULL, NULL))),
  7,
  'NULL limit and kind use the defaults (50, all)'
);
SELECT is(
  jsonb_array_length((SELECT history FROM public.get_my_activity_page(100000, NULL, NULL, 'all'))),
  7,
  'a huge limit is clamped and still returns the feed'
);

-- Lookups cover only the groups on the page (page 1: Flat and the direct group).
SELECT is(
  (SELECT array_agg(g->>'name' || ':' || (g->>'kind') ORDER BY (g->>'name') COLLATE "C")
   FROM jsonb_array_elements((SELECT group_names FROM public.get_my_activity_page(3, NULL, NULL, 'all'))) g),
  ARRAY['S6 Flat:standard', 'S6 direct ledger:direct'],
  'group_names lists only the groups on the page, with their kind'
);
SELECT ok(
  (SELECT bool_and(p->>'group_id' IN ('b0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002'))
   FROM jsonb_array_elements((SELECT participants FROM public.get_my_activity_page(3, NULL, NULL, 'all'))) p),
  'participants come only from groups on the page'
);
SELECT is(
  (SELECT array_agg(e->>'email' ORDER BY e->>'email')
   FROM jsonb_array_elements((SELECT emails FROM public.get_my_activity_page(3, NULL, NULL, 'all'))) e
   WHERE e->>'email' LIKE '%-s6@example.com'),
  ARRAY['blocked-s6@example.com', 'friend-s6@example.com', 'viewer-s6@example.com'],
  'emails cover only people in the page''s groups (as the group feed does), never outsiders or former-only people'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements((SELECT profiles FROM public.get_my_activity_page(3, NULL, NULL, 'all'))) pr
    WHERE pr->>'id' IN ('a0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000005')
  ),
  'profiles never include outsiders or former-only people'
);

RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
