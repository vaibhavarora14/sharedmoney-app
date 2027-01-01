-- Guest start recovery (#817): installation- and attempt-bound claim,
-- lookup and acknowledgement so a client that lost the guest-start reply
-- (or failed to save the session) can learn, without creating a second
-- anonymous user, whether its attempt created one.
--
-- Backward compatible and inert until launch:
--   * guest_runtime_config.recovery_enabled defaults false. While false the
--     recovery RPCs return 'disabled' and the Edge Functions refuse claim,
--     lookup, ack and recovery-mode creation.
--   * Legacy POST /guest-start { captchaToken } keeps using
--     reserve_guest_start unchanged.
--   * New tables only, plus two additive columns. Nothing references
--     guest_start_attempts with a foreign key (no ON DELETE CASCADE).
--
-- Lock order (never reversed, so no deadlock):
--   guest_start_recovery_watermark -> guest_start_recoveries -> guest_start_attempts
-- The auth.users ticket trigger locks guest_start_attempts only.
-- Advisory lock 52401524 (creation reservations, shared with
-- reserve_guest_start) and 52401525 (lookup rate limit) are never taken in
-- the same transaction.
--
-- Privacy: hashes only. No raw IP, captcha token, ticket, installation or
-- attempt proof, private key, claim secret, or plaintext session token is
-- stored. guest_user_id is held only while a receipt is unacknowledged
-- (at most 15 minutes) to refuse receipts for merged or deleted guests.
--
-- Rollback: see docs/guest-start.md "Recovery rollback". Disable
-- recovery_enabled first and wait more than 120 seconds (ticket TTL) before
-- restoring the previous require_guest_start_ticket().

-- ---------------------------------------------------------------------------
-- Kill switch. Default OFF. Turning it on is a separate, approved step.
-- ---------------------------------------------------------------------------

ALTER TABLE public.guest_runtime_config
  ADD COLUMN IF NOT EXISTS recovery_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.guest_runtime_config.recovery_enabled IS
  'Server gate for guest-start recovery (#817): claim, lookup, ack and recovery-mode guest-start. Independent of start_enabled. Default false.';

-- ---------------------------------------------------------------------------
-- Cancelled tickets. A pre-insert failure or an expired unused ticket is
-- cancelled so a delayed anonymous sign-up can never redeem it afterwards.
-- ---------------------------------------------------------------------------

ALTER TABLE public.guest_start_attempts
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

COMMENT ON COLUMN public.guest_start_attempts.cancelled_at IS
  'Set when a recovery lookup or outcome confirms this ticket was never redeemed. require_guest_start_ticket() refuses cancelled tickets.';

-- ---------------------------------------------------------------------------
-- Retention watermark. Every pruned recovery row has
-- claim_issued_at < oldest_unpruned_issued_at, so a claim window older than
-- the watermark can never be answered with not-created.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.guest_start_recovery_watermark (
  singleton boolean PRIMARY KEY DEFAULT true,
  oldest_unpruned_issued_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT guest_start_recovery_watermark_singleton CHECK (singleton)
);

INSERT INTO public.guest_start_recovery_watermark (singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

COMMENT ON TABLE public.guest_start_recovery_watermark IS
  'Singleton. Advanced monotonically only by prune_guest_start_recoveries(), in the same transaction that deletes recovery rows.';

ALTER TABLE public.guest_start_recovery_watermark ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guest_start_recovery_watermark FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Lookup rate-limit ledger, separate from the creation caps.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.guest_start_lookup_hits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('claim', 'lookup', 'ack')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS guest_start_lookup_hits_kind_ip_created_idx
  ON public.guest_start_lookup_hits (kind, ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS guest_start_lookup_hits_created_idx
  ON public.guest_start_lookup_hits (created_at);

COMMENT ON TABLE public.guest_start_lookup_hits IS
  'guest-start-lookup rate limit: salted IP hash, kind, timestamp. Pruned after 2 hours. Service role via SECURITY DEFINER RPCs only.';

ALTER TABLE public.guest_start_lookup_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guest_start_lookup_hits FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Recovery records, one per (installation, attempt).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.guest_start_recoveries (
  installation_hash text NOT NULL CHECK (installation_hash ~ '^[0-9a-f]{64}$'),
  attempt_id text NOT NULL CHECK (attempt_id ~ '^[0-9a-f]{64}$'),
  attempt_proof_hash text NOT NULL CHECK (attempt_proof_hash ~ '^[0-9a-f]{64}$'),
  claim_issued_at timestamptz NOT NULL,
  status text NOT NULL CHECK (
    status IN ('in_flight', 'created', 'not_created', 'consumed', 'unknown', 'expired')
  ),
  ticket_hash text NULL CHECK (ticket_hash IS NULL OR ticket_hash ~ '^[0-9a-f]{64}$'),
  guest_user_id uuid NULL,
  receipt_ciphertext text NULL CHECK (
    receipt_ciphertext IS NULL
    OR (receipt_ciphertext ~ '^[A-Za-z0-9_-]+$' AND length(receipt_ciphertext) <= 8192)
  ),
  receipt_nonce text NULL CHECK (receipt_nonce IS NULL OR receipt_nonce ~ '^[A-Za-z0-9_-]{16}$'),
  encryption_meta jsonb NULL CHECK (
    encryption_meta IS NULL OR jsonb_typeof(encryption_meta) = 'object'
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  receipt_expires_at timestamptz NULL,
  retain_until timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (installation_hash, attempt_id),
  -- A receipt is all-or-nothing and exists only while status = 'created'.
  CONSTRAINT guest_start_recoveries_receipt_shape CHECK (
    (
      status = 'created'
      AND guest_user_id IS NOT NULL
      AND receipt_ciphertext IS NOT NULL
      AND receipt_nonce IS NOT NULL
      AND encryption_meta IS NOT NULL
      AND receipt_expires_at IS NOT NULL
    )
    OR (
      status <> 'created'
      AND guest_user_id IS NULL
      AND receipt_ciphertext IS NULL
      AND receipt_nonce IS NULL
      AND encryption_meta IS NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS guest_start_recoveries_retain_idx
  ON public.guest_start_recoveries (retain_until);

CREATE INDEX IF NOT EXISTS guest_start_recoveries_receipt_expiry_idx
  ON public.guest_start_recoveries (receipt_expires_at)
  WHERE receipt_ciphertext IS NOT NULL;

COMMENT ON TABLE public.guest_start_recoveries IS
  'guest-start recovery (#817): hashed installation + attempt, attempt proof hash, status, client-encrypted session receipt (server cannot decrypt), guest id only while the receipt is live (<= 15 min). Tombstones kept 24 hours. Service role via SECURITY DEFINER RPCs only.';

ALTER TABLE public.guest_start_recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guest_start_recoveries FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Gate reads.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guest_start_recovery_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT c.recovery_enabled FROM public.guest_runtime_config c WHERE c.singleton = true),
    false
  );
$$;

-- Both gates in one read for guest-start-lookup.
CREATE OR REPLACE FUNCTION public.guest_start_recovery_flags()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'start_enabled', public.guest_start_enabled(),
    'recovery_enabled', public.guest_start_recovery_enabled()
  );
$$;

-- Canonical claim time: Postgres now() as integer Unix epoch milliseconds.
-- The Edge Function never uses its own clock or a formatted string.
CREATE OR REPLACE FUNCTION public.guest_start_recovery_now_ms()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT floor(extract(epoch FROM now()) * 1000)::bigint;
$$;

-- ---------------------------------------------------------------------------
-- check_guest_start_lookup_limit(): per-IP and global hourly caps per kind,
-- under advisory lock 52401525 (never nested with 52401524).
-- Returns 'ok' | 'ip_limited' | 'global_limited'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_guest_start_lookup_limit(
  p_kind text,
  p_ip_hash text,
  p_max_per_ip integer,
  p_max_global integer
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
  IF p_kind IS NULL OR p_kind NOT IN ('claim', 'lookup', 'ack') THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF p_max_per_ip IS NULL OR p_max_per_ip < 1
     OR p_max_global IS NULL OR p_max_global < 1 THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(52401525);

  DELETE FROM public.guest_start_lookup_hits
  WHERE created_at < now() - interval '2 hours';

  SELECT count(*)::integer INTO v_ip_count
  FROM public.guest_start_lookup_hits h
  WHERE h.kind = p_kind
    AND h.ip_hash = p_ip_hash
    AND h.created_at >= now() - interval '1 hour';
  IF v_ip_count >= p_max_per_ip THEN
    RETURN 'ip_limited';
  END IF;

  SELECT count(*)::integer INTO v_global_count
  FROM public.guest_start_lookup_hits h
  WHERE h.kind = p_kind
    AND h.created_at >= now() - interval '1 hour';
  IF v_global_count >= p_max_global THEN
    RETURN 'global_limited';
  END IF;

  INSERT INTO public.guest_start_lookup_hits (ip_hash, kind) VALUES (p_ip_hash, p_kind);
  RETURN 'ok';
END;
$$;

-- ---------------------------------------------------------------------------
-- claim_and_reserve_guest_start(): claim (installation, attempt) and reserve
-- the creation ticket in one transaction. Check-before-insert: every refusal
-- returns before any row is written, so a refusal leaves no in_flight row
-- and uses no quota (a PL/pgSQL RETURN does not undo earlier inserts).
-- Returns 'ok' | 'disabled' | 'claim_expired' | 'ip_limited' |
--         'global_limited' | 'duplicate'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_and_reserve_guest_start(
  p_installation_hash text,
  p_attempt_id text,
  p_attempt_proof_hash text,
  p_claim_issued_at_ms bigint,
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
  v_issued timestamptz;
  v_watermark timestamptz;
  v_ip_count integer;
  v_global_count integer;
  v_inserted integer;
BEGIN
  IF p_installation_hash IS NULL OR p_installation_hash !~ '^[0-9a-f]{64}$'
     OR p_attempt_id IS NULL OR p_attempt_id !~ '^[0-9a-f]{64}$'
     OR p_attempt_proof_hash IS NULL OR p_attempt_proof_hash !~ '^[0-9a-f]{64}$'
     OR p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$'
     OR p_ticket_hash IS NULL OR p_ticket_hash !~ '^[0-9a-f]{64}$'
     OR p_claim_issued_at_ms IS NULL OR p_claim_issued_at_ms <= 0 THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF p_max_per_ip IS NULL OR p_max_per_ip < 1
     OR p_max_global IS NULL OR p_max_global < 1
     OR p_ticket_ttl_seconds IS NULL OR p_ticket_ttl_seconds < 10 OR p_ticket_ttl_seconds > 600 THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  -- Same lock as reserve_guest_start: legacy and recovery creations share
  -- the per-IP and global caps and are serialized together.
  PERFORM pg_advisory_xact_lock(52401524);

  IF NOT public.guest_start_enabled() OR NOT public.guest_start_recovery_enabled() THEN
    RETURN 'disabled';
  END IF;

  v_issued := to_timestamp(p_claim_issued_at_ms / 1000.0);

  -- Lock order step 1: watermark (shared; prune takes it exclusively).
  SELECT w.oldest_unpruned_issued_at INTO v_watermark
  FROM public.guest_start_recovery_watermark w
  WHERE w.singleton = true
  FOR SHARE;
  IF NOT FOUND OR v_issued < v_watermark OR v_issued > now() THEN
    RETURN 'claim_expired';
  END IF;

  -- Caps: plain reads, no row locks, nothing written yet.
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

  -- Lock order step 2: recoveries. A duplicate or tombstoned attempt stops
  -- here: no ticket, no quota.
  INSERT INTO public.guest_start_recoveries (
    installation_hash, attempt_id, attempt_proof_hash, claim_issued_at, status, ticket_hash
  )
  VALUES (
    p_installation_hash, p_attempt_id, p_attempt_proof_hash, v_issued, 'in_flight', p_ticket_hash
  )
  ON CONFLICT (installation_hash, attempt_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    RETURN 'duplicate';
  END IF;

  -- Lock order step 3: attempts. Prune (the existing 2-hour retention) and
  -- reserve the ticket.
  DELETE FROM public.guest_start_attempts
  WHERE created_at < now() - interval '2 hours';

  INSERT INTO public.guest_start_attempts (ip_hash, ticket_hash, ticket_expires_at)
  VALUES (p_ip_hash, p_ticket_hash, now() + make_interval(secs => p_ticket_ttl_seconds));

  RETURN 'ok';
END;
$$;

-- ---------------------------------------------------------------------------
-- record_guest_start_outcome(): only moves an in_flight row with the
-- matching proof hash. Never overwrites not_created, consumed or created.
--   'created'     -> stores the client-encrypted receipt for 15 minutes.
--                    Requires the linked ticket to be redeemed and the user
--                    to exist as an anonymous user.
--   'not_created' -> only while the ticket is unredeemed: cancels it (so a
--                    late sign-up is refused) and tombstones the attempt.
--                    No quota refund. A redeemed ticket stays in_flight.
-- Returns 'recorded' | 'not_in_flight' | 'ticket_used' | 'ticket_unused'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_guest_start_outcome(
  p_installation_hash text,
  p_attempt_id text,
  p_expected_proof_hash text,
  p_outcome text,
  p_guest_user_id uuid DEFAULT NULL,
  p_receipt_ciphertext text DEFAULT NULL,
  p_receipt_nonce text DEFAULT NULL,
  p_encryption_meta jsonb DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ticket_hash text;
  v_attempt_id bigint;
  v_used_at timestamptz;
BEGIN
  IF p_installation_hash IS NULL OR p_installation_hash !~ '^[0-9a-f]{64}$'
     OR p_attempt_id IS NULL OR p_attempt_id !~ '^[0-9a-f]{64}$'
     OR p_expected_proof_hash IS NULL OR p_expected_proof_hash !~ '^[0-9a-f]{64}$'
     OR p_outcome IS NULL OR p_outcome NOT IN ('created', 'not_created') THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF p_outcome = 'created' AND (
    p_guest_user_id IS NULL OR p_receipt_ciphertext IS NULL
    OR p_receipt_nonce IS NULL OR p_encryption_meta IS NULL
  ) THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  -- Lock order step 2: recoveries.
  SELECT r.ticket_hash INTO v_ticket_hash
  FROM public.guest_start_recoveries r
  WHERE r.installation_hash = p_installation_hash
    AND r.attempt_id = p_attempt_id
    AND r.attempt_proof_hash = p_expected_proof_hash
    AND r.status = 'in_flight'
  FOR UPDATE;
  IF NOT FOUND OR v_ticket_hash IS NULL THEN
    RETURN 'not_in_flight';
  END IF;

  -- Lock order step 3: attempts.
  SELECT a.id, a.ticket_used_at INTO v_attempt_id, v_used_at
  FROM public.guest_start_attempts a
  WHERE a.ticket_hash = v_ticket_hash
  FOR UPDATE;

  IF p_outcome = 'created' THEN
    IF v_attempt_id IS NULL OR v_used_at IS NULL THEN
      RETURN 'ticket_unused';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM auth.users u
      WHERE u.id = p_guest_user_id
        AND coalesce((to_jsonb(u) ->> 'is_anonymous')::boolean, false) IS TRUE
    ) THEN
      RETURN 'ticket_unused';
    END IF;

    UPDATE public.guest_start_recoveries
    SET status = 'created',
        guest_user_id = p_guest_user_id,
        receipt_ciphertext = p_receipt_ciphertext,
        receipt_nonce = p_receipt_nonce,
        encryption_meta = p_encryption_meta,
        receipt_expires_at = now() + interval '15 minutes',
        retain_until = greatest(retain_until, now() + interval '15 minutes'),
        updated_at = now()
    WHERE installation_hash = p_installation_hash
      AND attempt_id = p_attempt_id;
    RETURN 'recorded';
  END IF;

  -- 'not_created': only an unredeemed ticket is authoritative.
  IF v_attempt_id IS NULL OR v_used_at IS NOT NULL THEN
    RETURN 'ticket_used';
  END IF;

  UPDATE public.guest_start_attempts
  SET cancelled_at = coalesce(cancelled_at, now())
  WHERE id = v_attempt_id
    AND ticket_used_at IS NULL;

  UPDATE public.guest_start_recoveries
  SET status = 'not_created',
      updated_at = now()
  WHERE installation_hash = p_installation_hash
    AND attempt_id = p_attempt_id;
  RETURN 'recorded';
END;
$$;

-- ---------------------------------------------------------------------------
-- get_guest_start_recovery_meta(): pure read, zero mutations. Returns the
-- stored attempt_proof_hash or NULL. The Edge Function compares it in
-- constant time before calling any mutating RPC.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_guest_start_recovery_meta(
  p_installation_hash text,
  p_attempt_id text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash text;
BEGIN
  IF p_installation_hash IS NULL OR p_installation_hash !~ '^[0-9a-f]{64}$'
     OR p_attempt_id IS NULL OR p_attempt_id !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  SELECT r.attempt_proof_hash INTO v_hash
  FROM public.guest_start_recoveries r
  WHERE r.installation_hash = p_installation_hash
    AND r.attempt_id = p_attempt_id;
  RETURN v_hash;
END;
$$;

-- ---------------------------------------------------------------------------
-- resolve_guest_start_recovery(): the lookup. Called only after the claim
-- window HMAC and the constant-time proof check passed.
-- Returns {"status":"created", guest_user_id, receipt_ciphertext,
--          receipt_nonce, encryption_meta}
--       | {"status":"not-created"} | {"status":"unknown"}
--       | {"status":"disabled"}.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.resolve_guest_start_recovery(
  p_installation_hash text,
  p_attempt_id text,
  p_claim_issued_at_ms bigint,
  p_expected_proof_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_issued timestamptz;
  v_watermark timestamptz;
  v_row public.guest_start_recoveries%ROWTYPE;
  v_inserted integer;
  v_attempt_id bigint;
  v_used_at timestamptz;
  v_expires_at timestamptz;
  v_cancelled_at timestamptz;
  c_unknown constant jsonb := '{"status":"unknown"}'::jsonb;
  c_not_created constant jsonb := '{"status":"not-created"}'::jsonb;
BEGIN
  IF p_installation_hash IS NULL OR p_installation_hash !~ '^[0-9a-f]{64}$'
     OR p_attempt_id IS NULL OR p_attempt_id !~ '^[0-9a-f]{64}$'
     OR p_expected_proof_hash IS NULL OR p_expected_proof_hash !~ '^[0-9a-f]{64}$'
     OR p_claim_issued_at_ms IS NULL OR p_claim_issued_at_ms <= 0 THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  IF NOT public.guest_start_recovery_enabled() THEN
    RETURN '{"status":"disabled"}'::jsonb;
  END IF;

  v_issued := to_timestamp(p_claim_issued_at_ms / 1000.0);

  -- Lock order step 1: watermark FOR SHARE first, so prune cannot delete a
  -- row and advance the watermark between the row read and the watermark
  -- comparison below.
  SELECT w.oldest_unpruned_issued_at INTO v_watermark
  FROM public.guest_start_recovery_watermark w
  WHERE w.singleton = true
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN c_unknown;
  END IF;

  -- Lock order step 2: recoveries.
  SELECT * INTO v_row
  FROM public.guest_start_recoveries r
  WHERE r.installation_hash = p_installation_hash
    AND r.attempt_id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Past the watermark the row may have been pruned: never not-created.
    IF v_issued < v_watermark OR v_issued > now() THEN
      RETURN c_unknown;
    END IF;
    -- Tombstone so a delayed create for this attempt is refused.
    INSERT INTO public.guest_start_recoveries (
      installation_hash, attempt_id, attempt_proof_hash, claim_issued_at, status
    )
    VALUES (p_installation_hash, p_attempt_id, p_expected_proof_hash, v_issued, 'not_created')
    ON CONFLICT (installation_hash, attempt_id) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 1 THEN
      RETURN c_not_created;
    END IF;
    -- A concurrent claim won the insert. Re-read it and continue below.
    SELECT * INTO v_row
    FROM public.guest_start_recoveries r
    WHERE r.installation_hash = p_installation_hash
      AND r.attempt_id = p_attempt_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN c_unknown;
    END IF;
  END IF;

  -- Defense in depth: proof guard (covers a claim racing the Edge check).
  IF v_row.attempt_proof_hash <> p_expected_proof_hash THEN
    RETURN c_unknown;
  END IF;

  IF v_row.status = 'created' THEN
    IF v_row.receipt_ciphertext IS NOT NULL AND v_row.receipt_expires_at > now() THEN
      IF EXISTS (
        SELECT 1 FROM auth.users u
        WHERE u.id = v_row.guest_user_id
          AND coalesce((to_jsonb(u) ->> 'is_anonymous')::boolean, false) IS TRUE
      ) AND NOT EXISTS (
        SELECT 1 FROM public.guest_merges m WHERE m.guest_user_id = v_row.guest_user_id
      ) THEN
        -- Non-destructive read: survives a second dropped response.
        RETURN jsonb_build_object(
          'status', 'created',
          'guest_user_id', v_row.guest_user_id,
          'receipt_ciphertext', v_row.receipt_ciphertext,
          'receipt_nonce', v_row.receipt_nonce,
          'encryption_meta', v_row.encryption_meta
        );
      END IF;
      -- Merged or deleted guest: drop the receipt.
      UPDATE public.guest_start_recoveries
      SET status = 'unknown',
          guest_user_id = NULL,
          receipt_ciphertext = NULL,
          receipt_nonce = NULL,
          encryption_meta = NULL,
          updated_at = now()
      WHERE installation_hash = p_installation_hash
        AND attempt_id = p_attempt_id;
      RETURN c_unknown;
    END IF;
    -- Receipt TTL passed.
    UPDATE public.guest_start_recoveries
    SET status = 'expired',
        guest_user_id = NULL,
        receipt_ciphertext = NULL,
        receipt_nonce = NULL,
        encryption_meta = NULL,
        updated_at = now()
    WHERE installation_hash = p_installation_hash
      AND attempt_id = p_attempt_id;
    RETURN c_unknown;
  END IF;

  IF v_row.status = 'in_flight' THEN
    IF v_row.ticket_hash IS NULL THEN
      RETURN c_unknown;
    END IF;
    -- Lock order step 3: attempts.
    SELECT a.id, a.ticket_used_at, a.ticket_expires_at, a.cancelled_at
    INTO v_attempt_id, v_used_at, v_expires_at, v_cancelled_at
    FROM public.guest_start_attempts a
    WHERE a.ticket_hash = v_row.ticket_hash
    FOR UPDATE;
    IF NOT FOUND THEN
      -- Linked admission row pruned or missing: never not-created.
      RETURN c_unknown;
    END IF;
    IF v_used_at IS NULL AND (v_expires_at <= now() OR v_cancelled_at IS NOT NULL) THEN
      -- Unredeemed and unredeemable: cancel (refuses a sign-up whose
      -- transaction began before expiry) and tombstone.
      UPDATE public.guest_start_attempts
      SET cancelled_at = coalesce(cancelled_at, now())
      WHERE id = v_attempt_id
        AND ticket_used_at IS NULL;
      UPDATE public.guest_start_recoveries
      SET status = 'not_created',
          updated_at = now()
      WHERE installation_hash = p_installation_hash
        AND attempt_id = p_attempt_id;
      RETURN c_not_created;
    END IF;
    -- Redeemed (user may exist, receipt not recorded) or still redeemable.
    RETURN c_unknown;
  END IF;

  IF v_row.status = 'not_created' THEN
    -- Row exists, so it is inside the retention watermark.
    RETURN c_not_created;
  END IF;

  -- consumed, expired, unknown. The receipt shape constraint guarantees no
  -- receipt or guest id remains on these rows.
  RETURN c_unknown;
END;
$$;

-- ---------------------------------------------------------------------------
-- ack_guest_start_attempt(): created -> consumed after the client verified
-- its saved session. Clears the receipt and guest id; keeps the minimal
-- tombstone until retain_until. Idempotent on consumed. Never touches
-- in_flight or not_created.
-- Returns 'acked' | 'unknown' | 'disabled'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ack_guest_start_attempt(
  p_installation_hash text,
  p_attempt_id text,
  p_expected_proof_hash text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  IF p_installation_hash IS NULL OR p_installation_hash !~ '^[0-9a-f]{64}$'
     OR p_attempt_id IS NULL OR p_attempt_id !~ '^[0-9a-f]{64}$'
     OR p_expected_proof_hash IS NULL OR p_expected_proof_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'GUEST_START_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  IF NOT public.guest_start_recovery_enabled() THEN
    RETURN 'disabled';
  END IF;

  SELECT r.status INTO v_status
  FROM public.guest_start_recoveries r
  WHERE r.installation_hash = p_installation_hash
    AND r.attempt_id = p_attempt_id
    AND r.attempt_proof_hash = p_expected_proof_hash
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;

  IF v_status = 'consumed' THEN
    RETURN 'acked';
  END IF;
  IF v_status <> 'created' THEN
    RETURN 'unknown';
  END IF;

  UPDATE public.guest_start_recoveries
  SET status = 'consumed',
      guest_user_id = NULL,
      receipt_ciphertext = NULL,
      receipt_nonce = NULL,
      encryption_meta = NULL,
      updated_at = now()
  WHERE installation_hash = p_installation_hash
    AND attempt_id = p_attempt_id
    AND attempt_proof_hash = p_expected_proof_hash
    AND status = 'created';
  RETURN 'acked';
END;
$$;

-- ---------------------------------------------------------------------------
-- prune_guest_start_recoveries(): watermark FOR UPDATE first, clear expired
-- receipts, delete up to 200 expired tombstones, and advance the watermark
-- past every deleted claim in the same transaction. Called as its own
-- statement, outside advisory lock 52401524.
-- Returns the number of deleted rows.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prune_guest_start_recoveries()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
  v_max_issued timestamptz;
BEGIN
  -- Lock order step 1: watermark, exclusively.
  PERFORM 1
  FROM public.guest_start_recovery_watermark w
  WHERE w.singleton = true
  FOR UPDATE;

  -- Lock order step 2: recoveries.
  UPDATE public.guest_start_recoveries
  SET status = 'expired',
      guest_user_id = NULL,
      receipt_ciphertext = NULL,
      receipt_nonce = NULL,
      encryption_meta = NULL,
      updated_at = now()
  WHERE status = 'created'
    AND receipt_ciphertext IS NOT NULL
    AND receipt_expires_at <= now();

  WITH doomed AS (
    SELECT r.installation_hash, r.attempt_id
    FROM public.guest_start_recoveries r
    WHERE r.retain_until <= now()
    ORDER BY r.retain_until ASC
    LIMIT 200
    FOR UPDATE SKIP LOCKED
  ),
  deleted AS (
    DELETE FROM public.guest_start_recoveries r
    USING doomed d
    WHERE r.installation_hash = d.installation_hash
      AND r.attempt_id = d.attempt_id
    RETURNING r.claim_issued_at
  )
  SELECT count(*)::integer, max(deleted.claim_issued_at)
  INTO v_deleted, v_max_issued
  FROM deleted;

  IF v_deleted > 0 THEN
    UPDATE public.guest_start_recovery_watermark
    SET oldest_unpruned_issued_at = greatest(
      oldest_unpruned_issued_at,
      v_max_issued + interval '1 second'
    )
    WHERE singleton = true;
  END IF;

  RETURN v_deleted;
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants: service_role only.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.guest_start_recovery_enabled() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guest_start_recovery_flags() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guest_start_recovery_now_ms() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_guest_start_lookup_limit(text, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_and_reserve_guest_start(
  text, text, text, bigint, text, text, integer, integer, integer
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_guest_start_outcome(
  text, text, text, text, uuid, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_guest_start_recovery_meta(text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_guest_start_recovery(text, text, bigint, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ack_guest_start_attempt(text, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prune_guest_start_recoveries() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.guest_start_recovery_enabled() TO service_role;
    GRANT EXECUTE ON FUNCTION public.guest_start_recovery_flags() TO service_role;
    GRANT EXECUTE ON FUNCTION public.guest_start_recovery_now_ms() TO service_role;
    GRANT EXECUTE ON FUNCTION public.check_guest_start_lookup_limit(text, text, integer, integer)
      TO service_role;
    GRANT EXECUTE ON FUNCTION public.claim_and_reserve_guest_start(
      text, text, text, bigint, text, text, integer, integer, integer
    ) TO service_role;
    GRANT EXECUTE ON FUNCTION public.record_guest_start_outcome(
      text, text, text, text, uuid, text, text, jsonb
    ) TO service_role;
    GRANT EXECUTE ON FUNCTION public.get_guest_start_recovery_meta(text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.resolve_guest_start_recovery(text, text, bigint, text)
      TO service_role;
    GRANT EXECUTE ON FUNCTION public.ack_guest_start_attempt(text, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.prune_guest_start_recoveries() TO service_role;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Ticket gate: identical to 20261203120000_guest_start.sql except that a
-- cancelled ticket is refused. Legacy ticketed anonymous inserts and all
-- non-anonymous inserts behave exactly as before.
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
    AND cancelled_at IS NULL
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
  'BEFORE INSERT on auth.users. Anonymous rows need an unused, uncancelled, unexpired guest-start ticket in raw_user_meta_data.guest_start_ticket; the ticket is consumed and stripped. Other rows pass unchanged.';
