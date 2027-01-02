-- One push to the creator of a group that is still empty a day later (#657).
-- Additive. Nothing is sent after this migration alone: the schedule below
-- does not call the function until app_feature_flags.empty_group_nudges is
-- turned on, and the function then checks the empty_group_nudge flag per person.

CREATE TABLE IF NOT EXISTS public.empty_group_nudge_deliveries (
  group_id UUID PRIMARY KEY REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS empty_group_nudge_deliveries_user_id_idx
  ON public.empty_group_nudge_deliveries (user_id);

COMMENT ON TABLE public.empty_group_nudge_deliveries IS
  'One row per group whose creator was sent the empty-group push. The row is written before the push, so a group never gets a second one. Service role only.';

ALTER TABLE public.empty_group_nudge_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.empty_group_nudge_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.empty_group_nudge_deliveries TO service_role;

INSERT INTO public.app_feature_flags (key, enabled)
VALUES ('empty_group_nudges', false)
ON CONFLICT (key) DO NOTHING;

-- Hourly, 10:00 to 19:00 India time (04:30 to 13:30 UTC), through the existing
-- monthly-reminders function and its secrets. The switch matters for safety:
-- migrations deploy before functions, and the previous version of the function
-- runs the monthly emails for a job it does not know.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'
  ) AND EXISTS (
    SELECT 1 FROM pg_extension WHERE extname = 'pg_net'
  ) THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'empty-group-nudges';

    PERFORM cron.schedule(
      'empty-group-nudges',
      '30 4-13 * * *',
      $cron$
        SELECT net.http_post(
          url := (
            SELECT decrypted_secret
            FROM vault.decrypted_secrets
            WHERE name = 'monthly_reminders_function_url'
          ),
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-reminder-cron-secret', (
              SELECT decrypted_secret
              FROM vault.decrypted_secrets
              WHERE name = 'monthly_reminders_cron_secret'
            )
          ),
          body := jsonb_build_object('scheduled_at', NOW(), 'job', 'empty_group_nudges')
        ) AS request_id
        FROM public.app_feature_flags
        WHERE key = 'empty_group_nudges' AND enabled;
      $cron$
    );
  END IF;
END
$$;
