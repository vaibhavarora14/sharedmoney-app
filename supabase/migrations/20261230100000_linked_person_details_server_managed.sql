-- Details of a person linked to an account are managed by the server.
--
-- The participants edge function already refuses contact edits for linked
-- people ("Linked members manage their own contact details."). This applies
-- the same rule in the database, next to
-- prevent_client_participant_user_id_change (20261217120000).
--
-- For client roles (authenticated, anon):
--   * a person keeps their id and group_id;
--   * on a row with an account, email and phone do not change, and type only
--     goes from member to former (the edge function's remove-person step).
-- The trigger function is not SECURITY DEFINER, because it must see the
-- caller's role.
--
-- repair_participant_duplicates takes the email of a linked person from their
-- account. The rest of the function is unchanged.
--
-- No existing rows are changed.

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.keep_linked_participant_details()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.group_id IS DISTINCT FROM OLD.group_id THEN
    RAISE EXCEPTION 'Permission denied: a person keeps their place in the group'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.user_id IS NOT NULL
     AND (
       NEW.email IS DISTINCT FROM OLD.email
       OR NEW.phone IS DISTINCT FROM OLD.phone
       OR (
         NEW.type IS DISTINCT FROM OLD.type
         AND NOT (OLD.type = 'member' AND NEW.type = 'former')
       )
     ) THEN
    RAISE EXCEPTION 'Permission denied: linked members manage their own contact details'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.keep_linked_participant_details() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.keep_linked_participant_details() IS
  'Trigger: refuses (42501) client (authenticated/anon) updates that change participants.id or group_id, or, on a row linked to an account, email, phone or type (except member to former).';

DROP TRIGGER IF EXISTS keep_linked_participant_details ON public.participants;
CREATE TRIGGER keep_linked_participant_details
  BEFORE UPDATE ON public.participants
  FOR EACH ROW
  EXECUTE FUNCTION public.keep_linked_participant_details();

CREATE OR REPLACE FUNCTION public.repair_participant_duplicates(p_target_group_id uuid DEFAULT NULL::uuid, p_target_email text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  rec RECORD;
  v_merged_count INTEGER := 0;
  v_target_email_norm TEXT := LOWER(TRIM(p_target_email));
BEGIN
  FOR rec IN
    WITH user_rows AS (
      SELECT
        p.id,
        p.group_id,
        p.type,
        LOWER(TRIM(u.email)) AS normalized_email,
        p.created_at
      FROM public.participants p
      LEFT JOIN auth.users u ON u.id = p.user_id
      WHERE p.user_id IS NOT NULL
    ),
    canonical_user_rows AS (
      SELECT
        ur.*,
        ROW_NUMBER() OVER (
          PARTITION BY ur.group_id, ur.normalized_email
          ORDER BY
            CASE
              WHEN ur.type = 'member' THEN 0
              WHEN ur.type = 'former' THEN 1
              ELSE 2
            END,
            ur.created_at ASC
        ) AS rn
      FROM user_rows ur
      WHERE ur.normalized_email IS NOT NULL
    )
    SELECT
      c.group_id,
      c.normalized_email,
      c.id AS canonical_id,
      p.id AS duplicate_id
    FROM canonical_user_rows c
    JOIN public.participants p
      ON p.group_id = c.group_id
     AND p.user_id IS NULL
     AND p.email IS NOT NULL
     AND LOWER(TRIM(p.email)) = c.normalized_email
     AND p.id <> c.id
    WHERE c.rn = 1
      AND (p_target_group_id IS NULL OR c.group_id = p_target_group_id)
      AND (v_target_email_norm IS NULL OR c.normalized_email = v_target_email_norm)
  LOOP
    PERFORM public.merge_participant_into_canonical(rec.canonical_id, rec.duplicate_id);
    v_merged_count := v_merged_count + 1;
  END LOOP;

  RETURN v_merged_count;
END;
$function$;

COMMIT;
