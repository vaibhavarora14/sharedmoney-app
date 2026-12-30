-- Preserve the existing signature, grants, schedule and disabled default.
CREATE OR REPLACE FUNCTION public.purge_inactive_guests(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '100ms'
AS $$
DECLARE
  candidate record;
  cutoff timestamptz;
  deleted_count integer := 0;
  failed_schema text;
  failed_table text;
  failed_column text;
BEGIN
  -- A fresh statement snapshot after locking is essential for identity links.
  IF current_setting('transaction_isolation') <> 'read committed'
     OR p_now IS NULL OR NOT isfinite(p_now) THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM public.guest_runtime_config
  WHERE singleton AND cleanup_enabled IS TRUE
  FOR SHARE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  BEGIN
    cutoff := least(p_now, now()) - interval '60 days';
  EXCEPTION WHEN datetime_field_overflow THEN
    -- The input is finite but the cutoff is outside the timestamp range.
    RETURN 0;
  END;
  FOR candidate IN
    SELECT u.id, u.xmin AS user_version, p.xmin AS profile_version
    FROM auth.users u JOIN public.profiles p ON p.id = u.id
    WHERE u.is_anonymous IS TRUE
      AND p.last_guest_activity_at < cutoff
      AND NOT EXISTS (SELECT FROM auth.identities i WHERE i.user_id = u.id)
    ORDER BY u.id
  LOOP
    BEGIN
      -- FOR UPDATE conflicts with the KEY SHARE taken by the immediate
      -- identities.user_id FK. A link committed since selection is visible
      -- to the separate DELETE below. Reject rewritten rows even if still old.
      PERFORM 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id
      WHERE u.id = candidate.id AND u.xmin = candidate.user_version
        AND p.xmin = candidate.profile_version
      FOR UPDATE OF u, p NOWAIT;
      IF NOT FOUND THEN
        RAISE SQLSTATE 'P7701';
      END IF;

      DELETE FROM auth.users u USING public.profiles p
      WHERE u.id = candidate.id AND p.id = u.id
        AND u.is_anonymous IS TRUE
        AND u.deleted_at IS NULL AND u.invited_at IS NULL
        AND u.is_super_admin IS NOT TRUE AND u.is_sso_user IS FALSE
        AND nullif(u.encrypted_password, '') IS NULL
        AND nullif(u.email, '') IS NULL AND nullif(u.phone, '') IS NULL
        AND nullif(u.email_change, '') IS NULL AND nullif(u.phone_change, '') IS NULL
        AND u.email_confirmed_at IS NULL AND u.phone_confirmed_at IS NULL
        AND u.raw_app_meta_data IN (
          '{}'::jsonb, '{"provider":"anonymous"}'::jsonb,
          '{"provider":"anonymous","providers":["anonymous"]}'::jsonb
        )
        AND isfinite(p.last_guest_activity_at)
        AND p.last_guest_activity_at < cutoff
        -- Group deletion is protected, including cascades from auth.users.
        AND NOT EXISTS (SELECT FROM public.groups g WHERE g.created_by = u.id)
        AND NOT EXISTS (SELECT FROM auth.identities i WHERE i.user_id = u.id);
      IF NOT FOUND THEN
        -- Roll back locks and any effects of a delete suppressed by a trigger.
        RAISE SQLSTATE 'P7701';
      END IF;
      deleted_count := deleted_count + 1;
    EXCEPTION
      WHEN not_null_violation THEN
        -- Only a refusal to clear the history author is expected here.
        GET STACKED DIAGNOSTICS failed_schema = SCHEMA_NAME,
          failed_table = TABLE_NAME, failed_column = COLUMN_NAME;
        IF failed_schema = 'public' AND failed_table = 'transaction_history'
           AND failed_column = 'changed_by' THEN
          CONTINUE;
        END IF;
        RAISE;
      -- A trigger can refuse the delete or a cascade with RAISE EXCEPTION
      -- (P0001). Leave cancellation and other unexpected errors unhandled.
      WHEN SQLSTATE 'P7701' OR lock_not_available OR foreign_key_violation OR raise_exception THEN
        CONTINUE;
    END;
  END LOOP;
  RETURN deleted_count;
END;
$$;
