-- Members for another account are added only through checked paths.
--
-- * A client cannot INSERT a group_members row (for anyone, itself included)
--   and cannot move a row to another account or group with UPDATE.
-- * Those direct writes therefore cannot place an account in a group the
--   caller shares, so connect_group_participant's shared-group rule is not met.
-- * add_group_member: caller rule (active owner any role; group owner adds
--   'member'; no guest caller) and account rule (contact match, no guest, no
--   block either way). Every refusal has its exact message and writes nothing.
-- * Still working: the owner add flow (email and phone), email, phone and link
--   invitations, group creation, reuse through a shared group, and a direct
--   ledger with a person the caller shares a group with or knows the contact of.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(43);

-- O  owner and creator of G1-G4; M active member of G1; L left member of G1.
-- Targets: T (email), TP (phone), X (unrelated), GU (guest), B1 (blocked by
-- O), B2 (blocks O), EI (email invite), PI (phone invite), LR (link), U
-- (creates a group), Y and R (share G2 with O), Z (no shared group).
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('ad000000-0000-4000-8000-000000000001', 'owner-add@example.com', false),
  ('ad000000-0000-4000-8000-000000000002', 'member-add@example.com', false),
  ('ad000000-0000-4000-8000-000000000003', 'add-email@example.com', false),
  ('ad000000-0000-4000-8000-000000000004', 'add-phone@example.com', false),
  ('ad000000-0000-4000-8000-000000000005', 'x-add@example.com', false),
  ('ad000000-0000-4000-8000-000000000006', 'guest-add@example.com', false),
  ('ad000000-0000-4000-8000-000000000007', 'blocked-add@example.com', false),
  ('ad000000-0000-4000-8000-000000000008', 'blocking-add@example.com', false),
  ('ad000000-0000-4000-8000-000000000009', 'left-add@example.com', false),
  ('ad000000-0000-4000-8000-00000000000a', 'email-invite-add@example.com', false),
  ('ad000000-0000-4000-8000-00000000000b', 'phone-invite-add@example.com', false),
  ('ad000000-0000-4000-8000-00000000000c', 'link-add@example.com', false),
  ('ad000000-0000-4000-8000-00000000000d', 'creator-add@example.com', false),
  ('ad000000-0000-4000-8000-00000000000e', 'shared-y-add@example.com', false),
  ('ad000000-0000-4000-8000-00000000000f', 'z-add@example.com', false),
  ('ad000000-0000-4000-8000-000000000010', 'shared-r-add@example.com', false);

-- Guest account: inserted as a regular row (the insert trigger needs a
-- guest-start ticket), then marked anonymous.
UPDATE auth.users SET is_anonymous = true
WHERE id = 'ad000000-0000-4000-8000-000000000006';

INSERT INTO public.profiles (id, phone) VALUES
  ('ad000000-0000-4000-8000-000000000004', '+919811000004'),
  ('ad000000-0000-4000-8000-00000000000b', '+919811000011')
ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone;

-- The same numbers as confirmed sign-in numbers (phone numbers match an
-- account only through auth.users.phone with phone_confirmed_at set).
UPDATE auth.users SET phone = '919811000004', phone_confirmed_at = now()
WHERE id = 'ad000000-0000-4000-8000-000000000004';
UPDATE auth.users SET phone = '919811000011', phone_confirmed_at = now()
WHERE id = 'ad000000-0000-4000-8000-00000000000b';

INSERT INTO public.user_blocks (blocker_id, blocked_user_id) VALUES
  ('ad000000-0000-4000-8000-000000000001', 'ad000000-0000-4000-8000-000000000007'),
  ('ad000000-0000-4000-8000-000000000008', 'ad000000-0000-4000-8000-000000000001');

-- Group creation adds O's owner row (trigger).
INSERT INTO public.groups (id, name, created_by) VALUES
  ('bd000000-0000-4000-8000-000000000001', 'Add paths one', 'ad000000-0000-4000-8000-000000000001'),
  ('bd000000-0000-4000-8000-000000000002', 'Add paths shared', 'ad000000-0000-4000-8000-000000000001'),
  ('bd000000-0000-4000-8000-000000000003', 'Add paths connect', 'ad000000-0000-4000-8000-000000000001'),
  ('bd000000-0000-4000-8000-000000000004', 'Add paths no row', 'ad000000-0000-4000-8000-000000000001');

-- G4: the creator has no row (departed creator).
DELETE FROM public.group_members
WHERE group_id = 'bd000000-0000-4000-8000-000000000004';

INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('bd000000-0000-4000-8000-000000000001', 'ad000000-0000-4000-8000-000000000002', 'member', 'active', NULL),
  ('bd000000-0000-4000-8000-000000000001', 'ad000000-0000-4000-8000-000000000009', 'member', 'left', now()),
  ('bd000000-0000-4000-8000-000000000002', 'ad000000-0000-4000-8000-00000000000e', 'member', 'active', NULL),
  ('bd000000-0000-4000-8000-000000000002', 'ad000000-0000-4000-8000-000000000010', 'member', 'active', NULL);

-- Placeholders in G3 with no saved contact.
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('cd000000-0000-4000-8000-000000000003', 'bd000000-0000-4000-8000-000000000003', 'member', 'member', 'Placeholder X'),
  ('cd000000-0000-4000-8000-000000000004', 'bd000000-0000-4000-8000-000000000003', 'member', 'member', 'Placeholder R');

-- Pending invitations in G1: email, phone and a link.
INSERT INTO public.group_invitations (id, group_id, email, phone, invited_by, status, token, max_uses) VALUES
  ('ed000000-0000-4000-8000-000000000001', 'bd000000-0000-4000-8000-000000000001',
   'email-invite-add@example.com', NULL, 'ad000000-0000-4000-8000-000000000001', 'pending', 'add-email-tok', NULL),
  ('ed000000-0000-4000-8000-000000000002', 'bd000000-0000-4000-8000-000000000001',
   NULL, '+919811000011', 'ad000000-0000-4000-8000-000000000001', 'pending', 'add-phone-tok', NULL),
  ('ed000000-0000-4000-8000-000000000003', 'bd000000-0000-4000-8000-000000000001',
   NULL, NULL, 'ad000000-0000-4000-8000-000000000001', 'pending', 'add-link-tok', 1);

CREATE TEMP VIEW add_paths_g1 AS
SELECT
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'bd000000-0000-4000-8000-000000000001') AS member_rows,
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
     AND user_id IS NOT NULL) AS linked_people;

CREATE TEMP TABLE add_paths_before AS SELECT * FROM add_paths_g1;
GRANT SELECT ON add_paths_g1, add_paths_before TO authenticated;

-- ---------------------------------------------------------------------------
-- Direct client INSERT is refused, for another account and for oneself
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 1
SELECT throws_ok(
  $$INSERT INTO public.group_members (group_id, user_id, role)
    VALUES ('bd000000-0000-4000-8000-000000000001',
            'ad000000-0000-4000-8000-000000000005', 'member')$$,
  '42501',
  'new row violates row-level security policy for table "group_members"',
  'an active owner cannot insert a member row for another account'
);

-- 2
SELECT throws_ok(
  $$INSERT INTO public.group_members (group_id, user_id, role)
    VALUES ('bd000000-0000-4000-8000-000000000004',
            'ad000000-0000-4000-8000-000000000001', 'member')$$,
  '42501',
  'new row violates row-level security policy for table "group_members"',
  'a creator without a row cannot insert their own member row'
);

RESET ROLE;

-- 3
SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE (group_id = 'bd000000-0000-4000-8000-000000000001'
          AND user_id = 'ad000000-0000-4000-8000-000000000005')
      OR group_id = 'bd000000-0000-4000-8000-000000000004'),
  0,
  'refused inserts wrote no rows'
);

-- ---------------------------------------------------------------------------
-- A client UPDATE keeps the row's account and group
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

-- 4
SELECT throws_ok(
  $$UPDATE public.group_members
    SET user_id = 'ad000000-0000-4000-8000-000000000005',
        status = 'active', left_at = NULL
    WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
      AND user_id = 'ad000000-0000-4000-8000-000000000009'$$,
  '42501',
  'Permission denied: a membership keeps its account and group',
  'an active member cannot reactivate a left row for another account'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 5
SELECT throws_ok(
  $$UPDATE public.group_members
    SET user_id = 'ad000000-0000-4000-8000-000000000005'
    WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
      AND user_id = 'ad000000-0000-4000-8000-000000000002'$$,
  '42501',
  'Permission denied: a membership keeps its account and group',
  'an active owner cannot move a row to another account'
);

-- 6
SELECT throws_ok(
  $$UPDATE public.group_members
    SET group_id = 'bd000000-0000-4000-8000-000000000003'
    WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
      AND user_id = 'ad000000-0000-4000-8000-000000000002'$$,
  '42501',
  'Permission denied: a membership keeps its account and group',
  'an active owner cannot move a row to another group'
);

RESET ROLE;

-- 7
SELECT results_eq(
  $$SELECT user_id, role || '/' || status FROM public.group_members
    WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
       OR user_id = 'ad000000-0000-4000-8000-000000000005'
    ORDER BY user_id$$,
  $$VALUES
    ('ad000000-0000-4000-8000-000000000001'::uuid, 'owner/active'),
    ('ad000000-0000-4000-8000-000000000002'::uuid, 'member/active'),
    ('ad000000-0000-4000-8000-000000000009'::uuid, 'member/left')$$,
  'refused updates changed nothing'
);

-- ---------------------------------------------------------------------------
-- The shared-group rule cannot be met by those direct writes
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 8
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'cd000000-0000-4000-8000-000000000003'::uuid,
      p_user_id => 'ad000000-0000-4000-8000-000000000005'::uuid)$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account the caller tried to add directly is still not in a shared group'
);

RESET ROLE;

-- 9
SELECT is(
  (SELECT user_id FROM public.participants
   WHERE id = 'cd000000-0000-4000-8000-000000000003'),
  NULL,
  'the placeholder stays unlinked'
);

-- ---------------------------------------------------------------------------
-- add_group_member refusals
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 10
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000005', 'member',
      p_contact_email => 'add-email@example.com')$$,
  '42501',
  'This account can''t be added to this group',
  'an account that does not match the email is refused'
);

-- 11
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000005', 'member',
      p_contact_phone => '+919811000004')$$,
  '42501',
  'This account can''t be added to this group',
  'an account that does not match the phone is refused'
);

-- 12
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000005', 'member')$$,
  '42501',
  'This account can''t be added to this group',
  'an account with no contact is refused'
);

-- 13
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000006', 'member',
      p_contact_email => 'guest-add@example.com')$$,
  '42501',
  'This account can''t be added to this group',
  'a guest account is refused'
);

-- 14
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000007', 'member',
      p_contact_email => 'blocked-add@example.com')$$,
  '42501',
  'This account can''t be added to this group',
  'an account the caller blocked is refused'
);

-- 15
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000008', 'member',
      p_contact_email => 'blocking-add@example.com')$$,
  '42501',
  'This account can''t be added to this group',
  'an account that blocked the caller is refused'
);

-- 16
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000003', 'member',
      p_contact_email => 'add-email@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'an active member who is not an owner or the creator is refused'
);

-- 17
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":true}', true);
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000003', 'member',
      p_contact_email => 'add-email@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'a guest caller is refused'
);

-- 18
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-00000000000f","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000003', 'member',
      p_contact_email => 'add-email@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'a caller outside the group is refused'
);

RESET ROLE;

-- 19
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000003', 'member',
      p_contact_email => 'add-email@example.com')$$,
  '42501',
  'permission denied for function add_group_member',
  'anon cannot call add_group_member'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 20
SELECT results_eq(
  $$SELECT member_rows, linked_people FROM add_paths_g1$$,
  $$SELECT member_rows, linked_people FROM add_paths_before$$,
  'add_group_member refusals wrote nothing'
);

-- ---------------------------------------------------------------------------
-- The owner add flow still works (email and phone)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 21
SELECT lives_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000003', 'member',
      p_contact_email => '  ADD-Email@Example.com ')$$,
  'an owner adds an account found by email (trimmed, any case)'
);

-- 22
SELECT lives_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000004', 'owner',
      p_contact_phone => '+919811000004')$$,
  'an active owner adds an account found by phone, as owner'
);

-- 23
SELECT throws_ok(
  $$SELECT public.add_group_member('bd000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-000000000003', 'member',
      p_contact_email => 'add-email@example.com')$$,
  '23505',
  NULL,
  'adding an existing member raises a unique violation, as the insert did'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 24
SELECT results_eq(
  $$SELECT user_id, role || '/' || status FROM public.group_members
    WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
      AND user_id IN ('ad000000-0000-4000-8000-000000000003',
                      'ad000000-0000-4000-8000-000000000004')
    ORDER BY user_id$$,
  $$VALUES
    ('ad000000-0000-4000-8000-000000000003'::uuid, 'member/active'),
    ('ad000000-0000-4000-8000-000000000004'::uuid, 'owner/active')$$,
  'the added rows have the chosen roles'
);

-- 25
SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
     AND user_id IN ('ad000000-0000-4000-8000-000000000003',
                     'ad000000-0000-4000-8000-000000000004')),
  2,
  'the participant trigger linked a person for each added account'
);

-- ---------------------------------------------------------------------------
-- Invitations (email, phone, link) still add the invited account
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 26
SELECT lives_ok(
  $$SELECT public.accept_group_invitation(
      'ed000000-0000-4000-8000-000000000001',
      'ad000000-0000-4000-8000-00000000000a')$$,
  'a pending email invitation adds the invited account'
);

-- 27
SELECT lives_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'bd000000-0000-4000-8000-000000000001',
      'ed000000-0000-4000-8000-000000000002',
      'ad000000-0000-4000-8000-00000000000b',
      'member')$$,
  'a pending phone invitation adds the invited account'
);

RESET ROLE;

-- 28
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-00000000000c","role":"service_role"}', true);
SELECT lives_ok(
  $$SELECT public.redeem_group_invite_link_registered('add-link-tok')$$,
  'an invite link adds the account that redeems it'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 29
SELECT results_eq(
  $$SELECT user_id, role || '/' || status FROM public.group_members
    WHERE group_id = 'bd000000-0000-4000-8000-000000000001'
      AND user_id IN ('ad000000-0000-4000-8000-00000000000a',
                      'ad000000-0000-4000-8000-00000000000b',
                      'ad000000-0000-4000-8000-00000000000c')
    ORDER BY user_id$$,
  $$VALUES
    ('ad000000-0000-4000-8000-00000000000a'::uuid, 'member/active'),
    ('ad000000-0000-4000-8000-00000000000b'::uuid, 'member/active'),
    ('ad000000-0000-4000-8000-00000000000c'::uuid, 'member/active')$$,
  'email, phone and link invitations each wrote an active member row'
);

-- ---------------------------------------------------------------------------
-- Group creation still writes the creator's owner row
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-00000000000d","role":"authenticated"}', true);

-- 30
SELECT lives_ok(
  $$INSERT INTO public.groups (id, name, created_by)
    VALUES ('bd000000-0000-4000-8000-000000000005', 'Add paths new',
            'ad000000-0000-4000-8000-00000000000d')$$,
  'a client can still create a group'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 31
SELECT is(
  (SELECT role || '/' || status FROM public.group_members
   WHERE group_id = 'bd000000-0000-4000-8000-000000000005'
     AND user_id = 'ad000000-0000-4000-8000-00000000000d'),
  'owner/active',
  'group creation wrote the creator''s owner row'
);

-- ---------------------------------------------------------------------------
-- Reuse through a shared group still works
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 32
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'cd000000-0000-4000-8000-000000000004'::uuid,
      p_user_id => 'ad000000-0000-4000-8000-000000000010'::uuid,
      p_role => 'member')$$,
  'an account from a group the caller shares can be reused with no contact'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 33
SELECT is(
  (SELECT gm.status FROM public.group_members gm
   JOIN public.participants p
     ON p.group_id = gm.group_id AND p.user_id = gm.user_id
   WHERE gm.group_id = 'bd000000-0000-4000-8000-000000000003'
     AND gm.user_id = 'ad000000-0000-4000-8000-000000000010'),
  'active',
  'the reused account is linked and an active member'
);

-- ---------------------------------------------------------------------------
-- Direct ledger with an account
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"ad000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- 34
SELECT lives_ok(
  $$SELECT public.create_or_get_direct_group('ad000000-0000-4000-8000-00000000000e')$$,
  'a direct ledger opens with someone the caller shares a group with'
);

-- 35
SELECT throws_ok(
  $$SELECT public.create_or_get_direct_group('ad000000-0000-4000-8000-00000000000f')$$,
  '42501',
  'Could not open that person',
  'a direct ledger with an account the caller has no link to is refused'
);

-- 36
SELECT lives_ok(
  $$SELECT public.create_or_get_direct_group('ad000000-0000-4000-8000-00000000000f',
      NULL, 'z-add@example.com', NULL)$$,
  'a direct ledger opens when the caller gives the account''s email'
);

-- 37
SELECT throws_ok(
  $$SELECT public.create_or_get_direct_group('ad000000-0000-4000-8000-000000000007',
      NULL, 'blocked-add@example.com', NULL)$$,
  '42501',
  'Could not open that person',
  'a direct ledger with a blocked account is refused'
);

-- 38
SELECT throws_ok(
  $$SELECT public.create_or_get_direct_group('ad000000-0000-4000-8000-000000000006',
      NULL, 'guest-add@example.com', NULL)$$,
  '42501',
  'Could not open that person',
  'a direct ledger with a guest account is refused'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 39
SELECT results_eq(
  $$SELECT gm.user_id FROM public.group_members gm
    JOIN public.groups g ON g.id = gm.group_id
    WHERE g.kind = 'direct'
      AND g.created_by = 'ad000000-0000-4000-8000-000000000001'
      AND gm.user_id <> 'ad000000-0000-4000-8000-000000000001'
    ORDER BY gm.user_id$$,
  $$VALUES
    ('ad000000-0000-4000-8000-00000000000e'::uuid),
    ('ad000000-0000-4000-8000-00000000000f'::uuid)$$,
  'only the allowed direct ledgers were created'
);

-- ---------------------------------------------------------------------------
-- Function and policy shape
-- ---------------------------------------------------------------------------

-- 40
SELECT ok(
  (SELECT prosecdef FROM pg_proc
   WHERE oid = 'public.add_group_member(uuid, uuid, text, text, text)'::regprocedure),
  'add_group_member is SECURITY DEFINER'
);

-- 41
SELECT ok(
  (SELECT 'search_path=public, pg_temp' = ANY (proconfig) FROM pg_proc
   WHERE oid = 'public.add_group_member(uuid, uuid, text, text, text)'::regprocedure),
  'add_group_member pins search_path'
);

-- 42
SELECT ok(
  has_function_privilege('authenticated', 'public.add_group_member(uuid, uuid, text, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.add_group_member(uuid, uuid, text, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.add_group_member(uuid, uuid, text, text, text)', 'EXECUTE'),
  'add_group_member is granted to authenticated only'
);

-- 43
SELECT is(
  (SELECT count(*)::int FROM pg_policy
   WHERE polrelid = 'public.group_members'::regclass AND polcmd IN ('a', '*')),
  0,
  'group_members has no INSERT policy'
);

SELECT * FROM finish();
ROLLBACK;
