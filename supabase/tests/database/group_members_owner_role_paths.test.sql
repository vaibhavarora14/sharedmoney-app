-- Role choice follows the same owner rule on every path.
--
-- * add_group_member (the checked add path): only an active owner adds
--   someone, and only an active owner chooses a role other than 'member'.
--   Being the group creator gives no extra rights (#675): a creator whose
--   row is 'member' or has left cannot add anyone, and cannot choose another
--   role on add or update.
-- * connect_group_participant: an active member who is not an owner links
--   the account as 'member' whatever p_role says; an active owner and
--   service_role keep the chosen role; an existing owner row stays owner.
-- * accept_phone_invite_for_existing_user: a member who is not an owner
--   cannot choose 'owner' and reactivates a left owner as 'member'.
-- * Group creation still writes the creator's owner row.
-- * Every refusal is followed by a check that nothing was written.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

-- O active owner (not the creator), C creator of G1 whose row is 'member',
-- D creator of G2 whose row has left, M active member, N and Q people being
-- added, P1-P3 accounts being linked, U creates a new group.
INSERT INTO auth.users (id, email) VALUES
  ('a8000000-0000-4000-8000-000000000001', 'owner-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000002', 'creator-member-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000003', 'creator-left-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000004', 'member-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000005', 'new-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000006', 'link-one-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000007', 'link-two-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000008', 'link-three-paths@example.com'),
  ('a8000000-0000-4000-8000-000000000009', 'creator-new-paths@example.com'),
  ('a8000000-0000-4000-8000-00000000000a', 'added-owner-paths@example.com');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b8000000-0000-4000-8000-000000000001', 'Owner paths one',
   'a8000000-0000-4000-8000-000000000002'),
  ('b8000000-0000-4000-8000-000000000002', 'Owner paths two',
   'a8000000-0000-4000-8000-000000000003');

INSERT INTO public.group_members (group_id, user_id, role, status, left_at, joined_at) VALUES
  ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001',
   'owner', 'active', NULL, '2026-01-01 00:00:00'),
  ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000002',
   'member', 'active', NULL, '2026-01-02 00:00:00'),
  ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000004',
   'member', 'active', NULL, '2026-01-03 00:00:00'),
  ('b8000000-0000-4000-8000-000000000002', 'a8000000-0000-4000-8000-000000000001',
   'owner', 'active', NULL, '2026-01-01 00:00:00'),
  ('b8000000-0000-4000-8000-000000000002', 'a8000000-0000-4000-8000-000000000003',
   'owner', 'left', now(), '2026-01-02 00:00:00'),
  ('b8000000-0000-4000-8000-000000000002', 'a8000000-0000-4000-8000-000000000004',
   'member', 'active', NULL, '2026-01-03 00:00:00')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status,
    left_at = EXCLUDED.left_at, joined_at = EXCLUDED.joined_at;

-- Name-only people in G1 to link to accounts.
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c8000000-0000-4000-8000-000000000001',
   'b8000000-0000-4000-8000-000000000001', 'member', 'member', 'Asha'),
  ('c8000000-0000-4000-8000-000000000002',
   'b8000000-0000-4000-8000-000000000001', 'member', 'member', 'Ravi'),
  ('c8000000-0000-4000-8000-000000000003',
   'b8000000-0000-4000-8000-000000000001', 'member', 'member', 'Meera');

-- Runs one statement as the current role and returns the affected row count
-- (RLS hides rows the caller may not change, so a refusal is 0 rows).
CREATE FUNCTION pg_temp.rows_affected(p_sql TEXT) RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  v_count INTEGER;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE TEMP VIEW gm_paths_state AS
SELECT group_id::text AS group_id, user_id::text AS user_id,
       role::text || '/' || status::text AS state
FROM public.group_members
WHERE group_id IN ('b8000000-0000-4000-8000-000000000001',
                   'b8000000-0000-4000-8000-000000000002');

-- ---------------------------------------------------------------------------
-- Creator whose row is 'member': no role choice on insert or update
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

-- 1
SELECT throws_ok(
  $$SELECT public.add_group_member('b8000000-0000-4000-8000-000000000001',
           'a8000000-0000-4000-8000-000000000005', 'owner',
           p_contact_email => 'new-paths@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'only active owners choose roles: a creator with a member row cannot add someone as owner'
);

-- 2
SELECT throws_ok(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
      AND user_id = 'a8000000-0000-4000-8000-000000000004'$$,
  '42501',
  'Permission denied: only an active group owner can change member roles',
  'only active owners choose roles: a creator with a member row cannot make a member owner'
);

-- 3
SELECT throws_ok(
  $$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
      AND user_id = 'a8000000-0000-4000-8000-000000000002'$$,
  '42501',
  'Permission denied: only an active group owner can change member roles',
  'only active owners choose roles: a creator with a member row cannot make themselves owner'
);

RESET ROLE;

-- 4
SELECT results_eq(
  $$SELECT user_id, state FROM gm_paths_state
    WHERE group_id = 'b8000000-0000-4000-8000-000000000001' ORDER BY user_id$$,
  $$VALUES
    ('a8000000-0000-4000-8000-000000000001', 'owner/active'),
    ('a8000000-0000-4000-8000-000000000002', 'member/active'),
    ('a8000000-0000-4000-8000-000000000004', 'member/active')$$,
  'refused writes by a creator with a member row change nothing in the group'
);

-- ---------------------------------------------------------------------------
-- Creator whose row has left: no role choice on insert or update
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000003","role":"authenticated"}', true);

-- 5
SELECT throws_ok(
  $$SELECT public.add_group_member('b8000000-0000-4000-8000-000000000002',
           'a8000000-0000-4000-8000-000000000005', 'owner',
           p_contact_email => 'new-paths@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'only active owners choose roles: a creator who left cannot add someone as owner'
);

-- 6. A creator who left is not an active member (#675), so the UPDATE
--    policies match no row.
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_members SET role = 'owner'
    WHERE group_id = 'b8000000-0000-4000-8000-000000000002'
      AND user_id = 'a8000000-0000-4000-8000-000000000004'$$),
  0,
  'only active owners choose roles: a creator who left cannot make a member owner'
);

-- 7
SELECT is(
  pg_temp.rows_affected($$UPDATE public.group_members SET status = 'active', left_at = NULL
    WHERE group_id = 'b8000000-0000-4000-8000-000000000002'
      AND user_id = 'a8000000-0000-4000-8000-000000000003'$$),
  0,
  'only active owners choose roles: a creator who left cannot return with the owner role'
);

RESET ROLE;

-- 8
SELECT results_eq(
  $$SELECT user_id, state FROM gm_paths_state
    WHERE group_id = 'b8000000-0000-4000-8000-000000000002' ORDER BY user_id$$,
  $$VALUES
    ('a8000000-0000-4000-8000-000000000001', 'owner/active'),
    ('a8000000-0000-4000-8000-000000000003', 'owner/left'),
    ('a8000000-0000-4000-8000-000000000004', 'member/active')$$,
  'refused writes by a creator who left change nothing in the group'
);

-- ---------------------------------------------------------------------------
-- Adding someone as 'member': active owners only; being the creator does not
-- count (#675)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
-- 9
SELECT throws_ok(
  $$SELECT public.add_group_member('b8000000-0000-4000-8000-000000000001',
           'a8000000-0000-4000-8000-000000000005', 'member',
           p_contact_email => 'new-paths@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'a creator with a member row cannot add someone (not an owner)'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
-- 10
SELECT throws_ok(
  $$SELECT public.add_group_member('b8000000-0000-4000-8000-000000000002',
           'a8000000-0000-4000-8000-000000000005', 'member',
           p_contact_email => 'new-paths@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'a creator who left cannot add someone'
);

-- 11. An active member who is neither owner nor creator cannot add anyone.
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.add_group_member('b8000000-0000-4000-8000-000000000001',
           'a8000000-0000-4000-8000-00000000000a', 'member',
           p_contact_email => 'added-owner-paths@example.com')$$,
  '42501',
  'Permission denied: only group owners can add members',
  'an active member who is not an owner or the creator cannot add members'
);

-- 12. An active owner chooses the role.
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.add_group_member('b8000000-0000-4000-8000-000000000001',
           'a8000000-0000-4000-8000-00000000000a', 'owner',
           p_contact_email => 'added-owner-paths@example.com')$$,
  'an active owner can add someone as owner'
);
RESET ROLE;

-- 13
SELECT results_eq(
  $$SELECT group_id, user_id, state FROM gm_paths_state
    WHERE user_id IN ('a8000000-0000-4000-8000-000000000005',
                      'a8000000-0000-4000-8000-00000000000a')
    ORDER BY group_id, user_id$$,
  $$VALUES
    ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-00000000000a', 'owner/active')$$,
  'only the active owner''s insert wrote a row, with the chosen role'
);

-- ---------------------------------------------------------------------------
-- connect_group_participant: the caller's role decides whether p_role applies
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000004","role":"authenticated"}', true);

-- 14
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c8000000-0000-4000-8000-000000000001'::uuid,
      'a8000000-0000-4000-8000-000000000006'::uuid, 'owner',
      'link-one-paths@example.com')$$,
  'an active member can link a person'
);

-- 15. The caller's own participant row.
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      (SELECT id FROM public.participants
       WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
         AND user_id = 'a8000000-0000-4000-8000-000000000004'),
      'a8000000-0000-4000-8000-000000000004'::uuid, 'owner')$$,
  'an active member can re-link their own participant'
);

-- 16. An existing owner row stays owner.
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      (SELECT id FROM public.participants
       WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
         AND user_id = 'a8000000-0000-4000-8000-000000000001'),
      'a8000000-0000-4000-8000-000000000001'::uuid, 'member')$$,
  'an active member can re-link an owner''s participant'
);
RESET ROLE;

-- 17
SELECT is(
  (SELECT state FROM gm_paths_state
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000006'),
  'member/active',
  'only active owners choose roles: a member linking with owner creates a member row'
);

-- 18
SELECT is(
  (SELECT role::text FROM public.participants
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000006'),
  'member',
  'the linked participant is a member'
);

-- 19
SELECT is(
  (SELECT state FROM gm_paths_state
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000004'),
  'member/active',
  'only active owners choose roles: a member re-linking themselves with owner stays member'
);

-- 20
SELECT is(
  (SELECT role::text FROM public.participants
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000004'
     AND type = 'member'),
  'member',
  'the member''s participant is still a member'
);

-- 21
SELECT is(
  (SELECT state FROM gm_paths_state
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000001'),
  'owner/active',
  'an existing owner row stays owner'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
-- 22
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c8000000-0000-4000-8000-000000000002'::uuid,
      'a8000000-0000-4000-8000-000000000007'::uuid, 'owner',
      'link-two-paths@example.com')$$,
  'an active owner can link a person as owner'
);
RESET ROLE;

-- 23
SELECT is(
  (SELECT state FROM gm_paths_state
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000007'),
  'owner/active',
  'the owner''s chosen role applies'
);

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
-- 24
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c8000000-0000-4000-8000-000000000003'::uuid,
      'a8000000-0000-4000-8000-000000000008'::uuid, 'owner')$$,
  'service_role can link a person as owner'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 25
SELECT is(
  (SELECT state FROM gm_paths_state
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000008'),
  'owner/active',
  'service_role''s chosen role applies'
);

-- 26
SELECT is(
  (SELECT role::text FROM public.participants
   WHERE group_id = 'b8000000-0000-4000-8000-000000000001'
     AND user_id = 'a8000000-0000-4000-8000-000000000008'),
  'owner',
  'the participant linked by service_role carries the chosen role'
);

-- 27
SELECT is(
  (SELECT pg_get_function_identity_arguments(
            'public.connect_group_participant(uuid, uuid, text, text, text)'::regprocedure)),
  'p_participant_id uuid, p_user_id uuid, p_role text, p_contact_email text, p_contact_phone text',
  'connect_group_participant has the contact-checked signature'
);

-- 28
SELECT ok(
  has_function_privilege('authenticated',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE')
  AND has_function_privilege('service_role',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.connect_group_participant(uuid, uuid, text, text, text)', 'EXECUTE'),
  'connect_group_participant keeps its grants'
);

-- 29
SELECT is(
  (SELECT proconfig FROM pg_proc
   WHERE oid = 'public.connect_group_participant(uuid, uuid, text, text, text)'::regprocedure),
  ARRAY['search_path=public, pg_temp'],
  'connect_group_participant keeps its pinned search_path'
);

-- ---------------------------------------------------------------------------
-- accept_phone_invite_for_existing_user: only an active owner chooses 'owner'
-- ---------------------------------------------------------------------------

-- R: a former owner of G2 who left, whose person row is gone, and who has a
-- pending phone invitation back (same setup as the RPC's own pgTAP file).
INSERT INTO auth.users (id, email) VALUES
  ('a8000000-0000-4000-8000-00000000000b', 'left-owner-phone-paths@example.com');
UPDATE public.profiles SET phone = '+919811100001'
WHERE id = 'a8000000-0000-4000-8000-00000000000b';
-- Confirmed sign-in number (phone numbers match an account only through it).
UPDATE auth.users SET phone = '919811100001', phone_confirmed_at = now()
WHERE id = 'a8000000-0000-4000-8000-00000000000b';
INSERT INTO public.group_members (group_id, user_id, role, status, left_at) VALUES
  ('b8000000-0000-4000-8000-000000000002', 'a8000000-0000-4000-8000-00000000000b',
   'owner', 'left', now());
DELETE FROM public.participants
WHERE group_id = 'b8000000-0000-4000-8000-000000000002'
  AND user_id = 'a8000000-0000-4000-8000-00000000000b';
INSERT INTO public.group_invitations (id, group_id, phone, invited_by, status, token) VALUES
  ('d8000000-0000-4000-8000-000000000001', 'b8000000-0000-4000-8000-000000000002',
   '+919811100001', 'a8000000-0000-4000-8000-000000000001', 'pending', 'tok-owner-paths-1');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
-- 33
SELECT throws_ok(
  $$SELECT public.accept_phone_invite_for_existing_user(
      'b8000000-0000-4000-8000-000000000002', 'd8000000-0000-4000-8000-000000000001',
      'a8000000-0000-4000-8000-00000000000b', 'owner')$$,
  '42501',
  'Permission denied: only group owners can add someone as an owner',
  'only active owners choose roles: a member cannot link a phone invite as owner'
);
RESET ROLE;

-- 34
SELECT is(
  (SELECT state || '/' || (SELECT status FROM public.group_invitations
                           WHERE id = 'd8000000-0000-4000-8000-000000000001')
   FROM gm_paths_state
   WHERE group_id = 'b8000000-0000-4000-8000-000000000002'
     AND user_id = 'a8000000-0000-4000-8000-00000000000b'),
  'owner/left/pending',
  'the refused phone-invite link changes nothing'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
-- 35
SELECT is(
  public.accept_phone_invite_for_existing_user(
    'b8000000-0000-4000-8000-000000000002', 'd8000000-0000-4000-8000-000000000001',
    'a8000000-0000-4000-8000-00000000000b', 'member') ->> 'role',
  'member',
  'a member can link a phone invite as member'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 36
SELECT is(
  (SELECT state FROM gm_paths_state
   WHERE group_id = 'b8000000-0000-4000-8000-000000000002'
     AND user_id = 'a8000000-0000-4000-8000-00000000000b'),
  'member/active',
  'a former owner reactivated by a member comes back as member'
);

-- 37
SELECT is(
  (SELECT role FROM public.participants
   WHERE group_id = 'b8000000-0000-4000-8000-000000000002'
     AND user_id = 'a8000000-0000-4000-8000-00000000000b'),
  'member',
  'the linked person has the member role'
);

-- ---------------------------------------------------------------------------
-- Group creation still writes the creator's owner row
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a8000000-0000-4000-8000-000000000009","role":"authenticated"}', true);
-- 30
SELECT lives_ok(
  $$SELECT public.create_group('Owner paths new group', NULL)$$,
  'a signed-in user can create a group'
);
RESET ROLE;

-- 31
SELECT results_eq(
  $$SELECT gm.role::text || '/' || gm.status::text
    FROM public.group_members gm
    JOIN public.groups g ON g.id = gm.group_id
    WHERE g.created_by = 'a8000000-0000-4000-8000-000000000009'$$,
  $$VALUES ('owner/active')$$,
  'the new group has exactly one member row: the creator as active owner'
);

-- 32
SELECT is(
  (SELECT count(*)::int FROM public.participants p
   JOIN public.groups g ON g.id = p.group_id
   WHERE g.created_by = 'a8000000-0000-4000-8000-000000000009'
     AND p.user_id = 'a8000000-0000-4000-8000-000000000009'
     AND p.role = 'owner'),
  1,
  'the creator''s participant is owner'
);

SELECT * FROM finish();
ROLLBACK;
