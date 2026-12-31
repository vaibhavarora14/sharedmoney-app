-- #827, part 2 of 2: fill groups.people_count and keep it exact.
--
-- Rule: people_count = participants rows in the group whose type is not
-- 'former' (accounts, name-only people and pending invites).
--
-- Lock order: a roster statement locks its participants rows, then the
-- affected groups rows in id order. Nothing may lock a groups row with
-- FOR SHARE or stronger and then wait for participants rows, or it can
-- deadlock with a roster change. FOR KEY SHARE (foreign keys) is fine.
--
-- After a restore or a load that ran with triggers disabled, run
-- group_people_count_drift() and recount_group_people() for what it reports.
--
-- On lock timeout everything here rolls back; run it again.

BEGIN;
SET LOCAL lock_timeout = '500ms';

-- Roster writes wait until commit, reads continue. Earlier commits are counted
-- by the backfill, later ones by the triggers.
LOCK TABLE public.participants IN SHARE ROW EXCLUSIVE MODE;

-- ---------------------------------------------------------------------------
-- 1. Maintenance
-- ---------------------------------------------------------------------------

-- One function for the three statement triggers. plpgsql plans each branch only
-- when it runs, so a branch never sees a transition table its event lacks.
CREATE FUNCTION public.apply_group_people_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_changes refcursor;
  v_group_id uuid;
  v_delta integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    OPEN v_changes FOR
      SELECT n.group_id, count(*)::integer
      FROM new_rows n
      WHERE n.type <> 'former'
      GROUP BY n.group_id
      ORDER BY n.group_id;
  ELSIF TG_OP = 'DELETE' THEN
    OPEN v_changes FOR
      SELECT o.group_id, -count(*)::integer
      FROM old_rows o
      WHERE o.type <> 'former'
      GROUP BY o.group_id
      ORDER BY o.group_id;
  ELSE
    OPEN v_changes FOR
      SELECT d.group_id, sum(d.delta)::integer
      FROM (
        SELECT n.group_id, 1 AS delta FROM new_rows n WHERE n.type <> 'former'
        UNION ALL
        SELECT o.group_id, -1 FROM old_rows o WHERE o.type <> 'former'
      ) d
      GROUP BY d.group_id
      HAVING sum(d.delta) <> 0
      ORDER BY d.group_id;
  END IF;

  LOOP
    FETCH v_changes INTO v_group_id, v_delta;
    EXIT WHEN NOT FOUND;
    -- Relative update under the row lock: concurrent changes are never lost.
    -- No row when the group itself is being deleted.
    UPDATE public.groups
    SET people_count = people_count + v_delta
    WHERE id = v_group_id;
  END LOOP;
  CLOSE v_changes;

  RETURN NULL;
END;
$$;

CREATE FUNCTION public.reset_group_people_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.groups SET people_count = 0 WHERE people_count <> 0;
  RETURN NULL;
END;
$$;

CREATE TRIGGER group_people_count_insert
  AFTER INSERT ON public.participants
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.apply_group_people_count();

CREATE TRIGGER group_people_count_update
  AFTER UPDATE ON public.participants
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.apply_group_people_count();

CREATE TRIGGER group_people_count_delete
  AFTER DELETE ON public.participants
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.apply_group_people_count();

CREATE TRIGGER group_people_count_truncate
  AFTER TRUNCATE ON public.participants
  FOR EACH STATEMENT EXECUTE FUNCTION public.reset_group_people_count();

-- ---------------------------------------------------------------------------
-- 2. Self-check and repair (service role only)
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.group_people_count_drift()
RETURNS TABLE (group_id uuid, stored integer, actual integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT g.id, g.people_count, coalesce(c.n, 0)
  FROM public.groups g
  LEFT JOIN (
    SELECT p.group_id, count(*)::integer AS n
    FROM public.participants p
    WHERE p.type <> 'former'
    GROUP BY p.group_id
  ) c ON c.group_id = g.id
  WHERE g.people_count IS DISTINCT FROM coalesce(c.n, 0);
$$;

COMMENT ON FUNCTION public.group_people_count_drift() IS
  'Groups whose stored people_count differs from the roster. Expected to return no rows.';

CREATE FUNCTION public.recount_group_people(p_group_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- The count below must see roster changes committed while waiting for the
  -- row locks, which needs a fresh snapshot per statement.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'recount_group_people needs READ COMMITTED isolation'
      USING ERRCODE = '25001';
  END IF;

  PERFORM 1
  FROM public.groups g
  WHERE g.id = ANY (p_group_ids)
  ORDER BY g.id
  FOR NO KEY UPDATE;

  UPDATE public.groups g
  SET people_count = (
    SELECT count(*)::integer
    FROM public.participants p
    WHERE p.group_id = g.id AND p.type <> 'former'
  )
  WHERE g.id = ANY (p_group_ids);
END;
$$;

COMMENT ON FUNCTION public.recount_group_people(uuid[]) IS
  'Recomputes people_count for the given groups from the roster. Safe while people are being added or removed.';

REVOKE ALL ON FUNCTION public.apply_group_people_count() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reset_group_people_count() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.group_people_count_drift() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recount_group_people(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.group_people_count_drift() TO service_role;
GRANT EXECUTE ON FUNCTION public.recount_group_people(uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Backfill, checked before commit
-- ---------------------------------------------------------------------------

UPDATE public.groups g
SET people_count = d.actual
FROM public.group_people_count_drift() d
WHERE d.group_id = g.id;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.group_people_count_drift()) THEN
    RAISE EXCEPTION 'people_count does not match the roster after the backfill';
  END IF;
END;
$$;

COMMIT;
