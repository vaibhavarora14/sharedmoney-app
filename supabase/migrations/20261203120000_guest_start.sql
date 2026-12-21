-- Server-side guest start (#524). The guest-start Edge Function verifies a
-- Cloudflare Turnstile token, then reserves a slot here and mints the
-- anonymous session itself.
--
-- Inert until launch:
--   * guest_runtime_config.start_enabled defaults false. While false,
--     guest-start returns 404 and reserve_guest_start issues no tickets.
--   * Nothing here changes hosted Auth settings. "Allow anonymous sign-ins"
--     and captcha stay as they are.
--
-- Bot gate: once anonymous sign-ins are on, POST /auth/v1/signup with no
-- email is public. The BEFORE INSERT trigger below rejects any new
-- anonymous auth.users row that does not carry a single-use ticket issued
-- by reserve_guest_start, so the public endpoint cannot skip Turnstile or
-- the rate limits. Non-anonymous sign-ups are not touched.

-- ---------------------------------------------------------------------------
-- Launch gate. Default OFF. Turning it on is a separate, approved step.
-- ---------------------------------------------------------------------------

ALTER TABLE public.guest_runtime_config
  ADD COLUMN IF NOT EXISTS start_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.guest_runtime_config.start_enabled IS
  'Server gate for the guest-start Edge Function. False: guest-start returns 404 and no anonymous user can be created. Default false.';

-- ---------------------------------------------------------------------------
-- Rate-limit ledger and single-use tickets. Salted SHA-256 of the client IP
-- only; the raw IP is never stored. Rows older than 2 hours are pruned on
-- every reservation.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.guest_start_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  ticket_hash text NOT NULL UNIQUE CHECK (ticket_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  ticket_expires_at timestamptz NOT NULL,
  ticket_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS guest_start_attempts_ip_created_idx
  ON public.guest_start_attempts (ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS guest_start_attempts_created_idx
  ON public.guest_start_attempts (created_at);

COMMENT ON TABLE public.guest_start_attempts IS
  'guest-start reservations: salted IP hash, ticket hash, timestamps. No raw IP, no user id. Service role via SECURITY DEFINER RPCs only. Pruned after 2 hours.';

ALTER TABLE public.guest_start_attempts ENABLE ROW LEVEL SECURITY;
-- No policies. Clients never read or write this table.
REVOKE ALL ON TABLE public.guest_start_attempts FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- guest_start_enabled(): the gate read used before any verification.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guest_start_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT c.start_enabled FROM public.guest_runtime_config c WHERE c.singleton = true),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.guest_start_enabled() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- reserve_guest_start(): per-IP + global hourly caps and a ticket, under one
-- advisory lock so concurrent starts cannot overshoot a cap.
-- Returns 'ok' | 'ip_limited' | 'global_limited' | 'disabled'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reserve_guest_start(
  p_ip_hash text,
  p_ticket_hash text,
  p_max_per_ip integer DEFAULT 5,
  p_max_global integer DEFAULT 300,
  p_ticket_ttl_seconds integer DEFAULT 120
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ip_count integer;
  v_global_count integer;
BEGIN
  IF p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF p_ticket_hash IS NULL OR p_ticket_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF p_max_per_ip IS NULL OR p_max_per_ip < 1
     OR p_max_global IS NULL OR p_max_global < 1
     OR p_ticket_ttl_seconds IS NULL OR p_ticket_ttl_seconds < 10 OR p_ticket_ttl_seconds > 600 THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  IF NOT public.guest_start_enabled() THEN
    RETURN 'disabled';
  END IF;

  -- Serialize reservations. Volume is capped at p_max_global per hour.
  PERFORM pg_advisory_xact_lock(52401524);

  DELETE FROM public.guest_start_attempts
  WHERE created_at < now() - interval '2 hours';

  SELECT count(*)::integer INTO v_ip_count
  FROM public.guest_start_attempts a
  WHERE a.ip_hash = p_ip_hash
    AND a.created_at >= now() - interval '1 hour';
  IF v_ip_count >= p_max_per_ip THEN
    RETURN 'ip_limited';
  END IF;

  SELECT count(*)::integer INTO v_global_count
  FROM public.guest_start_attempts a
  WHERE a.created_at >= now() - interval '1 hour';
  IF v_global_count >= p_max_global THEN
    RETURN 'global_limited';
  END IF;

  INSERT INTO public.guest_start_attempts (ip_hash, ticket_hash, ticket_expires_at)
  VALUES (p_ip_hash, p_ticket_hash, now() + make_interval(secs => p_ticket_ttl_seconds));

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_guest_start(text, text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.guest_start_enabled() TO service_role;
    GRANT EXECUTE ON FUNCTION public.reserve_guest_start(text, text, integer, integer, integer)
      TO service_role;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Ticket gate on auth.users. GoTrue sets is_anonymous and copies sign-up
-- `data` into raw_user_meta_data before the INSERT, so a BEFORE trigger sees
-- both. The ticket is consumed and removed from the stored metadata; GoTrue
-- reloads the row before it issues tokens.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.require_guest_start_ticket()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ticket text;
  v_hash text;
BEGIN
  IF coalesce((to_jsonb(NEW) ->> 'is_anonymous')::boolean, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  v_ticket := NEW.raw_user_meta_data ->> 'guest_start_ticket';
  IF v_ticket IS NULL OR v_ticket !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'GUEST_START_TICKET_REQUIRED' USING ERRCODE = '42501';
  END IF;

  v_hash := encode(sha256(convert_to(v_ticket, 'UTF8')), 'hex');

  UPDATE public.guest_start_attempts
  SET ticket_used_at = now()
  WHERE ticket_hash = v_hash
    AND ticket_used_at IS NULL
    AND ticket_expires_at > now();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GUEST_START_TICKET_INVALID' USING ERRCODE = '42501';
  END IF;

  NEW.raw_user_meta_data := NEW.raw_user_meta_data - 'guest_start_ticket';
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.require_guest_start_ticket() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.require_guest_start_ticket() IS
  'BEFORE INSERT on auth.users. Anonymous rows need an unused, unexpired guest-start ticket in raw_user_meta_data.guest_start_ticket; the ticket is consumed and stripped. Other rows pass unchanged.';

DROP TRIGGER IF EXISTS guest_start_ticket_required ON auth.users;
CREATE TRIGGER guest_start_ticket_required
  BEFORE INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.require_guest_start_ticket();
