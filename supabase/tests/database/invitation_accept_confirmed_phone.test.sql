-- accept_group_invitation: a phone invitation is accepted for an account
-- whose confirmed sign-in number is the invitation number.
--
-- An account's confirmed sign-in number is auth.users.phone with
-- phone_confirmed_at set. A signed-in caller accepts a phone invitation for
-- its own account; service_role (no signed-in user) may accept for the
-- account it names, under the same number rule. Email invitations behave as
-- before. Invite links (no email, no phone) are redeemed through their own
-- token RPCs.
--
-- Accounts (all synthetic):
--   O  owner of the group                                 e6..01
--   P  confirmed 919823000001, profile the same             e6..02
--   Q  profile +919823000002 only, no sign-in number        e6..03
--   R  sign-in number 919823000003, not confirmed           e6..04
--   S  confirmed 919823000099, profile +919823000004        e6..05
--   E  email account ia-e@example.com                       e6..06
--   T  confirmed +919823000007 (service_role path)          e6..07
--   V  confirmed 919823000008 (named by another caller)     e6..08

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('e6000000-0000-4000-8000-000000000001', 'ia-owner@example.com', false),
  ('e6000000-0000-4000-8000-000000000002', 'ia-p@example.com', false),
  ('e6000000-0000-4000-8000-000000000003', 'ia-q@example.com', false),
  ('e6000000-0000-4000-8000-000000000004', 'ia-r@example.com', false),
  ('e6000000-0000-4000-8000-000000000005', 'ia-s@example.com', false),
  ('e6000000-0000-4000-8000-000000000006', 'ia-e@example.com', false),
  ('e6000000-0000-4000-8000-000000000007', 'ia-t@example.com', false),
  ('e6000000-0000-4000-8000-000000000008', 'ia-v@example.com', false);

UPDATE auth.users u
SET phone = v.phone, phone_confirmed_at = v.confirmed_at
FROM (VALUES
  ('e6000000-0000-4000-8000-000000000002'::uuid, '919823000001', now()),
  ('e6000000-0000-4000-8000-000000000004'::uuid, '919823000003', NULL::timestamptz),
  ('e6000000-0000-4000-8000-000000000005'::uuid, '919823000099', now()),
  ('e6000000-0000-4000-8000-000000000007'::uuid, '+919823000007', now()),
  ('e6000000-0000-4000-8000-000000000008'::uuid, '919823000008', now())
) AS v(id, phone, confirmed_at)
WHERE u.id = v.id;

INSERT INTO public.profiles (id, phone) VALUES
  ('e6000000-0000-4000-8000-000000000002', '+919823000001'),
  ('e6000000-0000-4000-8000-000000000003', '+919823000002'),
  ('e6000000-0000-4000-8000-000000000004', '+919823000003'),
  ('e6000000-0000-4000-8000-000000000005', '+919823000004')
ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone;

INSERT INTO public.groups (id, name, created_by) VALUES
  ('f6000000-0000-4000-8000-000000000001', 'Invitation accept', 'e6000000-0000-4000-8000-000000000001');

INSERT INTO public.group_invitations (id, group_id, email, phone, invited_by, status, token) VALUES
  ('c6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000001', NULL, '+919823000001', 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-1'),
  ('c6000000-0000-4000-8000-000000000002', 'f6000000-0000-4000-8000-000000000001', NULL, '+919823000002', 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-2'),
  ('c6000000-0000-4000-8000-000000000003', 'f6000000-0000-4000-8000-000000000001', NULL, '+919823000003', 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-3'),
  ('c6000000-0000-4000-8000-000000000004', 'f6000000-0000-4000-8000-000000000001', NULL, '+919823000004', 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-4'),
  ('c6000000-0000-4000-8000-000000000005', 'f6000000-0000-4000-8000-000000000001', 'ia-e@example.com', NULL, 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-5'),
  ('c6000000-0000-4000-8000-000000000006', 'f6000000-0000-4000-8000-000000000001', 'ia-other@example.com', NULL, 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-6'),
  ('c6000000-0000-4000-8000-000000000007', 'f6000000-0000-4000-8000-000000000001', NULL, '+919823000007', 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-7'),
  ('c6000000-0000-4000-8000-000000000008', 'f6000000-0000-4000-8000-000000000001', NULL, '+919823000008', 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-8'),
  ('c6000000-0000-4000-8000-000000000009', 'f6000000-0000-4000-8000-000000000001', NULL, NULL, 'e6000000-0000-4000-8000-000000000001', 'pending', 'ia-tok-9'),
  ('c6000000-0000-4000-8000-000000000010', 'f6000000-0000-4000-8000-000000000001', NULL, '+919823000010', 'e6000000-0000-4000-8000-000000000001', 'cancelled', 'ia-tok-10');

-- Act as a signed-in account.
CREATE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

CREATE FUNCTION pg_temp.inv_status(p_id UUID) RETURNS TEXT LANGUAGE sql AS $$
  SELECT status FROM public.group_invitations WHERE id = p_id;
$$;

CREATE FUNCTION pg_temp.is_member(p_user UUID) RETURNS BOOLEAN LANGUAGE sql AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members
    WHERE group_id = 'f6000000-0000-4000-8000-000000000001' AND user_id = p_user
  );
$$;

-- ---------------------------------------------------------------------------
-- Signed-in caller accepting for its own account (the edge accept route)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;

-- 1
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000002');
SELECT lives_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000001', 'e6000000-0000-4000-8000-000000000002')$$,
  'phone invite: the confirmed sign-in number accepts'
);

-- 2
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000003');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000002', 'e6000000-0000-4000-8000-000000000003')$$,
  '42501', NULL,
  'phone invite: a number saved only on the profile does not accept'
);

-- 3
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000004');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000003', 'e6000000-0000-4000-8000-000000000004')$$,
  '42501', NULL,
  'phone invite: a sign-in number that is not confirmed does not accept'
);

-- 4
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000005');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000004', 'e6000000-0000-4000-8000-000000000005')$$,
  '42501', NULL,
  'phone invite: a different confirmed number does not accept'
);

-- 5
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000001');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000008', 'e6000000-0000-4000-8000-000000000008')$$,
  '42501', NULL,
  'phone invite: a signed-in caller cannot accept for another account'
);

-- 6
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000003');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000009', 'e6000000-0000-4000-8000-000000000003')$$,
  '42501', NULL,
  'invite link: not accepted through the invitation id'
);

-- 7
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000003');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000010', 'e6000000-0000-4000-8000-000000000003')$$,
  'Invitation not found or expired',
  'an invitation that is not pending is not accepted'
);

-- Email invitations: unchanged, including a member accepting on behalf of
-- the invited account (group-members and invitations add-existing paths).

-- 8
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000001');
SELECT lives_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000005', 'e6000000-0000-4000-8000-000000000006')$$,
  'email invite: the invited email account is accepted, as before'
);

-- 9
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000006', 'e6000000-0000-4000-8000-000000000006')$$,
  'Invitation email mismatch',
  'email invite: a different email is refused, as before'
);

RESET ROLE;

-- ---------------------------------------------------------------------------
-- service_role (no signed-in user)
-- ---------------------------------------------------------------------------

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- 10
SELECT lives_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000007', 'e6000000-0000-4000-8000-000000000007')$$,
  'service_role: the confirmed sign-in number accepts'
);

-- 11
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      'c6000000-0000-4000-8000-000000000002', 'e6000000-0000-4000-8000-000000000003')$$,
  '42501', NULL,
  'service_role: a number saved only on the profile does not accept'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Resulting state
-- ---------------------------------------------------------------------------

-- 12
SELECT is(pg_temp.inv_status('c6000000-0000-4000-8000-000000000001'), 'accepted',
  'state: the confirmed invitation is accepted');
-- 13
SELECT ok(pg_temp.is_member('e6000000-0000-4000-8000-000000000002'),
  'state: the confirmed account is a member');
-- 14
SELECT is(
  (SELECT string_agg(status, ',' ORDER BY id) FROM public.group_invitations
   WHERE id IN ('c6000000-0000-4000-8000-000000000002',
                'c6000000-0000-4000-8000-000000000003',
                'c6000000-0000-4000-8000-000000000004',
                'c6000000-0000-4000-8000-000000000008',
                'c6000000-0000-4000-8000-000000000009')),
  'pending,pending,pending,pending,pending',
  'state: refused invitations stay pending'
);
-- 15
SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'f6000000-0000-4000-8000-000000000001'
     AND user_id IN ('e6000000-0000-4000-8000-000000000003',
                     'e6000000-0000-4000-8000-000000000004',
                     'e6000000-0000-4000-8000-000000000005',
                     'e6000000-0000-4000-8000-000000000008')),
  0,
  'state: refused accounts are not added to the group'
);
-- 16
SELECT is(
  (SELECT accepted_at FROM public.group_invitations
   WHERE id = 'c6000000-0000-4000-8000-000000000002'),
  NULL,
  'state: a refused invitation has no accepted time'
);
-- 17
SELECT is(pg_temp.inv_status('c6000000-0000-4000-8000-000000000005'), 'accepted',
  'state: the email invitation is accepted');
-- 18
SELECT ok(pg_temp.is_member('e6000000-0000-4000-8000-000000000006'),
  'state: the email account is a member');
-- 19
SELECT is(pg_temp.inv_status('c6000000-0000-4000-8000-000000000006'), 'pending',
  'state: the mismatched email invitation stays pending');
-- 20
SELECT is(pg_temp.inv_status('c6000000-0000-4000-8000-000000000007'), 'accepted',
  'state: the service_role invitation is accepted');
-- 21
SELECT ok(pg_temp.is_member('e6000000-0000-4000-8000-000000000007'),
  'state: the service_role account is a member');

-- ---------------------------------------------------------------------------
-- Grants and settings
-- ---------------------------------------------------------------------------

-- 22
SELECT ok(
  has_function_privilege('authenticated',
    'public.accept_group_invitation(uuid, uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.accept_group_invitation(uuid, uuid)', 'EXECUTE'),
  'grants: authenticated can execute, anon cannot'
);
-- 23
SELECT ok(
  (SELECT prosecdef AND 'search_path=public, pg_temp' = ANY (proconfig)
   FROM pg_proc
   WHERE oid = 'public.accept_group_invitation(uuid, uuid)'::regprocedure),
  'accept_group_invitation is SECURITY DEFINER with a pinned search_path'
);
-- 24
SELECT is(
  (SELECT pg_get_function_result('public.accept_group_invitation(uuid, uuid)'::regprocedure)),
  'boolean',
  'accept_group_invitation still returns boolean'
);

SELECT * FROM finish();
ROLLBACK;
