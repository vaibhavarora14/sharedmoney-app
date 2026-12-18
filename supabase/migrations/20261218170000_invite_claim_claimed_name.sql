-- Join links: keep the name a claimed link was made for (#737, part of #701).
--
-- When someone claims a named person with a targeted link,
-- claim_invite_participant moves that person's history onto the claimer's
-- account row, and the name itself is gone. This migration keeps that name on
-- the used link, so the group can show "<account> joined as <name>".
--
-- This migration only:
--   1. ADDS group_invitations.claimed_person_name (TEXT, nullable, no
--      default; NULL for every existing row);
--   2. redefines claim_invite_participant(p_token TEXT) with the same
--      signature, grants, return values and behaviour. The one change: it
--      reads the target person's full_name (the row is already locked) and
--      stores it, trimmed, on the accepted invitation row as
--      claimed_person_name. A name that is empty or looks like an email or a
--      phone number (the checks get_invite_claim_preview uses) is stored as
--      NULL;
--   3. redefines prevent_client_invitation_target_change() so that
--      claimed_person_name is server-set, like target_participant_id: a
--      client (authenticated/anon) may not set it on insert nor change it on
--      update. Everything else in the trigger function is unchanged, and the
--      trigger itself is not recreated.
--
-- No other function, policy or table changes. "Not me" (redeem) leaves the
-- column NULL.
--
-- Deploy order: safe before any client change. The column is nullable with
-- no default and nothing requires it. The invitations edge function select
-- that reads it is deployed after migrations by deploy-edge-functions.yml;
-- clients treat the field as optional.
--
-- Rollback, in this order:
--   1. re-run the CREATE OR REPLACE FUNCTION blocks for
--      claim_invite_participant and prevent_client_invitation_target_change
--      from 20261218090000_invite_claim_participant.sql (with their
--      REVOKE/GRANT and COMMENT lines);
--   2. revert the invitations edge function GET list select (drop
--      claimed_person_name from it) and redeploy that function;
--   3. only then, optionally:
--        ALTER TABLE public.group_invitations DROP COLUMN IF EXISTS claimed_person_name;
--      The column can also stay in place, unused.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Schema
-- ---------------------------------------------------------------------------

ALTER TABLE public.group_invitations
  ADD COLUMN IF NOT EXISTS claimed_person_name TEXT;

COMMENT ON COLUMN public.group_invitations.claimed_person_name IS
  'Links made for one named person: the person''s name (trimmed) at the moment the link was claimed. NULL for every other invitation, for links redeemed with "Not me", and when the name was empty or looked like an email or a phone number. Set only by claim_invite_participant.';

-- ---------------------------------------------------------------------------
-- 2. Client writes of targeted rows (claimed_person_name is server-set)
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
    IF NEW.claimed_person_name IS NOT NULL THEN
      RAISE EXCEPTION 'Permission denied: the claimed name is set by the server'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.target_participant_id IS DISTINCT FROM OLD.target_participant_id THEN
    RAISE EXCEPTION 'Permission denied: links for a named person are created by the server'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.claimed_person_name IS DISTINCT FROM OLD.claimed_person_name THEN
    RAISE EXCEPTION 'Permission denied: the claimed name is set by the server'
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
  'Trigger: client (authenticated/anon) writes may not set or change group_invitations.target_participant_id or claimed_person_name, and may only cancel a pending targeted row (42501). service_role, direct DB sessions and SECURITY DEFINER functions are not checked.';

-- ---------------------------------------------------------------------------
-- 3. claim_invite_participant (stores claimed_person_name)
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
$$;

REVOKE ALL ON FUNCTION public.claim_invite_participant(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_invite_participant(TEXT) TO authenticated;

COMMENT ON FUNCTION public.claim_invite_participant(TEXT) IS
  'Links the signed-in, non-guest caller to the person a targeted invite link was made for, moving that person''s splits, payers and settlements to the caller (sync_participant_state, membership as member, merge_participant_into_canonical), and marks the link used, keeping the person''s name on it as claimed_person_name (NULL when empty or when it looks like an email or a phone number). Returns {status: claimed|already_member, group_id} or {status: expired} (the link is marked expired). Refusals (message): not_authenticated, GUEST_SIGNIN_REQUIRED (42501); invalid (unknown, generic or flag off), already_member (caller already has a membership row or linked person in the group), used (used or cancelled), not_claimable (person linked, former or gone, a direct group, or a block with the link creator). Claims by one account in one group run one at a time (transaction advisory lock); locks the person row before the invitation row, as create_participant_invite_link does.';

COMMIT;
