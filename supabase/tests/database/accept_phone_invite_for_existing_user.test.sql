-- accept_phone_invite_for_existing_user (#673).
--
-- One SECURITY DEFINER RPC accepts a pending phone invitation, links the
-- invited placeholder and ensures the membership, all in one transaction.
-- Caller rule: current_user_can_link_group_participants (active, non-guest
-- member; no creator fallback). Refusals must change nothing.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(71);

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

SELECT ok(
  has_function_privilege('authenticated',
    'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)', 'EXECUTE'),
  'authenticated can execute accept_phone_invite_for_existing_user'
);
SELECT ok(
  NOT has_function_privilege('anon',
    'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)', 'EXECUTE'),
  'anon cannot execute accept_phone_invite_for_existing_user'
);
SELECT ok(
  NOT has_function_privilege('service_role',
    'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)', 'EXECUTE'),
  'service_role is not granted accept_phone_invite_for_existing_user'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_proc p, aclexplode(p.proacl) a
    WHERE p.oid = 'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)'::regprocedure
      AND a.grantee = 0
  ),
  'PUBLIC has no EXECUTE on accept_phone_invite_for_existing_user'
);
SELECT ok(
  (SELECT prosecdef FROM pg_proc
   WHERE oid = 'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)'::regprocedure),
  'accept_phone_invite_for_existing_user is SECURITY DEFINER'
);
SELECT ok(
  (SELECT 'search_path=public, pg_temp' = ANY (proconfig) FROM pg_proc
   WHERE oid = 'public.accept_phone_invite_for_existing_user(uuid, uuid, uuid, text)'::regprocedure),
  'accept_phone_invite_for_existing_user pins search_path'
);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------
-- a3..01 creator (left)    a3..02 owner          a3..03 active member
-- a3..04 guest (member)    a3..05 outsider
-- a3..11.. a3..18 invitees (profile phone +9198000000NN matches invitation NN)
-- a3..19 guest account (anonymous) whose profile phone matches invitation 09
-- a3..20 invitee for invitation 10, used for the block checks
-- b3..02 another group with its own pending phone invitation d3..12

INSERT INTO auth.users (id, email) VALUES
  ('a3000000-0000-4000-8000-000000000001', 'creator-673@example.com'),
  ('a3000000-0000-4000-8000-000000000002', 'owner-673@example.com'),
  ('a3000000-0000-4000-8000-000000000003', 'member-673@example.com'),
  ('a3000000-0000-4000-8000-000000000004', 'guest-673@example.com'),
  ('a3000000-0000-4000-8000-000000000005', 'outsider-673@example.com'),
  ('a3000000-0000-4000-8000-000000000011', 'invitee1-673@example.com'),
  ('a3000000-0000-4000-8000-000000000012', 'invitee2-673@example.com'),
  ('a3000000-0000-4000-8000-000000000013', 'invitee3-673@example.com'),
  ('a3000000-0000-4000-8000-000000000014', 'invitee4-673@example.com'),
  ('a3000000-0000-4000-8000-000000000015', 'invitee5-673@example.com'),
  ('a3000000-0000-4000-8000-000000000016', 'invitee6-673@example.com'),
  ('a3000000-0000-4000-8000-000000000017', 'invitee7-673@example.com'),
  ('a3000000-0000-4000-8000-000000000018', 'invitee8-673@example.com'),
  ('a3000000-0000-4000-8000-000000000019', 'guest-invitee-673@example.com'),
  ('a3000000-0000-4000-8000-000000000020', 'invitee10-673@example.com');

-- Guest accounts are created by GoTrue with a ticket; flip the flag directly.
UPDATE auth.users SET is_anonymous = true
WHERE id = 'a3000000-0000-4000-8000-000000000019';

-- Profile phones, stored as the edge functions normalise them (E.164).
UPDATE public.profiles pr
SET phone = v.phone
FROM (VALUES
  ('a3000000-0000-4000-8000-000000000011'::uuid, '+919800000001'),
  ('a3000000-0000-4000-8000-000000000012'::uuid, '+919800000002'),
  ('a3000000-0000-4000-8000-000000000013'::uuid, '+919800000003'),
  ('a3000000-0000-4000-8000-000000000014'::uuid, '+919800000004'),
  ('a3000000-0000-4000-8000-000000000015'::uuid, '+919800000005'),
  ('a3000000-0000-4000-8000-000000000016'::uuid, '+919800000006'),
  ('a3000000-0000-4000-8000-000000000017'::uuid, '+919800000007'),
  ('a3000000-0000-4000-8000-000000000018'::uuid, '+919800000008'),
  ('a3000000-0000-4000-8000-000000000019'::uuid, '+919800000009'),
  ('a3000000-0000-4000-8000-000000000020'::uuid, '+919800000010')
) AS v(id, phone)
WHERE pr.id = v.id;

-- The same numbers as confirmed sign-in numbers (auth.users.phone, stored
-- without '+', with phone_confirmed_at set): a phone number matches an
-- account only through its confirmed sign-in number.
UPDATE auth.users u
SET phone = LTRIM(pr.phone, '+'), phone_confirmed_at = now()
FROM public.profiles pr
WHERE pr.id = u.id
  AND u.id::text LIKE 'a3000000-0000-4000-8000-0000000000%'
  AND pr.phone IS NOT NULL;

SELECT is(
  (SELECT count(*)::int FROM public.profiles
   WHERE id::text LIKE 'a3000000-0000-4000-8000-0000000000%' AND phone IS NOT NULL),
  10,
  'fixtures: every invitee has a profile phone'
);

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b3000000-0000-4000-8000-000000000001', 'Phone invite RPC',
   'a3000000-0000-4000-8000-000000000001'),
  ('b3000000-0000-4000-8000-000000000002', 'Phone invite RPC other group',
   'a3000000-0000-4000-8000-000000000005');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', 'owner', 'active'),
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000003', 'member', 'active'),
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000004', 'member', 'active')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status;

-- The creator has left (groups.created_by still points at them).
UPDATE public.group_members
SET status = 'left', left_at = now()
WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
  AND user_id = 'a3000000-0000-4000-8000-000000000001';

-- Pending phone invitations (the insert trigger creates the invited placeholders).
INSERT INTO public.group_invitations (id, group_id, phone, invited_by, status, token) VALUES
  ('d3000000-0000-4000-8000-000000000001', 'b3000000-0000-4000-8000-000000000001', '+919800000001', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-1'),
  ('d3000000-0000-4000-8000-000000000002', 'b3000000-0000-4000-8000-000000000001', '+919800000002', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-2'),
  ('d3000000-0000-4000-8000-000000000003', 'b3000000-0000-4000-8000-000000000001', '+919800000003', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-3'),
  ('d3000000-0000-4000-8000-000000000004', 'b3000000-0000-4000-8000-000000000001', '+919800000004', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-4'),
  ('d3000000-0000-4000-8000-000000000005', 'b3000000-0000-4000-8000-000000000001', '+919800000005', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-5'),
  ('d3000000-0000-4000-8000-000000000006', 'b3000000-0000-4000-8000-000000000001', '+919800000006', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-6'),
  ('d3000000-0000-4000-8000-000000000007', 'b3000000-0000-4000-8000-000000000001', '+919800000007', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-7'),
  ('d3000000-0000-4000-8000-000000000008', 'b3000000-0000-4000-8000-000000000001', '+919800000008', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-8'),
  ('d3000000-0000-4000-8000-000000000009', 'b3000000-0000-4000-8000-000000000001', '+919800000009', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-9'),
  ('d3000000-0000-4000-8000-000000000010', 'b3000000-0000-4000-8000-000000000001', '+919800000010', 'a3000000-0000-4000-8000-000000000002', 'pending', 'tok-673-10'),
  ('d3000000-0000-4000-8000-000000000012', 'b3000000-0000-4000-8000-000000000002', '+919800000001', 'a3000000-0000-4000-8000-000000000005', 'pending', 'tok-673-12');

-- Fingerprint of every row the RPC could touch in this group.
CREATE FUNCTION pg_temp.group_state() RETURNS TEXT LANGUAGE sql AS $$
  SELECT md5(
    COALESCE((SELECT string_agg(gi::text, '|' ORDER BY gi.id) FROM public.group_invitations gi
              WHERE gi.group_id = 'b3000000-0000-4000-8000-000000000001'), '')
    || '#' ||
    COALESCE((SELECT string_agg(p::text, '|' ORDER BY p.id) FROM public.participants p
              WHERE p.group_id = 'b3000000-0000-4000-8000-000000000001'), '')
    || '#' ||
    COALESCE((SELECT string_agg(gm::text, '|' ORDER BY gm.id) FROM public.group_members gm
              WHERE gm.group_id = 'b3000000-0000-4000-8000-000000000001'), '')
  );
$$;
CREATE TEMP TABLE state_before (s TEXT);

CREATE TEMP TABLE placeholders AS
SELECT phone, id FROM public.participants
WHERE group_id = 'b3000000-0000-4000-8000-000000000001' AND phone IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Owner: accepts, links and adds in one call
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT is(
  public.accept_phone_invite_for_existing_user(
    'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000001',
    'a3000000-0000-4000-8000-000000000011', 'member') ->> 'user_id',
  'a3000000-0000-4000-8000-000000000011',
  'owner: the RPC returns the new membership'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT status || '/' || accepted_by::text FROM public.group_invitations
   WHERE id = 'd3000000-0000-4000-8000-000000000001'),
  'accepted/a3000000-0000-4000-8000-000000000011',
  'owner: the invitation is accepted by the invitee'
);
SELECT is(
  (SELECT user_id::text || '/' || type || '/' || COALESCE(phone, 'no-phone') FROM public.participants
   WHERE id = (SELECT id FROM placeholders WHERE phone = '+919800000001')),
  'a3000000-0000-4000-8000-000000000011/member/no-phone',
  'owner: the invited placeholder itself is linked'
);
SELECT is(
  (SELECT status || '/' || role FROM public.group_members
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000011'),
  'active/member',
  'owner: the invitee is an active member'
);
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000011'),
  1,
  'owner: no duplicate person for the invitee'
);

-- ---------------------------------------------------------------------------
-- Active non-owner member: same result (the #673 bug)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT is(
  public.accept_phone_invite_for_existing_user(
    'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000002',
    'a3000000-0000-4000-8000-000000000012', NULL) ->> 'role',
  'member',
  'active member: the RPC returns the new membership (NULL role means member)'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT status || '/' || accepted_by::text FROM public.group_invitations
   WHERE id = 'd3000000-0000-4000-8000-000000000002'),
  'accepted/a3000000-0000-4000-8000-000000000012',
  'active member: the invitation is accepted'
);
SELECT is(
  (SELECT user_id::text || '/' || type || '/' || COALESCE(phone, 'no-phone') FROM public.participants
   WHERE id = (SELECT id FROM placeholders WHERE phone = '+919800000002')),
  'a3000000-0000-4000-8000-000000000012/member/no-phone',
  'active member: the invited placeholder is linked'
);
SELECT is(
  (SELECT status || '/' || role FROM public.group_members
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000012'),
  'active/member',
  'active member: the invitee is an active member'
);
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000012'),
  1,
  'active member: no duplicate person for the invitee'
);
SELECT is(
  (SELECT count(*)::int FROM public.group_activity
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND action = 'invite_accepted'
     AND actor_id = 'a3000000-0000-4000-8000-000000000003'),
  1,
  'active member: the accept is logged with the caller as actor'
);

-- The invitation is used up: a second call finds no pending invitation.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000002',
      'a3000000-0000-4000-8000-000000000012', 'member')$$,
  'P0002',
  'Pending phone invitation not found for this group',
  'an accepted invitation cannot be used again'
);
-- An unknown invitation id is not found.
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-0000000000ff',
      'a3000000-0000-4000-8000-000000000013', 'member')$$,
  'P0002',
  'Pending phone invitation not found for this group',
  'an unknown invitation is not found'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Refusals: 42501 with the exact message and no rows changed
-- ---------------------------------------------------------------------------

INSERT INTO state_before SELECT pg_temp.group_state();

-- Departed creator.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
      'a3000000-0000-4000-8000-000000000013', 'member')$$,
  '42501',
  'Permission denied: you must be an active member of this group to add people',
  'a creator who has left the group is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'departed creator: no rows changed');

-- Guest (anonymous session on an active member row).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":true}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
      'a3000000-0000-4000-8000-000000000013', 'member')$$,
  '42501',
  'Permission denied: you must be an active member of this group to add people',
  'a guest is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'guest: no rows changed');

-- Non-member.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
      'a3000000-0000-4000-8000-000000000013', 'member')$$,
  '42501',
  'Permission denied: you must be an active member of this group to add people',
  'a non-member is refused'
);
-- A non-member probing an unknown invitation gets the same refusal (no oracle).
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-0000000000ff',
      'a3000000-0000-4000-8000-000000000013', 'member')$$,
  '42501',
  'Permission denied: you must be an active member of this group to add people',
  'a non-member is refused before the invitation is looked up'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'non-member: no rows changed');

-- No JWT at all (direct session as authenticated): refused.
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
      'a3000000-0000-4000-8000-000000000013', 'member')$$,
  '42501',
  'Permission denied: you must be an active member of this group to add people',
  'a caller without a JWT is refused'
);
RESET ROLE;

-- anon role cannot call it at all.
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
      'a3000000-0000-4000-8000-000000000013', 'member')$$,
  '42501',
  'permission denied for function accept_phone_invite_for_existing_user',
  'anon cannot call the RPC'
);
RESET ROLE;

-- A non-owner member cannot add someone as an owner.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
      'a3000000-0000-4000-8000-000000000013', 'owner')$$,
  '42501',
  'Permission denied: only group owners can add someone as an owner',
  'a non-owner member cannot grant ownership'
);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
      'a3000000-0000-4000-8000-000000000013', 'admin')$$,
  '22023',
  'Invalid role: must be member or owner',
  'an unknown role is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'role refusals: no rows changed');

-- The refused invitation is still usable by an active member afterwards.
SELECT is(
  (SELECT status FROM public.group_invitations WHERE id = 'd3000000-0000-4000-8000-000000000003'),
  'pending',
  'refused calls left the invitation pending'
);

-- ---------------------------------------------------------------------------
-- Owner can add an owner
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT is(
  public.accept_phone_invite_for_existing_user(
    'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003',
    'a3000000-0000-4000-8000-000000000013', 'owner') ->> 'role',
  'owner',
  'an active owner can add someone as an owner'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(
  (SELECT role || '/' || type FROM public.participants
   WHERE id = (SELECT id FROM placeholders WHERE phone = '+919800000003')),
  'owner/member',
  'the placeholder gets the owner role'
);

-- ---------------------------------------------------------------------------
-- Already linked
-- ---------------------------------------------------------------------------

-- Placeholder 4 is already linked to another account (the outsider).
UPDATE public.participants
SET user_id = 'a3000000-0000-4000-8000-000000000005', type = 'member'
WHERE id = (SELECT id FROM placeholders WHERE phone = '+919800000004');

DELETE FROM state_before;
INSERT INTO state_before SELECT pg_temp.group_state();

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000004',
      'a3000000-0000-4000-8000-000000000014', 'member')$$,
  '23505',
  'This phone invite is already connected to another account',
  'a placeholder linked to another account is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'already linked elsewhere: no rows changed');
SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000014'),
  0,
  'already linked elsewhere: the invitee was not added'
);

-- Invitee 8 is already an active member with their own person row.
INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000018', 'member', 'active');

DELETE FROM state_before;
INSERT INTO state_before SELECT pg_temp.group_state();

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000008',
      'a3000000-0000-4000-8000-000000000018', 'member')$$,
  '23505',
  'This account already has a person in this group',
  'an account that already has its own person in the group is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'account already has a person: no rows changed');

-- Placeholder 5 is already linked to invitee 5, who is already a member:
-- the call is idempotent (accepts the invitation, no duplicate rows).
UPDATE public.participants
SET user_id = 'a3000000-0000-4000-8000-000000000015', type = 'member'
WHERE id = (SELECT id FROM placeholders WHERE phone = '+919800000005');
INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000015', 'member', 'active');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000005',
      'a3000000-0000-4000-8000-000000000015', 'member')$$,
  'already linked to the same account and already a member: succeeds'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(
  (SELECT status FROM public.group_invitations WHERE id = 'd3000000-0000-4000-8000-000000000005'),
  'accepted',
  'already linked to the same account: the invitation is accepted'
);
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000015'),
  1,
  'already linked to the same account: still one person'
);
SELECT is(
  (SELECT count(*)::int || '/' || min(status) FROM public.group_members
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000015'),
  '1/active',
  'already linked to the same account: still one active membership'
);

-- ---------------------------------------------------------------------------
-- Already a member (membership row exists, no person row yet)
-- ---------------------------------------------------------------------------

-- Invitee 6: active membership whose person row is gone.
INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000016', 'member', 'active');
DELETE FROM public.participants
WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
  AND user_id = 'a3000000-0000-4000-8000-000000000016';

-- Invitee 7: membership that was left, person row gone.
INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000017', 'member', 'left', now());
DELETE FROM public.participants
WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
  AND user_id = 'a3000000-0000-4000-8000-000000000017';

CREATE TEMP TABLE member6_before AS
SELECT id, role, joined_at FROM public.group_members
WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
  AND user_id = 'a3000000-0000-4000-8000-000000000016';
GRANT SELECT ON member6_before TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT is(
  public.accept_phone_invite_for_existing_user(
    'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000006',
    'a3000000-0000-4000-8000-000000000016', 'member') ->> 'id',
  (SELECT id::text FROM member6_before),
  'already an active member: returns the existing membership'
);
SELECT lives_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000007',
      'a3000000-0000-4000-8000-000000000017', 'member')$$,
  'a member who left: succeeds'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT count(*)::int FROM public.group_members gm
   JOIN member6_before b ON b.id = gm.id AND b.role = gm.role AND b.joined_at = gm.joined_at
   WHERE gm.status = 'active'),
  1,
  'already an active member: the membership row is unchanged'
);
SELECT is(
  (SELECT user_id::text FROM public.participants
   WHERE id = (SELECT id FROM placeholders WHERE phone = '+919800000006')),
  'a3000000-0000-4000-8000-000000000016',
  'already an active member: the placeholder is linked'
);
SELECT is(
  (SELECT status FROM public.group_invitations WHERE id = 'd3000000-0000-4000-8000-000000000006'),
  'accepted',
  'already an active member: the invitation is accepted'
);
SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000016'),
  1,
  'already an active member: no duplicate membership'
);
SELECT is(
  (SELECT status || '/' || COALESCE(left_at::text, 'no-left-at') FROM public.group_members
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000017'),
  'active/no-left-at',
  'a member who left is reactivated'
);
SELECT is(
  (SELECT user_id::text || '/' || type FROM public.participants
   WHERE id = (SELECT id FROM placeholders WHERE phone = '+919800000007')),
  'a3000000-0000-4000-8000-000000000017/member',
  'a member who left: the placeholder is linked as a member'
);
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001'
     AND user_id = 'a3000000-0000-4000-8000-000000000017'),
  1,
  'a member who left: one person'
);

-- ---------------------------------------------------------------------------
-- Target checks: the account must own the invited phone, must not be a guest,
-- and must not be blocked either way. 22023 with the exact message, no rows
-- changed.
-- ---------------------------------------------------------------------------

DELETE FROM state_before;
INSERT INTO state_before SELECT pg_temp.group_state();
CREATE TEMP TABLE other_group_before AS
SELECT md5(string_agg(gi::text, '|' ORDER BY gi.id)) AS s
FROM public.group_invitations gi
WHERE gi.group_id = 'b3000000-0000-4000-8000-000000000002';

-- An active member passes an account whose profile phone is not the
-- invitation phone (the outsider has no profile phone).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000009',
      'a3000000-0000-4000-8000-000000000005', 'member')$$,
  '22023',
  'This account cannot accept this phone invitation',
  'an account without the invitation phone is refused'
);
-- An account whose profile phone is a different invited number.
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000009',
      'a3000000-0000-4000-8000-000000000020', 'member')$$,
  '22023',
  'This account cannot accept this phone invitation',
  'an account with another phone is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'mismatched account: no rows changed');

-- A guest (anonymous) account is refused even though its profile phone matches.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000009',
      'a3000000-0000-4000-8000-000000000019', 'member')$$,
  '22023',
  'This account cannot accept this phone invitation',
  'a guest account as the target is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'guest target: no rows changed');

-- The caller blocked the target.
INSERT INTO public.user_blocks (blocker_id, blocked_user_id) VALUES
  ('a3000000-0000-4000-8000-000000000003', 'a3000000-0000-4000-8000-000000000020');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000010',
      'a3000000-0000-4000-8000-000000000020', 'member')$$,
  '22023',
  'This account cannot accept this phone invitation',
  'caller blocked the target: refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'caller blocked the target: no rows changed');

-- The target blocked the caller (the caller cannot see this row under RLS).
DELETE FROM public.user_blocks
WHERE blocker_id = 'a3000000-0000-4000-8000-000000000003';
INSERT INTO public.user_blocks (blocker_id, blocked_user_id) VALUES
  ('a3000000-0000-4000-8000-000000000020', 'a3000000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000010',
      'a3000000-0000-4000-8000-000000000020', 'member')$$,
  '22023',
  'This account cannot accept this phone invitation',
  'target blocked the caller: refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'target blocked the caller: no rows changed');

-- An invitation from another group, passed with this group's id.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000012',
      'a3000000-0000-4000-8000-000000000011', 'member')$$,
  'P0002',
  'Pending phone invitation not found for this group',
  'an invitation from another group is not found'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.group_state(), (SELECT s FROM state_before),
  'other-group invitation: no rows changed in this group');
SELECT is(
  (SELECT md5(string_agg(gi::text, '|' ORDER BY gi.id)) FROM public.group_invitations gi
   WHERE gi.group_id = 'b3000000-0000-4000-8000-000000000002'),
  (SELECT s FROM other_group_before),
  'other-group invitation: the other group''s invitation is unchanged'
);

-- With the block removed the same call succeeds (the checks do not over-refuse).
DELETE FROM public.user_blocks
WHERE blocker_id = 'a3000000-0000-4000-8000-000000000020';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT is(
  public.accept_phone_invite_for_existing_user(
    'b3000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000010',
    'a3000000-0000-4000-8000-000000000020', 'member') ->> 'user_id',
  'a3000000-0000-4000-8000-000000000020',
  'no block: the matching account is added'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(
  (SELECT status || '/' || accepted_by::text FROM public.group_invitations
   WHERE id = 'd3000000-0000-4000-8000-000000000010'),
  'accepted/a3000000-0000-4000-8000-000000000020',
  'no block: the invitation is accepted'
);
SELECT is(
  (SELECT status FROM public.group_invitations WHERE id = 'd3000000-0000-4000-8000-000000000009'),
  'pending',
  'refused target checks left invitation 9 pending'
);

-- ---------------------------------------------------------------------------
-- Client writes stay locked down (the RPC is the only path)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
-- RLS filters the row out: 0 rows updated, no error (checked below).
UPDATE public.group_invitations SET status = 'accepted'
WHERE id = 'd3000000-0000-4000-8000-000000000008';
SELECT throws_ok(
  $$INSERT INTO public.group_members (group_id, user_id, role)
    VALUES ('b3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000014', 'member')$$,
  '42501',
  'new row violates row-level security policy for table "group_members"',
  'a non-owner still cannot insert group_members directly (RLS unchanged)'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT status FROM public.group_invitations
   WHERE id = 'd3000000-0000-4000-8000-000000000008'),
  'pending',
  'a non-owner still cannot accept an invitation directly (RLS unchanged)'
);
SELECT is(
  (SELECT count(*)::int FROM public.group_invitations
   WHERE group_id = 'b3000000-0000-4000-8000-000000000001' AND status = 'pending'),
  3,
  'only the refused invitations (4, 8 and 9) are still pending'
);

SELECT * FROM finish();
ROLLBACK;
