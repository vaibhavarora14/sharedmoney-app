-- Budget alert installation bindings (#828). Synthetic data only.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(144);

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

SELECT has_table('public', 'alert_installations', 'installation bindings exist');
SELECT has_table('public', 'budget_alert_runtime_config', 'delivery switch exists');
SELECT has_table('public', 'alert_installation_revoke_ip_counters', 'revoke rate-limit counters exist');

SELECT columns_are(
  'public',
  'alert_installations',
  ARRAY[
    'id', 'installation_id', 'installation_key_hash', 'last_seq', 'user_id',
    'push_token_id', 'binding_ref', 'hint_secret', 'platform', 'alert_contract',
    'confirmed_at', 'revoked_at', 'revoke_reason', 'revoke_window_start',
    'revoke_count', 'created_at', 'updated_at'
  ],
  'alert_installations has exactly the spec columns'
);

SELECT ok(
  (
    SELECT indexdef LIKE 'CREATE UNIQUE INDEX%(push_token_id) WHERE ((user_id IS NOT NULL) AND (revoked_at IS NULL))'
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'alert_installations'
      AND indexname = 'alert_installations_live_push_token_key'
  ),
  'one live binding per push address is a partial unique index'
);
SELECT has_index('public', 'alert_installations', 'alert_installations_live_user_idx', 'live bindings are indexed by account');

SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_runtime_config),
  1,
  'the delivery switch has exactly one row'
);
SELECT is(
  (SELECT delivery_enabled FROM public.budget_alert_runtime_config),
  false,
  'delivery is off by default'
);
SELECT is(
  (SELECT ios_delivery_mode FROM public.budget_alert_runtime_config),
  'silent',
  'iOS starts in silent-push mode'
);
SELECT throws_ok(
  $$ UPDATE public.budget_alert_runtime_config SET ios_delivery_mode = 'banner' $$,
  '23514',
  NULL,
  'ios_delivery_mode accepts only off, silent and nse_filtered'
);
SELECT throws_ok(
  $$ INSERT INTO public.budget_alert_runtime_config (singleton) VALUES (false) $$,
  '23514',
  NULL,
  'the delivery switch stays a single row'
);

SELECT has_function('public', 'bind_alert_installation',
  ARRAY['uuid', 'uuid', 'text', 'bigint', 'text', 'text', 'smallint'], 'bind function exists');
SELECT has_function('public', 'revoke_alert_installation',
  ARRAY['uuid', 'text', 'bigint', 'text', 'integer', 'integer', 'integer'], 'sessionless revoke function exists');
SELECT has_function('public', 'budget_alert_destinations', ARRAY['uuid'], 'destination lookup exists');
SELECT has_function('public', 'budget_alert_destination_current', ARRAY['uuid', 'uuid'], 'final check exists');
SELECT has_function('public', 'cleanup_alert_installations', ARRAY['timestamp with time zone'], 'cleanup exists');
SELECT has_trigger('public', 'push_tokens', 'push_tokens_revoke_alert_installation_trigger',
  'push_tokens carries the binding revoke trigger');
SELECT ok(
  (
    SELECT tgtype & 1 = 1 AND tgtype & 2 = 0 AND tgtype & 16 = 16
    FROM pg_trigger
    WHERE tgrelid = 'public.push_tokens'::regclass
      AND tgname = 'push_tokens_revoke_alert_installation_trigger'
  ),
  'the push_tokens trigger is AFTER UPDATE FOR EACH ROW'
);
SELECT ok(
  (
    SELECT pg_get_triggerdef(oid) LIKE '%WHEN (%old.user_id IS DISTINCT FROM new.user_id%'
       AND pg_get_triggerdef(oid) LIKE '%old.active AND (NOT new.active)%'
    FROM pg_trigger
    WHERE tgrelid = 'public.push_tokens'::regclass
      AND tgname = 'push_tokens_revoke_alert_installation_trigger'
  ),
  'the trigger fires only on an account change or deactivation'
);
SELECT is(
  (
    SELECT array_agg(attname::text ORDER BY attnum)
    FROM pg_attribute
    WHERE attrelid = 'public.push_tokens'::regclass AND attnum > 0 AND NOT attisdropped
  ),
  ARRAY[
    'id', 'user_id', 'expo_push_token', 'platform', 'device_id', 'active',
    'last_error', 'last_seen_at', 'created_at', 'updated_at'
  ]::text[],
  'push_tokens columns are unchanged'
);

-- ---------------------------------------------------------------------------
-- RLS and privileges: no client access
-- ---------------------------------------------------------------------------

SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.alert_installations'::regclass),
  'alert_installations uses row-level security');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.budget_alert_runtime_config'::regclass),
  'budget_alert_runtime_config uses row-level security');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.alert_installation_revoke_ip_counters'::regclass),
  'revoke counters use row-level security');
SELECT is(
  (
    SELECT count(*)::integer FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('alert_installations', 'budget_alert_runtime_config', 'alert_installation_revoke_ip_counters')
  ),
  0,
  'no client policies on the new tables'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM unnest(ARRAY['anon', 'authenticated']) AS r(role_name)
    CROSS JOIN unnest(ARRAY[
      'public.alert_installations',
      'public.budget_alert_runtime_config',
      'public.alert_installation_revoke_ip_counters'
    ]) AS t(table_name)
    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p(priv)
    WHERE has_table_privilege(r.role_name, t.table_name, p.priv)
  ),
  'anon and authenticated hold no privilege on the new tables'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM unnest(ARRAY['anon', 'authenticated']) AS r(role_name)
    CROSS JOIN unnest(ARRAY[
      'public.bind_alert_installation(uuid, uuid, text, bigint, text, text, smallint)',
      'public.revoke_alert_installation(uuid, text, bigint, text, integer, integer, integer)',
      'public.revoke_alert_installations_for_push_token(text, text)',
      'public.revoke_alert_installations_for_user(uuid, text)',
      'public.budget_alert_qualifying_installations(uuid, uuid, uuid, text)',
      'public.budget_alert_destinations(uuid)',
      'public.budget_alert_destination_current(uuid, uuid)',
      'public.revoke_alert_installation_on_push_token_change()',
      'public.cleanup_alert_installations(timestamptz)'
    ]) AS f(signature)
    WHERE has_function_privilege(r.role_name, f.signature, 'EXECUTE')
  ),
  'anon and authenticated cannot execute any new function'
);
SELECT ok(
  has_function_privilege('service_role', 'public.bind_alert_installation(uuid, uuid, text, bigint, text, text, smallint)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.revoke_alert_installation(uuid, text, bigint, text, integer, integer, integer)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.budget_alert_destinations(uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.budget_alert_destination_current(uuid, uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.revoke_alert_installations_for_push_token(text, text)', 'EXECUTE'),
  'the service role can call the service functions'
);
SELECT ok(
  has_table_privilege('service_role', 'public.budget_alert_runtime_config', 'SELECT'),
  'the service role can read the delivery switch'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN (
        'bind_alert_installation', 'revoke_alert_installation',
        'revoke_alert_installations_for_push_token', 'revoke_alert_installations_for_user',
        'budget_alert_qualifying_installations', 'budget_alert_destinations',
        'budget_alert_destination_current', 'revoke_alert_installation_on_push_token_change',
        'cleanup_alert_installations'
      )
      AND NOT ('search_path=""' = ANY (coalesce(proconfig, ARRAY[]::text[])))
  ),
  'every new function pins an empty search_path'
);

SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$ SELECT * FROM public.alert_installations $$,
  '42501',
  NULL,
  'authenticated callers cannot read installations'
);
SELECT throws_ok(
  $$ SELECT * FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000001') $$,
  '42501',
  NULL,
  'authenticated callers cannot list destinations'
);
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$ UPDATE public.budget_alert_runtime_config SET delivery_enabled = true $$,
  '42501',
  NULL,
  'anon cannot flip the delivery switch'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous, deleted_at) VALUES
  ('a8280000-0000-4000-8000-000000000001', 'budget-alert-a@example.com', false, NULL),
  ('a8280000-0000-4000-8000-000000000002', 'budget-alert-b@example.com', false, NULL),
  ('a8280000-0000-4000-8000-000000000003', NULL, false, NULL),
  ('a8280000-0000-4000-8000-000000000004', 'budget-alert-d@example.com', false, now()),
  ('a8280000-0000-4000-8000-000000000005', 'budget-alert-c@example.com', false, NULL);

-- Guest account: inserted as a regular row (the insert trigger needs a
-- guest-start ticket), then marked anonymous.
UPDATE auth.users SET is_anonymous = true
WHERE id = 'a8280000-0000-4000-8000-000000000003';

INSERT INTO public.push_tokens (id, user_id, expo_push_token, platform) VALUES
  ('b8280000-0000-4000-8000-000000000011', 'a8280000-0000-4000-8000-000000000001', 'ExponentPushToken[budget-a-android]', 'android'),
  ('b8280000-0000-4000-8000-000000000012', 'a8280000-0000-4000-8000-000000000001', 'ExponentPushToken[budget-a-ios]', 'ios'),
  ('b8280000-0000-4000-8000-000000000013', 'a8280000-0000-4000-8000-000000000001', 'ExponentPushToken[budget-a-third]', 'android'),
  ('b8280000-0000-4000-8000-000000000021', 'a8280000-0000-4000-8000-000000000002', 'ExponentPushToken[budget-b-android]', 'android'),
  ('b8280000-0000-4000-8000-000000000031', 'a8280000-0000-4000-8000-000000000003', 'ExponentPushToken[budget-guest]', 'android'),
  ('b8280000-0000-4000-8000-000000000041', 'a8280000-0000-4000-8000-000000000004', 'ExponentPushToken[budget-deleted]', 'android');

INSERT INTO public.notification_preferences (user_id, push_enabled, permission_status) VALUES
  ('a8280000-0000-4000-8000-000000000001', true, 'granted'),
  ('a8280000-0000-4000-8000-000000000002', true, 'granted'),
  ('a8280000-0000-4000-8000-000000000005', true, 'granted')
ON CONFLICT (user_id) DO UPDATE SET push_enabled = true, permission_status = 'granted';

CREATE FUNCTION pg_temp.k(p_n integer) RETURNS text LANGUAGE sql IMMUTABLE
  AS $$ SELECT rpad('synthetic-installation-key-' || p_n::text, 43, 'x') $$;
CREATE FUNCTION pg_temp.inst(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT ('c8280000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.ip(p_n integer) RETURNS text LANGUAGE sql IMMUTABLE
  AS $$ SELECT encode(sha256(convert_to('synthetic-ip-' || p_n::text, 'UTF8')), 'hex') $$;

-- ---------------------------------------------------------------------------
-- Bind and confirm
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE first_bind AS
SELECT * FROM public.bind_alert_installation(
  'a8280000-0000-4000-8000-000000000001', pg_temp.inst(1), pg_temp.k(1), 1,
  'ExponentPushToken[budget-a-android]', 'android', 1::smallint
);
SELECT is((SELECT outcome FROM first_bind), 'bound', 'a first bind binds');
SELECT is((SELECT octet_length(hint_secret) FROM first_bind), 32, 'a bind returns a 32-byte hint secret');
SELECT is(
  (SELECT installation_key_hash FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  encode(sha256(convert_to(pg_temp.k(1), 'UTF8')), 'hex'),
  'only the hash of the installation key is stored'
);

CREATE TEMP TABLE first_ref AS
SELECT binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(1);

CREATE TEMP TABLE confirm_1 AS
SELECT * FROM public.bind_alert_installation(
  'a8280000-0000-4000-8000-000000000001', pg_temp.inst(1), pg_temp.k(1), 2,
  'ExponentPushToken[budget-a-android]', 'android', 1::smallint
);
SELECT is((SELECT outcome FROM confirm_1), 'confirmed', 'a repeat bind with the same installation, account and address confirms');
SELECT is((SELECT hint_secret FROM confirm_1), (SELECT hint_secret FROM first_bind), 'confirm keeps the hint secret');
SELECT is(
  (SELECT binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  (SELECT binding_ref FROM first_ref),
  'confirm keeps binding_ref'
);
SELECT is(
  (SELECT last_seq FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  2::bigint,
  'confirm raises last_seq'
);

SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(1), pg_temp.k(1), 2,
    'ExponentPushToken[budget-a-android]', 'android', 1::smallint)),
  'stale_seq',
  'a bind with seq <= last_seq is rejected'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(1), pg_temp.k(99), 9,
    'ExponentPushToken[budget-a-android]', 'android', 1::smallint)),
  'key_mismatch',
  'S20: a wrong installation key is refused'
);
SELECT is(
  (SELECT last_seq FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  2::bigint,
  'S20: a wrong-key bind changes nothing'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000003', pg_temp.inst(3), pg_temp.k(3), 1,
    'ExponentPushToken[budget-guest]', 'android', 1::smallint)),
  'refused',
  'S13: guests cannot bind'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000004', pg_temp.inst(4), pg_temp.k(4), 1,
    'ExponentPushToken[budget-deleted]', 'android', 1::smallint)),
  'refused',
  'S17: deleted accounts cannot bind'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(5), pg_temp.k(5), 1,
    'ExponentPushToken[budget-b-android]', 'android', 1::smallint)),
  'refused',
  'an address owned by another account cannot be bound'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(5), pg_temp.k(5), 1,
    'ExponentPushToken[budget-a-ios]', 'android', 1::smallint)),
  'refused',
  'the declared platform must match the address'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(5), 'short', 1,
    'ExponentPushToken[budget-a-ios]', 'ios', 1::smallint)),
  'invalid',
  'a malformed bind is invalid'
);
SELECT is(
  (SELECT count(*)::integer FROM public.alert_installations
   WHERE installation_id IN (pg_temp.inst(3), pg_temp.inst(4), pg_temp.inst(5))),
  0,
  'S13/S17: refused and invalid binds create no row'
);

-- S15: live address rotation moves the binding; the new binding gets a fresh
-- secret and reference.
CREATE TEMP TABLE moved AS
SELECT * FROM public.bind_alert_installation(
  'a8280000-0000-4000-8000-000000000001', pg_temp.inst(1), pg_temp.k(1), 3,
  'ExponentPushToken[budget-a-third]', 'android', 1::smallint
);
SELECT is((SELECT outcome FROM moved), 'bound', 'S15: address rotation rebinds the installation');
SELECT isnt((SELECT hint_secret FROM moved), (SELECT hint_secret FROM first_bind), 'S15: a rebind rotates the hint secret');
SELECT isnt(
  (SELECT binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  (SELECT binding_ref FROM first_ref),
  'S15: a rebind rotates binding_ref'
);
SELECT is(
  (SELECT push_token_id FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  'b8280000-0000-4000-8000-000000000013'::uuid,
  'S15: the installation now points at the new address'
);

-- S5/S6: a new installation (reinstall) claims the address.
CREATE TEMP TABLE inst2_first AS
SELECT * FROM public.bind_alert_installation(
  'a8280000-0000-4000-8000-000000000001', pg_temp.inst(2), pg_temp.k(2), 1,
  'ExponentPushToken[budget-a-third]', 'android', 1::smallint
);
SELECT is((SELECT outcome FROM inst2_first), 'bound', 'S5: a reinstalled app binds the same address');
SELECT is(
  (SELECT revoke_reason FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  'address_claimed',
  'S5: the old binding on that address is revoked by the claim'
);
SELECT ok(
  (SELECT user_id IS NULL AND hint_secret IS NULL AND revoked_at IS NOT NULL
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  'S5: a revoked binding holds no account and no secret'
);
SELECT is(
  (SELECT count(*)::integer FROM public.alert_installations
   WHERE push_token_id = 'b8280000-0000-4000-8000-000000000013'
     AND user_id IS NOT NULL AND revoked_at IS NULL),
  1,
  'S5: exactly one live binding per address'
);
SELECT throws_ok(
  $$ UPDATE public.alert_installations
     SET user_id = 'a8280000-0000-4000-8000-000000000001',
         push_token_id = 'b8280000-0000-4000-8000-000000000013',
         hint_secret = extensions.gen_random_bytes(32),
         revoked_at = NULL,
         revoke_reason = NULL
     WHERE installation_id = pg_temp.inst(1) $$,
  '23505',
  NULL,
  'S19: the database refuses a second live binding on one address'
);
SELECT throws_ok(
  $$ UPDATE public.alert_installations SET revoked_at = now()
     WHERE installation_id = pg_temp.inst(2) $$,
  '23514',
  NULL,
  'a revoked row must drop its account and secret'
);

SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(1), pg_temp.k(1), 4,
    'ExponentPushToken[budget-a-android]', 'android', 1::smallint)),
  'bound',
  'a revoked installation rebinds with a higher seq'
);
SELECT ok(
  (SELECT revoked_at IS NULL AND revoke_reason IS NULL AND user_id IS NOT NULL
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  'rebinding clears the revoked state'
);

-- S2/S19: the installation switches to account B (sequential form of S19).
CREATE TEMP TABLE inst1_before_switch AS
SELECT hint_secret FROM public.alert_installations WHERE installation_id = pg_temp.inst(1);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000002', pg_temp.inst(1), pg_temp.k(1), 5,
    'ExponentPushToken[budget-b-android]', 'android', 1::smallint)),
  'bound',
  'S2: after a switch the installation binds to account B'
);
SELECT is(
  (SELECT user_id FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  'a8280000-0000-4000-8000-000000000002'::uuid,
  'S19: an installation has one current account'
);
SELECT isnt(
  (SELECT hint_secret FROM public.alert_installations WHERE installation_id = pg_temp.inst(1)),
  (SELECT hint_secret FROM inst1_before_switch),
  'S2: account B gets a new hint secret'
);

-- ---------------------------------------------------------------------------
-- Sessionless revoke
-- ---------------------------------------------------------------------------

SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(98), 50, pg_temp.ip(1), 30, 2, 3600),
  'ok',
  'S20: a wrong-key revoke answers ok'
);
SELECT ok(
  (SELECT user_id IS NOT NULL AND revoked_at IS NULL AND revoke_count = 0 AND last_seq = 1
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(2)),
  'S20: a wrong-key revoke changes nothing and uses no installation budget'
);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(77), pg_temp.k(77), 1, pg_temp.ip(1), 30, 2, 3600),
  'ok',
  'an unknown installation answers ok'
);
SELECT is(
  (SELECT count(*)::integer FROM public.alert_installations WHERE installation_id = pg_temp.inst(77)),
  0,
  'revoking an unknown installation creates no row'
);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(2), 40, pg_temp.ip(1), 30, 2, 3600),
  'ok',
  'S1: a sign-out revoke with the right key answers ok'
);
SELECT ok(
  (SELECT user_id IS NULL AND hint_secret IS NULL AND revoked_at IS NOT NULL
     AND revoke_reason = 'client_revoke' AND last_seq = 40 AND revoke_count = 1
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(2)),
  'S1: a valid revoke unbinds, records client_revoke and raises last_seq'
);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(2), 3, pg_temp.ip(1), 30, 2, 3600),
  'ok',
  'a valid revoke applies whatever the seq'
);
SELECT ok(
  (SELECT last_seq = 40 AND revoke_reason = 'client_revoke' AND revoke_count = 2
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(2)),
  'a lower-seq revoke never lowers last_seq and keeps the first reason'
);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(2), 41, pg_temp.ip(1), 30, 2, 3600),
  'installation_limited',
  'the per-installation revoke limit applies'
);
SELECT is(
  (SELECT revoke_count FROM public.alert_installations WHERE installation_id = pg_temp.inst(2)),
  2::smallint,
  'a limited revoke does not count'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(2), pg_temp.k(2), 40,
    'ExponentPushToken[budget-a-third]', 'android', 1::smallint)),
  'stale_seq',
  'S18: a late bind with a seq at or below the revoke seq is rejected'
);
SELECT ok(
  (SELECT user_id IS NULL FROM public.alert_installations WHERE installation_id = pg_temp.inst(2)),
  'S18: the late bind leaves no live binding'
);
UPDATE public.alert_installations
SET revoke_window_start = now() - interval '2 hours'
WHERE installation_id = pg_temp.inst(2);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(2), 42, pg_temp.ip(1), 30, 2, 3600),
  'ok',
  'the per-installation limit resets after its window'
);
SELECT is(
  (SELECT revoke_count FROM public.alert_installations WHERE installation_id = pg_temp.inst(2)),
  1::smallint,
  'a new window starts the installation count again'
);
SELECT is(
  (SELECT request_count FROM public.alert_installation_revoke_ip_counters WHERE ip_hash = pg_temp.ip(1)),
  6,
  'every revoke request counts against its IP hash'
);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(2), 43, pg_temp.ip(2), 1, 10, 3600),
  'ok',
  'the first request from a new IP passes'
);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(2), 44, pg_temp.ip(2), 1, 10, 3600),
  'ip_limited',
  'the per-IP limit applies before any installation lookup'
);
SELECT is(
  (SELECT last_seq FROM public.alert_installations WHERE installation_id = pg_temp.inst(2)),
  43::bigint,
  'an IP-limited request changes nothing'
);
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(2), pg_temp.k(2), 1, 'not-a-hash', 30, 10, 3600),
  'invalid',
  'a malformed revoke is invalid'
);

-- S27: sign back in on the same phone rotates the secret.
CREATE TEMP TABLE inst2_again AS
SELECT * FROM public.bind_alert_installation(
  'a8280000-0000-4000-8000-000000000001', pg_temp.inst(2), pg_temp.k(2), 50,
  'ExponentPushToken[budget-a-third]', 'android', 1::smallint
);
SELECT is((SELECT outcome FROM inst2_again), 'bound', 'S27: signing in again binds again');
SELECT isnt(
  (SELECT hint_secret FROM inst2_again),
  (SELECT hint_secret FROM inst2_first),
  'S27: signing in again rotates the hint secret'
);

-- ---------------------------------------------------------------------------
-- Older-build registration and account revokes
-- ---------------------------------------------------------------------------

SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(6), pg_temp.k(6), 1,
    'ExponentPushToken[budget-a-ios]', 'ios', 1::smallint)),
  'bound',
  'an iOS installation binds'
);
SELECT is(
  public.revoke_alert_installations_for_push_token('ExponentPushToken[budget-a-ios]', 'old_app_version'),
  1,
  'S25: registering from an older build revokes the binding on that address'
);
SELECT is(
  (SELECT revoke_reason FROM public.alert_installations WHERE installation_id = pg_temp.inst(6)),
  'old_app_version',
  'S25: the revoke is recorded as old_app_version'
);
SELECT is(
  public.revoke_alert_installations_for_push_token('ExponentPushToken[budget-a-ios]', 'old_app_version'),
  0,
  'S25: a repeat older-build registration is a no-op'
);
SELECT is(
  public.revoke_alert_installations_for_push_token('ExponentPushToken[budget-a-ios]', 'client_revoke'),
  0,
  'the push-token revoke accepts only its own reasons'
);
SELECT is(
  public.revoke_alert_installations_for_user('a8280000-0000-4000-8000-000000000001', 'old_app_version'),
  0,
  'the account revoke accepts only account_deleted'
);

-- ---------------------------------------------------------------------------
-- push_tokens trigger
-- ---------------------------------------------------------------------------

SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(6), pg_temp.k(6), 2,
    'ExponentPushToken[budget-a-ios]', 'ios', 1::smallint)),
  'bound',
  'the iOS installation binds again'
);
CREATE TEMP TABLE ios_before AS
SELECT binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(6);

-- The registration upsert used by the notifications function, same account.
SELECT lives_ok(
  $$ INSERT INTO public.push_tokens (user_id, expo_push_token, platform, device_id, active, last_error, last_seen_at)
     VALUES ('a8280000-0000-4000-8000-000000000001', 'ExponentPushToken[budget-a-ios]', 'ios', 'synthetic-device', true, NULL, now())
     ON CONFLICT (expo_push_token) DO UPDATE SET
       user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, device_id = EXCLUDED.device_id,
       active = EXCLUDED.active, last_error = EXCLUDED.last_error, last_seen_at = EXCLUDED.last_seen_at $$,
  'S24: a same-account re-registration still succeeds with the trigger present'
);
SELECT ok(
  (SELECT a.user_id IS NOT NULL AND a.revoked_at IS NULL AND a.binding_ref = b.binding_ref
   FROM public.alert_installations AS a, ios_before AS b WHERE a.installation_id = pg_temp.inst(6)),
  'S24: an unrelated push_tokens update leaves the binding alone'
);

-- Account change on the address through the same upsert.
SELECT lives_ok(
  $$ INSERT INTO public.push_tokens (user_id, expo_push_token, platform, device_id, active, last_error, last_seen_at)
     VALUES ('a8280000-0000-4000-8000-000000000005', 'ExponentPushToken[budget-a-ios]', 'ios', NULL, true, NULL, now())
     ON CONFLICT (expo_push_token) DO UPDATE SET
       user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, device_id = EXCLUDED.device_id,
       active = EXCLUDED.active, last_error = EXCLUDED.last_error, last_seen_at = EXCLUDED.last_seen_at $$,
  'S24: registering the address for another account still succeeds'
);
SELECT ok(
  (SELECT user_id IS NULL AND hint_secret IS NULL AND revoke_reason = 'address_changed'
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(6)),
  'S2: an address that changes account ends its live binding'
);
SELECT is(
  (SELECT user_id FROM public.push_tokens WHERE expo_push_token = 'ExponentPushToken[budget-a-ios]'),
  'a8280000-0000-4000-8000-000000000005'::uuid,
  'S24: the registration itself is unchanged by the trigger'
);

-- Deactivation (sign-out DELETE) ends the binding.
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000002', pg_temp.inst(8), pg_temp.k(8), 1,
    'ExponentPushToken[budget-b-android]', 'android', 1::smallint)),
  'bound',
  'a fresh installation claims account B''s address'
);
UPDATE public.push_tokens SET active = false, last_seen_at = now()
WHERE user_id = 'a8280000-0000-4000-8000-000000000002'
  AND expo_push_token = 'ExponentPushToken[budget-b-android]';
SELECT ok(
  (SELECT user_id IS NULL AND revoke_reason = 'address_changed'
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(8)),
  'S1: deactivating the address at sign-out ends its live binding'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000002', pg_temp.inst(8), pg_temp.k(8), 2,
    'ExponentPushToken[budget-b-android]', 'android', 1::smallint)),
  'refused',
  'an inactive address cannot be bound'
);
UPDATE public.push_tokens SET active = true
WHERE expo_push_token = 'ExponentPushToken[budget-b-android]';
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000002', pg_temp.inst(8), pg_temp.k(8), 3,
    'ExponentPushToken[budget-b-android]', 'android', 1::smallint)),
  'bound',
  'the installation binds once the address is active again'
);

-- The trigger never makes the push_tokens update fail.
ALTER TABLE public.alert_installations
  ADD CONSTRAINT test_force_trigger_failure
  CHECK (revoke_reason IS DISTINCT FROM 'address_changed') NOT VALID;
SELECT lives_ok(
  $$ UPDATE public.push_tokens SET active = false
     WHERE expo_push_token = 'ExponentPushToken[budget-b-android]' $$,
  'S24: the push_tokens update succeeds even when the binding update fails'
);
SELECT is(
  (SELECT active FROM public.push_tokens WHERE expo_push_token = 'ExponentPushToken[budget-b-android]'),
  false,
  'S24: the deactivation itself is kept'
);
ALTER TABLE public.alert_installations DROP CONSTRAINT test_force_trigger_failure;
UPDATE public.push_tokens SET active = true
WHERE expo_push_token = 'ExponentPushToken[budget-b-android]';

-- ---------------------------------------------------------------------------
-- Delivery destinations
-- ---------------------------------------------------------------------------

SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000002')),
  0,
  'S23: no destinations while delivery is off'
);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destination_current(
    (SELECT id FROM public.alert_installations WHERE installation_id = pg_temp.inst(8)),
    (SELECT binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(8)))),
  0,
  'S23: the final check is empty while delivery is off'
);

UPDATE public.budget_alert_runtime_config SET delivery_enabled = true;

-- Account C: 22 Android addresses, each with a live binding confirmed g
-- minutes ago, to exercise the 20-destination cap.
INSERT INTO public.push_tokens (id, user_id, expo_push_token, platform)
SELECT ('d8280000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
       'a8280000-0000-4000-8000-000000000005',
       'ExponentPushToken[budget-c-' || g::text || ']',
       'android'
FROM generate_series(1, 22) AS g;

SELECT is(
  (SELECT count(*)::integer FROM generate_series(1, 22) AS g
   CROSS JOIN LATERAL public.bind_alert_installation(
     'a8280000-0000-4000-8000-000000000005', pg_temp.inst(100 + g), pg_temp.k(100 + g), 1,
     'ExponentPushToken[budget-c-' || g::text || ']', 'android', 1::smallint) AS b
   WHERE b.outcome = 'bound'),
  22,
  'S10: several phones on one account bind independently'
);
UPDATE public.alert_installations AS a
SET confirmed_at = now() - make_interval(mins => g.g)
FROM generate_series(1, 22) AS g(g)
WHERE a.installation_id = pg_temp.inst(100 + g.g);

CREATE TEMP TABLE cap_before AS SELECT destination_cap_hits FROM public.budget_alert_runtime_config;
CREATE TEMP TABLE c_dest AS SELECT * FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000005');
SELECT is((SELECT count(*)::integer FROM c_dest), 20, 'destinations are capped at 20');
SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM c_dest d JOIN public.alert_installations a ON a.id = d.binding_id
    WHERE a.installation_id IN (pg_temp.inst(121), pg_temp.inst(122))
  ),
  'the cap keeps the most recently confirmed installations'
);
SELECT is(
  (SELECT destination_cap_hits FROM public.budget_alert_runtime_config),
  (SELECT destination_cap_hits + 1 FROM cap_before),
  'going over the cap increments the anonymous counter'
);
SELECT ok(
  (SELECT bool_and(octet_length(hint_secret) = 32 AND platform = 'android' AND alert_contract = 1) FROM c_dest),
  'each destination carries its own secret, platform and contract'
);
SELECT is(
  (SELECT count(DISTINCT hint_secret)::integer FROM c_dest),
  20,
  'S10: every phone has a distinct hint secret'
);

-- S10: signing out on one phone leaves the other bound.
SELECT is(
  public.revoke_alert_installation(pg_temp.inst(103), pg_temp.k(103), 2, pg_temp.ip(3), 30, 10, 3600),
  'ok',
  'S10: phone 1 revokes'
);
SELECT ok(
  (SELECT user_id IS NOT NULL AND revoked_at IS NULL
   FROM public.alert_installations WHERE installation_id = pg_temp.inst(104)),
  'S10: phone 2 stays bound'
);

UPDATE public.alert_installations
SET user_id = NULL, hint_secret = NULL, revoked_at = now(), revoke_reason = 'client_revoke'
WHERE installation_id IN (SELECT pg_temp.inst(100 + g) FROM generate_series(3, 22) AS g);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000005')),
  2,
  'revoked installations are not destinations'
);

UPDATE public.alert_installations SET confirmed_at = now() - interval '15 days'
WHERE installation_id = pg_temp.inst(101);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000005')),
  1,
  'S16: an installation unconfirmed for 14 days is not a destination'
);
UPDATE public.alert_installations SET confirmed_at = now() - interval '13 days 23 hours'
WHERE installation_id = pg_temp.inst(101);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000005')),
  2,
  'S16: an installation confirmed inside 14 days is a destination'
);

UPDATE public.notification_preferences SET push_enabled = false
WHERE user_id = 'a8280000-0000-4000-8000-000000000005';
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000005')),
  0,
  'S14: push turned off in the app means no destinations'
);
UPDATE public.notification_preferences SET push_enabled = true, permission_status = 'denied'
WHERE user_id = 'a8280000-0000-4000-8000-000000000005';
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000005')),
  0,
  'S14: revoked OS permission means no destinations'
);
UPDATE public.notification_preferences SET permission_status = 'granted'
WHERE user_id = 'a8280000-0000-4000-8000-000000000005';

UPDATE public.push_tokens SET user_id = 'a8280000-0000-4000-8000-000000000002'
WHERE expo_push_token = 'ExponentPushToken[budget-c-2]';
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000005')),
  1,
  'an address that moves to another account stops being a destination'
);

-- iOS delivery mode filtering on account A (which also has Android inst 2).
INSERT INTO public.push_tokens (id, user_id, expo_push_token, platform)
VALUES ('b8280000-0000-4000-8000-000000000014', 'a8280000-0000-4000-8000-000000000001',
        'ExponentPushToken[budget-a-ios-2]', 'ios');
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(9), pg_temp.k(9), 1,
    'ExponentPushToken[budget-a-ios-2]', 'ios', 1::smallint)),
  'bound',
  'an iOS installation binds on account A'
);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000001') WHERE platform = 'ios'),
  1,
  'S32: iOS is a destination in silent mode'
);
UPDATE public.budget_alert_runtime_config SET ios_delivery_mode = 'off';
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000001') WHERE platform = 'ios'),
  0,
  'S23: iOS delivery mode off removes iOS destinations'
);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000001') WHERE platform = 'android'),
  1,
  'S23: iOS mode off leaves Android destinations'
);
UPDATE public.budget_alert_runtime_config SET ios_delivery_mode = 'silent';
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(9), pg_temp.k(9), 2,
    'ExponentPushToken[budget-a-ios-2]', 'ios', 2::smallint)),
  'confirmed',
  'a confirm can raise the declared contract'
);
SELECT is(
  (SELECT alert_contract FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000001') WHERE platform = 'ios'),
  2::smallint,
  'S38: a contract 2 phone is still a destination in silent mode'
);

-- Guests and deleted accounts never get destinations even with a stray row.
UPDATE auth.users SET deleted_at = now() WHERE id = 'a8280000-0000-4000-8000-000000000001';
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000001')),
  0,
  'S17: a deleted account has no destinations'
);
UPDATE auth.users SET deleted_at = NULL WHERE id = 'a8280000-0000-4000-8000-000000000001';
UPDATE auth.users SET is_anonymous = true WHERE id = 'a8280000-0000-4000-8000-000000000001';
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000001')),
  0,
  'S13: a guest account has no destinations'
);
UPDATE auth.users SET is_anonymous = false WHERE id = 'a8280000-0000-4000-8000-000000000001';

-- Final per-installation check.
CREATE TEMP TABLE ios_live AS
SELECT id, binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(9);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destination_current(
    (SELECT id FROM ios_live), (SELECT binding_ref FROM ios_live))),
  1,
  'the final check passes for a current binding'
);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destination_current(
    (SELECT id FROM ios_live), gen_random_uuid())),
  0,
  'S36: the final check fails for a rotated binding_ref'
);
SELECT is(
  (SELECT outcome FROM public.bind_alert_installation(
    'a8280000-0000-4000-8000-000000000001', pg_temp.inst(10), pg_temp.k(10), 1,
    'ExponentPushToken[budget-a-ios-2]', 'ios', 1::smallint)),
  'bound',
  'another installation claims the iOS address'
);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destination_current(
    (SELECT id FROM ios_live), (SELECT binding_ref FROM ios_live))),
  0,
  'S36: the final check fails once the address was claimed'
);

CREATE TEMP TABLE android_live AS
SELECT id, binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(2);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destination_current(
    (SELECT id FROM android_live), (SELECT binding_ref FROM android_live))),
  1,
  'S8: an alert reserved for A passes the check before the switch'
);
UPDATE public.push_tokens SET user_id = 'a8280000-0000-4000-8000-000000000002'
WHERE expo_push_token = 'ExponentPushToken[budget-a-third]';
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destination_current(
    (SELECT id FROM android_live), (SELECT binding_ref FROM android_live))),
  0,
  'S8: after the switch to B the final check fails'
);

UPDATE public.budget_alert_runtime_config SET delivery_enabled = false;
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destination_current(
    (SELECT id FROM public.alert_installations WHERE installation_id = pg_temp.inst(10)),
    (SELECT binding_ref FROM public.alert_installations WHERE installation_id = pg_temp.inst(10)))),
  0,
  'S23: switching delivery off empties the final check'
);

-- ---------------------------------------------------------------------------
-- Cleanup
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE live_before_cleanup AS
SELECT installation_id FROM public.alert_installations WHERE user_id IS NOT NULL AND revoked_at IS NULL;
SELECT is(
  public.cleanup_alert_installations(now()),
  0,
  'cleanup removes nothing that is recent'
);
SELECT ok(
  public.cleanup_alert_installations(now() + interval '31 days') > 0,
  'cleanup removes revoked installations after 30 days'
);
SELECT is(
  (SELECT count(*)::integer FROM public.alert_installations WHERE revoked_at IS NOT NULL OR user_id IS NULL),
  0,
  'no revoked or unbound installation survives 30 days'
);
SELECT is(
  (SELECT count(*)::integer FROM public.alert_installations a JOIN live_before_cleanup l USING (installation_id)),
  (SELECT count(*)::integer FROM live_before_cleanup),
  'live installations survive the 30-day sweep'
);
SELECT is(
  (SELECT count(*)::integer FROM public.alert_installation_revoke_ip_counters),
  0,
  'revoke counters older than a day are removed'
);
SELECT ok(
  public.cleanup_alert_installations(now() + interval '91 days') > 0,
  'cleanup removes installations unconfirmed for 90 days'
);
SELECT is(
  (SELECT count(*)::integer FROM public.alert_installations),
  0,
  'no installation unconfirmed for 90 days survives'
);

-- ---------------------------------------------------------------------------
-- S11: an older build that never binds keeps registering normally.
-- ---------------------------------------------------------------------------

SELECT lives_ok(
  $$ INSERT INTO public.push_tokens (user_id, expo_push_token, platform, device_id, active, last_error, last_seen_at)
     VALUES ('a8280000-0000-4000-8000-000000000002', 'ExponentPushToken[budget-old-client]', 'android', NULL, true, NULL, now())
     ON CONFLICT (expo_push_token) DO UPDATE SET
       user_id = EXCLUDED.user_id, active = EXCLUDED.active, last_seen_at = EXCLUDED.last_seen_at $$,
  'S11: an older build registers a push address as before'
);
SELECT lives_ok(
  $$ UPDATE public.push_tokens SET active = false
     WHERE expo_push_token = 'ExponentPushToken[budget-old-client]' $$,
  'S11: an older build signs out as before'
);
SELECT is(
  public.revoke_alert_installations_for_push_token('ExponentPushToken[budget-old-client]', 'old_app_version'),
  0,
  'S11: the older-build revoke is a no-op when nothing is bound'
);
SELECT is(
  (SELECT count(*)::integer FROM public.budget_alert_destinations('a8280000-0000-4000-8000-000000000002')),
  0,
  'S11: an account with no binding has no budget destinations'
);

SELECT * FROM finish();
ROLLBACK;
