-- empty_group_nudge_deliveries: one row per group, service role only; the
-- schedule is off until its server switch is turned on.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(9);

INSERT INTO auth.users (id, email) VALUES
  ('a8000000-0000-4000-8000-000000000001', 'creator-egn@example.com');
INSERT INTO public.groups (id, name, created_by) VALUES
  ('b8000000-0000-4000-8000-000000000001', 'Goa trip', 'a8000000-0000-4000-8000-000000000001');

SELECT is(
  (SELECT enabled FROM public.app_feature_flags WHERE key = 'empty_group_nudges'),
  false,
  'the server switch starts off'
);
SELECT ok(
  (SELECT relrowsecurity FROM pg_class
   WHERE oid = 'public.empty_group_nudge_deliveries'::regclass),
  'row-level security is on'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT throws_ok(
  'SELECT * FROM public.empty_group_nudge_deliveries', '42501', NULL,
  'a signed-in person cannot read deliveries'
);
SELECT throws_ok(
  $$INSERT INTO public.empty_group_nudge_deliveries (group_id, user_id) VALUES
    ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001')$$,
  '42501', NULL,
  'a signed-in person cannot block a push by writing a delivery'
);

RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok(
  'SELECT * FROM public.empty_group_nudge_deliveries', '42501', NULL,
  'a signed-out visitor cannot read deliveries'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.empty_group_nudge_deliveries (group_id, user_id) VALUES
    ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001')$$,
  'the server records a delivery'
);
SELECT throws_ok(
  $$INSERT INTO public.empty_group_nudge_deliveries (group_id, user_id) VALUES
    ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001')$$,
  '23505', NULL,
  'a group has at most one delivery'
);
SELECT lives_ok(
  $$DELETE FROM public.empty_group_nudge_deliveries
    WHERE group_id = 'b8000000-0000-4000-8000-000000000001'$$,
  'the server releases a delivery that was refused'
);
SELECT is(
  (SELECT count(*)::int FROM public.empty_group_nudge_deliveries), 0,
  'the released delivery is gone'
);

SELECT * FROM finish();
ROLLBACK;
