-- #827, part 1 of 2: a stored people count on each group.
--
-- groups.people_count will hold the number of non-former participants in the
-- group, so the Groups list can return it without counting on every read.
-- Part 2 (20270102110000) fills it and keeps it exact.
--
-- The guard ships in the same transaction as the column, so a value sent by a
-- client is never stored. It keeps the stored value silently instead of
-- raising, so no existing write can start failing.

BEGIN;
SET LOCAL lock_timeout = '500ms';

ALTER TABLE public.groups ADD COLUMN people_count integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.groups.people_count IS
  'Non-former participants in this group. Maintained by triggers on participants; not client-writable.';

CREATE FUNCTION public.guard_group_people_count()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.people_count := 0;
  ELSE
    NEW.people_count := OLD.people_count;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_group_people_count() FROM PUBLIC, anon, authenticated, service_role;

-- The count maintenance runs in SECURITY DEFINER functions, where current_user
-- is the function owner, so it passes. The condition is in WHEN so that other
-- writes do not pay for a function call.
CREATE TRIGGER guard_group_people_count_insert
  BEFORE INSERT ON public.groups
  FOR EACH ROW
  WHEN (NEW.people_count <> 0 AND current_user IN ('anon', 'authenticated'))
  EXECUTE FUNCTION public.guard_group_people_count();

CREATE TRIGGER guard_group_people_count_update
  BEFORE UPDATE ON public.groups
  FOR EACH ROW
  WHEN (NEW.people_count IS DISTINCT FROM OLD.people_count AND current_user IN ('anon', 'authenticated'))
  EXECUTE FUNCTION public.guard_group_people_count();

COMMIT;
