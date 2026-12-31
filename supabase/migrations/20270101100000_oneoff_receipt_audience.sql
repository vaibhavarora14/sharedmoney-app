-- Receipt audience for one-off bills (#826).
--
-- Receipts on a bill made in a one-off ledger (groups.kind = 'oneoff') belong
-- to the people who were in that ledger when the bill was created. When the
-- ledger is kept as a named group (promote_oneoff_group), those receipts stay
-- with the same people. Bills created after that are ordinary group bills.
--
--   * oneoff_bill_origins marks every bill created in a one-off ledger;
--   * oneoff_bill_receipt_baselines lists the people of that bill. A person
--     with an account is stored by user_id, a person without one by
--     participant_id. The row moves to the account when the seat is linked;
--   * transaction_receipts.audience_restricted is set by the server;
--   * reading, adding and deleting receipts (rows and files) needs group
--     membership as before and, for these bills, a place on that list.
--
-- Receipts in standard groups and direct ledgers work as before. A receipt row
-- must name a file in its own bill's folder, as the app always does. No bill,
-- split, payer, settlement or balance changes.
--
-- Rollback: do not restore the earlier receipt policies while any
-- audience_restricted receipt exists. Fix forward instead.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Same order as roster changes: people first, then bills, then receipts.
LOCK TABLE public.participants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.transactions IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.transaction_receipts IN ACCESS EXCLUSIVE MODE;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.oneoff_bill_origins (
  transaction_id INTEGER PRIMARY KEY REFERENCES public.transactions(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX oneoff_bill_origins_group_id_idx
  ON public.oneoff_bill_origins (group_id);

COMMENT ON TABLE public.oneoff_bill_origins IS
  'One row per bill created in a one-off ledger. Kept after the ledger becomes a standard group. Only SECURITY DEFINER functions read or write this table.';

CREATE TABLE public.oneoff_bill_receipt_baselines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id INTEGER NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  participant_id UUID REFERENCES public.participants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT oneoff_bill_receipt_baselines_exclusive_identity_check
    CHECK (num_nonnulls(participant_id, user_id) = 1)
);

CREATE UNIQUE INDEX oneoff_bill_receipt_baselines_participant_uidx
  ON public.oneoff_bill_receipt_baselines (transaction_id, participant_id)
  WHERE participant_id IS NOT NULL;
CREATE UNIQUE INDEX oneoff_bill_receipt_baselines_user_uidx
  ON public.oneoff_bill_receipt_baselines (transaction_id, user_id)
  WHERE user_id IS NOT NULL;
CREATE INDEX oneoff_bill_receipt_baselines_participant_idx
  ON public.oneoff_bill_receipt_baselines (participant_id)
  WHERE participant_id IS NOT NULL;
CREATE INDEX oneoff_bill_receipt_baselines_user_idx
  ON public.oneoff_bill_receipt_baselines (user_id)
  WHERE user_id IS NOT NULL;
CREATE INDEX oneoff_bill_receipt_baselines_group_id_idx
  ON public.oneoff_bill_receipt_baselines (group_id);

COMMENT ON TABLE public.oneoff_bill_receipt_baselines IS
  'Who may see receipts on a bill created in a one-off ledger: the ledger''s people when the bill was created. Exactly one of user_id (person with an account) or participant_id (person without one) is set. Only SECURITY DEFINER functions read or write this table.';

ALTER TABLE public.oneoff_bill_origins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oneoff_bill_receipt_baselines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.oneoff_bill_origins FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.oneoff_bill_receipt_baselines FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.oneoff_bill_origins TO service_role;
GRANT ALL ON TABLE public.oneoff_bill_receipt_baselines TO service_role;

-- Clients add and delete receipts; nothing edits one in place.
REVOKE UPDATE ON TABLE public.transaction_receipts FROM anon, authenticated;

ALTER TABLE public.transaction_receipts
  ADD COLUMN audience_restricted BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.transaction_receipts.audience_restricted IS
  'Server-set on insert: true when the bill was created in a one-off ledger. Internal; not part of any API response.';

COMMENT ON TABLE public.transaction_receipts IS
  'Photos attached to an expense. Files live in the private expense-receipts bucket. Group members may read; active members may add or delete. On a bill created in a one-off ledger, only the people of that bill may do either (oneoff_bill_receipt_baselines). OCR is out of scope.';

-- ---------------------------------------------------------------------------
-- 2. Audience helpers (internal)
-- ---------------------------------------------------------------------------

-- True when the person is on the bill's list. Group membership is checked by
-- the callers.
CREATE FUNCTION public.is_in_oneoff_bill_audience(p_transaction_id INTEGER, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_user_id IS NOT NULL AND (
    EXISTS (
      SELECT 1
      FROM public.oneoff_bill_receipt_baselines b
      WHERE b.transaction_id = p_transaction_id
        AND b.user_id = p_user_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.oneoff_bill_receipt_baselines b
      JOIN public.participants p ON p.id = b.participant_id
      WHERE b.transaction_id = p_transaction_id
        AND p.user_id = p_user_id
    )
  );
$$;

-- Records the bill's origin and the ledger's current people. Does nothing for
-- a bill that already has its list. The seats are locked first, so one that is
-- being linked, merged or removed at the same moment settles; the people are
-- then read in a new statement, which sees the result (an account that has just
-- taken a seat included). FOR KEY SHARE does not wait for other changes to the
-- person or the group.
CREATE FUNCTION public.capture_oneoff_bill_receipt_audience(
  p_transaction_id INTEGER,
  p_group_id UUID,
  p_creator UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.oneoff_bill_origins (transaction_id, group_id)
  VALUES (p_transaction_id, p_group_id)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.participants p
  WHERE p.group_id = p_group_id
    AND p.type IS DISTINCT FROM 'former'
  ORDER BY p.id
  FOR KEY SHARE;

  WITH seats AS (
    SELECT p.id, p.user_id
    FROM public.participants p
    WHERE p.group_id = p_group_id
      AND p.type IS DISTINCT FROM 'former'
  ),
  accounts AS (
    SELECT gm.user_id
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.status = 'active'
    UNION
    SELECT s.user_id FROM seats s WHERE s.user_id IS NOT NULL
    UNION
    SELECT p_creator WHERE p_creator IS NOT NULL
  )
  INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, participant_id, user_id)
  SELECT p_transaction_id, p_group_id, NULL::uuid, a.user_id FROM accounts a
  UNION ALL
  SELECT p_transaction_id, p_group_id, s.id, NULL::uuid FROM seats s WHERE s.user_id IS NULL
  ON CONFLICT DO NOTHING;
END;
$$;

-- Every bill in the ledger has its list and every receipt is marked. The
-- caller holds the group row lock.
CREATE FUNCTION public.capture_oneoff_ledger_receipt_audience(p_group_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.capture_oneoff_bill_receipt_audience(t.id, t.group_id, t.user_id)
  FROM public.transactions t
  WHERE t.group_id = p_group_id
    AND NOT EXISTS (
      SELECT 1 FROM public.oneoff_bill_origins o WHERE o.transaction_id = t.id
    );

  UPDATE public.transaction_receipts r
  SET audience_restricted = true
  FROM public.oneoff_bill_origins o
  WHERE o.group_id = p_group_id
    AND r.transaction_id = o.transaction_id
    AND NOT r.audience_restricted;
END;
$$;

-- A person without an account now has one: their places move to the account.
CREATE FUNCTION public.link_receipt_audience_seat(p_participant_id UUID, p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, user_id)
  SELECT b.transaction_id, b.group_id, p_user_id
  FROM public.oneoff_bill_receipt_baselines b
  WHERE b.participant_id = p_participant_id
  ON CONFLICT DO NOTHING;

  DELETE FROM public.oneoff_bill_receipt_baselines
  WHERE participant_id = p_participant_id;
END;
$$;

-- Keeps a seat's place only on bills the vouching person is on as well.
CREATE FUNCTION public.release_unvouched_receipt_seat(p_participant_id UUID, p_voucher UUID)
RETURNS VOID
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  DELETE FROM public.oneoff_bill_receipt_baselines b
  WHERE b.participant_id = p_participant_id
    AND NOT public.is_in_oneoff_bill_audience(b.transaction_id, p_voucher);
$$;

REVOKE ALL ON FUNCTION public.is_in_oneoff_bill_audience(INTEGER, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_oneoff_bill_receipt_audience(INTEGER, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_oneoff_ledger_receipt_audience(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.link_receipt_audience_seat(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_unvouched_receipt_seat(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Bills: record the audience when a bill enters a one-off ledger
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.record_oneoff_bill_origin()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_kind TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.group_id IS NOT DISTINCT FROM OLD.group_id THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM public.oneoff_bill_origins o WHERE o.transaction_id = NEW.id) THEN
      RAISE EXCEPTION 'This bill cannot be moved to another group'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.group_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- promote_oneoff_group locks the row FOR UPDATE, so a bill is created
  -- entirely before or entirely after the ledger becomes a group.
  SELECT g.kind INTO v_kind
  FROM public.groups g
  WHERE g.id = NEW.group_id
  FOR KEY SHARE;

  IF v_kind = 'oneoff' THEN
    PERFORM public.capture_oneoff_bill_receipt_audience(NEW.id, NEW.group_id, NEW.user_id);
    IF TG_OP = 'UPDATE' THEN
      UPDATE public.transaction_receipts
      SET audience_restricted = true
      WHERE transaction_id = NEW.id
        AND NOT audience_restricted;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_oneoff_bill_origin() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER record_oneoff_bill_origin
  AFTER INSERT OR UPDATE OF group_id ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.record_oneoff_bill_origin();

-- ---------------------------------------------------------------------------
-- 4. Receipts: the server marks each one
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.set_transaction_receipt_audience()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_kind TEXT;
BEGIN
  -- A receipt's file is always in its own bill's folder.
  IF public.expense_receipt_object_transaction_id(NEW.storage_path) IS DISTINCT FROM NEW.transaction_id
     OR public.expense_receipt_object_group_id(NEW.storage_path) IS DISTINCT FROM NEW.group_id THEN
    RAISE EXCEPTION 'Receipt file does not belong to this bill'
      USING ERRCODE = '42501';
  END IF;

  SELECT g.kind INTO v_kind
  FROM public.groups g
  WHERE g.id = NEW.group_id
  FOR KEY SHARE;

  NEW.audience_restricted := COALESCE(v_kind = 'oneoff', false) OR EXISTS (
    SELECT 1
    FROM public.oneoff_bill_origins o
    WHERE o.transaction_id = NEW.transaction_id
  );

  IF NEW.audience_restricted
     AND NOT public.is_in_oneoff_bill_audience(NEW.transaction_id, NEW.created_by) THEN
    RAISE EXCEPTION 'Permission denied: you cannot attach receipts to this bill'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_transaction_receipt_audience() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER transaction_receipts_audience
  BEFORE INSERT ON public.transaction_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_transaction_receipt_audience();

-- The limit counts every receipt on the bill, whoever adds the next one.
ALTER FUNCTION public.enforce_transaction_receipt_limit() SECURITY DEFINER;
ALTER FUNCTION public.enforce_transaction_receipt_limit() SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.enforce_transaction_receipt_limit() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. People: the audience follows a seat that gets an account
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.sync_receipt_audience_seat()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.user_id IS NOT NULL THEN
    RETURN NULL;
  END IF;

  IF NEW.user_id IS NOT NULL THEN
    PERFORM public.link_receipt_audience_seat(NEW.id, NEW.user_id);
  ELSIF auth.uid() IS NOT NULL
    AND (
      (NEW.email IS NOT NULL AND NEW.email IS DISTINCT FROM OLD.email)
      OR (NEW.phone IS NOT NULL AND NEW.phone IS DISTINCT FROM OLD.phone)
    ) THEN
    -- A new contact decides which account can take the seat.
    PERFORM public.release_unvouched_receipt_seat(NEW.id, auth.uid());
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_receipt_audience_seat() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER sync_receipt_audience_seat
  AFTER UPDATE ON public.participants
  FOR EACH ROW
  WHEN (
    OLD.user_id IS DISTINCT FROM NEW.user_id
    OR OLD.email IS DISTINCT FROM NEW.email
    OR OLD.phone IS DISTINCT FROM NEW.phone
  )
  EXECUTE FUNCTION public.sync_receipt_audience_seat();

-- The functions below are the current versions with only the receipt audience
-- step added.

CREATE OR REPLACE FUNCTION public.merge_participant_into_canonical(p_canonical_participant_id uuid, p_duplicate_participant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_canonical_group_id UUID;
  v_duplicate_group_id UUID;
  v_canonical_user_id UUID;
BEGIN
  IF p_canonical_participant_id IS NULL
     OR p_duplicate_participant_id IS NULL
     OR p_canonical_participant_id = p_duplicate_participant_id THEN
    RETURN;
  END IF;

  SELECT group_id, user_id INTO v_canonical_group_id, v_canonical_user_id
  FROM public.participants
  WHERE id = p_canonical_participant_id
  FOR UPDATE;

  SELECT group_id INTO v_duplicate_group_id
  FROM public.participants
  WHERE id = p_duplicate_participant_id
  FOR UPDATE;

  IF v_canonical_group_id IS NULL
     OR v_duplicate_group_id IS NULL
     OR v_canonical_group_id <> v_duplicate_group_id THEN
    RETURN;
  END IF;

  UPDATE public.participants canonical
  SET
    full_name = COALESCE(canonical.full_name, duplicate.full_name),
    avatar_url = COALESCE(canonical.avatar_url, duplicate.avatar_url),
    role = COALESCE(canonical.role, duplicate.role),
    joined_at = COALESCE(canonical.joined_at, duplicate.joined_at),
    left_at = CASE
      WHEN canonical.type = 'former' THEN COALESCE(canonical.left_at, duplicate.left_at, CURRENT_TIMESTAMP)
      ELSE canonical.left_at
    END,
    updated_at = CURRENT_TIMESTAMP
  FROM public.participants duplicate
  WHERE canonical.id = p_canonical_participant_id
    AND duplicate.id = p_duplicate_participant_id;

  WITH duplicate_splits AS (
    SELECT transaction_id, amount
    FROM public.transaction_splits
    WHERE participant_id = p_duplicate_participant_id
  )
  UPDATE public.transaction_splits canonical_split
  SET amount = canonical_split.amount + duplicate_splits.amount
  FROM duplicate_splits
  WHERE canonical_split.transaction_id = duplicate_splits.transaction_id
    AND canonical_split.participant_id = p_canonical_participant_id;

  UPDATE public.transaction_splits duplicate_split
  SET participant_id = p_canonical_participant_id
  WHERE duplicate_split.participant_id = p_duplicate_participant_id
    AND NOT EXISTS (
      SELECT 1
      FROM public.transaction_splits canonical_split
      WHERE canonical_split.transaction_id = duplicate_split.transaction_id
        AND canonical_split.participant_id = p_canonical_participant_id
    );

  DELETE FROM public.transaction_splits
  WHERE participant_id = p_duplicate_participant_id;

  WITH duplicate_payers AS (
    SELECT transaction_id, amount
    FROM public.transaction_payers
    WHERE participant_id = p_duplicate_participant_id
  )
  UPDATE public.transaction_payers canonical_payer
  SET amount = canonical_payer.amount + duplicate_payers.amount
  FROM duplicate_payers
  WHERE canonical_payer.transaction_id = duplicate_payers.transaction_id
    AND canonical_payer.participant_id = p_canonical_participant_id;

  UPDATE public.transaction_payers duplicate_payer
  SET participant_id = p_canonical_participant_id
  WHERE duplicate_payer.participant_id = p_duplicate_participant_id
    AND NOT EXISTS (
      SELECT 1
      FROM public.transaction_payers canonical_payer
      WHERE canonical_payer.transaction_id = duplicate_payer.transaction_id
        AND canonical_payer.participant_id = p_canonical_participant_id
    );

  DELETE FROM public.transaction_payers
  WHERE participant_id = p_duplicate_participant_id;

  UPDATE public.transactions
  SET paid_by_participant_id = p_canonical_participant_id
  WHERE paid_by_participant_id = p_duplicate_participant_id;

  UPDATE public.settlements
  SET from_participant_id = p_canonical_participant_id
  WHERE from_participant_id = p_duplicate_participant_id;

  UPDATE public.settlements
  SET to_participant_id = p_canonical_participant_id
  WHERE to_participant_id = p_duplicate_participant_id;

  -- Receipt audiences follow the person, before the duplicate row goes away.
  IF v_canonical_user_id IS NOT NULL THEN
    PERFORM public.link_receipt_audience_seat(p_duplicate_participant_id, v_canonical_user_id);
  ELSE
    INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, participant_id)
    SELECT b.transaction_id, b.group_id, p_canonical_participant_id
    FROM public.oneoff_bill_receipt_baselines b
    WHERE b.participant_id = p_duplicate_participant_id
    ON CONFLICT DO NOTHING;
  END IF;

  DELETE FROM public.participants
  WHERE id = p_duplicate_participant_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.merge_participant_into_canonical(UUID, UUID) FROM PUBLIC, anon, authenticated;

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
        COALESCE(LOWER(TRIM(p.email)), LOWER(TRIM(u.email))) AS normalized_email,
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
    -- Earlier receipts follow the seat only to the account that really has its
    -- email.
    IF NOT EXISTS (
      SELECT 1
      FROM public.participants c
      JOIN auth.users u ON u.id = c.user_id
      WHERE c.id = rec.canonical_id
        AND LOWER(TRIM(u.email)) = rec.normalized_email
    ) THEN
      PERFORM public.release_unvouched_receipt_seat(rec.duplicate_id, NULL);
    END IF;

    PERFORM public.merge_participant_into_canonical(rec.canonical_id, rec.duplicate_id);
    v_merged_count := v_merged_count + 1;
  END LOOP;

  RETURN v_merged_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.repair_participant_duplicates(UUID, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.connect_group_participant(p_participant_id uuid, p_user_id uuid, p_role text DEFAULT 'member'::text, p_contact_email text DEFAULT NULL::text, p_contact_phone text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_participant RECORD;
  v_user_email TEXT;
  v_canonical_participant_id UUID;
  v_caller UUID := auth.uid();
  v_jwt_role TEXT := NULLIF(auth.jwt() ->> 'role', '');
  -- Trusted callers: service_role, or a direct database session without a
  -- JWT (migrations, pgTAP, SQL run by the owner).
  v_trusted_caller BOOLEAN :=
    v_jwt_role IS NOT DISTINCT FROM 'service_role'
    OR (v_caller IS NULL AND v_jwt_role IS NULL);
  v_role TEXT;
  v_contact_email TEXT := NULLIF(LOWER(TRIM(p_contact_email)), '');
  v_contact_phone TEXT := NULLIF(TRIM(p_contact_phone), '');
  v_account_allowed BOOLEAN;
BEGIN
  SELECT *
  INTO v_participant
  FROM public.participants
  WHERE id = p_participant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant not found';
  END IF;

  IF NOT v_trusted_caller THEN
    -- 1. The caller must be an active, non-guest member of the group.
    IF NOT public.current_user_can_link_group_participants(v_participant.group_id) THEN
      RAISE EXCEPTION 'Permission denied: you must be an active member of this group to connect people'
        USING ERRCODE = '42501';
    END IF;

    -- 2a. Contact match. With no contact given, use the saved contact.
    IF v_contact_email IS NULL AND v_contact_phone IS NULL THEN
      v_contact_email := NULLIF(LOWER(TRIM(v_participant.email)), '');
      v_contact_phone := NULLIF(TRIM(v_participant.phone), '');
    END IF;

    v_account_allowed :=
      (
        v_contact_email IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM auth.users u
          WHERE u.id = p_user_id
            AND LOWER(u.email) = v_contact_email
        )
      )
      OR (
        -- Confirmed sign-in number only (not the profile phone).
        v_contact_phone IS NOT NULL
        AND public.user_has_confirmed_phone(p_user_id, v_contact_phone)
      )
      -- 2b. Already linked to a participant in a group the caller has
      -- shared (any membership status, or the group's creator).
      OR EXISTS (
        SELECT 1
        FROM public.participants sp
        JOIN public.groups g ON g.id = sp.group_id
        WHERE sp.user_id = p_user_id
          AND (
            g.created_by = v_caller
            OR EXISTS (
              SELECT 1
              FROM public.group_members gm
              WHERE gm.group_id = sp.group_id
                AND gm.user_id = v_caller
            )
          )
      );

    -- 3. No guest target, and no block in either direction.
    IF NOT v_account_allowed
       OR EXISTS (
         SELECT 1
         FROM auth.users u
         WHERE u.id = p_user_id
           AND COALESCE(u.is_anonymous, false)
       )
       OR (
         v_caller IS DISTINCT FROM p_user_id
         AND EXISTS (
           SELECT 1
           FROM public.user_blocks ub
           WHERE (ub.blocker_id = v_caller AND ub.blocked_user_id = p_user_id)
              OR (ub.blocker_id = p_user_id AND ub.blocked_user_id = v_caller)
         )
       ) THEN
      RAISE EXCEPTION 'This account can''t be connected to this participant'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Role choice. Only a trusted caller or an active owner of the group picks
  -- the role; anyone else links the account as 'member'. An existing owner
  -- row stays owner (see the upsert below).
  IF v_trusted_caller
     OR public.is_user_active_group_owner(v_participant.group_id, v_caller) THEN
    v_role := p_role;
  ELSE
    v_role := 'member';
  END IF;

  IF v_participant.user_id IS NOT NULL
     AND v_participant.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Participant is already connected to another account'
      USING ERRCODE = '23505';
  END IF;

  -- Earlier receipts follow the seat only when the caller can see them.
  IF NOT v_trusted_caller THEN
    PERFORM public.release_unvouched_receipt_seat(p_participant_id, v_caller);
  END IF;
  -- They go to the chosen account before any matching by email below.
  PERFORM public.link_receipt_audience_seat(p_participant_id, p_user_id);

  SELECT LOWER(TRIM(email))
  INTO v_user_email
  FROM auth.users
  WHERE id = p_user_id;

  IF v_user_email IS NULL THEN
    RAISE EXCEPTION 'User email not found';
  END IF;

  v_canonical_participant_id := public.sync_participant_state(
    v_participant.group_id,
    p_user_id,
    COALESCE(v_participant.email, v_user_email),
    v_role,
    'member'
  );

  INSERT INTO public.group_members (group_id, user_id, role, status, left_at)
  VALUES (v_participant.group_id, p_user_id, v_role, 'active', NULL)
  ON CONFLICT (group_id, user_id)
  DO UPDATE SET
    role = CASE
      WHEN public.group_members.role = 'owner' THEN public.group_members.role
      ELSE EXCLUDED.role
    END,
    status = 'active',
    left_at = NULL;

  IF v_canonical_participant_id <> p_participant_id THEN
    PERFORM public.merge_participant_into_canonical(
      v_canonical_participant_id,
      p_participant_id
    );
  END IF;

  RETURN v_canonical_participant_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_invite_participant(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_ref RECORD;
  v_inv RECORD;
  v_target RECORD;
  v_canonical_participant_id UUID;
  v_claimed_name TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  -- Guests sign in first (same message as the guest check on redeem; same
  -- helpers as the other guest rules).
  IF public.current_user_is_guest()
     OR COALESCE(public.user_is_anonymous(v_uid), false) THEN
    RAISE EXCEPTION 'GUEST_SIGNIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF p_token IS NULL OR NOT public.is_app_feature_enabled('invite_claim') THEN
    RAISE EXCEPTION 'invalid';
  END IF;

  -- 1. Find the link (no lock yet) to learn its group and its person.
  SELECT gi.id, gi.group_id, gi.target_participant_id
  INTO v_ref
  FROM public.group_invitations gi
  WHERE gi.token = p_token
    AND gi.email IS NULL
    AND gi.phone IS NULL;

  IF NOT FOUND OR v_ref.target_participant_id IS NULL THEN
    RAISE EXCEPTION 'invalid';
  END IF;

  -- 2. One claim per account per group at a time: claims by the same
  --    account in the same group (on any link) run one after another, so
  --    the membership check below always sees the earlier claim.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_ref.group_id::text || ':' || v_uid::text, 0)
  );

  -- 3. Lock order, shared with create_participant_invite_link: the person
  --    row first, then the invitation row. Concurrent claims of one link
  --    run one at a time and the second sees it used. A person row that is
  --    gone by now leaves v_target empty and is refused below.
  SELECT p.id, p.group_id, p.user_id, p.type, p.full_name
  INTO v_target
  FROM public.participants p
  WHERE p.id = v_ref.target_participant_id
    AND p.group_id = v_ref.group_id
  FOR UPDATE;

  SELECT *
  INTO v_inv
  FROM public.group_invitations gi
  WHERE gi.id = v_ref.id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid';
  END IF;

  -- 4. The caller must not be in the group yet. An active member gets the
  --    same answer as redeem (open the group); any other membership row or
  --    linked person in the group is refused. Two account-backed people are
  --    never merged.
  IF EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = v_inv.group_id
      AND gm.user_id = v_uid
      AND gm.status = 'active'
  ) THEN
    RETURN jsonb_build_object(
      'status', 'already_member',
      'group_id', v_inv.group_id
    );
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.group_members gm
       WHERE gm.group_id = v_inv.group_id AND gm.user_id = v_uid
     )
     OR EXISTS (
       SELECT 1 FROM public.participants p
       WHERE p.group_id = v_inv.group_id AND p.user_id = v_uid
     ) THEN
    RAISE EXCEPTION 'already_member';
  END IF;

  -- 5. Link state, as redeem_group_invite_link: used or cancelled first,
  --    then expiry. An expired link is marked expired and the call returns
  --    (raising would roll the mark back). A link that a finished claim
  --    re-pointed while this call waited is no longer pending, so it is
  --    refused here as used.
  IF v_inv.status <> 'pending'
     OR v_inv.uses_count >= COALESCE(v_inv.max_uses, 1)
     OR v_inv.target_participant_id IS DISTINCT FROM v_ref.target_participant_id THEN
    RAISE EXCEPTION 'used';
  END IF;

  IF v_inv.expires_at < CURRENT_TIMESTAMP THEN
    UPDATE public.group_invitations SET status = 'expired' WHERE id = v_inv.id;
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  -- 6. The person (locked above) must still be someone without an account
  --    in the same shared group, and the caller and the link creator must
  --    not have blocked each other. All of these get the same refusal.
  --    Targeted links are for shared groups; direct ledgers keep today's
  --    connect path.
  IF v_target.id IS NULL
     OR v_target.user_id IS NOT NULL
     OR v_target.type NOT IN ('member', 'invited')
     OR EXISTS (
       SELECT 1 FROM public.groups g
       WHERE g.id = v_inv.group_id AND g.kind = 'direct'
     )
     OR (
       v_uid IS DISTINCT FROM v_inv.invited_by
       AND EXISTS (
         SELECT 1
         FROM public.user_blocks ub
         WHERE (ub.blocker_id = v_uid AND ub.blocked_user_id = v_inv.invited_by)
            OR (ub.blocker_id = v_inv.invited_by AND ub.blocked_user_id = v_uid)
       )
     ) THEN
    RAISE EXCEPTION 'not_claimable';
  END IF;

  -- Earlier receipts follow the seat only when the link's creator can see
  -- them.
  PERFORM public.release_unvouched_receipt_seat(v_target.id, v_inv.invited_by);

  -- 7. Link the caller, as the trusted path of connect_group_participant:
  --    account row (sync_participant_state also folds in an unlinked email
  --    invite row matching the caller's own sign-in email), membership as
  --    'member', then the target's history moves onto the account row.
  v_canonical_participant_id := public.sync_participant_state(
    v_inv.group_id,
    v_uid,
    NULL,
    'member',
    'member'
  );

  INSERT INTO public.group_members (group_id, user_id, role, status, left_at)
  VALUES (v_inv.group_id, v_uid, 'member', 'active', NULL)
  ON CONFLICT (group_id, user_id)
  DO UPDATE SET
    role = CASE
      WHEN public.group_members.role = 'owner' THEN public.group_members.role
      ELSE EXCLUDED.role
    END,
    status = 'active',
    left_at = NULL;

  -- 8. Mark this link used and keep it (and older links for the same
  --    person) pointing at the account row, so the merge below does not
  --    remove them. Any other pending link for the person is cancelled.
  --    If the target was an invite row for the caller's own sign-in email,
  --    sync_participant_state has already folded it into the account row,
  --    and its link rows were deleted with it (ON DELETE CASCADE): nothing
  --    is updated here, the merge below finds no row, the call still
  --    returns 'claimed', and the token then resolves to nothing.
  --    The person's name is kept on the used link (claimed_person_name),
  --    with the same name checks as get_invite_claim_preview.
  v_claimed_name := NULLIF(BTRIM(v_target.full_name), '');
  IF v_claimed_name ~ '@' OR v_claimed_name ~ '^\+?[0-9][0-9 ()-]{5,}$' THEN
    v_claimed_name := NULL;
  END IF;

  UPDATE public.group_invitations gi
  SET target_participant_id = v_canonical_participant_id,
      status = CASE
        WHEN gi.id = v_inv.id THEN 'accepted'
        WHEN gi.status = 'pending' THEN 'cancelled'
        ELSE gi.status
      END,
      uses_count = CASE WHEN gi.id = v_inv.id THEN gi.uses_count + 1 ELSE gi.uses_count END,
      accepted_by = CASE WHEN gi.id = v_inv.id THEN v_uid ELSE gi.accepted_by END,
      accepted_at = CASE WHEN gi.id = v_inv.id THEN CURRENT_TIMESTAMP ELSE gi.accepted_at END,
      claimed_person_name = CASE WHEN gi.id = v_inv.id THEN v_claimed_name ELSE gi.claimed_person_name END
  WHERE gi.target_participant_id = v_target.id;

  IF v_canonical_participant_id IS DISTINCT FROM v_target.id THEN
    PERFORM public.merge_participant_into_canonical(
      v_canonical_participant_id,
      v_target.id
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'claimed',
    'group_id', v_inv.group_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.merge_guest_into_user(p_guest_user_id uuid, p_merge_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- Receipt audiences: the guest's place moves to the permanent account. The
  -- guest's own rows go away with the auth row below.
  INSERT INTO public.oneoff_bill_receipt_baselines (transaction_id, group_id, user_id)
  SELECT b.transaction_id, b.group_id, v_caller
  FROM public.oneoff_bill_receipt_baselines b
  WHERE b.user_id = p_guest_user_id
  ON CONFLICT DO NOTHING;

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
$function$;

CREATE OR REPLACE FUNCTION public.promote_oneoff_group(p_group_id uuid, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

  -- Bills made in the ledger so far keep their receipts with its people.
  -- Every bill normally has its audience from the moment it was created; this
  -- fills any gap while the ledger is locked and still one-off.
  PERFORM public.capture_oneoff_ledger_receipt_audience(p_group_id);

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
$function$;

-- ---------------------------------------------------------------------------
-- 6. Who may read, add and delete (callable by signed-in users: the policies
--    run as the caller, and each function answers for auth.uid() only)
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.can_read_transaction_receipt(
  p_transaction_id INTEGER,
  p_group_id UUID,
  p_audience_restricted BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    public.is_user_group_member(p_group_id, auth.uid())
    AND (
      NOT p_audience_restricted
      OR public.is_in_oneoff_bill_audience(p_transaction_id, auth.uid())
    ),
    false
  );
$$;

CREATE FUNCTION public.can_delete_transaction_receipt(
  p_transaction_id INTEGER,
  p_group_id UUID,
  p_audience_restricted BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    public.is_user_active_group_member(p_group_id, auth.uid())
    AND (
      NOT p_audience_restricted
      OR public.is_in_oneoff_bill_audience(p_transaction_id, auth.uid())
    ),
    false
  );
$$;

-- The bill is in this group and the caller may add receipts to it.
CREATE FUNCTION public.can_write_transaction_receipt(p_transaction_id INTEGER, p_group_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    public.is_user_active_group_member(p_group_id, auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.transactions t
      JOIN public.groups g ON g.id = t.group_id
      WHERE t.id = p_transaction_id
        AND t.group_id = p_group_id
        AND (
          (
            g.kind IS DISTINCT FROM 'oneoff'
            AND NOT EXISTS (
              SELECT 1 FROM public.oneoff_bill_origins o WHERE o.transaction_id = t.id
            )
          )
          OR public.is_in_oneoff_bill_audience(t.id, auth.uid())
        )
    ),
    false
  );
$$;

-- Files. A file with a receipt row follows that row. A file without one is
-- mid-upload (or left by a failed upload) and follows the bill in its path.
CREATE FUNCTION public.can_read_expense_receipt_object(p_object_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_receipt RECORD;
BEGIN
  SELECT r.transaction_id, r.group_id, r.audience_restricted
  INTO v_receipt
  FROM public.transaction_receipts r
  WHERE r.storage_path = p_object_name;
  IF FOUND THEN
    RETURN public.can_read_transaction_receipt(
      v_receipt.transaction_id, v_receipt.group_id, v_receipt.audience_restricted
    );
  END IF;

  RETURN public.can_write_transaction_receipt(
    public.expense_receipt_object_transaction_id(p_object_name),
    public.expense_receipt_object_group_id(p_object_name)
  );
END;
$$;

CREATE FUNCTION public.can_upload_expense_receipt_object(p_object_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.can_write_transaction_receipt(
    public.expense_receipt_object_transaction_id(p_object_name),
    public.expense_receipt_object_group_id(p_object_name)
  );
$$;

CREATE FUNCTION public.can_delete_expense_receipt_object(p_object_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_receipt RECORD;
BEGIN
  SELECT r.transaction_id, r.group_id, r.audience_restricted
  INTO v_receipt
  FROM public.transaction_receipts r
  WHERE r.storage_path = p_object_name;
  IF FOUND THEN
    RETURN public.can_delete_transaction_receipt(
      v_receipt.transaction_id, v_receipt.group_id, v_receipt.audience_restricted
    );
  END IF;

  RETURN public.can_write_transaction_receipt(
    public.expense_receipt_object_transaction_id(p_object_name),
    public.expense_receipt_object_group_id(p_object_name)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.can_read_transaction_receipt(INTEGER, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_delete_transaction_receipt(INTEGER, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_write_transaction_receipt(INTEGER, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_read_expense_receipt_object(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_upload_expense_receipt_object(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_delete_expense_receipt_object(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_transaction_receipt(INTEGER, UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_delete_transaction_receipt(INTEGER, UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_write_transaction_receipt(INTEGER, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_expense_receipt_object(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_upload_expense_receipt_object(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_delete_expense_receipt_object(TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Policies
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS transaction_receipts_select_members ON public.transaction_receipts;
CREATE POLICY transaction_receipts_select_members
  ON public.transaction_receipts
  FOR SELECT
  TO authenticated
  USING (public.can_read_transaction_receipt(transaction_id, group_id, audience_restricted));

DROP POLICY IF EXISTS transaction_receipts_insert_active_members ON public.transaction_receipts;
CREATE POLICY transaction_receipts_insert_active_members
  ON public.transaction_receipts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND public.can_write_transaction_receipt(transaction_id, group_id)
  );

DROP POLICY IF EXISTS transaction_receipts_delete_active_members ON public.transaction_receipts;
CREATE POLICY transaction_receipts_delete_active_members
  ON public.transaction_receipts
  FOR DELETE
  TO authenticated
  USING (public.can_delete_transaction_receipt(transaction_id, group_id, audience_restricted));

DROP POLICY IF EXISTS expense_receipts_select_members ON storage.objects;
CREATE POLICY expense_receipts_select_members
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'expense-receipts'
    AND public.can_read_expense_receipt_object(name)
  );

DROP POLICY IF EXISTS expense_receipts_insert_active_members ON storage.objects;
CREATE POLICY expense_receipts_insert_active_members
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'expense-receipts'
    AND public.can_upload_expense_receipt_object(name)
  );

DROP POLICY IF EXISTS expense_receipts_delete_active_members ON storage.objects;
CREATE POLICY expense_receipts_delete_active_members
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'expense-receipts'
    AND public.can_delete_expense_receipt_object(name)
  );

-- ---------------------------------------------------------------------------
-- 8. Existing one-off ledgers
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_group RECORD;
BEGIN
  FOR v_group IN
    SELECT g.id FROM public.groups g WHERE g.kind = 'oneoff' ORDER BY g.id FOR UPDATE
  LOOP
    PERFORM public.capture_oneoff_ledger_receipt_audience(v_group.id);
  END LOOP;
END;
$$;

COMMIT;
