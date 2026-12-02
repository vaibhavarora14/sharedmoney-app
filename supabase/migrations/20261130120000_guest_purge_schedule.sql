-- Schedule daily 60-day inactive guest purge (#524).
-- Runs at 22:30 UTC (04:00 IST, quiet window) via pg_cron calling
-- public.purge_inactive_guests() directly (no Vault/cron HTTP secrets).
-- Remains a deletion no-op until public.guest_runtime_config.cleanup_enabled
-- is explicitly set to true by an operator.

COMMENT ON FUNCTION public.purge_inactive_guests(timestamptz) IS
  'Deletes anonymous users with no write activity for 60 days. Returns 0 unless guest_runtime_config.cleanup_enabled is true. Scheduled daily at 22:30 UTC (04:00 IST) via pg_cron when available.';

DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL
    AND to_regprocedure('cron.unschedule(bigint)') IS NOT NULL
    AND to_regclass('cron.job') IS NOT NULL
  THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'purge-inactive-guests';

    PERFORM cron.schedule(
      'purge-inactive-guests',
      '30 22 * * *',
      'SELECT public.purge_inactive_guests();'
    );
  END IF;
END
$$;
