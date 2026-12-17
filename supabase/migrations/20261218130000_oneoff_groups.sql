-- Hidden one-off ledgers (redesign slice 7, #699).
--
-- A one-off ledger is a normal group (transactions, splits, settlements and
-- balances work as for any group) with groups.kind = 'oneoff'. It holds bills
-- with two or more other people that the user did not put in a named group.
-- Like a direct (1:1) ledger it is not shown in the groups list. Repeat bills
-- with the same people reuse one hidden ledger. "Keep them as a group" turns
-- the ledger into a named standard group in place: the group row is renamed
-- and its kind changes from 'oneoff' to 'standard'; no money row moves, so
-- balances are the same before and after.
--
-- This migration is additive:
--   * groups_kind_check allows 'oneoff';
--   * new table oneoff_group_keys (roster key per one-off ledger);
--   * new functions create_oneoff_group and promote_oneoff_group, both behind
--     the server flag app_feature_flags.oneoff_groups, which is inserted OFF;
--   * prevent_group_kind_change allows exactly one change: oneoff -> standard,
--     made by promote_oneoff_group (or a trusted session);
--   * oneoff_group_requires_key asserts every new one-off ledger has its key;
--   * the guest group cap, guest merge preview/merge, guest key reassignment
--     and list_my_visible_groups treat 'oneoff' as a hidden ledger, like
--     'direct'.
--
-- While the flag is off no 'oneoff' row can be created, so nothing changes
-- for existing users or older app versions.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Kind
-- ---------------------------------------------------------------------------

ALTER TABLE public.groups
  DROP CONSTRAINT IF EXISTS groups_kind_check;
ALTER TABLE public.groups
  ADD CONSTRAINT groups_kind_check
  CHECK (kind IN ('standard', 'direct', 'oneoff'));

COMMENT ON COLUMN public.groups.kind IS
  'standard groups appear in the groups list. direct groups are one hidden 1:1 ledger per counterparty. oneoff groups are one hidden ledger per roster of three or more people (see oneoff_group_keys); promote_oneoff_group turns one into a standard group in place.';

-- ---------------------------------------------------------------------------
-- 2. Server flag (off)
-- ---------------------------------------------------------------------------

INSERT INTO public.app_feature_flags (key, enabled)
VALUES ('oneoff_groups', false)
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Roster keys
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.oneoff_group_keys (
  group_id UUID PRIMARY KEY REFERENCES public.groups(id) ON DELETE CASCADE,
  owner_user_id UUID,
  roster TEXT[] NOT NULL,
  roster_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ,
  CONSTRAINT oneoff_group_keys_roster_size CHECK (cardinality(roster) BETWEEN 3 AND 21),
  CONSTRAINT oneoff_group_keys_key_shape CHECK (
    roster_key ~ '^[0-9a-f]{64}$'
    OR roster_key ~ '^guest:[0-9a-f-]{36}$'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS oneoff_group_keys_accounts_uidx
  ON public.oneoff_group_keys (roster_key)
  WHERE owner_user_id IS NULL AND released_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS oneoff_group_keys_owner_uidx
  ON public.oneoff_group_keys (owner_user_id, roster_key)
  WHERE owner_user_id IS NOT NULL AND released_at IS NULL;

COMMENT ON TABLE public.oneoff_group_keys IS
  'One row per hidden one-off ledger (groups.kind = oneoff). roster is the sorted, de-duplicated list of identity tokens for everyone on the bill, the creator included: an account is ''u:<user id>''; a person without an account is ''n:<name>'' plus ''|e:<email>'' and/or ''|p:<phone>'' when given (name lower-cased, trimmed, inner spaces collapsed; email lower-cased; phone in +E.164). roster_key is the hex sha256 of the tokens joined by newlines. When every person has an account, owner_user_id is NULL and the key is shared: the same set of accounts opens one ledger whoever starts the bill. When anyone is name-only or invited, owner_user_id is the creator and the key is unique per owner: a name-only "Dev" is never matched with another owner''s "Dev". A ledger is reused for a new bill only while its people still match the roster: every account on it is still an active member, every person without an account still has a participant row that is not former, and nobody else has been added. Otherwise the key is released (released_at is set; released keys are left out of the unique indexes and never match a new bill) and a fresh ledger is opened; the old ledger and its money stay as they are. A roster_key of ''guest:<group id>'' is a key released after a guest merge collision. promote_oneoff_group deletes the row, so a later bill with the same people opens a fresh hidden ledger. Only SECURITY DEFINER functions read or write this table.';

ALTER TABLE public.oneoff_group_keys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.oneoff_group_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.oneoff_group_keys TO service_role;

CREATE OR REPLACE FUNCTION public.oneoff_roster_key(p_roster TEXT[])
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT encode(
    sha256(convert_to(array_to_string(p_roster, E'\n'), 'UTF8')),
    'hex'
  );
$$;

REVOKE ALL ON FUNCTION public.oneoff_roster_key(TEXT[]) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.oneoff_roster_key(TEXT[]) IS
  'Hex sha256 of a sorted one-off roster (tokens joined by newlines). Internal helper for oneoff_group_keys.';

-- True while the ledger's people still match p_roster (tokens as in
-- oneoff_group_keys): the active members are exactly the 'u:' accounts and
-- the non-former participants without an account are exactly the 'n:' people.
CREATE OR REPLACE FUNCTION public.oneoff_group_matches_roster(p_group_id UUID, p_roster TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    (
      SELECT array_agg(substr(r, 3) ORDER BY substr(r, 3) COLLATE "C")
      FROM unnest(p_roster) AS r
      WHERE r LIKE 'u:%'
    ) IS NOT DISTINCT FROM (
      SELECT array_agg(gm.user_id::text ORDER BY gm.user_id::text COLLATE "C")
      FROM public.group_members gm
      WHERE gm.group_id = p_group_id
        AND gm.status = 'active'
    )
    AND (
      SELECT array_agg(r ORDER BY r COLLATE "C")
      FROM unnest(p_roster) AS r
      WHERE r LIKE 'n:%'
    ) IS NOT DISTINCT FROM (
      SELECT array_agg(t.token ORDER BY t.token COLLATE "C")
      FROM (
        SELECT 'n:' || lower(regexp_replace(btrim(COALESCE(p.full_name, '')), '\s+', ' ', 'g'))
          || COALESCE('|e:' || NULLIF(lower(btrim(p.email)), ''), '')
          || COALESCE('|p:' || NULLIF(btrim(p.phone), ''), '') AS token
        FROM public.participants p
        WHERE p.group_id = p_group_id
          AND p.user_id IS NULL
          AND p.type IS DISTINCT FROM 'former'
      ) t
    );
$$;

REVOKE ALL ON FUNCTION public.oneoff_group_matches_roster(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.oneoff_group_matches_roster(UUID, TEXT[]) IS
  'Internal: true while a one-off ledger''s active members and non-former participants without an account are exactly the people on its roster. create_oneoff_group reuses a ledger only while this holds.';

-- ---------------------------------------------------------------------------
-- 4. Every new one-off ledger has a key
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.assert_oneoff_group_has_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Deferred: runs at commit, after create_oneoff_group wrote the key. The
  -- current kind is read again so a ledger promoted in the same transaction
  -- (key released, kind now standard) passes.
  IF NEW.kind = 'oneoff'
     AND EXISTS (
       SELECT 1 FROM public.groups g WHERE g.id = NEW.id AND g.kind = 'oneoff'
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.oneoff_group_keys WHERE group_id = NEW.id
     ) THEN
    RAISE EXCEPTION 'oneoff groups are created with create_oneoff_group';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_oneoff_group_has_key() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS oneoff_group_requires_key ON public.groups;
CREATE CONSTRAINT TRIGGER oneoff_group_requires_key
  AFTER INSERT ON public.groups
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.assert_oneoff_group_has_key();

-- ---------------------------------------------------------------------------
-- 5. Kind changes: only oneoff -> standard, and not from a client request
-- ---------------------------------------------------------------------------

-- SECURITY INVOKER so current_user is the role that ran the UPDATE: a client
-- (authenticated/anon) request must go through promote_oneoff_group, which
-- also releases the roster key and checks the flag and membership.
CREATE OR REPLACE FUNCTION public.prevent_group_kind_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.kind IS NOT DISTINCT FROM OLD.kind THEN
    RETURN NEW;
  END IF;

  IF OLD.kind = 'oneoff' AND NEW.kind = 'standard' THEN
    IF current_user IN ('authenticated', 'anon') THEN
      RAISE EXCEPTION 'Use promote_oneoff_group to keep a one-off ledger as a group'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'group kind cannot change';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_group_kind_change() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.prevent_group_kind_change() IS
  'Trigger: groups.kind never changes, except oneoff -> standard by promote_oneoff_group or a trusted session (service_role, migrations). direct stays direct; standard stays standard.';

-- ---------------------------------------------------------------------------
-- 6. create_oneoff_group
-- ---------------------------------------------------------------------------

-- p_people: JSON array of the other people on the bill (not the caller),
-- 2 to 20 entries after de-duplication. Each entry is an object:
--   {"user_id": "<uuid>", "name"?: text, "email"?: text, "phone"?: text}
--     an account; email/phone are the contact the caller used to find them;
--   {"name": text, "email"?: text, "phone"?: text}
--     a person without an account (name required, 80 characters or fewer).
-- Returns {"group_id": uuid, "created": boolean}.
--
-- An existing ledger for the same roster is returned only while its people
-- still match the roster (oneoff_group_matches_roster): every account is still
-- an active member (the caller included), every person without an account
-- still has a participant row that is not former, and nobody else was added.
-- If not, its key is released (released_at) and a fresh ledger is opened; the
-- old ledger keeps its money and members as they are.
CREATE OR REPLACE FUNCTION public.create_oneoff_group(p_people JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner UUID := auth.uid();
  v_item JSONB;
  v_user_text TEXT;
  v_user_id UUID;
  v_name TEXT;
  v_email TEXT;
  v_phone TEXT;
  v_token TEXT;
  v_people JSONB := '[]'::jsonb;
  v_tokens TEXT[] := ARRAY[]::TEXT[];
  v_roster TEXT[];
  v_scope UUID := NULL;
  v_key TEXT;
  v_group_id UUID;
  v_kind TEXT;
  v_label TEXT;
  v_labels TEXT[] := ARRAY[]::TEXT[];
  v_group_name TEXT;
  v_person JSONB;
  v_others INTEGER;
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public.is_app_feature_enabled('oneoff_groups') THEN
    RAISE EXCEPTION 'One-off bills are not available yet';
  END IF;

  IF p_people IS NULL OR jsonb_typeof(p_people) <> 'array' THEN
    RAISE EXCEPTION 'Pick at least two people'
      USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_people) > 20 THEN
    RAISE EXCEPTION 'Pick 20 people or fewer'
      USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_people)
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Each person needs a name or an account'
        USING ERRCODE = '22023';
    END IF;

    v_user_text := NULLIF(btrim(COALESCE(v_item ->> 'user_id', '')), '');
    v_name := NULLIF(regexp_replace(btrim(COALESCE(v_item ->> 'name', '')), '\s+', ' ', 'g'), '');
    v_email := NULLIF(lower(btrim(COALESCE(v_item ->> 'email', ''))), '');
    v_phone := NULLIF(btrim(COALESCE(v_item ->> 'phone', '')), '');

    IF v_email IS NOT NULL AND v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RAISE EXCEPTION 'Enter a valid email like name@example.com.';
    END IF;
    IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'Enter a valid phone number with area code.';
    END IF;
    IF v_name IS NOT NULL AND char_length(v_name) > 80 THEN
      RAISE EXCEPTION 'Name is too long';
    END IF;

    IF v_user_text IS NOT NULL THEN
      IF v_user_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'That person does not have an account';
      END IF;
      v_user_id := v_user_text::uuid;
      IF v_user_id = v_owner THEN
        RAISE EXCEPTION 'Pick someone else';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_user_id) THEN
        RAISE EXCEPTION 'That person does not have an account';
      END IF;
      v_token := 'u:' || v_user_id::text;
    ELSE
      IF v_name IS NULL THEN
        RAISE EXCEPTION 'Enter a name';
      END IF;
      v_user_id := NULL;
      v_token := 'n:' || lower(v_name)
        || COALESCE('|e:' || v_email, '')
        || COALESCE('|p:' || v_phone, '');
      -- Anyone without an account scopes the key to the caller.
      v_scope := v_owner;
    END IF;

    IF NOT v_token = ANY (v_tokens) THEN
      v_tokens := v_tokens || v_token;
      v_people := v_people || jsonb_build_array(jsonb_build_object(
        'user_id', v_user_id,
        'name', v_name,
        'email', v_email,
        'phone', v_phone
      ));
    END IF;
  END LOOP;

  v_others := cardinality(v_tokens);
  IF v_others < 2 THEN
    RAISE EXCEPTION 'Pick at least two people'
      USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(t ORDER BY t COLLATE "C")
    INTO v_roster
  FROM unnest(v_tokens || ('u:' || v_owner::text)) AS t;

  v_key := public.oneoff_roster_key(v_roster);

  PERFORM pg_advisory_xact_lock(
    hashtextextended('oneoff:' || COALESCE(v_scope::text, '') || ':' || v_key, 0)
  );

  SELECT k.group_id, g.kind
    INTO v_group_id, v_kind
  FROM public.oneoff_group_keys k
  JOIN public.groups g ON g.id = k.group_id
  WHERE k.roster_key = v_key
    AND k.owner_user_id IS NOT DISTINCT FROM v_scope
    AND k.released_at IS NULL;

  IF v_group_id IS NOT NULL AND v_kind = 'oneoff' THEN
    IF public.oneoff_group_matches_roster(v_group_id, v_roster) THEN
      RETURN jsonb_build_object('group_id', v_group_id, 'created', false);
    END IF;

    -- The people changed since this ledger was opened (someone left, was
    -- removed or was added). Release its key and open a fresh ledger.
    UPDATE public.oneoff_group_keys
    SET released_at = NOW()
    WHERE group_id = v_group_id;
    v_group_id := NULL;
  ELSIF v_group_id IS NOT NULL THEN
    -- A key left on a group that is no longer one-off (changed by a trusted
    -- session) is released, as promote_oneoff_group would have done.
    DELETE FROM public.oneoff_group_keys WHERE group_id = v_group_id;
    v_group_id := NULL;
  END IF;

  -- New ledger. Each account is checked the way create_or_get_direct_group
  -- checks its counterparty: the caller's contact matches it or they already
  -- share a group; it is not a guest; no block either way.
  FOR v_person IN SELECT value FROM jsonb_array_elements(v_people)
  LOOP
    v_user_id := NULLIF(v_person ->> 'user_id', '')::uuid;
    IF v_user_id IS NULL THEN
      CONTINUE;
    END IF;
    v_email := v_person ->> 'email';
    v_phone := v_person ->> 'phone';

    IF NOT (
         (
           v_email IS NOT NULL
           AND EXISTS (
             SELECT 1
             FROM auth.users u
             WHERE u.id = v_user_id
               AND LOWER(u.email) = v_email
           )
         )
         OR (
           v_phone IS NOT NULL
           AND EXISTS (
             SELECT 1
             FROM public.profiles pr
             WHERE pr.id = v_user_id
               AND pr.phone = v_phone
           )
         )
         OR EXISTS (
           SELECT 1
           FROM public.participants sp
           JOIN public.groups g ON g.id = sp.group_id
           WHERE sp.user_id = v_user_id
             AND (
               g.created_by = v_owner
               OR EXISTS (
                 SELECT 1
                 FROM public.group_members gm
                 WHERE gm.group_id = sp.group_id
                   AND gm.user_id = v_owner
               )
             )
         )
       )
       OR EXISTS (
         SELECT 1
         FROM auth.users u
         WHERE u.id = v_user_id
           AND COALESCE(u.is_anonymous, false)
       )
       OR EXISTS (
         SELECT 1
         FROM public.user_blocks ub
         WHERE (ub.blocker_id = v_owner AND ub.blocked_user_id = v_user_id)
            OR (ub.blocker_id = v_user_id AND ub.blocked_user_id = v_owner)
       ) THEN
      RAISE EXCEPTION 'Could not add one of these people'
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  -- Auto name: the first two people in the order given, then "+N".
  FOR v_person IN SELECT value FROM jsonb_array_elements(v_people)
  LOOP
    v_user_id := NULLIF(v_person ->> 'user_id', '')::uuid;
    v_label := v_person ->> 'name';
    IF v_label IS NULL AND v_user_id IS NOT NULL THEN
      SELECT NULLIF(btrim(full_name), '') INTO v_label
      FROM public.profiles
      WHERE id = v_user_id;
    END IF;
    v_labels := v_labels || COALESCE(split_part(v_label, ' ', 1), 'Someone');
  END LOOP;

  v_group_name := array_to_string(v_labels[1:2], ', ')
    || CASE WHEN v_others > 2 THEN ' +' || (v_others - 2)::text ELSE '' END;

  INSERT INTO public.groups (name, created_by, kind)
  VALUES (left(v_group_name, 255), v_owner, 'oneoff')
  RETURNING id INTO v_group_id;

  FOR v_person IN SELECT value FROM jsonb_array_elements(v_people)
  LOOP
    v_user_id := NULLIF(v_person ->> 'user_id', '')::uuid;
    v_name := v_person ->> 'name';

    IF v_user_id IS NOT NULL THEN
      INSERT INTO public.group_members (group_id, user_id, role, status)
      VALUES (v_group_id, v_user_id, 'member', 'active')
      ON CONFLICT (group_id, user_id) DO NOTHING;

      UPDATE public.participants p
      SET full_name = left(COALESCE(
        v_name,
        (SELECT NULLIF(btrim(pr.full_name), '') FROM public.profiles pr WHERE pr.id = v_user_id)
      ), 255)
      WHERE p.group_id = v_group_id
        AND p.user_id = v_user_id
        AND NULLIF(btrim(COALESCE(p.full_name, '')), '') IS NULL;
    ELSE
      INSERT INTO public.participants (
        group_id, user_id, email, phone, type, role, full_name
      )
      VALUES (
        v_group_id,
        NULL,
        v_person ->> 'email',
        v_person ->> 'phone',
        'member',
        'member',
        left(v_name, 255)
      );
    END IF;
  END LOOP;

  INSERT INTO public.oneoff_group_keys (group_id, owner_user_id, roster, roster_key)
  VALUES (v_group_id, v_scope, v_roster, v_key);

  RETURN jsonb_build_object('group_id', v_group_id, 'created', true);
END;
$$;

REVOKE ALL ON FUNCTION public.create_oneoff_group(JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_oneoff_group(JSONB) TO authenticated;

COMMENT ON FUNCTION public.create_oneoff_group(JSONB) IS
  'Opens the hidden one-off ledger (groups.kind = oneoff) for the caller and 2 to 20 other people, creating it if needed. Requires the oneoff_groups server flag. An existing ledger is reused only while its people still match the roster (every account an active member, every person without an account still a non-former participant, nobody added); otherwise its key is released and a fresh ledger is opened. Accounts are added as active members after the same account checks as create_or_get_direct_group; people without accounts are added as participants. Returns {group_id, created}. See oneoff_group_keys for the roster key.';

-- ---------------------------------------------------------------------------
-- 7. promote_oneoff_group ("Keep them as a group")
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.promote_oneoff_group(p_group_id UUID, p_name TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_name TEXT := NULLIF(btrim(COALESCE(p_name, '')), '');
  v_kind TEXT;
  v_created_by UUID;
  v_count INTEGER;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public.is_app_feature_enabled('oneoff_groups') THEN
    RAISE EXCEPTION 'One-off bills are not available yet';
  END IF;

  IF v_name IS NULL THEN
    RAISE EXCEPTION 'Enter a group name'
      USING ERRCODE = '22023';
  END IF;
  IF char_length(v_name) > 255 THEN
    RAISE EXCEPTION 'Group name is too long'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = v_caller
      AND gm.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Only people in this ledger can keep it as a group'
      USING ERRCODE = '42501';
  END IF;

  SELECT g.kind, g.created_by
    INTO v_kind, v_created_by
  FROM public.groups g
  WHERE g.id = p_group_id
  FOR UPDATE;

  IF v_kind IS DISTINCT FROM 'oneoff' THEN
    RAISE EXCEPTION 'This is already a group'
      USING ERRCODE = '22023';
  END IF;

  -- A guest keeps the 5 visible group cap: a promoted ledger they created
  -- becomes one of their visible groups.
  IF public.current_user_is_guest() AND v_created_by = v_caller THEN
    SELECT count(*) INTO v_count
    FROM public.groups
    WHERE created_by = v_caller
      AND coalesce(kind, 'standard') NOT IN ('direct', 'oneoff');
    IF v_count >= 5 THEN
      RAISE EXCEPTION 'GUEST_GROUP_CAP' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Same row, same id: transactions, splits, payers, participants and
  -- settlements keep pointing at it and are not touched.
  UPDATE public.groups
  SET name = v_name,
      kind = 'standard',
      updated_at = CURRENT_TIMESTAMP
  WHERE id = p_group_id;

  -- Release the roster key: a later bill with the same people opens a fresh
  -- hidden ledger instead of adding to this named group.
  DELETE FROM public.oneoff_group_keys WHERE group_id = p_group_id;

  RETURN jsonb_build_object('group_id', p_group_id, 'kind', 'standard', 'name', v_name);
END;
$$;

REVOKE ALL ON FUNCTION public.promote_oneoff_group(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.promote_oneoff_group(UUID, TEXT) TO authenticated;

COMMENT ON FUNCTION public.promote_oneoff_group(UUID, TEXT) IS
  'Keeps a hidden one-off ledger as a named group: renames the same group row and changes kind oneoff -> standard, then releases its roster key. Requires the oneoff_groups server flag and an active membership. No money row is changed.';

-- ---------------------------------------------------------------------------
-- 8. Guest group cap: one-off ledgers are hidden, like direct ledgers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_guest_group_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF NOT public.current_user_is_guest() THEN
    RETURN NEW;
  END IF;
  -- Hidden direct and one-off ledgers are not groups in the list, so they do
  -- not use up the 5 visible groups. Expenses inside them still count.
  IF coalesce(NEW.kind, 'standard') IN ('direct', 'oneoff') THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO v_count
  FROM public.groups
  WHERE created_by = auth.uid()
    AND coalesce(kind, 'standard') NOT IN ('direct', 'oneoff');
  IF v_count >= 5 THEN
    RAISE EXCEPTION 'GUEST_GROUP_CAP' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_guest_group_cap() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Guest merge: one-off ledgers keep their auto name, like direct ledgers
-- ---------------------------------------------------------------------------
-- preview_guest_merge and merge_guest_into_user as in 20261118130000, with
-- 'oneoff' treated like 'direct' (not renamed, not a taken visible name).

CREATE OR REPLACE FUNCTION public.preview_guest_merge(p_guest_user_id uuid, p_merge_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_hash text := public.guest_token_hash(p_merge_token);
  v_taken text[] := ARRAY[]::text[];
  v_groups jsonb := '[]'::jsonb;
  v_row record;
  v_label text;
  v_renamed boolean;
  v_expenses integer;
  v_payments integer;
BEGIN
  IF v_caller IS NULL OR v_caller = p_guest_user_id OR public.current_user_is_guest() THEN
    RAISE EXCEPTION 'GUEST_MERGE_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.guest_merge_tokens t
    WHERE t.token_hash = v_hash
      AND t.guest_user_id = p_guest_user_id
      AND t.used_at IS NULL
      AND t.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'GUEST_MERGE_TOKEN_INVALID' USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(array_agg(g.name), ARRAY[]::text[]) INTO v_taken
  FROM public.groups g
  WHERE coalesce(g.kind, 'standard') NOT IN ('direct', 'oneoff')
    AND (
      g.created_by = v_caller
      OR EXISTS (
        SELECT 1 FROM public.group_members gm
        WHERE gm.group_id = g.id AND gm.user_id = v_caller AND gm.status = 'active'
      )
    );

  FOR v_row IN
    SELECT g.id, g.name, coalesce(g.kind, 'standard') AS kind
    FROM public.groups g
    WHERE g.created_by = p_guest_user_id
    ORDER BY g.created_at, g.id
  LOOP
    IF v_row.kind IN ('direct', 'oneoff') THEN
      v_label := v_row.name;
      v_renamed := false;
    ELSE
      v_label := public.guest_collision_name(v_row.name, v_taken);
      v_renamed := v_label IS DISTINCT FROM v_row.name;
      v_taken := v_taken || v_label;
    END IF;
    v_groups := v_groups || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'name', v_label,
      'renamed', v_renamed,
      'note', CASE WHEN v_renamed THEN 'Same name, kept separate' ELSE NULL END
    ));
  END LOOP;

  SELECT count(*) INTO v_expenses FROM public.transactions WHERE user_id = p_guest_user_id;
  SELECT count(*) INTO v_payments FROM public.settlements WHERE created_by = p_guest_user_id;

  RETURN jsonb_build_object(
    'groups', v_groups,
    'group_count', jsonb_array_length(v_groups),
    'expense_count', v_expenses,
    'payment_count', v_payments
  );
END;
$$;

REVOKE ALL ON FUNCTION public.preview_guest_merge(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_guest_merge(uuid, text) TO authenticated;

-- Moves direct and one-off keys that belong to the guest. Direct keys as in
-- 20261118130000. One-off keys: the guest's account token in the roster
-- becomes the permanent account and the key is recomputed; a key scoped to
-- the guest moves to the permanent account. If that collides with a key the
-- permanent account already has (or the roster would lose a person), the
-- guest ledger keeps a released 'guest:<group id>' key (released_at set) so it
-- is never reused. Keys already released only move to the permanent owner.
CREATE OR REPLACE FUNCTION public.reassign_guest_direct_keys(
  p_guest uuid,
  p_permanent uuid,
  p_group_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key record;
  v_low uuid;
  v_high uuid;
  v_name text;
  v_n integer;
  v_okey record;
  v_roster text[];
  v_owner uuid;
  v_new_key text;
BEGIN
  IF p_guest IS NOT NULL AND p_permanent IS NOT NULL THEN
    FOR v_okey IN
      SELECT *
      FROM public.oneoff_group_keys
      WHERE owner_user_id = p_guest
         OR roster @> ARRAY['u:' || p_guest::text]
      FOR UPDATE
    LOOP
      SELECT array_agg(s.t ORDER BY s.t COLLATE "C")
        INTO v_roster
      FROM (
        SELECT DISTINCT
          CASE WHEN r = 'u:' || p_guest::text THEN 'u:' || p_permanent::text ELSE r END AS t
        FROM unnest(v_okey.roster) AS r
      ) s;
      v_owner := CASE WHEN v_okey.owner_user_id = p_guest THEN p_permanent ELSE v_okey.owner_user_id END;
      v_new_key := public.oneoff_roster_key(v_roster);

      IF v_okey.released_at IS NOT NULL THEN
        -- Already released: it never matches a new bill. Only the owner moves.
        UPDATE public.oneoff_group_keys
        SET owner_user_id = v_owner
        WHERE group_id = v_okey.group_id;
      ELSIF v_okey.roster_key LIKE 'guest:%'
         OR cardinality(v_roster) <> cardinality(v_okey.roster)
         OR EXISTS (
           SELECT 1 FROM public.oneoff_group_keys other
           WHERE other.roster_key = v_new_key
             AND other.owner_user_id IS NOT DISTINCT FROM v_owner
             AND other.released_at IS NULL
             AND other.group_id <> v_okey.group_id
         ) THEN
        UPDATE public.oneoff_group_keys
        SET owner_user_id = v_owner,
            roster_key = 'guest:' || v_okey.group_id::text,
            released_at = COALESCE(v_okey.released_at, NOW())
        WHERE group_id = v_okey.group_id;
      ELSE
        UPDATE public.oneoff_group_keys
        SET owner_user_id = v_owner, roster = v_roster, roster_key = v_new_key
        WHERE group_id = v_okey.group_id;
      END IF;
    END LOOP;
  END IF;

  IF to_regclass('public.direct_group_keys') IS NULL OR p_group_ids IS NULL THEN
    RETURN;
  END IF;

  FOR v_key IN
    SELECT *
    FROM public.direct_group_keys
    WHERE group_id = ANY (p_group_ids)
    FOR UPDATE
  LOOP
    IF v_key.name_key IS NOT NULL THEN
      v_name := v_key.name_key;
      v_n := 2;
      WHILE EXISTS (
        SELECT 1 FROM public.direct_group_keys other
        WHERE other.owner_user_id = p_permanent
          AND other.name_key = v_name
          AND other.group_id <> v_key.group_id
      ) LOOP
        IF v_n = 2 THEN
          v_name := v_key.name_key || ' (guest)';
        ELSE
          v_name := v_key.name_key || ' (guest ' || v_n::text || ')';
        END IF;
        v_n := v_n + 1;
        IF v_n > 50 THEN
          RAISE EXCEPTION 'GUEST_MERGE_NAME_EXHAUSTED' USING ERRCODE = 'P0001';
        END IF;
      END LOOP;
      UPDATE public.direct_group_keys
      SET owner_user_id = p_permanent, name_key = v_name
      WHERE group_id = v_key.group_id;
    ELSE
      v_low := CASE WHEN v_key.user_low = p_guest THEN p_permanent ELSE v_key.user_low END;
      v_high := CASE WHEN v_key.user_high = p_guest THEN p_permanent ELSE v_key.user_high END;
      IF v_low IS NULL OR v_high IS NULL OR v_low = v_high OR EXISTS (
        SELECT 1 FROM public.direct_group_keys other
        WHERE other.user_low = LEAST(v_low, v_high)
          AND other.user_high = GREATEST(v_low, v_high)
          AND other.group_id <> v_key.group_id
      ) THEN
        v_name := 'guest ' || v_key.group_id::text;
        UPDATE public.direct_group_keys
        SET user_low = NULL, user_high = NULL, owner_user_id = p_permanent, name_key = v_name
        WHERE group_id = v_key.group_id;
      ELSE
        UPDATE public.direct_group_keys
        SET user_low = LEAST(v_low, v_high), user_high = GREATEST(v_low, v_high)
        WHERE group_id = v_key.group_id;
      END IF;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.reassign_guest_direct_keys(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.merge_guest_into_user(p_guest_user_id uuid, p_merge_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_hash text := public.guest_token_hash(p_merge_token);
  v_existing jsonb;
  v_taken text[] := ARRAY[]::text[];
  v_renamed jsonb := '[]'::jsonb;
  v_row record;
  v_label text;
  v_groups integer;
  v_expenses integer;
  v_payments integer;
  v_result jsonb;
  v_guest_currency text;
  v_permanent_currency text;
  v_guest_groups uuid[];
BEGIN
  SELECT result INTO v_existing
  FROM public.guest_merges
  WHERE guest_user_id = p_guest_user_id;
  IF FOUND THEN
    IF v_caller IS DISTINCT FROM (v_existing ->> 'permanent_user_id')::uuid THEN
      RAISE EXCEPTION 'GUEST_MERGE_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    RETURN v_existing;
  END IF;

  IF v_caller IS NULL OR v_caller = p_guest_user_id OR public.current_user_is_guest() THEN
    RAISE EXCEPTION 'GUEST_MERGE_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT public.user_is_anonymous(p_guest_user_id) THEN
    RAISE EXCEPTION 'GUEST_MERGE_NOT_GUEST' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM public.guest_merge_tokens t
  WHERE t.token_hash = v_hash
    AND t.guest_user_id = p_guest_user_id
    AND t.used_at IS NULL
    AND t.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GUEST_MERGE_TOKEN_INVALID' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM auth.users WHERE id = p_guest_user_id FOR UPDATE;
  PERFORM 1 FROM auth.users WHERE id = v_caller FOR UPDATE;

  SELECT count(*) INTO v_groups FROM public.groups WHERE created_by = p_guest_user_id;
  SELECT count(*) INTO v_expenses FROM public.transactions WHERE user_id = p_guest_user_id;
  SELECT count(*) INTO v_payments FROM public.settlements WHERE created_by = p_guest_user_id;

  SELECT coalesce(array_agg(id), ARRAY[]::uuid[]) INTO v_guest_groups
  FROM public.groups
  WHERE created_by = p_guest_user_id;

  SELECT coalesce(array_agg(g.name), ARRAY[]::text[]) INTO v_taken
  FROM public.groups g
  WHERE coalesce(g.kind, 'standard') NOT IN ('direct', 'oneoff')
    AND (
      g.created_by = v_caller
      OR EXISTS (
        SELECT 1 FROM public.group_members gm
        WHERE gm.group_id = g.id AND gm.user_id = v_caller AND gm.status = 'active'
      )
    );

  FOR v_row IN
    SELECT g.id, g.name, coalesce(g.kind, 'standard') AS kind
    FROM public.groups g
    WHERE g.created_by = p_guest_user_id
    ORDER BY g.created_at, g.id
    FOR UPDATE
  LOOP
    IF v_row.kind IN ('direct', 'oneoff') THEN
      CONTINUE;
    END IF;
    v_label := public.guest_collision_name(v_row.name, v_taken);
    IF v_label IS DISTINCT FROM v_row.name THEN
      UPDATE public.groups SET name = v_label WHERE id = v_row.id AND created_by = p_guest_user_id;
      v_renamed := v_renamed || jsonb_build_array(jsonb_build_object(
        'from', v_row.name,
        'to', v_label
      ));
    END IF;
    v_taken := v_taken || v_label;
  END LOOP;

  -- Move ownership. Every predicate is the guest id, so existing account rows stay.
  UPDATE public.groups SET created_by = v_caller WHERE created_by = p_guest_user_id;
  PERFORM public.reassign_guest_direct_keys(p_guest_user_id, v_caller, v_guest_groups);

  DELETE FROM public.group_members gm
  WHERE gm.user_id = p_guest_user_id
    AND EXISTS (
      SELECT 1 FROM public.group_members kept
      WHERE kept.group_id = gm.group_id AND kept.user_id = v_caller
    );
  UPDATE public.group_members SET user_id = v_caller WHERE user_id = p_guest_user_id;

  UPDATE public.participants p
  SET user_id = NULL
  WHERE p.user_id = p_guest_user_id
    AND EXISTS (
      SELECT 1 FROM public.participants other
      WHERE other.group_id = p.group_id
        AND other.user_id = v_caller
        AND other.id <> p.id
    );
  UPDATE public.participants SET user_id = v_caller WHERE user_id = p_guest_user_id;

  UPDATE public.transactions SET user_id = v_caller WHERE user_id = p_guest_user_id;
  UPDATE public.settlements SET created_by = v_caller WHERE created_by = p_guest_user_id;
  UPDATE public.transaction_history SET changed_by = v_caller WHERE changed_by = p_guest_user_id;

  IF to_regclass('public.bill_split_sessions') IS NOT NULL THEN
    UPDATE public.bill_split_sessions SET created_by = v_caller WHERE created_by = p_guest_user_id;
  END IF;
  IF to_regclass('public.group_invitations') IS NOT NULL THEN
    UPDATE public.group_invitations SET invited_by = v_caller WHERE invited_by = p_guest_user_id;
  END IF;

  SELECT preferred_currency INTO v_guest_currency FROM public.profiles WHERE id = p_guest_user_id;
  SELECT preferred_currency INTO v_permanent_currency FROM public.profiles WHERE id = v_caller;
  IF v_permanent_currency IS NULL AND v_guest_currency IS NOT NULL THEN
    UPDATE public.profiles
    SET preferred_currency = v_guest_currency
    WHERE id = v_caller AND preferred_currency IS NULL;
  END IF;

  v_result := jsonb_build_object(
    'guest_user_id', p_guest_user_id,
    'permanent_user_id', v_caller,
    'groups_moved', v_groups,
    'expenses_moved', v_expenses,
    'payments_moved', v_payments,
    'renamed_groups', v_renamed,
    'already_merged', false
  );

  INSERT INTO public.guest_merges (guest_user_id, permanent_user_id, result)
  VALUES (p_guest_user_id, v_caller, v_result);

  UPDATE public.guest_merge_tokens
  SET used_at = now()
  WHERE token_hash = v_hash AND guest_user_id = p_guest_user_id;

  -- Last. A failure above rolls this back with the rest of the function.
  DELETE FROM auth.users WHERE id = p_guest_user_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.merge_guest_into_user(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_guest_into_user(uuid, text) TO authenticated;

COMMENT ON FUNCTION public.merge_guest_into_user(uuid, text) IS
  'Moves a guest ledger onto the signed-in account in one transaction. Does not update or delete rows already owned by that account, except filling a null preferred currency. Same-name groups get a (guest) suffix.';

-- ---------------------------------------------------------------------------
-- 10. list_my_visible_groups: one-off ledgers are never listed
-- ---------------------------------------------------------------------------
-- As in 20261126150000, except that 'oneoff' rows are left out even when
-- p_include_direct is true (callers that ask for direct ledgers predate
-- one-off ledgers and would show them as named groups).

CREATE OR REPLACE FUNCTION public.list_my_visible_groups(p_include_direct boolean DEFAULT false)
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  created_by uuid,
  created_at timestamp,
  updated_at timestamp,
  kind text,
  settlement_currency character varying,
  unify_balances boolean,
  default_split_mode text,
  default_split_weights jsonb,
  balance_nudge_cadence text,
  user_status text,
  archived_at timestamptz,
  hidden_at timestamptz,
  balance_nudge_muted boolean,
  activity_row jsonb,
  activity_names jsonb
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH memberships AS (
    SELECT gm.group_id, gm.status, gm.archived_at, gm.hidden_at
    FROM public.group_members gm
    WHERE gm.user_id = auth.uid()
      AND gm.hidden_at IS NULL
  ),
  listed AS (
    SELECT
      g.id,
      g.name,
      g.description,
      g.created_by,
      g.created_at,
      g.updated_at,
      g.kind,
      g.settlement_currency,
      g.unify_balances,
      g.default_split_mode,
      g.default_split_weights,
      g.balance_nudge_cadence,
      m.status AS user_status,
      m.archived_at,
      EXISTS (
        SELECT 1
        FROM public.group_balance_nudge_mutes mute
        WHERE mute.user_id = auth.uid()
          AND mute.group_id = g.id
      ) AS balance_nudge_muted
    FROM public.groups g
    JOIN memberships m ON m.group_id = g.id
    WHERE g.kind <> 'oneoff'
      AND (p_include_direct OR g.kind <> 'direct')
  ),
  activity AS (
    SELECT lat.*
    FROM public.latest_group_activity(
      ARRAY(SELECT l.id FROM listed l)
    ) AS lat
  )
  SELECT
    l.id,
    l.name::text,
    l.description::text,
    l.created_by,
    l.created_at,
    l.updated_at,
    l.kind::text,
    l.settlement_currency,
    l.unify_balances,
    l.default_split_mode::text,
    l.default_split_weights,
    l.balance_nudge_cadence::text,
    l.user_status::text,
    l.archived_at,
    NULL::timestamptz AS hidden_at,
    l.balance_nudge_muted,
    CASE WHEN a.group_id IS NULL THEN NULL
    ELSE jsonb_build_object(
      'group_id', a.group_id,
      'action', a.action,
      'activity_type', a.activity_type,
      'changed_by', a.changed_by,
      'changed_at', a.changed_at,
      'changes', a.changes,
      'snapshot', a.snapshot
    ) END AS activity_row,
    CASE WHEN a.group_id IS NULL THEN '{}'::jsonb
    ELSE COALESCE(
      (
        SELECT jsonb_object_agg(n.k, n.v)
        FROM (
          VALUES
            (a.changed_by::text, actor.full_name),
            (from_u.id::text, from_u.full_name),
            (to_u.id::text, to_u.full_name),
            (from_p.id::text, from_p.full_name),
            (to_p.id::text, to_p.full_name)
        ) AS n(k, v)
        WHERE n.k IS NOT NULL
      ),
      '{}'::jsonb
    ) END AS activity_names
  FROM listed l
  LEFT JOIN activity a ON a.group_id = l.id
  LEFT JOIN public.profiles actor ON actor.id = a.changed_by
  LEFT JOIN public.profiles from_u ON from_u.id = COALESCE(
    CASE WHEN a.snapshot->>'from_user_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.snapshot->>'from_user_id')::uuid END,
    CASE WHEN a.changes->'settlement'->>'from_user_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.changes->'settlement'->>'from_user_id')::uuid END
  )
  LEFT JOIN public.profiles to_u ON to_u.id = COALESCE(
    CASE WHEN a.snapshot->>'to_user_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.snapshot->>'to_user_id')::uuid END,
    CASE WHEN a.changes->'settlement'->>'to_user_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.changes->'settlement'->>'to_user_id')::uuid END
  )
  LEFT JOIN public.participants from_p ON from_p.id = COALESCE(
    CASE WHEN a.snapshot->>'from_participant_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.snapshot->>'from_participant_id')::uuid END,
    CASE WHEN a.changes->'settlement'->>'from_participant_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.changes->'settlement'->>'from_participant_id')::uuid END
  )
  LEFT JOIN public.participants to_p ON to_p.id = COALESCE(
    CASE WHEN a.snapshot->>'to_participant_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.snapshot->>'to_participant_id')::uuid END,
    CASE WHEN a.changes->'settlement'->>'to_participant_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.changes->'settlement'->>'to_participant_id')::uuid END
  )
  ORDER BY l.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.list_my_visible_groups(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_my_visible_groups(boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_my_visible_groups(boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.list_my_visible_groups(boolean) IS
  'Visible groups for the caller, with mute flag and latest activity names, in one round trip. RLS applies (SECURITY INVOKER).';

COMMIT;
