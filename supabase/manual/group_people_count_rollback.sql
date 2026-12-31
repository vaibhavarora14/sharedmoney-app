-- Rollback for 20270102110000_group_people_count_maintain.sql (#827).
--
-- First make sure no deployed function reads groups.people_count: once this has
-- run, nothing keeps the count correct. The column and its guard stay, unused,
-- so clients still cannot write it. The roster is not touched.
--
-- To turn it back on, apply the statements of 20270102110000 again; its
-- backfill corrects every stored value.
--
-- On lock timeout nothing changes; run it again.

BEGIN;
SET LOCAL lock_timeout = '500ms';

DROP TRIGGER IF EXISTS group_people_count_insert ON public.participants;
DROP TRIGGER IF EXISTS group_people_count_update ON public.participants;
DROP TRIGGER IF EXISTS group_people_count_delete ON public.participants;
DROP TRIGGER IF EXISTS group_people_count_truncate ON public.participants;

DROP FUNCTION IF EXISTS public.apply_group_people_count();
DROP FUNCTION IF EXISTS public.reset_group_people_count();
DROP FUNCTION IF EXISTS public.group_people_count_drift();
DROP FUNCTION IF EXISTS public.recount_group_people(uuid[]);

COMMIT;
