-- #674: the invitation accept RPCs check who is calling.
--
-- accept_group_invitation(invitation_id, accepting_user_id) is allowed for
-- service_role (or a session without a JWT), for the accepting account
-- itself, and for an active non-guest member of the invitation's group (the
-- "member adds an existing account" path in the edge functions). Anyone else
-- gets 42501 and nothing is written.
--
-- accept_pending_invitations_for_user(user_email) is service_role only; if
-- `authenticated` were ever granted EXECUTE again, the body still refuses an
-- email that is not the caller's own.
--
-- Accounts (all synthetic):
--   O  owner and creator of G                 67..01
--   M  active member of G                     67..02
--   L  former member of G (status left)       67..03
--   X  outsider (no membership)               67..04
--   I1 invitee, accepts own invitation        67..05
--   I2 invitee, added by M                    67..06
--   I3 invitee, accepted by service_role      67..07
--   I4 invitee, accept_pending path           67..08
--   Q  active member of G, signed in as a guest (is_anonymous claim) 67..09

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(31);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('67400000-0000-4000-8000-000000000001', 'iac-owner@example.com', false),
  ('67400000-0000-4000-8000-000000000002', 'iac-member@example.com', false),
  ('67400000-0000-4000-8000-000000000003', 'iac-left@example.com', false),
  ('67400000-0000-4000-8000-000000000004', 'iac-outsider@example.com', false),
  ('67400000-0000-4000-8000-000000000005', 'iac-i1@example.com', false),
  ('67400000-0000-4000-8000-000000000006', 'iac-i2@example.com', false),
  ('67400000-0000-4000-8000-000000000007', 'iac-i3@example.com', false),
  ('67400000-0000-4000-8000-000000000008', 'iac-i4@example.com', false),
  ('67400000-0000-4000-8000-000000000009', 'iac-guest@example.com', false);

INSERT INTO public.groups (id, name, created_by) VALUES
  ('67410000-0000-4000-8000-000000000001', 'Invite caller checks', '67400000-0000-4000-8000-000000000001');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('67410000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000002', 'member', 'active'),
  ('67410000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000003', 'member', 'active'),
  ('67410000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000009', 'member', 'active');

UPDATE public.group_members
SET status = 'left', left_at = NOW()
WHERE group_id = '67410000-0000-4000-8000-000000000001'
  AND user_id = '67400000-0000-4000-8000-000000000003';

INSERT INTO public.group_invitations (id, group_id, email, invited_by, status, token) VALUES
  ('67420000-0000-4000-8000-000000000001', '67410000-0000-4000-8000-000000000001', 'iac-i1@example.com', '67400000-0000-4000-8000-000000000001', 'pending', 'iac-tok-1'),
  ('67420000-0000-4000-8000-000000000002', '67410000-0000-4000-8000-000000000001', 'iac-i2@example.com', '67400000-0000-4000-8000-000000000001', 'pending', 'iac-tok-2'),
  ('67420000-0000-4000-8000-000000000003', '67410000-0000-4000-8000-000000000001', 'iac-i3@example.com', '67400000-0000-4000-8000-000000000001', 'pending', 'iac-tok-3'),
  ('67420000-0000-4000-8000-000000000004', '67410000-0000-4000-8000-000000000001', 'iac-i4@example.com', '67400000-0000-4000-8000-000000000001', 'pending', 'iac-tok-4');

CREATE FUNCTION pg_temp.act_as(p_user UUID, p_anonymous BOOLEAN DEFAULT false)
RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated',
                      'is_anonymous', p_anonymous)::text, true);
$$;

-- Invitation status plus whether the invitee has a membership row or a
-- linked participant in G.
CREATE FUNCTION pg_temp.state(p_invitation UUID, p_user UUID) RETURNS TEXT
LANGUAGE sql AS $$
  SELECT (SELECT status FROM public.group_invitations WHERE id = p_invitation)
    || '/' || COALESCE((
      SELECT status FROM public.group_members
      WHERE group_id = '67410000-0000-4000-8000-000000000001' AND user_id = p_user
    ), 'no-member')
    || '/' || CASE WHEN EXISTS (
      SELECT 1 FROM public.participants
      WHERE group_id = '67410000-0000-4000-8000-000000000001' AND user_id = p_user
    ) THEN 'linked' ELSE 'unlinked' END;
$$;

-- ---------------------------------------------------------------------------
-- accept_group_invitation: refused callers write nothing
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;

-- 1. Outsider accepting someone else's invitation.
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000004');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000005')$$,
  '42501',
  'Permission denied: you cannot accept this invitation',
  'an outsider cannot accept an invitation for someone else'
);

-- 2. Former member (status left).
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000003');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000005')$$,
  '42501',
  'Permission denied: you cannot accept this invitation',
  'a former member cannot accept an invitation for someone else'
);

-- 3. Guest who is an active member.
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000009', true);
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000005')$$,
  '42501',
  'Permission denied: you cannot accept this invitation',
  'a guest member cannot accept an invitation for someone else'
);

-- 4. Authenticated role without a user id.
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000005')$$,
  '42501',
  'Permission denied: you cannot accept this invitation',
  'an authenticated request without a user id is refused'
);

-- 5. Outsider trying the invitation of a member-added account too.
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000004');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000002', '67400000-0000-4000-8000-000000000006')$$,
  '42501',
  'Permission denied: you cannot accept this invitation',
  'an outsider cannot accept a second invitation either'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 6-7
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000005'),
  'pending/no-member/unlinked',
  'after the refusals the invitation stays pending and the invitee is not added');
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000002', '67400000-0000-4000-8000-000000000006'),
  'pending/no-member/unlinked',
  'the outsider refusal left the second invitation pending too');

-- 8. The refused callers gained nothing either.
SELECT is(
  (SELECT string_agg(user_id::text || ':' || status, ',' ORDER BY user_id)
   FROM public.group_members
   WHERE group_id = '67410000-0000-4000-8000-000000000001'
     AND user_id IN ('67400000-0000-4000-8000-000000000003',
                     '67400000-0000-4000-8000-000000000004')),
  '67400000-0000-4000-8000-000000000003:left',
  'refused callers keep their membership state (left stays left, outsider has none)'
);

-- ---------------------------------------------------------------------------
-- accept_group_invitation: allowed callers
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;

-- 9. The invitee accepts their own invitation (POST /invitations/:id/accept).
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000005');
SELECT lives_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000005')$$,
  'the invitee can accept their own invitation'
);

-- 10. An active member adds an existing account (edge attach path).
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000002');
SELECT lives_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000002', '67400000-0000-4000-8000-000000000006')$$,
  'an active member can accept for an existing account they are adding'
);

RESET ROLE;

-- 11. service_role.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000003', '67400000-0000-4000-8000-000000000007')$$,
  'service_role can accept an invitation'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 12-14
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000005'),
  'accepted/active/linked', 'own accept: invitation accepted, invitee is an active member');
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000002', '67400000-0000-4000-8000-000000000006'),
  'accepted/active/linked', 'member path: invitation accepted, account is an active member');
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000003', '67400000-0000-4000-8000-000000000007'),
  'accepted/active/linked', 'service_role: invitation accepted, account is an active member');

-- 15. The email check is unchanged for an allowed caller.
INSERT INTO public.group_invitations (id, group_id, email, invited_by, status, token) VALUES
  ('67420000-0000-4000-8000-000000000005', '67410000-0000-4000-8000-000000000001', 'iac-someone-else@example.com', '67400000-0000-4000-8000-000000000001', 'pending', 'iac-tok-5');
SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000002');
SELECT throws_ok(
  $$SELECT public.accept_group_invitation(
      '67420000-0000-4000-8000-000000000005', '67400000-0000-4000-8000-000000000004')$$,
  'P0001',
  'Invitation email mismatch',
  'an allowed caller still cannot attach an account whose email does not match'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 16
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000005', '67400000-0000-4000-8000-000000000004'),
  'pending/no-member/unlinked', 'the email mismatch wrote nothing');

-- ---------------------------------------------------------------------------
-- accept_group_invitation: grants and settings
-- ---------------------------------------------------------------------------

-- 17
SELECT ok(
  has_function_privilege('authenticated', 'public.accept_group_invitation(uuid, uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.accept_group_invitation(uuid, uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.accept_group_invitation(uuid, uuid)', 'EXECUTE'),
  'accept_group_invitation: authenticated and service_role can execute, anon cannot'
);
-- 18
SELECT ok(
  (SELECT prosecdef AND 'search_path=public, pg_temp' = ANY (proconfig)
     AND pg_get_function_result(oid) = 'boolean'
   FROM pg_proc WHERE oid = 'public.accept_group_invitation(uuid, uuid)'::regprocedure),
  'accept_group_invitation keeps SECURITY DEFINER, the pinned search_path and boolean result'
);

-- ---------------------------------------------------------------------------
-- accept_pending_invitations_for_user
-- ---------------------------------------------------------------------------

-- 19
SELECT ok(
  NOT has_function_privilege('authenticated', 'public.accept_pending_invitations_for_user(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.accept_pending_invitations_for_user(text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.accept_pending_invitations_for_user(text)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.accept_pending_invitations_for_user(text)', 'EXECUTE'),
  'accept_pending_invitations_for_user: service_role only'
);
-- 20
SELECT ok(
  (SELECT prosecdef AND 'search_path=public, pg_temp' = ANY (proconfig)
     AND pg_get_function_result(oid) = 'integer'
   FROM pg_proc WHERE oid = 'public.accept_pending_invitations_for_user(text)'::regprocedure),
  'accept_pending_invitations_for_user is SECURITY DEFINER with a pinned search_path and integer result'
);

-- 21. Another signed-in user passing someone else's email: no EXECUTE.
SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000004');
SELECT throws_ok(
  $$SELECT public.accept_pending_invitations_for_user('iac-i4@example.com')$$,
  '42501',
  'permission denied for function accept_pending_invitations_for_user',
  'an authenticated user cannot call accept_pending_invitations_for_user'
);
-- 22. The invitee themself has no EXECUTE either.
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000008');
SELECT throws_ok(
  $$SELECT public.accept_pending_invitations_for_user('iac-i4@example.com')$$,
  '42501',
  'permission denied for function accept_pending_invitations_for_user',
  'the invitee cannot call accept_pending_invitations_for_user as a client either'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 23
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000004', '67400000-0000-4000-8000-000000000008'),
  'pending/no-member/unlinked', 'the refused calls left the invitation pending');

-- 24-25. Body check, in case EXECUTE is ever granted to authenticated again
-- (granted here inside the test transaction only; rolled back at the end).
GRANT EXECUTE ON FUNCTION public.accept_pending_invitations_for_user(text) TO authenticated;
SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000004');
SELECT throws_ok(
  $$SELECT public.accept_pending_invitations_for_user('IAC-I4@example.com')$$,
  '42501',
  'Permission denied: you can only accept invitations sent to your own email',
  'with EXECUTE, another user still cannot accept for someone else''s email'
);
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.accept_pending_invitations_for_user('iac-i4@example.com')$$,
  '42501',
  'Permission denied: you can only accept invitations sent to your own email',
  'with EXECUTE, an authenticated request without a user id is refused'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
REVOKE EXECUTE ON FUNCTION public.accept_pending_invitations_for_user(text) FROM authenticated;

-- 26
SELECT is(pg_temp.state('67420000-0000-4000-8000-000000000004', '67400000-0000-4000-8000-000000000008'),
  'pending/no-member/unlinked', 'the body refusals wrote nothing');

-- 27. With EXECUTE, a user's own email (any case) passes the body check
--     (I1 has nothing pending any more, so this writes nothing).
GRANT EXECUTE ON FUNCTION public.accept_pending_invitations_for_user(text) TO authenticated;
SET LOCAL ROLE authenticated;
SELECT pg_temp.act_as('67400000-0000-4000-8000-000000000005');
SELECT is(
  public.accept_pending_invitations_for_user('IAC-I1@EXAMPLE.COM'),
  0,
  'with EXECUTE, a user passes the body check for their own email'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
REVOKE EXECUTE ON FUNCTION public.accept_pending_invitations_for_user(text) FROM authenticated;

-- 28-29. service_role accepts.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT is(
  public.accept_pending_invitations_for_user('IAC-I4@example.com'),
  1,
  'service_role accepts the pending invitation for the email'
);
SELECT is(
  public.accept_pending_invitations_for_user('iac-i4@example.com'),
  0,
  'a second service_role call finds nothing left to accept'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 30
SELECT is(
  (SELECT status FROM public.group_invitations WHERE id = '67420000-0000-4000-8000-000000000004'),
  'accepted',
  'service_role path: the invitation is accepted'
);
-- 31
SELECT is(
  (SELECT status FROM public.group_members
   WHERE group_id = '67410000-0000-4000-8000-000000000001'
     AND user_id = '67400000-0000-4000-8000-000000000008'),
  'active',
  'service_role path: the invitee is an active member'
);

SELECT * FROM finish();
ROLLBACK;
