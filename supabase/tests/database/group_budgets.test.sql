-- #796: group budgets.
--
-- Covers: the migration only adds (nullable columns, a new table, a new
-- function); update_group_budget refuses non-members and former members
-- (D2) and one-off ledgers; the all-or-nothing check; saving the same budget
-- writes nothing; a changed budget re-arms alerts except thresholds already
-- reached; removing clears both; the alerts table is not readable or
-- writable by app users.
--
-- Accounts (all synthetic):
--   O  creator and active owner of G1 and of the one-off ledger G2  79600..01
--   M  active member of G1                                           79600..02
--   L  former member of G1 (status left)                              79600..03
--   X  never a member                                                 79600..04

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(31);

-- ---------------------------------------------------------------------------
-- Migration is additive
-- ---------------------------------------------------------------------------

-- 1-4
SELECT col_is_null('public', 'groups', 'budget_amount', 'budget_amount is nullable');
SELECT col_is_null('public', 'groups', 'budget_currency', 'budget_currency is nullable');
SELECT col_is_null('public', 'groups', 'budget_period', 'budget_period is nullable');
SELECT col_is_null('public', 'groups', 'budget_updated_at', 'budget_updated_at is nullable');
-- 5
SELECT has_table('public', 'group_budget_alerts', 'group_budget_alerts exists');
-- 6
SELECT has_function(
  'public', 'update_group_budget',
  ARRAY['uuid', 'numeric', 'text', 'text', 'smallint[]'],
  'update_group_budget(uuid, numeric, text, text, smallint[]) exists');

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('79600000-0000-4000-8000-000000000001', 'gb-owner@example.com', false),
  ('79600000-0000-4000-8000-000000000002', 'gb-member@example.com', false),
  ('79600000-0000-4000-8000-000000000003', 'gb-former@example.com', false),
  ('79600000-0000-4000-8000-000000000004', 'gb-outsider@example.com', false);

INSERT INTO public.groups (id, name, created_by) VALUES
  ('79610000-0000-4000-8000-000000000001', 'Budget G1', '79600000-0000-4000-8000-000000000001');
INSERT INTO public.groups (id, name, created_by, kind) VALUES
  ('79610000-0000-4000-8000-000000000002', 'Budget G2', '79600000-0000-4000-8000-000000000001', 'oneoff');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('79610000-0000-4000-8000-000000000001', '79600000-0000-4000-8000-000000000002', 'member', 'active'),
  ('79610000-0000-4000-8000-000000000001', '79600000-0000-4000-8000-000000000003', 'member', 'active');

UPDATE public.group_members SET status = 'left', left_at = NOW()
WHERE group_id = '79610000-0000-4000-8000-000000000001'
  AND user_id = '79600000-0000-4000-8000-000000000003';

CREATE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

-- Budget snapshot read without RLS.
CREATE FUNCTION pg_temp.budget(p_group UUID) RETURNS TEXT LANGUAGE sql AS $$
  SELECT COALESCE(budget_amount::text, '-') || '|' || COALESCE(budget_currency, '-') || '|'
    || COALESCE(budget_period, '-') || '|' || (budget_updated_at IS NULL)::text
  FROM public.groups WHERE id = p_group;
$$;

CREATE FUNCTION pg_temp.alerts(p_group UUID) RETURNS TEXT LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(period_key || ':' || threshold::text, ',' ORDER BY period_key, threshold), '')
  FROM public.group_budget_alerts WHERE group_id = p_group;
$$;

-- ---------------------------------------------------------------------------
-- Who may change a budget
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;

SELECT pg_temp.act_as('79600000-0000-4000-8000-000000000003');
-- 7
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 50000, 'INR', 'monthly')$$,
  'P0001', 'Not an active group member',
  'former member: setting a budget is refused');

SELECT pg_temp.act_as('79600000-0000-4000-8000-000000000004');
-- 8
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 50000, 'INR', 'monthly')$$,
  'P0001', 'Not an active group member',
  'non-member: setting a budget is refused');

SELECT pg_temp.act_as('79600000-0000-4000-8000-000000000001');
-- 9
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000002', 50000, 'INR', 'total')$$,
  'P0001', 'budgets are not available for this group',
  'one-off ledger: budgets are refused');

-- Any active member can set one (not only the owner).
SELECT pg_temp.act_as('79600000-0000-4000-8000-000000000002');
SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 50000, 'inr', 'monthly');
RESET ROLE;
-- 10
SELECT is(pg_temp.budget('79610000-0000-4000-8000-000000000001'), '50000.00|INR|monthly|false',
  'active member: budget saved with a save time');

SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('79600000-0000-4000-8000-000000000003');
-- 11
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', NULL, NULL, NULL)$$,
  'P0001', 'Not an active group member',
  'former member: removing a budget is refused');
RESET ROLE;
-- 12
SELECT is(pg_temp.budget('79610000-0000-4000-8000-000000000001'), '50000.00|INR|monthly|false',
  'former member: budget unchanged');

-- ---------------------------------------------------------------------------
-- Validation
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('79600000-0000-4000-8000-000000000002');
-- 13
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 0, 'INR', 'total')$$,
  'P0001', 'budget amount must be more than 0 with at most 2 decimal places', 'zero is refused');
-- 14
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 1000000000.01, 'INR', 'total')$$,
  'P0001', 'budget amount must be more than 0 with at most 2 decimal places', 'above the maximum is refused');
-- 15
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 10.123, 'INR', 'total')$$,
  'P0001', 'budget amount must be more than 0 with at most 2 decimal places', '3 decimals are refused');
-- 16
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 100, 'RUPEES', 'total')$$,
  'P0001', 'budget currency must be a 3-letter currency code', 'bad currency is refused');
-- 17
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 100, 'INR', 'weekly')$$,
  'P0001', 'budget period must be total or monthly', 'bad period is refused');
-- 18
SELECT throws_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 100, 'INR', 'total', ARRAY[50]::smallint[])$$,
  'P0001', 'budget thresholds must be 80 or 100', 'unknown threshold is refused');
RESET ROLE;

-- ---------------------------------------------------------------------------
-- All or nothing (direct writes, as the service role would)
-- ---------------------------------------------------------------------------

-- 19
SELECT throws_ok(
  $$UPDATE public.groups SET budget_currency = NULL WHERE id = '79610000-0000-4000-8000-000000000001'$$,
  '23514', NULL, 'a budget without a currency is refused');
SELECT throws_ok(
  $$UPDATE public.groups SET budget_period = NULL WHERE id = '79610000-0000-4000-8000-000000000001'$$,
  '23514', NULL, 'a budget without a period is refused');
-- 20
SELECT throws_ok(
  $$UPDATE public.groups SET budget_updated_at = NULL WHERE id = '79610000-0000-4000-8000-000000000001'$$,
  '23514', NULL, 'a budget without a save time is refused');
-- 21
SELECT throws_ok(
  $$UPDATE public.groups SET budget_updated_at = NOW() WHERE id = '79610000-0000-4000-8000-000000000002'$$,
  '23514', NULL, 'a save time without a budget is refused');

-- ---------------------------------------------------------------------------
-- Re-arm rules
-- ---------------------------------------------------------------------------

-- Alerts sent this month and last month under the current budget.
INSERT INTO public.group_budget_alerts (group_id, period_key, threshold) VALUES
  ('79610000-0000-4000-8000-000000000001', to_char(timezone('UTC', CURRENT_TIMESTAMP) - interval '1 month', 'YYYY-MM'), 80),
  ('79610000-0000-4000-8000-000000000001', to_char(timezone('UTC', CURRENT_TIMESTAMP), 'YYYY-MM'), 80);
UPDATE public.groups SET budget_updated_at = '2026-12-01T00:00:00Z'
WHERE id = '79610000-0000-4000-8000-000000000001';

-- Same budget again: nothing written, nothing re-armed.
SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('79600000-0000-4000-8000-000000000002');
SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 50000, 'INR', 'monthly');
RESET ROLE;
-- 22
SELECT is(
  (SELECT budget_updated_at FROM public.groups WHERE id = '79610000-0000-4000-8000-000000000001'),
  '2026-12-01T00:00:00Z'::timestamptz,
  'unchanged save: the row is not written');
-- 23
SELECT is(
  (SELECT count(*)::int FROM public.group_budget_alerts WHERE group_id = '79610000-0000-4000-8000-000000000001'),
  2, 'unchanged save: alerts are not re-armed');

-- Changed budget, with spending already past 80% of the new limit.
SET LOCAL ROLE authenticated;
SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 40000, 'INR', 'monthly', ARRAY[80]::smallint[]);
RESET ROLE;
-- 24
SELECT is(pg_temp.alerts('79610000-0000-4000-8000-000000000001'),
  to_char(timezone('UTC', CURRENT_TIMESTAMP), 'YYYY-MM') || ':80',
  'changed save: old alerts cleared, the reached threshold counts as sent for this month');

-- Changed again with nothing reached: both re-armed.
SET LOCAL ROLE authenticated;
SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', 90000, 'INR', 'total');
RESET ROLE;
-- 25
SELECT is(pg_temp.alerts('79610000-0000-4000-8000-000000000001'), '', 'changed save: both alerts re-armed');

-- Remove clears everything, including the save time.
INSERT INTO public.group_budget_alerts (group_id, period_key, threshold) VALUES
  ('79610000-0000-4000-8000-000000000001', 'total', 80);
SET LOCAL ROLE authenticated;
SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', NULL, NULL, NULL);
RESET ROLE;
-- 26
SELECT is(pg_temp.budget('79610000-0000-4000-8000-000000000001'), '-|-|-|true', 'remove: budget cleared');
-- 27
SELECT is(pg_temp.alerts('79610000-0000-4000-8000-000000000001'), '', 'remove: alerts cleared');

-- Removing again (another member got there first) is not an error.
SET LOCAL ROLE authenticated;
-- 28
SELECT lives_ok(
  $$SELECT public.update_group_budget('79610000-0000-4000-8000-000000000001', NULL, NULL, NULL)$$,
  'removing an already removed budget succeeds');

-- ---------------------------------------------------------------------------
-- The alerts table is not for app users
-- ---------------------------------------------------------------------------

-- 29
SELECT throws_ok(
  $$SELECT * FROM public.group_budget_alerts$$,
  '42501', NULL, 'app users cannot read sent alerts');
-- 30
SELECT throws_ok(
  $$INSERT INTO public.group_budget_alerts (group_id, period_key, threshold)
    VALUES ('79610000-0000-4000-8000-000000000001', 'total', 80)$$,
  '42501', NULL, 'app users cannot write sent alerts');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
