-- connect_group_participant checks the account it links.
--
-- * A user caller may link an account that matches the contact it sent
--   (p_contact_email / p_contact_phone), or the participant's saved contact
--   when it sent none, or an account already linked to a participant in a
--   group the caller has shared (any membership status, or its creator).
-- * Guest accounts and blocks in either direction are refused.
-- * Every account refusal uses the same 42501 message and writes nothing.
-- * The 3-argument call shape (the one the participants edge function used
--   before p_contact_*) still resolves, and only the new signature exists.
-- * service_role skips the account checks; the owner-only role rule holds.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

-- M  active member (not owner) of G1: the caller in most cases.
-- O  active owner of G1 and creator of G2.
-- Accounts being linked:
--   E typed email, P typed phone, S saved email, SP saved phone,
--   X no contact and no shared group, GU guest, B1 blocked by M,
--   B2 blocks M, R shared group G2 (M left G2), R1 in G2 and blocked by M,
--   R2 in G2 and blocks M, GG guest in G2, C in G3 (created by M, M left),
--   RM role check (member caller), RO role check (owner caller).
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('a9000000-0000-4000-8000-000000000001', 'owner-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000002', 'member-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000003', 'typed-email-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000004', 'typed-phone-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000005', 'saved-email-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000006', 'saved-phone-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000007', 'unrelated-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000008', 'guest-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000009', 'blocked-acct@example.com', false),
  ('a9000000-0000-4000-8000-00000000000a', 'blocking-acct@example.com', false),
  ('a9000000-0000-4000-8000-00000000000b', 'shared-acct@example.com', false),
  ('a9000000-0000-4000-8000-00000000000c', 'shared-blocked-acct@example.com', false),
  ('a9000000-0000-4000-8000-00000000000d', 'shared-blocking-acct@example.com', false),
  ('a9000000-0000-4000-8000-00000000000e', 'shared-guest-acct@example.com', false),
  ('a9000000-0000-4000-8000-00000000000f', 'created-group-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000010', 'role-member-acct@example.com', false),
  ('a9000000-0000-4000-8000-000000000011', 'role-owner-acct@example.com', false);

-- Guest accounts: inserted as regular rows (the insert trigger needs a
-- guest-start ticket), then marked anonymous.
UPDATE auth.users SET is_anonymous = true
WHERE id IN ('a9000000-0000-4000-8000-000000000008',
             'a9000000-0000-4000-8000-00000000000e');

INSERT INTO public.profiles (id, phone) VALUES
  ('a9000000-0000-4000-8000-000000000004', '+919800000001'),
  ('a9000000-0000-4000-8000-000000000006', '+919800000002')
ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone;

-- The same numbers as confirmed sign-in numbers (phone numbers match an
-- account only through auth.users.phone with phone_confirmed_at set).
UPDATE auth.users SET phone = '919800000001', phone_confirmed_at = now()
WHERE id = 'a9000000-0000-4000-8000-000000000004';
UPDATE auth.users SET phone = '919800000002', phone_confirmed_at = now()
WHERE id = 'a9000000-0000-4000-8000-000000000006';

INSERT INTO public.user_blocks (blocker_id, blocked_user_id) VALUES
  ('a9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-000000000009'),
  ('a9000000-0000-4000-8000-00000000000a', 'a9000000-0000-4000-8000-000000000002'),
  ('a9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-00000000000c'),
  ('a9000000-0000-4000-8000-00000000000d', 'a9000000-0000-4000-8000-000000000002');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b9000000-0000-4000-8000-000000000001', 'Account checks target',
   'a9000000-0000-4000-8000-000000000001'),
  ('b9000000-0000-4000-8000-000000000002', 'Account checks earlier',
   'a9000000-0000-4000-8000-000000000001'),
  ('b9000000-0000-4000-8000-000000000003', 'Account checks created',
   'a9000000-0000-4000-8000-000000000002');

-- Membership rows create the linked participant rows (trigger).
INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('b9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000001', 'owner', 'active', NULL),
  ('b9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000002', 'member', 'active', NULL),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-000000000001', 'owner', 'active', NULL),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-000000000002', 'member', 'left', now()),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-00000000000b', 'member', 'active', NULL),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-00000000000c', 'member', 'active', NULL),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-00000000000d', 'member', 'active', NULL),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-00000000000e', 'member', 'active', NULL),
  ('b9000000-0000-4000-8000-000000000003', 'a9000000-0000-4000-8000-000000000002', 'owner', 'left', now()),
  ('b9000000-0000-4000-8000-000000000003', 'a9000000-0000-4000-8000-00000000000f', 'member', 'active', NULL)
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status, left_at = EXCLUDED.left_at;

-- Placeholders in G1. Two carry a saved contact.
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c9000000-0000-4000-8000-000000000001', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Anil'),
  ('c9000000-0000-4000-8000-000000000002', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Bina'),
  ('c9000000-0000-4000-8000-000000000003', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Chetan'),
  ('c9000000-0000-4000-8000-000000000004', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Divya'),
  ('c9000000-0000-4000-8000-000000000005', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Esha'),
  ('c9000000-0000-4000-8000-000000000006', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Farhan'),
  ('c9000000-0000-4000-8000-000000000007', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Gauri'),
  ('c9000000-0000-4000-8000-000000000008', 'b9000000-0000-4000-8000-000000000001', 'member', 'member', 'Hari');

INSERT INTO public.participants (id, group_id, type, role, full_name, email) VALUES
  ('c9000000-0000-4000-8000-000000000009', 'b9000000-0000-4000-8000-000000000001',
   'member', 'member', 'Saved email', 'saved-email-acct@example.com');

INSERT INTO public.participants (id, group_id, type, role, full_name, phone) VALUES
  ('c9000000-0000-4000-8000-00000000000a', 'b9000000-0000-4000-8000-000000000001',
   'member', 'member', 'Saved phone', '+919800000002');

-- Linked state of G1, for the no-write checks.
CREATE TEMP VIEW acct_checks_g1 AS
SELECT
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b9000000-0000-4000-8000-000000000001'
     AND user_id IS NOT NULL) AS linked_people,
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'b9000000-0000-4000-8000-000000000001') AS member_rows;

CREATE TEMP TABLE acct_checks_before AS SELECT * FROM acct_checks_g1;
GRANT SELECT ON acct_checks_g1, acct_checks_before TO authenticated;

-- ---------------------------------------------------------------------------
-- Refusals (caller M)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a9000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

-- 1. The account does not match the typed email.
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000001'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000007'::uuid,
      p_role => 'member',
      p_contact_email => 'typed-email-acct@example.com')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account that does not match the typed email is refused'
);

-- 2. The account does not match the typed phone.
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000001'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000007'::uuid,
      p_role => 'member',
      p_contact_phone => '+919800000001')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account that does not match the typed phone is refused'
);

-- 3. No contact and no shared group.
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      'c9000000-0000-4000-8000-000000000002'::uuid,
      'a9000000-0000-4000-8000-000000000007'::uuid, 'member')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account with no contact and no shared group is refused'
);

-- 4. A saved contact that belongs to another account.
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      'c9000000-0000-4000-8000-000000000009'::uuid,
      'a9000000-0000-4000-8000-000000000007'::uuid, 'member')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account that does not match the saved contact is refused'
);

-- 5. Guest account, even with a matching contact.
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000003'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000008'::uuid,
      p_role => 'member',
      p_contact_email => 'guest-acct@example.com')$$,
  '42501',
  'This account can''t be connected to this participant',
  'a guest account is refused (contact flow)'
);

-- 6. The caller blocked the account (contact flow).
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000003'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000009'::uuid,
      p_role => 'member',
      p_contact_email => 'blocked-acct@example.com')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account the caller blocked is refused (contact flow)'
);

-- 7. The account blocked the caller (contact flow).
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000003'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-00000000000a'::uuid,
      p_role => 'member',
      p_contact_email => 'blocking-acct@example.com')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account that blocked the caller is refused (contact flow)'
);

-- 8. Guest account from a shared group.
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000004'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-00000000000e'::uuid,
      p_role => 'member')$$,
  '42501',
  'This account can''t be connected to this participant',
  'a guest account is refused (shared-group flow)'
);

-- 9. The caller blocked the account (shared-group flow).
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000004'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-00000000000c'::uuid,
      p_role => 'member')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account the caller blocked is refused (shared-group flow)'
);

-- 10. The account blocked the caller (shared-group flow).
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000004'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-00000000000d'::uuid,
      p_role => 'member')$$,
  '42501',
  'This account can''t be connected to this participant',
  'an account that blocked the caller is refused (shared-group flow)'
);

-- 11. None of the refusals wrote anything.
SELECT is(
  (SELECT row(linked_people, member_rows)::text FROM acct_checks_g1),
  (SELECT row(linked_people, member_rows)::text FROM acct_checks_before),
  'refused calls linked no participant and added no membership'
);

SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE id IN ('c9000000-0000-4000-8000-000000000001',
                'c9000000-0000-4000-8000-000000000002',
                'c9000000-0000-4000-8000-000000000003',
                'c9000000-0000-4000-8000-000000000004',
                'c9000000-0000-4000-8000-000000000009')
     AND user_id IS NULL),
  5,
  'refused placeholders are still unlinked'
);

-- ---------------------------------------------------------------------------
-- Allowed links (caller M)
-- ---------------------------------------------------------------------------

-- 13-14. Typed email (trimmed, any case).
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000001'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000003'::uuid,
      p_role => 'member',
      p_contact_email => '  Typed-Email-Acct@Example.com ')$$,
  'an account matching the typed email is linked'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b9000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a9000000-0000-4000-8000-000000000003'
      AND gm.status = 'active'
  ),
  'the typed-email account is linked in the group as an active member'
);

-- 15-16. Typed phone.
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000002'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000004'::uuid,
      p_role => 'member',
      p_contact_phone => ' +919800000001 ')$$,
  'an account matching the typed phone is linked'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b9000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a9000000-0000-4000-8000-000000000004'
      AND gm.status = 'active'
  ),
  'the typed-phone account is linked in the group as an active member'
);

-- 17-18. Saved email, called exactly as the previous participants function
--        does (three named arguments, no contact).
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000009'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000005'::uuid,
      p_role => 'member')$$,
  'the 3-argument call links an account matching the saved email'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b9000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a9000000-0000-4000-8000-000000000005'
      AND gm.status = 'active'
  ),
  'the saved-email account is linked in the group as an active member'
);

-- 19-20. Saved phone, same 3-argument call shape.
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-00000000000a'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000006'::uuid,
      p_role => 'member')$$,
  'the 3-argument call links an account matching the saved phone'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b9000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a9000000-0000-4000-8000-000000000006'
      AND gm.status = 'active'
  ),
  'the saved-phone account is linked in the group as an active member'
);

-- 21-22. Shared group the caller has left (add existing account), 3-argument
--        call shape as addExistingAccountParticipant sends it.
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000004'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-00000000000b'::uuid,
      p_role => 'member')$$,
  'an account from a group the caller has left is linked'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b9000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a9000000-0000-4000-8000-00000000000b'
      AND gm.status = 'active'
  ),
  'the shared-group account is linked in the group as an active member'
);

-- 23-24. Group the caller created and has left.
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000005'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-00000000000f'::uuid,
      p_role => 'member')$$,
  'an account from a group the caller created is linked'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b9000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a9000000-0000-4000-8000-00000000000f'
      AND gm.status = 'active'
  ),
  'the created-group account is linked in the group as an active member'
);

-- 25-26. Owner-only role rule: a member's p_role => 'owner' links as member.
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000006'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000010'::uuid,
      p_role => 'owner',
      p_contact_email => 'role-member-acct@example.com')$$,
  'a member can link a matching account while asking for owner'
);

SELECT is(
  (SELECT role::text FROM public.group_members
   WHERE group_id = 'b9000000-0000-4000-8000-000000000001'
     AND user_id = 'a9000000-0000-4000-8000-000000000010'),
  'member',
  'a member''s p_role => owner still links the account as member'
);

RESET ROLE;

-- 27-28. An active owner keeps the chosen role.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      p_participant_id => 'c9000000-0000-4000-8000-000000000007'::uuid,
      p_user_id => 'a9000000-0000-4000-8000-000000000011'::uuid,
      p_role => 'owner',
      p_contact_email => 'role-owner-acct@example.com')$$,
  'an owner can link a matching account as owner'
);
RESET ROLE;

SELECT is(
  (SELECT role::text FROM public.group_members
   WHERE group_id = 'b9000000-0000-4000-8000-000000000001'
     AND user_id = 'a9000000-0000-4000-8000-000000000011'),
  'owner',
  'an active owner''s p_role => owner is kept'
);

-- 29-30. service_role skips the account checks.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c9000000-0000-4000-8000-000000000008'::uuid,
      'a9000000-0000-4000-8000-000000000007'::uuid, 'member')$$,
  'service_role links an account without a contact'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b9000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a9000000-0000-4000-8000-000000000007'
      AND gm.status = 'active'
  ),
  'the service_role link was saved'
);

-- ---------------------------------------------------------------------------
-- Signature, grants, search_path
-- ---------------------------------------------------------------------------

-- 31
SELECT ok(
  to_regprocedure('public.connect_group_participant(uuid, uuid, text)') IS NULL,
  'the 3-argument overload no longer exists'
);

-- 32
SELECT is(
  (SELECT count(*)::int FROM pg_proc
   WHERE proname = 'connect_group_participant'
     AND pronamespace = 'public'::regnamespace),
  1,
  'connect_group_participant has exactly one signature'
);

-- 33
SELECT ok(
  to_regprocedure(
    'public.connect_group_participant(uuid, uuid, text, text, text)') IS NOT NULL,
  'the 5-argument signature exists'
);

-- 34
SELECT ok(
  has_function_privilege('authenticated',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE')
  AND has_function_privilege('service_role',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE'),
  'authenticated and service_role can execute connect_group_participant'
);

-- 35
SELECT ok(
  NOT has_function_privilege('anon',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE'),
  'anon cannot execute connect_group_participant'
);

-- 36
SELECT is(
  (SELECT proconfig FROM pg_proc
   WHERE oid = 'public.connect_group_participant(uuid, uuid, text, text, text)'::regprocedure),
  ARRAY['search_path=public, pg_temp'],
  'connect_group_participant keeps its pinned search_path'
);

-- 37
SELECT ok(
  (SELECT prosecdef FROM pg_proc
   WHERE oid = 'public.connect_group_participant(uuid, uuid, text, text, text)'::regprocedure),
  'connect_group_participant is still SECURITY DEFINER'
);

SELECT * FROM finish();
ROLLBACK;
