-- Members for another account are added only through checked paths.
--
-- Rule: a client (authenticated/anon) request never writes a group_members
-- row for an account directly. Every row is written by SECURITY DEFINER code
-- that checks the account first:
--
--   * a matching pending invitation: accept_group_invitation (invitation email
--     equals the account email), accept_pending_invitations_for_user and
--     handle_new_user (the signing-up account's own email),
--     accept_phone_invite_for_existing_user (profile phone equals the
--     invitation phone; no guest; no block either way);
--   * redeem_group_invite_link_registered (service_role; the caller joins
--     themselves);
--   * add_group_creator_as_owner (trigger; the creator's own owner row);
--   * connect_group_participant (contact or shared group; no guest; no block,
--     20261217190000) and relink_direct_participant (fires only after a
--     participant was linked through a checked path);
--   * public.add_group_member (new, below): contact match, no guest, no block;
--   * create_or_get_direct_group (below): for a new direct ledger with an
--     account, the same contact-or-shared-group, guest and block rules.
--
-- This migration:
--
-- 1. Drops the group_members INSERT policy. With no INSERT policy, RLS refuses
--    every client INSERT, including a client inserting its own row. No client
--    flow needs one: group creation uses the add_group_creator_as_owner
--    trigger, invitation acceptance and link redemption use the functions
--    above, and the group-members and invitations edge functions call
--    add_group_member.
--
-- 2. Adds a BEFORE UPDATE trigger: a client UPDATE may not change a row's
--    user_id or group_id (42501). A membership row always stays with the
--    account and group it was written for. Status and role changes keep the
--    existing UPDATE policies and the owner role rule.
--
-- 3. Adds public.add_group_member(p_group_id, p_user_id, p_role, p_contact_email,
--    p_contact_phone), SECURITY DEFINER, for the "add an existing account"
--    step of the group-members and invitations edge functions. Checks, in
--    order, all before any write:
--    a. Caller (the same rule the INSERT policy applied): an active owner of
--       the group may add any role; otherwise the caller must pass
--       is_user_group_owner and the role must be 'member'. Guest callers are
--       refused. Refusal: 42501 'Permission denied: only group owners can add
--       members'.
--    b. p_role is 'member' or 'owner' (22023).
--    c. Account: its auth.users email equals p_contact_email (trimmed,
--       case-insensitive, as get_user_id_by_email) or its profiles.phone
--       equals p_contact_phone (trimmed); it is not a guest; neither side has
--       blocked the other (caller = account is never a block). Every refusal
--       here raises the same 42501 'This account can''t be added to this
--       group'.
--    Then it inserts the row (role p_role, status active) and returns it. An
--    existing row raises 23505, as the direct insert did. The AFTER INSERT
--    triggers (participant row, activity) run as before.
--
-- 4. create_or_get_direct_group: when it creates a new direct ledger with an
--    account (p_counterparty_user_id), the account must match p_email/p_phone
--    or already be linked to a participant in a group the caller has shared
--    (group_members row of any status, or the group's creator), must not be a
--    guest, and must not be blocked either way. Refusal: 42501 'Could not open
--    that person'. Opening an existing direct ledger and the name-only branch
--    are unchanged.
--
-- Deploy order: migrations run before functions. Until the new edge functions
-- are live, the old group-members and invitations functions still insert with
-- the caller's token; RLS refuses that insert (42501) before any write, so
-- adding an existing account fails closed and works again once the functions
-- deploy. Their pending-invitation paths (accept_group_invitation,
-- accept_phone_invite_for_existing_user) and reactivation of a left row are
-- unchanged.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. No client INSERT on group_members
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Group owners can add members" ON public.group_members;

-- ---------------------------------------------------------------------------
-- 2. A client UPDATE keeps user_id and group_id
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prevent_client_group_member_identity_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.group_id IS DISTINCT FROM OLD.group_id THEN
    RAISE EXCEPTION 'Permission denied: a membership keeps its account and group'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_client_group_member_identity_change() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.prevent_client_group_member_identity_change() IS
  'Trigger: refuses (42501) client (authenticated/anon) UPDATEs that change group_members.user_id or group_id. service_role, direct DB sessions and SECURITY DEFINER functions are allowed.';

DROP TRIGGER IF EXISTS prevent_client_group_member_identity_change ON public.group_members;
CREATE TRIGGER prevent_client_group_member_identity_change
  BEFORE UPDATE ON public.group_members
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_client_group_member_identity_change();

-- ---------------------------------------------------------------------------
-- 3. add_group_member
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
         v_contact_phone IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM public.profiles pr
           WHERE pr.id = p_user_id
             AND pr.phone = v_contact_phone
         )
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
  'Adds an existing account to a group. Caller: an active owner (any role), or is_user_group_owner with role member; no guest caller (42501). The account must match p_contact_email (auth email, trimmed, case-insensitive) or p_contact_phone (profile phone, trimmed), must not be a guest and must not be blocked either way (42501, one message). Returns the new group_members row; 23505 if a row exists.';

-- ---------------------------------------------------------------------------
-- 4. create_or_get_direct_group: account checks for a new direct ledger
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
             v_phone IS NOT NULL
             AND EXISTS (
               SELECT 1
               FROM public.profiles pr
               WHERE pr.id = p_counterparty_user_id
                 AND pr.phone = v_phone
             )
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

COMMIT;
