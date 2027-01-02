-- Manual rollback for 20261231120000_guest_start_recovery.sql (#817).
-- NOT applied by `supabase db push`. Run by an operator, in order, only
-- after the steps in docs/guest-start.md "Recovery rollback".
--
-- STEP 0 (separate statement, run first, then WAIT):
--
--   UPDATE public.guest_runtime_config SET recovery_enabled = false WHERE singleton;
--
-- Also set start_enabled = false if creations are affected. Then revert the
-- guest-start / guest-start-lookup Edge Functions to the previous version.
--
-- WAIT MORE THAN 120 SECONDS (the guest-start ticket TTL) after recovery is
-- disabled before running the rest of this file. The previous trigger does
-- not check cancelled_at; waiting ensures every cancelled ticket has also
-- expired, so none can be redeemed once the old trigger is back.
--
-- The guard below refuses to run while recovery is on or while any cancelled
-- ticket is still unexpired.

BEGIN;

DO $$
BEGIN
  IF (SELECT c.recovery_enabled FROM public.guest_runtime_config c WHERE c.singleton) THEN
    RAISE EXCEPTION 'Disable guest_runtime_config.recovery_enabled first';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.guest_start_attempts a
    WHERE a.cancelled_at IS NOT NULL
      AND a.ticket_used_at IS NULL
      AND a.ticket_expires_at > now()
  ) THEN
    RAISE EXCEPTION 'A cancelled ticket is still unexpired. Wait more than 120 seconds and retry';
  END IF;
END $$;

-- 1. Restore the previous ticket gate (20261203120000_guest_start.sql).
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

-- 2. Drop recovery RPCs.
DROP FUNCTION IF EXISTS public.prune_guest_start_recoveries();
DROP FUNCTION IF EXISTS public.ack_guest_start_attempt(text, text, text);
DROP FUNCTION IF EXISTS public.resolve_guest_start_recovery(text, text, bigint, text);
DROP FUNCTION IF EXISTS public.get_guest_start_recovery_meta(text, text);
DROP FUNCTION IF EXISTS public.record_guest_start_outcome(text, text, text, text, uuid, text, text, jsonb);
DROP FUNCTION IF EXISTS public.claim_and_reserve_guest_start(text, text, text, bigint, text, text, integer, integer, integer);
DROP FUNCTION IF EXISTS public.check_guest_start_lookup_limit(text, text, integer, integer);
DROP FUNCTION IF EXISTS public.guest_start_recovery_now_ms();
DROP FUNCTION IF EXISTS public.guest_start_recovery_flags();
DROP FUNCTION IF EXISTS public.guest_start_recovery_enabled();

-- 3. Drop recovery tables (only after confirming no in-flight callers
--    depend on them: both Edge Functions reverted, recovery disabled).
DROP TABLE IF EXISTS public.guest_start_recoveries;
DROP TABLE IF EXISTS public.guest_start_lookup_hits;
DROP TABLE IF EXISTS public.guest_start_recovery_watermark;

-- 4. Additive columns. Inert once the trigger above is restored; dropping
--    them is optional.
ALTER TABLE public.guest_start_attempts DROP COLUMN IF EXISTS cancelled_at;
ALTER TABLE public.guest_runtime_config DROP COLUMN IF EXISTS recovery_enabled;

COMMIT;
