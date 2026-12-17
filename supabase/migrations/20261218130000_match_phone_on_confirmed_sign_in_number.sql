-- Match phone numbers only against a confirmed sign-in number.
--
-- A phone number now identifies an account only when it is that account's
-- confirmed sign-in number: auth.users.phone with phone_confirmed_at set
-- (WhatsApp sign-in creates accounts this way). The number saved on the
-- profile (profiles.phone) is contact information and is no longer used to
-- find, link, add or connect an account.
--
-- Numbers are compared as digits: the auth service stores the sign-in number
-- without a leading '+', invitations and participants store E.164 ('+' and
-- digits). public.user_has_confirmed_phone and
-- public.get_user_id_by_confirmed_phone strip everything but digits from the
-- input and match auth.users.phone stored with or without '+', so the unique
-- index on auth.users.phone is used.
--
-- Changed (signatures, return shapes, grants and every other rule unchanged):
--   * accept_phone_invite_for_existing_user: the target account's confirmed
--     sign-in number must be the invitation number. Otherwise 22023 as before
--     and nothing is written; the invitation stays pending.
--   * add_group_member: the p_contact_phone match uses the confirmed sign-in
--     number.
--   * connect_group_participant: rule 2a phone match (typed or saved number)
--     uses the confirmed sign-in number.
--   * create_or_get_direct_group: the p_phone match for a new direct ledger
--     uses the confirmed sign-in number.
--   * accept_group_invitation: a phone invitation is accepted only for an
--     account whose confirmed sign-in number is the invitation number and,
--     for a signed-in caller, only for the caller's own account. An
--     invitation with neither email nor phone (invite link) is redeemed
--     through its own token RPCs, not here. search_path is now pinned.
--
-- New:
--   * public.user_has_confirmed_phone(uuid, text): helper for the functions
--     above. No client role may execute it.
--   * public.get_user_id_by_confirmed_phone(text): account id whose confirmed
--     sign-in number is the given number, or NULL. service_role only; used by
--     the edge functions' phone lookup.
--
-- Email matching is unchanged. No existing rows are changed.
--
-- Deploy order: either order is safe.
--   * Migration first (the pipeline's order): the live edge functions still
--     find accounts by profile number. For an account whose number is not
--     its confirmed sign-in number, the functions above now refuse the link
--     before any write, so the request returns an error instead of linking.
--     Once the new edge functions are live they no longer find such accounts
--     and keep the invitation pending.
--   * Edge functions first: their lookup calls get_user_id_by_confirmed_phone;
--     while it does not exist they fall back to checking each profile-number
--     match against the account's confirmed sign-in number, so they find the
--     same accounts and only call the existing functions for them.

BEGIN;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.user_has_confirmed_phone(
  p_user_id UUID,
  p_phone TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH n AS (
    SELECT NULLIF(regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g'), '') AS digits
  )
  SELECT COALESCE((
    SELECT true
    FROM auth.users u, n
    WHERE p_user_id IS NOT NULL
      AND n.digits IS NOT NULL
      AND u.id = p_user_id
      AND u.phone IN (n.digits, '+' || n.digits)
      AND u.phone_confirmed_at IS NOT NULL
  ), false);
$$;

REVOKE ALL ON FUNCTION public.user_has_confirmed_phone(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.user_has_confirmed_phone(UUID, TEXT) IS
  'True when p_phone (compared as digits) is the confirmed sign-in number of p_user_id: auth.users.phone, stored with or without +, with phone_confirmed_at set. Profile phones are not used. Internal helper; no client role may execute it.';

CREATE OR REPLACE FUNCTION public.get_user_id_by_confirmed_phone(p_phone TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH n AS (
    SELECT NULLIF(regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g'), '') AS digits
  )
  SELECT u.id
  FROM auth.users u, n
  WHERE n.digits IS NOT NULL
    AND u.phone IN (n.digits, '+' || n.digits)
    AND u.phone_confirmed_at IS NOT NULL
  ORDER BY u.created_at, u.id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_user_id_by_confirmed_phone(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_id_by_confirmed_phone(TEXT) TO service_role;

COMMENT ON FUNCTION public.get_user_id_by_confirmed_phone(TEXT) IS
  'Returns the id of the account whose confirmed sign-in number (auth.users.phone with phone_confirmed_at set, stored with or without +) equals p_phone compared as digits, or NULL. Profile phones are not used. service_role only.';

-- ---------------------------------------------------------------------------
-- accept_phone_invite_for_existing_user
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accept_phone_invite_for_existing_user(
  p_group_id UUID,
  p_invitation_id UUID,
  p_user_id UUID,
  p_role TEXT DEFAULT 'member'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_role TEXT := COALESCE(NULLIF(TRIM(p_role), ''), 'member');
  v_invitation RECORD;
  v_placeholder RECORD;
  v_member RECORD;
  v_now TIMESTAMPTZ := CURRENT_TIMESTAMP;
BEGIN
  -- 1. Caller check before anything else (no reads of invitation data).
  IF v_caller IS NULL
     OR NOT public.current_user_can_link_group_participants(p_group_id) THEN
    RAISE EXCEPTION 'Permission denied: you must be an active member of this group to add people'
      USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('member', 'owner') THEN
    RAISE EXCEPTION 'Invalid role: must be member or owner'
      USING ERRCODE = '22023';
  END IF;

  IF v_role = 'owner' AND NOT EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = v_caller
      AND gm.status = 'active'
      AND gm.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'Permission denied: only group owners can add someone as an owner'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'Invitation and user are required'
      USING ERRCODE = '22023';
  END IF;

  -- 2. Lock the pending phone invitation of this group.
  SELECT gi.id, gi.phone
  INTO v_invitation
  FROM public.group_invitations gi
  WHERE gi.id = p_invitation_id
    AND gi.group_id = p_group_id
    AND gi.status = 'pending'
    AND gi.phone IS NOT NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending phone invitation not found for this group'
      USING ERRCODE = 'P0002';
  END IF;

  -- 3. The target must be the account the invitation was sent to: a
  --    non-guest whose confirmed sign-in number is the invitation number
  --    (user_has_confirmed_phone), and not blocked either way.
  IF NOT public.user_has_confirmed_phone(p_user_id, v_invitation.phone)
     OR EXISTS (
       SELECT 1
       FROM auth.users u
       WHERE u.id = p_user_id
         AND COALESCE(u.is_anonymous, false)
     )
     OR (
       v_caller <> p_user_id
       AND EXISTS (
         SELECT 1
         FROM public.user_blocks ub
         WHERE (ub.blocker_id = v_caller AND ub.blocked_user_id = p_user_id)
            OR (ub.blocker_id = p_user_id AND ub.blocked_user_id = v_caller)
       )
     ) THEN
    RAISE EXCEPTION 'This account cannot accept this phone invitation'
      USING ERRCODE = '22023';
  END IF;

  -- 4. Validate the link before writing anything.
  SELECT p.id, p.user_id
  INTO v_placeholder
  FROM public.participants p
  WHERE p.group_id = p_group_id
    AND p.phone = v_invitation.phone
  FOR UPDATE;

  IF FOUND
     AND v_placeholder.user_id IS NOT NULL
     AND v_placeholder.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'This phone invite is already connected to another account'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.participants p
    WHERE p.group_id = p_group_id
      AND p.user_id = p_user_id
      AND p.id IS DISTINCT FROM v_placeholder.id
  ) THEN
    RAISE EXCEPTION 'This account already has a person in this group'
      USING ERRCODE = '23505';
  END IF;

  -- 5. Accept the invitation.
  UPDATE public.group_invitations
  SET status = 'accepted',
      accepted_at = v_now,
      accepted_by = p_user_id
  WHERE id = v_invitation.id;

  -- 6. Link the invited placeholder (no-op if it is gone or already ours).
  UPDATE public.participants
  SET user_id = p_user_id,
      phone = NULL,
      type = 'member',
      role = v_role,
      joined_at = v_now,
      updated_at = v_now
  WHERE group_id = p_group_id
    AND phone = v_invitation.phone
    AND type = 'invited'
    AND user_id IS NULL;

  -- 7. Membership. An active row is kept as is; a left row is reactivated.
  INSERT INTO public.group_members (group_id, user_id, role, status, left_at)
  VALUES (p_group_id, p_user_id, v_role, 'active', NULL)
  ON CONFLICT (group_id, user_id)
  DO UPDATE SET
    role = EXCLUDED.role,
    status = 'active',
    left_at = NULL
  WHERE public.group_members.status = 'left';

  SELECT gm.id, gm.group_id, gm.user_id, gm.role, gm.joined_at
  INTO v_member
  FROM public.group_members gm
  WHERE gm.group_id = p_group_id
    AND gm.user_id = p_user_id;

  RETURN jsonb_build_object(
    'id', v_member.id,
    'group_id', v_member.group_id,
    'user_id', v_member.user_id,
    'role', v_member.role,
    'joined_at', v_member.joined_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_phone_invite_for_existing_user(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.accept_phone_invite_for_existing_user(UUID, UUID, UUID, TEXT) TO authenticated;

COMMENT ON FUNCTION public.accept_phone_invite_for_existing_user(UUID, UUID, UUID, TEXT) IS
  'Atomically accepts a pending phone invitation for an existing account: marks it accepted, links the invited placeholder participant and ensures an active membership. Caller must be an active, non-guest member (current_user_can_link_group_participants); adding an owner needs an active owner. The target''s confirmed sign-in number (auth.users.phone with phone_confirmed_at set) must be the invitation number, and the target must not be a guest, and must not be blocked by or have blocked the caller (22023 otherwise). 42501 when refused, 23505 when the placeholder or account is already linked, P0002 when no pending phone invitation exists.';

-- ---------------------------------------------------------------------------
-- add_group_member
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.add_group_member(
  p_group_id UUID,
  p_user_id UUID,
  p_role TEXT DEFAULT 'member',
  p_contact_email TEXT DEFAULT NULL,
  p_contact_phone TEXT DEFAULT NULL
)
RETURNS public.group_members
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_role TEXT := COALESCE(NULLIF(TRIM(p_role), ''), 'member');
  v_contact_email TEXT := NULLIF(LOWER(TRIM(p_contact_email)), '');
  v_contact_phone TEXT := NULLIF(TRIM(p_contact_phone), '');
  v_row public.group_members;
BEGIN
  -- a. Caller: the rule the INSERT policy applied, and no guest caller.
  IF v_caller IS NULL
     OR public.current_user_is_guest()
     OR NOT (
       public.is_user_active_group_owner(p_group_id, v_caller)
       OR (v_role = 'member' AND public.is_user_group_owner(p_group_id, v_caller))
     ) THEN
    RAISE EXCEPTION 'Permission denied: only group owners can add members'
      USING ERRCODE = '42501';
  END IF;

  -- b. Role.
  IF v_role NOT IN ('member', 'owner') THEN
    RAISE EXCEPTION 'Invalid role: must be member or owner'
      USING ERRCODE = '22023';
  END IF;

  -- c. Account: contact match, no guest, no block either way.
  IF p_user_id IS NULL
     OR NOT (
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
     )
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
    RAISE EXCEPTION 'This account can''t be added to this group'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.group_members (group_id, user_id, role)
  VALUES (p_group_id, p_user_id, v_role)
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.add_group_member(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.add_group_member(UUID, UUID, TEXT, TEXT, TEXT) TO authenticated;

COMMENT ON FUNCTION public.add_group_member(UUID, UUID, TEXT, TEXT, TEXT) IS
  'Adds an existing account to a group. Caller: an active owner (any role), or is_user_group_owner with role member; no guest caller (42501). The account must match p_contact_email (auth email, trimmed, case-insensitive) or p_contact_phone (its confirmed sign-in number, compared as digits), must not be a guest and must not be blocked either way (42501, one message). Returns the new group_members row; 23505 if a row exists.';

-- ---------------------------------------------------------------------------
-- connect_group_participant
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.connect_group_participant(
  p_participant_id UUID,
  p_user_id UUID,
  p_role TEXT DEFAULT 'member',
  p_contact_email TEXT DEFAULT NULL,
  p_contact_phone TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.connect_group_participant(UUID, UUID, TEXT, TEXT, TEXT) IS
  'Connects an existing group participant to an auth user while preserving transaction, split, and settlement history. User callers must be active, non-guest members of the group, and the account must match p_contact_email (auth email) or p_contact_phone (confirmed sign-in number, compared as digits), or the participant''s saved contact when both are NULL, or already be linked to a participant in a group the caller has shared; guest accounts and blocks in either direction are refused. Trusted callers (service_role, no JWT) skip these checks. p_role applies only for trusted callers and active group owners; other callers link as member, and an existing owner row stays owner.';

-- ---------------------------------------------------------------------------
-- create_or_get_direct_group
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_or_get_direct_group(
  p_counterparty_user_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner UUID;
  v_name TEXT;
  v_name_key TEXT;
  v_email TEXT;
  v_phone TEXT;
  v_group_id UUID;
  v_created BOOLEAN := FALSE;
  v_viewer_participant UUID;
  v_counterparty_participant UUID;
  v_low UUID;
  v_high UUID;
  v_profile_name TEXT;
BEGIN
  v_owner := auth.uid();
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  v_name := NULLIF(btrim(COALESCE(p_name, '')), '');
  v_email := NULLIF(lower(btrim(COALESCE(p_email, ''))), '');
  v_phone := NULLIF(btrim(COALESCE(p_phone, '')), '');

  IF v_email IS NOT NULL AND v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Enter a valid email like name@example.com.';
  END IF;
  IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Enter a valid phone number with area code.';
  END IF;

  IF p_counterparty_user_id IS NOT NULL THEN
    IF p_counterparty_user_id = v_owner THEN
      RAISE EXCEPTION 'Pick someone else';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_counterparty_user_id) THEN
      RAISE EXCEPTION 'That person does not have an account';
    END IF;

    v_low := LEAST(v_owner, p_counterparty_user_id);
    v_high := GREATEST(v_owner, p_counterparty_user_id);
    PERFORM pg_advisory_xact_lock(hashtextextended(v_low::text || ':' || v_high::text, 0));

    SELECT k.group_id INTO v_group_id
    FROM public.direct_group_keys k
    WHERE k.user_low = v_low AND k.user_high = v_high;

    IF v_group_id IS NULL THEN
      -- A new ledger adds the account to a group: same account rules as
      -- connect_group_participant (contact or shared group; no guest; no
      -- block either way).
      IF NOT (
           (
             v_email IS NOT NULL
             AND EXISTS (
               SELECT 1
               FROM auth.users u
               WHERE u.id = p_counterparty_user_id
                 AND LOWER(u.email) = v_email
             )
           )
           OR (
             -- Confirmed sign-in number only (not the profile phone).
             v_phone IS NOT NULL
             AND public.user_has_confirmed_phone(p_counterparty_user_id, v_phone)
           )
           OR EXISTS (
             SELECT 1
             FROM public.participants sp
             JOIN public.groups g ON g.id = sp.group_id
             WHERE sp.user_id = p_counterparty_user_id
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
           WHERE u.id = p_counterparty_user_id
             AND COALESCE(u.is_anonymous, false)
         )
         OR EXISTS (
           SELECT 1
           FROM public.user_blocks ub
           WHERE (ub.blocker_id = v_owner AND ub.blocked_user_id = p_counterparty_user_id)
              OR (ub.blocker_id = p_counterparty_user_id AND ub.blocked_user_id = v_owner)
         ) THEN
        RAISE EXCEPTION 'Could not open that person'
          USING ERRCODE = '42501';
      END IF;

      SELECT NULLIF(btrim(full_name), '') INTO v_profile_name
      FROM public.profiles
      WHERE id = p_counterparty_user_id;

      v_name := COALESCE(v_name, v_profile_name, 'Direct');

      INSERT INTO public.groups (name, created_by, kind)
      VALUES (left(v_name, 255), v_owner, 'direct')
      RETURNING id INTO v_group_id;

      INSERT INTO public.group_members (group_id, user_id, role, status)
      VALUES (v_group_id, p_counterparty_user_id, 'member', 'active')
      ON CONFLICT (group_id, user_id) DO NOTHING;

      INSERT INTO public.direct_group_keys (group_id, user_low, user_high)
      VALUES (v_group_id, v_low, v_high);

      v_created := TRUE;
    END IF;
  ELSE
    IF v_name IS NULL THEN
      RAISE EXCEPTION 'Enter a name';
    END IF;
    IF char_length(v_name) > 80 THEN
      RAISE EXCEPTION 'Name is too long';
    END IF;

    v_name_key := lower(regexp_replace(v_name, '\s+', ' ', 'g'));
    PERFORM pg_advisory_xact_lock(hashtextextended(v_owner::text || ':' || v_name_key, 0));

    SELECT k.group_id INTO v_group_id
    FROM public.direct_group_keys k
    WHERE k.owner_user_id = v_owner AND k.name_key = v_name_key;

    IF v_group_id IS NULL THEN
      INSERT INTO public.groups (name, created_by, kind)
      VALUES (left(v_name, 255), v_owner, 'direct')
      RETURNING id INTO v_group_id;

      INSERT INTO public.participants (
        group_id, user_id, email, phone, type, role, full_name
      )
      VALUES (
        v_group_id, NULL, v_email, v_phone, 'member', 'member', left(v_name, 255)
      );

      INSERT INTO public.direct_group_keys (group_id, owner_user_id, name_key)
      VALUES (v_group_id, v_owner, v_name_key);

      v_created := TRUE;
    ELSE
      UPDATE public.participants
      SET
        email = COALESCE(email, v_email),
        phone = COALESCE(phone, v_phone),
        full_name = COALESCE(NULLIF(btrim(full_name), ''), left(v_name, 255)),
        updated_at = CURRENT_TIMESTAMP
      WHERE group_id = v_group_id
        AND user_id IS NULL
        AND type = 'member';
    END IF;
  END IF;

  SELECT p.id INTO v_viewer_participant
  FROM public.participants p
  WHERE p.group_id = v_group_id AND p.user_id = v_owner
  ORDER BY p.created_at ASC
  LIMIT 1;

  IF p_counterparty_user_id IS NOT NULL THEN
    UPDATE public.participants
    SET full_name = COALESCE(NULLIF(btrim(full_name), ''), left(v_name, 255))
    WHERE group_id = v_group_id
      AND user_id = p_counterparty_user_id
      AND NULLIF(btrim(COALESCE(full_name, '')), '') IS NULL;

    SELECT p.id INTO v_counterparty_participant
    FROM public.participants p
    WHERE p.group_id = v_group_id AND p.user_id = p_counterparty_user_id
    ORDER BY p.created_at ASC
    LIMIT 1;
  ELSE
    SELECT p.id INTO v_counterparty_participant
    FROM public.participants p
    WHERE p.group_id = v_group_id AND p.user_id IS NULL AND p.type = 'member'
    ORDER BY p.created_at ASC
    LIMIT 1;
  END IF;

  IF v_viewer_participant IS NULL OR v_counterparty_participant IS NULL THEN
    RAISE EXCEPTION 'Could not open the direct ledger';
  END IF;

  RETURN jsonb_build_object(
    'group_id', v_group_id,
    'viewer_participant_id', v_viewer_participant,
    'counterparty_participant_id', v_counterparty_participant,
    'created', v_created
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_or_get_direct_group(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_or_get_direct_group(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- accept_group_invitation
-- ---------------------------------------------------------------------------
-- Same body as 20260408120000 with three changes:
--   * a phone invitation is accepted only for an account whose confirmed
--     sign-in number is the invitation number, and, when the caller is a
--     signed-in user, only for the caller's own account;
--   * an invitation with neither an email nor a phone (an invite link) is
--     not accepted here; links are redeemed by token through their own RPCs;
--   * search_path is pinned.
-- Email invitations behave as before. A refusal raises 42501 before any
-- write, so the invitation stays pending.

CREATE OR REPLACE FUNCTION public.accept_group_invitation(
  invitation_id UUID,
  accepting_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_invitation RECORD;
  v_email TEXT;
BEGIN
  -- 1. Get user email
  SELECT email INTO v_email FROM auth.users WHERE id = accepting_user_id;

  -- 2. Lock and Check Invitation
  SELECT * INTO v_invitation FROM public.group_invitations
  WHERE id = invitation_id AND status = 'pending' AND expires_at >= CURRENT_TIMESTAMP
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found or expired';
  END IF;

  IF v_invitation.email IS NULL THEN
    IF v_invitation.phone IS NULL
       OR (v_caller IS NOT NULL AND v_caller IS DISTINCT FROM accepting_user_id)
       OR NOT public.user_has_confirmed_phone(accepting_user_id, v_invitation.phone) THEN
      RAISE EXCEPTION 'Permission denied: this invitation cannot be accepted for this account'
        USING ERRCODE = '42501';
    END IF;
  ELSIF LOWER(v_invitation.email) != LOWER(v_email) THEN
    RAISE EXCEPTION 'Invitation email mismatch';
  END IF;

  -- 3. Update Invitation
  UPDATE public.group_invitations
  SET status = 'accepted', accepted_at = CURRENT_TIMESTAMP
  WHERE id = invitation_id;

  -- 4. Sync participant and ensure membership.
  PERFORM public.sync_participant_state(
    v_invitation.group_id,
    accepting_user_id,
    v_invitation.email,
    'member',
    'member'
  );

  INSERT INTO public.group_members (group_id, user_id, role)
  VALUES (v_invitation.group_id, accepting_user_id, 'member')
  ON CONFLICT (group_id, user_id) DO UPDATE SET status = 'active', left_at = NULL;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_group_invitation(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_group_invitation(UUID, UUID) TO authenticated;

COMMIT;
