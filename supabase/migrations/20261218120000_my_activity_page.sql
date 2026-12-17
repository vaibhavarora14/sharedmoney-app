-- Activity across groups (people-first redesign, slice 6).
-- Additive: one new read function. No table, policy, trigger or existing
-- function changes, no data changes, no new index.
--
-- get_my_activity_page returns one keyset page of activity from every group
-- where the caller is an active member and has not hidden the group. Archived
-- groups are included (the per-group feed allows any active member); former
-- groups (left or removed) are excluded entirely, including older rows.
-- Rows changed by users the caller blocked are left out, as in the group feed.
--
-- Cost: one statement. Each active group reads at most limit + 1 of its newest
-- rows through idx_transaction_history_group_changed_at (or
-- idx_transaction_history_group_type_changed_at when filtered), then the
-- merged rows are sorted and cut to limit + 1. No total count.
--
-- Cursor: (changed_at, id) of the last row on the previous page, ordered
-- changed_at DESC, id DESC. changed_at is `timestamp` (no time zone) on
-- transaction_history, so the cursor uses the same type and round-trips the
-- exact stored value.
--
-- Lookups (group names, participants, profiles, emails) cover only the groups
-- and users on the returned page, matching what get_group_activity_page
-- returns to an active member of each of those groups.
--
-- Rollback: DROP FUNCTION public.get_my_activity_page(integer, timestamp, uuid, text);
-- nothing else depends on it.

CREATE OR REPLACE FUNCTION public.get_my_activity_page(
  p_limit integer DEFAULT 50,
  p_before_changed_at timestamp DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_kind text DEFAULT 'all'
)
RETURNS TABLE (
  has_more boolean,
  history jsonb,
  group_names jsonb,
  participants jsonb,
  profiles jsonb,
  emails jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_limit integer;
  v_fetch integer;
  v_type text;
  v_before_at timestamp;
  v_before_id uuid;
  v_rows jsonb;
  v_count integer;
  v_history jsonb;
  v_group_ids uuid[];
  v_user_ids uuid[];
  v_group_names jsonb;
  v_participants jsonb;
  v_profiles jsonb;
  v_emails jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;

  v_type := CASE COALESCE(p_kind, 'all')
    WHEN 'all' THEN NULL
    WHEN 'bills' THEN 'transaction'
    WHEN 'payments' THEN 'settlement'
    ELSE '!'
  END;
  IF v_type = '!' THEN
    RAISE EXCEPTION 'invalid kind' USING ERRCODE = '22023';
  END IF;

  IF (p_before_changed_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'invalid cursor' USING ERRCODE = '22023';
  END IF;

  v_limit := GREATEST(1, LEAST(COALESCE(p_limit, 50), 100));
  v_fetch := v_limit + 1;
  -- No cursor: start above every row. 'infinity' sorts after any timestamp,
  -- so the row comparison below never excludes a row on the first page.
  v_before_at := COALESCE(p_before_changed_at, 'infinity'::timestamp);
  v_before_id := COALESCE(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid);

  IF v_type IS NULL THEN
    SELECT
      COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.changed_at DESC, p.id DESC), '[]'::jsonb),
      count(*)::integer
    INTO v_rows, v_count
    FROM (
      SELECT r.*
      FROM public.group_members gm
      CROSS JOIN LATERAL (
        SELECT
          th.id,
          th.transaction_id,
          th.settlement_id,
          th.activity_type,
          th.group_id,
          th.action,
          th.changed_by,
          th.changed_at,
          th.changes,
          th.snapshot
        FROM public.transaction_history th
        WHERE th.group_id = gm.group_id
          AND th.changed_at <= v_before_at
          AND (th.changed_at, th.id) < (v_before_at, v_before_id)
          AND NOT EXISTS (
            SELECT 1
            FROM public.user_blocks b
            WHERE b.blocker_id = v_uid
              AND b.blocked_user_id = th.changed_by
          )
        ORDER BY th.changed_at DESC, th.id DESC
        LIMIT v_fetch
      ) r
      WHERE gm.user_id = v_uid
        AND gm.status = 'active'
        AND gm.hidden_at IS NULL
      ORDER BY r.changed_at DESC, r.id DESC
      LIMIT v_fetch
    ) p;
  ELSE
    SELECT
      COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.changed_at DESC, p.id DESC), '[]'::jsonb),
      count(*)::integer
    INTO v_rows, v_count
    FROM (
      SELECT r.*
      FROM public.group_members gm
      CROSS JOIN LATERAL (
        SELECT
          th.id,
          th.transaction_id,
          th.settlement_id,
          th.activity_type,
          th.group_id,
          th.action,
          th.changed_by,
          th.changed_at,
          th.changes,
          th.snapshot
        FROM public.transaction_history th
        WHERE th.group_id = gm.group_id
          AND th.activity_type = v_type
          AND th.changed_at <= v_before_at
          AND (th.changed_at, th.id) < (v_before_at, v_before_id)
          AND NOT EXISTS (
            SELECT 1
            FROM public.user_blocks b
            WHERE b.blocker_id = v_uid
              AND b.blocked_user_id = th.changed_by
          )
        ORDER BY th.changed_at DESC, th.id DESC
        LIMIT v_fetch
      ) r
      WHERE gm.user_id = v_uid
        AND gm.status = 'active'
        AND gm.hidden_at IS NULL
      ORDER BY r.changed_at DESC, r.id DESC
      LIMIT v_fetch
    ) p;
  END IF;

  -- Keep the page to v_limit rows; the extra row only tells us more exist.
  SELECT COALESCE(jsonb_agg(e ORDER BY ord), '[]'::jsonb)
  INTO v_history
  FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(e, ord)
  WHERE ord <= v_limit;

  SELECT COALESCE(array_agg(DISTINCT (h->>'group_id')::uuid), ARRAY[]::uuid[])
  INTO v_group_ids
  FROM jsonb_array_elements(v_history) AS h;

  SELECT COALESCE(
    jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind)),
    '[]'::jsonb
  )
  INTO v_group_names
  FROM public.groups g
  WHERE g.id = ANY (v_group_ids);

  SELECT COALESCE(jsonb_agg(to_jsonb(p)), '[]'::jsonb)
  INTO v_participants
  FROM public.participants p
  WHERE p.group_id = ANY (v_group_ids);

  SELECT COALESCE(array_agg(DISTINCT uid), ARRAY[]::uuid[])
  INTO v_user_ids
  FROM (
    SELECT (h->>'changed_by')::uuid AS uid
    FROM jsonb_array_elements(v_history) AS h
    WHERE (h->>'changed_by') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    UNION
    SELECT p.user_id
    FROM public.participants p
    WHERE p.group_id = ANY (v_group_ids)
      AND p.user_id IS NOT NULL
  ) u
  WHERE uid IS NOT NULL;

  SELECT COALESCE(
    jsonb_agg(jsonb_build_object(
      'id', pr.id,
      'full_name', pr.full_name,
      'avatar_url', pr.avatar_url
    )),
    '[]'::jsonb
  )
  INTO v_profiles
  FROM public.profiles pr
  WHERE pr.id = ANY (v_user_ids);

  SELECT COALESCE(
    jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email)),
    '[]'::jsonb
  )
  INTO v_emails
  FROM auth.users u
  WHERE u.id = ANY (v_user_ids)
    AND u.email IS NOT NULL;

  has_more := v_count > v_limit;
  history := v_history;
  group_names := v_group_names;
  participants := v_participants;
  profiles := v_profiles;
  emails := v_emails;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_activity_page(integer, timestamp, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_activity_page(integer, timestamp, uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_activity_page(integer, timestamp, uuid, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.get_my_activity_page(integer, timestamp, uuid, text) IS
  'Keyset page of activity across the caller''s active, not hidden groups (newest first, blocked users left out), with group names, participants, profiles and emails for the page only.';
