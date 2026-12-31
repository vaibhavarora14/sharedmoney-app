-- Undo for 20261231120000_budget_alert_installations.sql (#828).
--
-- Removes only objects that migration created. No existing table, column,
-- row or policy is touched; push_tokens keeps every row. Bindings and the
-- delivery switch are dropped with their tables, so budget alert delivery
-- stops. Expense notifications and push registration are unaffected.
--
-- Safe to run more than once. Run as the database owner in one transaction.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('cron.unschedule(bigint)') IS NOT NULL
    AND to_regclass('cron.job') IS NOT NULL
  THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'cleanup-alert-installations';
  END IF;
END
$$;

DROP TRIGGER IF EXISTS push_tokens_revoke_alert_installation_trigger ON public.push_tokens;

DROP FUNCTION IF EXISTS public.revoke_alert_installation_on_push_token_change();
DROP FUNCTION IF EXISTS public.cleanup_alert_installations(timestamptz);
DROP FUNCTION IF EXISTS public.budget_alert_destination_current(uuid, uuid);
DROP FUNCTION IF EXISTS public.budget_alert_destinations(uuid);
DROP FUNCTION IF EXISTS public.budget_alert_qualifying_installations(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.revoke_alert_installations_for_user(uuid, text);
DROP FUNCTION IF EXISTS public.revoke_alert_installations_for_push_token(text, text);
DROP FUNCTION IF EXISTS public.revoke_alert_installation(uuid, text, bigint, text, integer, integer, integer);
DROP FUNCTION IF EXISTS public.bind_alert_installation(uuid, uuid, text, bigint, text, text, smallint);

DROP TABLE IF EXISTS public.alert_installation_revoke_ip_counters;
DROP TABLE IF EXISTS public.budget_alert_runtime_config;
DROP TABLE IF EXISTS public.alert_installations;

COMMIT;
