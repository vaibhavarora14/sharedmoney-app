-- Invite links made for one named person, who can claim that name (#701, #647).
--
-- A group member makes a link for one person in the group who has no account
-- yet: a name-only `member` row or an `invited` email/phone row (user_id
-- NULL, not former). Whoever opens the link and signs in is asked "Is this
-- you?". Saying yes links their account to that person, so every split, payer
-- and both sides of every settlement follow them. Saying "Not me" redeems the
-- link with the existing redeem_group_invite_link, unchanged: they join as a
-- new person and the named person stays as it is.
--
-- This migration only ADDS:
--   1. group_invitations.target_participant_id (NULL for every existing row),
--      a composite foreign key that keeps the target in the invitation's
--      group, a shape check and an index;
--   2. a trigger that leaves targeted rows to the server: a client
--      (authenticated/anon) may not set or change target_participant_id, and
--      may only cancel a pending targeted row;
--   3. the server flag row `invite_claim`, inserted OFF;
--   4. create_participant_invite_link, get_invite_claim_preview and
--      claim_invite_participant. All three return nothing useful while the
--      flag is off.
--
-- Nothing existing is renamed, dropped or redefined. Generic links, email and
-- phone invites, redeem, the generic preview and connect_group_participant
-- keep their current definitions. sync_participant_state and
-- merge_participant_into_canonical are called, not changed.
--
-- ON DELETE CASCADE on the target: a targeted link only means "this person".
-- If the target row is deleted (it was merged into an account by connect, or
-- removed), the link row goes with it and its token resolves to nothing.
-- SET NULL would turn it into a working generic join link, and RESTRICT would
-- block the existing connect/merge and remove paths, so neither is used. A
-- target that gets an account or becomes former keeps the row, and every
-- function below then treats the link as not claimable.
--
-- Deploy order: safe before any client change. No live client or edge
-- function calls the new functions, the new column is nullable with no
-- default, and the flag is off.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Schema
-- ---------------------------------------------------------------------------

-- Target for the composite foreign key below (id is already unique; this
-- index lets (id, group_id) be referenced).
CREATE UNIQUE INDEX IF NOT EXISTS participants_id_group_id_uidx
  ON public.participants (id, group_id);

ALTER TABLE public.group_invitations
  ADD COLUMN IF NOT EXISTS target_participant_id UUID;

ALTER TABLE public.group_invitations
  DROP CONSTRAINT IF EXISTS group_invitations_target_participant_fkey;
ALTER TABLE public.group_invitations
  ADD CONSTRAINT group_invitations_target_participant_fkey
  FOREIGN KEY (target_participant_id, group_id)
  REFERENCES public.participants (id, group_id)
  ON DELETE CASCADE;

-- A targeted link is a single-use link invite: no email, no phone.
ALTER TABLE public.group_invitations
  DROP CONSTRAINT IF EXISTS group_invitations_target_link_shape;
ALTER TABLE public.group_invitations
  ADD CONSTRAINT group_invitations_target_link_shape
  CHECK (
    target_participant_id IS NULL
    OR (email IS NULL AND phone IS NULL AND max_uses = 1)
  );

CREATE INDEX IF NOT EXISTS idx_group_invitations_target_participant
  ON public.group_invitations (target_participant_id)
  WHERE target_participant_id IS NOT NULL;

COMMENT ON COLUMN public.group_invitations.target_participant_id IS
  'Link invites made for one named person: the participant (same group) the link lets its holder claim. NULL for generic links and email/phone invites. Set only by create_participant_invite_link; deleted with the participant.';

-- ---------------------------------------------------------------------------
-- 2. Client writes of targeted rows
-- ---------------------------------------------------------------------------

-- Not SECURITY DEFINER: it must see the caller's effective role. Server
-- writers (service_role, direct sessions, SECURITY DEFINER functions running
-- as their owner) are not checked.
CREATE OR REPLACE FUNCTION public.prevent_client_invitation_target_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.target_participant_id IS NOT NULL THEN
      RAISE EXCEPTION 'Permission denied: links for a named person are created by the server'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.target_participant_id IS DISTINCT FROM OLD.target_participant_id THEN
    RAISE EXCEPTION 'Permission denied: links for a named person are created by the server'
      USING ERRCODE = '42501';
  END IF;

  -- A targeted row may only be cancelled by a client (pending -> cancelled).
  IF OLD.target_participant_id IS NOT NULL
     AND (
       (NEW.status IS DISTINCT FROM OLD.status
        AND NOT (OLD.status = 'pending' AND NEW.status = 'cancelled'))
       OR NEW.group_id IS DISTINCT FROM OLD.group_id
       OR NEW.token IS DISTINCT FROM OLD.token
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.max_uses IS DISTINCT FROM OLD.max_uses
       OR NEW.uses_count IS DISTINCT FROM OLD.uses_count
       OR NEW.invited_by IS DISTINCT FROM OLD.invited_by
       OR NEW.accepted_by IS DISTINCT FROM OLD.accepted_by
       OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
     ) THEN
    RAISE EXCEPTION 'Permission denied: a link for a named person can only be cancelled'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_client_invitation_target_change() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.prevent_client_invitation_target_change() IS
  'Trigger: client (authenticated/anon) writes may not set or change group_invitations.target_participant_id, and may only cancel a pending targeted row (42501). service_role, direct DB sessions and SECURITY DEFINER functions are not checked.';

DROP TRIGGER IF EXISTS prevent_client_invitation_target_change ON public.group_invitations;
CREATE TRIGGER prevent_client_invitation_target_change
  BEFORE INSERT OR UPDATE ON public.group_invitations
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_client_invitation_target_change();

-- ---------------------------------------------------------------------------
-- 3. Server flag (off)
-- ---------------------------------------------------------------------------

INSERT INTO public.app_feature_flags (key, enabled)
VALUES ('invite_claim', false)
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. create_participant_invite_link
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_participant_invite_link(
  p_participant_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_participant RECORD;
  v_token TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_app_feature_enabled('invite_claim') THEN
    RAISE EXCEPTION 'invite_claim_disabled' USING ERRCODE = '42501';
  END IF;

  SELECT p.id, p.group_id
  INTO v_participant
  FROM public.participants p
  WHERE p.id = p_participant_id;

  -- Same rule as connecting a person: an active, non-guest member of the
  -- participant's group. An unknown id gets the same refusal.
  IF NOT FOUND
     OR NOT public.current_user_can_link_group_participants(v_participant.group_id) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;

  -- Lock order, shared with claim_invite_participant: the person row first,
  -- then that person's invitation rows. Both functions take the locks in
  -- this order, so a link being made and a link being claimed for the same
  -- person wait for each other instead of deadlocking.
  SELECT p.id, p.group_id, p.user_id, p.type
  INTO v_participant
  FROM public.participants p
  WHERE p.id = p_participant_id
  FOR UPDATE;

  -- Targeted links are for shared groups; direct ledgers keep today's
  -- connect path.
  IF NOT FOUND
     OR v_participant.user_id IS NOT NULL
     OR v_participant.type NOT IN ('member', 'invited')
     OR EXISTS (
       SELECT 1 FROM public.groups g
       WHERE g.id = v_participant.group_id AND g.kind = 'direct'
     ) THEN
    RAISE EXCEPTION 'not_claimable';
  END IF;

  -- One live link per person: a new link cancels older pending ones.
  UPDATE public.group_invitations
  SET status = 'cancelled'
  WHERE target_participant_id = v_participant.id
    AND status = 'pending';

  -- Same token format as create_group_share_link (64 hex characters).
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

  INSERT INTO public.group_invitations
    (group_id, email, phone, invited_by, token, status, expires_at,
     max_uses, target_participant_id)
  VALUES (
    v_participant.group_id,
    NULL,
    NULL,
    v_uid,
    v_token,
    'pending',
    CURRENT_TIMESTAMP + INTERVAL '7 days',
    1,
    v_participant.id
  );

  RETURN v_token;
END;
$$;

REVOKE ALL ON FUNCTION public.create_participant_invite_link(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_participant_invite_link(UUID) TO authenticated;

COMMENT ON FUNCTION public.create_participant_invite_link(UUID) IS
  'Creates a single-use invite link (valid 7 days) for one person without an account (user_id NULL, type member or invited) in a shared (not direct) group and returns its 64-hex token. Locks the person row before their invitation rows, as claim_invite_participant does. Caller must be an active, non-guest member of the group (current_user_can_link_group_participants). Cancels older pending links for the same person. Refusals: not_authenticated, invite_claim_disabled, not_allowed (42501); not_claimable.';

-- ---------------------------------------------------------------------------
-- 5. get_invite_claim_preview
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_invite_claim_preview(p_token TEXT)
RETURNS TABLE (
  group_name TEXT,
  inviter_first_name TEXT,
  person_name TEXT,
  member_count BIGINT,
  claimable BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_inv RECORD;
  v_target RECORD;
  v_inviter_name TEXT;
  v_person_name TEXT;
  v_claimable BOOLEAN;
BEGIN
  -- Every "no" below returns zero rows, so a token cannot be used to tell
  -- an unknown, generic, used, cancelled or expired link apart.
  IF v_uid IS NULL
     OR p_token IS NULL
     OR NOT public.is_app_feature_enabled('invite_claim') THEN
    RETURN;
  END IF;

  SELECT gi.group_id, gi.invited_by, gi.target_participant_id
  INTO v_inv
  FROM public.group_invitations gi
  WHERE gi.token = p_token
    AND gi.target_participant_id IS NOT NULL
    AND gi.email IS NULL
    AND gi.phone IS NULL
    AND gi.status = 'pending'
    AND gi.expires_at > CURRENT_TIMESTAMP
    AND gi.uses_count < COALESCE(gi.max_uses, 1);

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT p.full_name
  INTO v_target
  FROM public.participants p
  WHERE p.id = v_inv.target_participant_id
    AND p.group_id = v_inv.group_id
    AND p.user_id IS NULL
    AND p.type IN ('member', 'invited');

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- A block in either direction with the link's creator: no row.
  IF v_uid IS DISTINCT FROM v_inv.invited_by AND EXISTS (
    SELECT 1
    FROM public.user_blocks ub
    WHERE (ub.blocker_id = v_uid AND ub.blocked_user_id = v_inv.invited_by)
       OR (ub.blocker_id = v_inv.invited_by AND ub.blocked_user_id = v_uid)
  ) THEN
    RETURN;
  END IF;

  -- Names only. A value that looks like an email or a phone number is
  -- never returned.
  SELECT NULLIF(split_part(regexp_replace(BTRIM(pr.full_name), '\s+', ' ', 'g'), ' ', 1), '')
  INTO v_inviter_name
  FROM public.profiles pr
  WHERE pr.id = v_inv.invited_by;

  v_person_name := NULLIF(BTRIM(v_target.full_name), '');

  IF v_inviter_name ~ '@' OR v_inviter_name ~ '^\+?[0-9][0-9 ()-]{5,}$' THEN
    v_inviter_name := NULL;
  END IF;
  IF v_person_name ~ '@' OR v_person_name ~ '^\+?[0-9][0-9 ()-]{5,}$' THEN
    v_person_name := NULL;
  END IF;

  -- Whether this caller can say "yes": signed in with a full account and
  -- with no membership row and no linked person in the group yet.
  v_claimable :=
    NOT public.current_user_is_guest()
    AND NOT COALESCE(public.user_is_anonymous(v_uid), false)
    AND NOT EXISTS (
      SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = v_inv.group_id AND gm.user_id = v_uid
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.participants p
      WHERE p.group_id = v_inv.group_id AND p.user_id = v_uid
    );

  RETURN QUERY
  SELECT
    g.name::TEXT,
    v_inviter_name,
    v_person_name,
    (SELECT COUNT(*) FROM public.group_members gm
      WHERE gm.group_id = g.id AND gm.status = 'active'),
    v_claimable
  FROM public.groups g
  WHERE g.id = v_inv.group_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_invite_claim_preview(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_invite_claim_preview(TEXT) TO authenticated;

COMMENT ON FUNCTION public.get_invite_claim_preview(TEXT) IS
  'Signed-in callers only. For a pending, unexpired, unused link made for one person who can still be claimed (flag invite_claim on, no block with the link creator) returns one row: group_name, inviter_first_name, person_name, member_count (active members), claimable (caller is not a guest and has no membership or linked person in the group). Otherwise returns zero rows. Never returns amounts, contacts, ids or other names.';

-- ---------------------------------------------------------------------------
-- 6. claim_invite_participant
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_invite_participant(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_ref RECORD;
  v_inv RECORD;
  v_target RECORD;
  v_canonical_participant_id UUID;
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
  SELECT p.id, p.group_id, p.user_id, p.type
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
  UPDATE public.group_invitations gi
  SET target_participant_id = v_canonical_participant_id,
      status = CASE
        WHEN gi.id = v_inv.id THEN 'accepted'
        WHEN gi.status = 'pending' THEN 'cancelled'
        ELSE gi.status
      END,
      uses_count = CASE WHEN gi.id = v_inv.id THEN gi.uses_count + 1 ELSE gi.uses_count END,
      accepted_by = CASE WHEN gi.id = v_inv.id THEN v_uid ELSE gi.accepted_by END,
      accepted_at = CASE WHEN gi.id = v_inv.id THEN CURRENT_TIMESTAMP ELSE gi.accepted_at END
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
$$;

REVOKE ALL ON FUNCTION public.claim_invite_participant(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_invite_participant(TEXT) TO authenticated;

COMMENT ON FUNCTION public.claim_invite_participant(TEXT) IS
  'Links the signed-in, non-guest caller to the person a targeted invite link was made for, moving that person''s splits, payers and settlements to the caller (sync_participant_state, membership as member, merge_participant_into_canonical), and marks the link used. Returns {status: claimed|already_member, group_id} or {status: expired} (the link is marked expired). Refusals (message): not_authenticated, GUEST_SIGNIN_REQUIRED (42501); invalid (unknown, generic or flag off), already_member (caller already has a membership row or linked person in the group), used (used or cancelled), not_claimable (person linked, former or gone, a direct group, or a block with the link creator). Claims by one account in one group run one at a time (transaction advisory lock); locks the person row before the invitation row, as create_participant_invite_link does.';

COMMIT;
