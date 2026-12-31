-- Budget alert installation bindings (#828).
--
-- Additive only: three new service-role tables, their indexes and timestamp
-- triggers, service-role functions, an AFTER UPDATE trigger on push_tokens and
-- a guarded daily cleanup schedule. No existing column, row, constraint or
-- policy changes and no backfill.
--
-- Older app versions never call the new actions, so they never get a binding
-- and never receive budget alerts. Delivery stays off until an operator sets
-- budget_alert_runtime_config.delivery_enabled = true.
--
-- Undo: supabase/manual/budget_alert_installations_rollback.sql.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.alert_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL UNIQUE,
  -- SHA-256 hex of the installation key held only by the phone.
  installation_key_hash text NOT NULL
    CHECK (installation_key_hash ~ '^[0-9a-f]{64}$'),
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  push_token_id uuid REFERENCES public.push_tokens(id) ON DELETE SET NULL,
  -- Server-only binding version. Never sent to the phone or in an alert.
  binding_ref uuid NOT NULL DEFAULT gen_random_uuid(),
  hint_secret bytea CHECK (hint_secret IS NULL OR octet_length(hint_secret) = 32),
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  alert_contract smallint NOT NULL CHECK (alert_contract >= 1),
  confirmed_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text CHECK (
    revoke_reason IS NULL OR revoke_reason IN (
      'client_revoke',
      'address_claimed',
      'address_changed',
      'old_app_version',
      'device_not_registered',
      'account_deleted'
    )
  ),
  revoke_window_start timestamptz,
  revoke_count smallint NOT NULL DEFAULT 0 CHECK (revoke_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A revoked row carries no account and no secret.
  CONSTRAINT alert_installations_revoked_is_unbound CHECK (
    revoked_at IS NULL OR (user_id IS NULL AND hint_secret IS NULL)
  )
);

COMMENT ON TABLE public.alert_installations IS
  'Budget alert installation bindings (#828). Service role only. One current account per installation; one live binding per push address.';

-- One live binding per push address.
CREATE UNIQUE INDEX alert_installations_live_push_token_key
  ON public.alert_installations (push_token_id)
  WHERE user_id IS NOT NULL AND revoked_at IS NULL;

CREATE INDEX alert_installations_live_user_idx
  ON public.alert_installations (user_id)
  WHERE user_id IS NOT NULL AND revoked_at IS NULL;

-- Keeps ON DELETE SET NULL from push_tokens off a full scan.
CREATE INDEX alert_installations_push_token_idx
  ON public.alert_installations (push_token_id);

CREATE TRIGGER alert_installations_updated_at_trigger
  BEFORE UPDATE ON public.alert_installations
  FOR EACH ROW EXECUTE FUNCTION public.update_notification_timestamp();

-- Delivery switch. Read on every send; a failed read means skip.
CREATE TABLE public.budget_alert_runtime_config (
  singleton boolean PRIMARY KEY DEFAULT true,
  delivery_enabled boolean NOT NULL DEFAULT false,
  ios_delivery_mode text NOT NULL DEFAULT 'silent'
    CHECK (ios_delivery_mode IN ('off', 'silent', 'nse_filtered')),
  -- Anonymous aggregate: times an account had more qualifying installations
  -- than the destination cap. Holds no account or installation reference.
  destination_cap_hits bigint NOT NULL DEFAULT 0 CHECK (destination_cap_hits >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_alert_runtime_config_singleton CHECK (singleton)
);

INSERT INTO public.budget_alert_runtime_config (singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

CREATE TRIGGER budget_alert_runtime_config_updated_at_trigger
  BEFORE UPDATE ON public.budget_alert_runtime_config
  FOR EACH ROW EXECUTE FUNCTION public.update_notification_timestamp();

-- Per-IP counters for the sessionless revoke endpoint (salted IP hash only).
CREATE TABLE public.alert_installation_revoke_ip_counters (
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (ip_hash, window_start)
);

CREATE INDEX alert_installation_revoke_ip_counters_window_idx
  ON public.alert_installation_revoke_ip_counters (window_start);

ALTER TABLE public.alert_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_alert_runtime_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_installation_revoke_ip_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.alert_installations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.budget_alert_runtime_config FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.alert_installation_revoke_ip_counters FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Bind / confirm
-- ---------------------------------------------------------------------------
-- Outcomes: bound | confirmed | refused | key_mismatch | stale_seq | conflict |
-- invalid. Only bound and confirmed return a hint_secret. A key mismatch or a
-- stale sequence changes nothing on the row.

CREATE OR REPLACE FUNCTION public.bind_alert_installation(
  p_user_id uuid,
  p_installation_id uuid,
  p_installation_key text,
  p_seq bigint,
  p_push_token text,
  p_platform text,
  p_alert_contract smallint
)
RETURNS TABLE (outcome text, hint_secret bytea)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_token_id uuid;
  v_token_user uuid;
  v_token_active boolean;
  v_token_platform text;
  v_key_hash text;
  v_row_id uuid;
  v_row_key_hash text;
  v_row_last_seq bigint;
  v_row_user uuid;
  v_row_token uuid;
  v_row_revoked timestamptz;
  v_row_secret bytea;
  v_secret bytea;
BEGIN
  IF p_user_id IS NULL
    OR p_installation_id IS NULL
    OR p_seq IS NULL OR p_seq < 1
    OR p_platform IS NULL OR p_platform NOT IN ('ios', 'android')
    OR p_alert_contract IS NULL OR p_alert_contract < 1
    OR p_installation_key IS NULL
    OR char_length(p_installation_key) NOT BETWEEN 32 AND 256
    OR p_push_token IS NULL
  THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::bytea;
    RETURN;
  END IF;

  -- Guests and deleted accounts never bind.
  PERFORM 1
  FROM auth.users AS u
  WHERE u.id = p_user_id
    AND u.deleted_at IS NULL
    AND NOT coalesce(u.is_anonymous, false);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::text, NULL::bytea;
    RETURN;
  END IF;

  -- Share lock: the address cannot move to another account mid-bind.
  SELECT t.id, t.user_id, t.active, t.platform
  INTO v_token_id, v_token_user, v_token_active, v_token_platform
  FROM public.push_tokens AS t
  WHERE t.expo_push_token = p_push_token
  FOR SHARE;
  IF v_token_id IS NULL
    OR v_token_user IS DISTINCT FROM p_user_id
    OR NOT v_token_active
    OR v_token_platform IS DISTINCT FROM p_platform
  THEN
    RETURN QUERY SELECT 'refused'::text, NULL::bytea;
    RETURN;
  END IF;

  v_key_hash := encode(sha256(convert_to(p_installation_key, 'UTF8')), 'hex');

  INSERT INTO public.alert_installations (
    installation_id, installation_key_hash, last_seq, platform, alert_contract
  )
  VALUES (p_installation_id, v_key_hash, 0, p_platform, p_alert_contract)
  ON CONFLICT (installation_id) DO NOTHING;

  SELECT a.id, a.installation_key_hash, a.last_seq, a.user_id, a.push_token_id,
         a.revoked_at, a.hint_secret
  INTO v_row_id, v_row_key_hash, v_row_last_seq, v_row_user, v_row_token,
       v_row_revoked, v_row_secret
  FROM public.alert_installations AS a
  WHERE a.installation_id = p_installation_id
  FOR UPDATE;

  IF v_row_key_hash IS DISTINCT FROM v_key_hash THEN
    RETURN QUERY SELECT 'key_mismatch'::text, NULL::bytea;
    RETURN;
  END IF;

  IF p_seq <= v_row_last_seq THEN
    RETURN QUERY SELECT 'stale_seq'::text, NULL::bytea;
    RETURN;
  END IF;

  -- Confirm: same installation, account and address. Keep binding_ref and
  -- hint_secret; refresh confirmed_at and the declared contract.
  IF v_row_user = p_user_id
    AND v_row_token = v_token_id
    AND v_row_revoked IS NULL
    AND v_row_secret IS NOT NULL
  THEN
    UPDATE public.alert_installations AS a
    SET last_seq = p_seq,
        confirmed_at = now(),
        alert_contract = p_alert_contract,
        platform = p_platform
    WHERE a.id = v_row_id
    RETURNING a.hint_secret INTO v_secret;

    RETURN QUERY SELECT 'confirmed'::text, v_secret;
    RETURN;
  END IF;

  -- Bind: revoke any other live binding on this address, then take it with a
  -- fresh binding_ref and hint_secret.
  BEGIN
    UPDATE public.alert_installations AS o
    SET user_id = NULL,
        hint_secret = NULL,
        revoked_at = now(),
        revoke_reason = 'address_claimed',
        binding_ref = gen_random_uuid()
    WHERE o.push_token_id = v_token_id
      AND o.id <> v_row_id
      AND o.user_id IS NOT NULL
      AND o.revoked_at IS NULL;

    UPDATE public.alert_installations AS a
    SET user_id = p_user_id,
        push_token_id = v_token_id,
        binding_ref = gen_random_uuid(),
        hint_secret = extensions.gen_random_bytes(32),
        platform = p_platform,
        alert_contract = p_alert_contract,
        last_seq = p_seq,
        confirmed_at = now(),
        revoked_at = NULL,
        revoke_reason = NULL
    WHERE a.id = v_row_id
    RETURNING a.hint_secret INTO v_secret;
  EXCEPTION
    WHEN unique_violation THEN
      -- Another installation took this address at the same moment.
      RETURN QUERY SELECT 'conflict'::text, NULL::bytea;
      RETURN;
  END;

  RETURN QUERY SELECT 'bound'::text, v_secret;
END;
$$;

COMMENT ON FUNCTION public.bind_alert_installation(uuid, uuid, text, bigint, text, text, smallint) IS
  'Binds or confirms a budget alert installation for p_user_id (#828). A repeat with the same installation, account and address is a confirm: binding_ref and hint_secret are kept.';

-- ---------------------------------------------------------------------------
-- Sessionless revoke
-- ---------------------------------------------------------------------------
-- Outcomes: ok | ip_limited | installation_limited | invalid. "ok" is returned
-- whether or not the installation exists or the key matches. The per-IP
-- counter is checked first; the per-installation counter moves only on a
-- matching key, so wrong-key requests cannot use up a real revoke.

CREATE OR REPLACE FUNCTION public.revoke_alert_installation(
  p_installation_id uuid,
  p_installation_key text,
  p_seq bigint,
  p_ip_hash text,
  p_max_per_ip integer,
  p_max_per_installation integer,
  p_window_seconds integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window_start timestamptz;
  v_ip_count integer;
  v_row_id uuid;
  v_row_key_hash text;
  v_row_window timestamptz;
  v_row_count smallint;
BEGIN
  IF p_installation_id IS NULL
    OR p_installation_key IS NULL
    OR char_length(p_installation_key) NOT BETWEEN 32 AND 256
    OR p_seq IS NULL OR p_seq < 1
    OR p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$'
    OR p_max_per_ip IS NULL OR p_max_per_ip < 1
    OR p_max_per_installation IS NULL OR p_max_per_installation < 1
    OR p_max_per_installation > 32767
    OR p_window_seconds IS NULL OR p_window_seconds < 1
  THEN
    RETURN 'invalid';
  END IF;

  v_window_start := to_timestamp(
    floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds
  );

  INSERT INTO public.alert_installation_revoke_ip_counters AS c (
    ip_hash, window_start, request_count
  )
  VALUES (p_ip_hash, v_window_start, 1)
  ON CONFLICT (ip_hash, window_start)
  DO UPDATE SET request_count = c.request_count + 1
  RETURNING c.request_count INTO v_ip_count;

  IF v_ip_count > p_max_per_ip THEN
    RETURN 'ip_limited';
  END IF;

  SELECT a.id, a.installation_key_hash, a.revoke_window_start, a.revoke_count
  INTO v_row_id, v_row_key_hash, v_row_window, v_row_count
  FROM public.alert_installations AS a
  WHERE a.installation_id = p_installation_id
  FOR UPDATE;

  IF v_row_id IS NULL
    OR v_row_key_hash IS DISTINCT FROM
      encode(sha256(convert_to(p_installation_key, 'UTF8')), 'hex')
  THEN
    RETURN 'ok';
  END IF;

  IF v_row_window IS NULL
    OR v_row_window <= now() - make_interval(secs => p_window_seconds)
  THEN
    v_row_window := now();
    v_row_count := 0;
  END IF;

  IF v_row_count >= p_max_per_installation THEN
    RETURN 'installation_limited';
  END IF;

  -- A valid-key revoke applies regardless of sequence and raises last_seq.
  UPDATE public.alert_installations AS a
  SET revoke_window_start = v_row_window,
      revoke_count = v_row_count + 1,
      last_seq = greatest(a.last_seq, p_seq),
      user_id = NULL,
      hint_secret = NULL,
      revoked_at = coalesce(a.revoked_at, now()),
      revoke_reason = coalesce(a.revoke_reason, 'client_revoke'),
      binding_ref = gen_random_uuid()
  WHERE a.id = v_row_id;

  RETURN 'ok';
END;
$$;

COMMENT ON FUNCTION public.revoke_alert_installation(uuid, text, bigint, text, integer, integer, integer) IS
  'Sessionless whole-installation revoke with key proof (#828). Answers ok whether or not the installation exists or the key matches.';

-- ---------------------------------------------------------------------------
-- Server-side revokes (older-build registration, account deletion)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.revoke_alert_installations_for_push_token(
  p_push_token text,
  p_reason text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_push_token IS NULL
    OR p_reason IS NULL
    OR p_reason NOT IN ('old_app_version', 'device_not_registered', 'address_changed')
  THEN
    RETURN 0;
  END IF;

  UPDATE public.alert_installations AS a
  SET user_id = NULL,
      hint_secret = NULL,
      revoked_at = now(),
      revoke_reason = p_reason,
      binding_ref = gen_random_uuid()
  FROM public.push_tokens AS t
  WHERE t.expo_push_token = p_push_token
    AND a.push_token_id = t.id
    AND a.user_id IS NOT NULL
    AND a.revoked_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_alert_installations_for_user(
  p_user_id uuid,
  p_reason text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_user_id IS NULL OR p_reason IS NULL OR p_reason NOT IN ('account_deleted') THEN
    RETURN 0;
  END IF;

  UPDATE public.alert_installations AS a
  SET user_id = NULL,
      hint_secret = NULL,
      revoked_at = now(),
      revoke_reason = p_reason,
      binding_ref = gen_random_uuid()
  WHERE a.user_id = p_user_id
    AND a.revoked_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- Delivery destinations
-- ---------------------------------------------------------------------------
-- Shared filter for conditions 1-6 of the server delivery rule. Internal only:
-- never granted to any API role.

CREATE OR REPLACE FUNCTION public.budget_alert_qualifying_installations(
  p_user_id uuid,
  p_binding_id uuid,
  p_binding_ref uuid,
  p_ios_delivery_mode text
)
RETURNS TABLE (
  binding_id uuid,
  binding_ref uuid,
  hint_secret bytea,
  push_token text,
  platform text,
  alert_contract smallint,
  confirmed_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT a.id, a.binding_ref, a.hint_secret, t.expo_push_token, a.platform,
         a.alert_contract, a.confirmed_at
  FROM public.alert_installations AS a
  JOIN public.push_tokens AS t ON t.id = a.push_token_id
  JOIN auth.users AS u ON u.id = a.user_id
  JOIN public.notification_preferences AS p ON p.user_id = a.user_id
  WHERE (p_user_id IS NOT NULL OR p_binding_id IS NOT NULL)
    AND (p_user_id IS NULL OR a.user_id = p_user_id)
    AND (p_binding_id IS NULL OR (a.id = p_binding_id AND a.binding_ref = p_binding_ref))
    -- 1. live binding
    AND a.user_id IS NOT NULL
    AND a.revoked_at IS NULL
    AND a.hint_secret IS NOT NULL
    -- 2. active address owned by the same account
    AND t.active
    AND t.user_id = a.user_id
    AND t.platform = a.platform
    -- 3. confirmed within 14 days
    AND a.confirmed_at IS NOT NULL
    AND a.confirmed_at >= now() - interval '14 days'
    -- 4. supported contract; iOS follows ios_delivery_mode
    AND a.alert_contract >= 1
    AND (
      a.platform = 'android'
      OR (a.platform = 'ios' AND p_ios_delivery_mode IN ('silent', 'nse_filtered'))
    )
    -- 5. existing notification preference on with granted permission
    AND p.push_enabled
    AND p.permission_status = 'granted'
    -- 6. not a guest and not deleted
    AND u.deleted_at IS NULL
    AND NOT coalesce(u.is_anonymous, false);
$$;

CREATE OR REPLACE FUNCTION public.budget_alert_destinations(p_user_id uuid)
RETURNS TABLE (
  binding_id uuid,
  binding_ref uuid,
  hint_secret bytea,
  push_token text,
  platform text,
  alert_contract smallint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_enabled boolean;
  v_mode text;
  v_total integer;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  SELECT c.delivery_enabled, c.ios_delivery_mode
  INTO v_enabled, v_mode
  FROM public.budget_alert_runtime_config AS c
  WHERE c.singleton;
  IF v_enabled IS NOT TRUE THEN
    RETURN;
  END IF;

  SELECT count(*) INTO v_total
  FROM public.budget_alert_qualifying_installations(p_user_id, NULL, NULL, v_mode);

  IF v_total > 20 THEN
    BEGIN
      UPDATE public.budget_alert_runtime_config AS c
      SET destination_cap_hits = c.destination_cap_hits + 1
      WHERE c.singleton;
    EXCEPTION
      WHEN OTHERS THEN
        NULL; -- the counter never blocks delivery lookup
    END;
  END IF;

  RETURN QUERY
  SELECT q.binding_id, q.binding_ref, q.hint_secret, q.push_token, q.platform,
         q.alert_contract
  FROM public.budget_alert_qualifying_installations(p_user_id, NULL, NULL, v_mode) AS q
  ORDER BY q.confirmed_at DESC, q.binding_id
  LIMIT 20;
END;
$$;

COMMENT ON FUNCTION public.budget_alert_destinations(uuid) IS
  'Every qualifying budget alert installation for one account, newest confirmation first, capped at 20 (#828). Empty while delivery_enabled is false.';

CREATE OR REPLACE FUNCTION public.budget_alert_destination_current(
  p_binding_id uuid,
  p_binding_ref uuid
)
RETURNS TABLE (
  binding_id uuid,
  binding_ref uuid,
  hint_secret bytea,
  push_token text,
  platform text,
  alert_contract smallint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_enabled boolean;
  v_mode text;
BEGIN
  IF p_binding_id IS NULL OR p_binding_ref IS NULL THEN
    RETURN;
  END IF;

  SELECT c.delivery_enabled, c.ios_delivery_mode
  INTO v_enabled, v_mode
  FROM public.budget_alert_runtime_config AS c
  WHERE c.singleton;
  IF v_enabled IS NOT TRUE THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT q.binding_id, q.binding_ref, q.hint_secret, q.push_token, q.platform,
         q.alert_contract
  FROM public.budget_alert_qualifying_installations(NULL, p_binding_id, p_binding_ref, v_mode) AS q
  LIMIT 1;
END;
$$;

COMMENT ON FUNCTION public.budget_alert_destination_current(uuid, uuid) IS
  'Final per-installation check before handoff (#828). Empty when any delivery condition fails or binding_ref changed.';

-- ---------------------------------------------------------------------------
-- push_tokens: an address that changes account or is deactivated ends its
-- live binding. Single guarded update; never raises.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.revoke_alert_installation_on_push_token_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    UPDATE public.alert_installations AS a
    SET user_id = NULL,
        hint_secret = NULL,
        revoked_at = now(),
        revoke_reason = 'address_changed',
        binding_ref = gen_random_uuid()
    WHERE a.push_token_id = NEW.id
      AND a.user_id IS NOT NULL
      AND a.revoked_at IS NULL;
  EXCEPTION
    WHEN OTHERS THEN
      -- Push registration must never fail here. The binding still ends at
      -- send time (address owner check) or by the confirmation window.
      RAISE WARNING 'budget alert binding revoke skipped (%)', SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

CREATE TRIGGER push_tokens_revoke_alert_installation_trigger
  AFTER UPDATE ON public.push_tokens
  FOR EACH ROW
  WHEN (
    OLD.user_id IS DISTINCT FROM NEW.user_id
    OR (OLD.active AND NOT NEW.active)
  )
  EXECUTE FUNCTION public.revoke_alert_installation_on_push_token_change();

-- ---------------------------------------------------------------------------
-- Daily cleanup
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cleanup_alert_installations(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_installations integer;
  v_counters integer;
BEGIN
  DELETE FROM public.alert_installations AS a
  WHERE (
      (a.user_id IS NULL OR a.revoked_at IS NOT NULL)
      AND a.updated_at < p_now - interval '30 days'
    )
    OR coalesce(a.confirmed_at, a.created_at) < p_now - interval '90 days';
  GET DIAGNOSTICS v_installations = ROW_COUNT;

  DELETE FROM public.alert_installation_revoke_ip_counters AS c
  WHERE c.window_start < p_now - interval '1 day';
  GET DIAGNOSTICS v_counters = ROW_COUNT;

  RETURN v_installations + v_counters;
END;
$$;

COMMENT ON FUNCTION public.cleanup_alert_installations(timestamptz) IS
  'Deletes unbound or revoked budget alert installations after 30 days, installations unconfirmed for 90 days and revoke counters older than one day (#828). Scheduled daily at 22:45 UTC via pg_cron when available.';

-- ---------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.bind_alert_installation(uuid, uuid, text, bigint, text, text, smallint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_alert_installation(uuid, text, bigint, text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_alert_installations_for_push_token(text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_alert_installations_for_user(uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.budget_alert_qualifying_installations(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.budget_alert_destinations(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.budget_alert_destination_current(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_alert_installation_on_push_token_change()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.cleanup_alert_installations(timestamptz)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.bind_alert_installation(uuid, uuid, text, bigint, text, text, smallint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_alert_installation(uuid, text, bigint, text, integer, integer, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_alert_installations_for_push_token(text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_alert_installations_for_user(uuid, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.budget_alert_destinations(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.budget_alert_destination_current(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_alert_installations(timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- Schedule (guarded: skipped where pg_cron is unavailable)
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL
    AND to_regprocedure('cron.unschedule(bigint)') IS NOT NULL
    AND to_regclass('cron.job') IS NOT NULL
  THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'cleanup-alert-installations';

    PERFORM cron.schedule(
      'cleanup-alert-installations',
      '45 22 * * *',
      'SELECT public.cleanup_alert_installations();'
    );
  END IF;
END
$$;
