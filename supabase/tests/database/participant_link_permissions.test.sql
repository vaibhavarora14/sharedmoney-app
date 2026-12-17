-- Slice 0 review fixes (PR #671).
--
-- B1: get_or_create_participant and sync_participant_state are SECURITY
--     DEFINER with no caller check, so clients must not be able to execute
--     them (privileges + an actual /rpc-style call under a user JWT).
-- B2: current_user_can_link_group_participants is the caller rule for both
--     linking paths (connect_group_participant and the phone-invite link in
--     the edge functions). A group creator who has left is refused (no creator
--     fallback), a guest is refused, an active member is allowed.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(19);

-- ---------------------------------------------------------------------------
-- B1. Unchecked participant writers are server-only
-- ---------------------------------------------------------------------------

SELECT ok(
  NOT has_function_privilege('authenticated',
    'public.get_or_create_participant(uuid, uuid, character varying)', 'EXECUTE'),
  'authenticated cannot execute get_or_create_participant'
);

SELECT ok(
  NOT has_function_privilege('anon',
    'public.get_or_create_participant(uuid, uuid, character varying)', 'EXECUTE'),
  'anon cannot execute get_or_create_participant'
);

SELECT ok(
  NOT has_function_privilege('authenticated',
    'public.sync_participant_state(uuid, uuid, text, text, text)', 'EXECUTE'),
  'authenticated cannot execute sync_participant_state'
);

SELECT ok(
  NOT has_function_privilege('anon',
    'public.sync_participant_state(uuid, uuid, text, text, text)', 'EXECUTE'),
  'anon cannot execute sync_participant_state'
);

INSERT INTO auth.users (id, email) VALUES
  ('a1000000-0000-4000-8000-000000000001', 'creator-b2@example.com'),
  ('a1000000-0000-4000-8000-000000000002', 'member-b2@example.com'),
  ('a1000000-0000-4000-8000-000000000003', 'outsider-b2@example.com'),
  ('a1000000-0000-4000-8000-000000000004', 'target-b2@example.com');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b1000000-0000-4000-8000-000000000001', 'Slice 0 review',
   'a1000000-0000-4000-8000-000000000001');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b1000000-0000-4000-8000-000000000001',
   'a1000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b1000000-0000-4000-8000-000000000001',
   'a1000000-0000-4000-8000-000000000002', 'member', 'active')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status;

-- The creator has left the group (groups.created_by still points at them).
UPDATE public.group_members
SET status = 'left', left_at = now()
WHERE group_id = 'b1000000-0000-4000-8000-000000000001'
  AND user_id = 'a1000000-0000-4000-8000-000000000001';

INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c1000000-0000-4000-8000-000000000001',
   'b1000000-0000-4000-8000-000000000001', 'member', 'member', 'Meera');

-- 5-6. An outsider calling the functions directly (as PostgREST /rpc would)
--      is refused, and nothing is linked.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.get_or_create_participant(
      'b1000000-0000-4000-8000-000000000001'::uuid,
      'a1000000-0000-4000-8000-000000000003'::uuid, NULL::varchar)$$,
  '42501',
  'permission denied for function get_or_create_participant',
  'a client cannot call get_or_create_participant'
);
SELECT throws_ok(
  $$SELECT public.sync_participant_state(
      'b1000000-0000-4000-8000-000000000001'::uuid,
      'a1000000-0000-4000-8000-000000000003'::uuid,
      'outsider-b2@example.com', 'member', 'member')$$,
  '42501',
  'permission denied for function sync_participant_state',
  'a client cannot call sync_participant_state'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b1000000-0000-4000-8000-000000000001'
     AND user_id = 'a1000000-0000-4000-8000-000000000003'),
  0,
  'the refused calls linked nobody'
);

-- 8. The server (service_role) keeps access to sync_participant_state.
SELECT ok(
  has_function_privilege('service_role',
    'public.sync_participant_state(uuid, uuid, text, text, text)', 'EXECUTE'),
  'service_role can still execute sync_participant_state'
);

-- ---------------------------------------------------------------------------
-- B2. Caller rule for the phone-invite link path (and connect)
-- ---------------------------------------------------------------------------

-- 9. Grants: the edge function calls it with the caller's token.
SELECT ok(
  has_function_privilege('authenticated',
    'public.current_user_can_link_group_participants(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.current_user_can_link_group_participants(uuid)', 'EXECUTE'),
  'authenticated (not anon) can execute current_user_can_link_group_participants'
);

-- 10. Sanity: the older helper still treats the departed creator as a member,
--     which is why the phone-invite path no longer uses it.
SELECT ok(
  public.is_user_active_group_member(
    'b1000000-0000-4000-8000-000000000001',
    'a1000000-0000-4000-8000-000000000001'),
  'is_user_active_group_member still returns true for a creator who left'
);

-- 11-12. Departed creator: refused by the rule and by connect.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT is(
  public.current_user_can_link_group_participants(
    'b1000000-0000-4000-8000-000000000001'::uuid),
  false,
  'a creator who has left the group cannot link (phone-invite rule)'
);
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      'c1000000-0000-4000-8000-000000000001'::uuid,
      'a1000000-0000-4000-8000-000000000004'::uuid, 'member')$$,
  '42501',
  'Permission denied: you must be an active member of this group to connect people',
  'a creator who has left the group cannot connect a participant'
);
RESET ROLE;

-- 13-14. Guest session on an active member row: refused by both.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":true}', true);
SELECT is(
  public.current_user_can_link_group_participants(
    'b1000000-0000-4000-8000-000000000001'::uuid),
  false,
  'a guest cannot link (phone-invite rule)'
);
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      'c1000000-0000-4000-8000-000000000001'::uuid,
      'a1000000-0000-4000-8000-000000000004'::uuid, 'member')$$,
  '42501',
  'Permission denied: you must be an active member of this group to connect people',
  'a guest cannot connect a participant'
);
RESET ROLE;

-- 15. Outsider: refused.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT is(
  public.current_user_can_link_group_participants(
    'b1000000-0000-4000-8000-000000000001'::uuid),
  false,
  'a non-member cannot link (phone-invite rule)'
);
RESET ROLE;

-- 16. No JWT at all: refused (the rule is for user callers only).
SELECT set_config('request.jwt.claims', '', true);
SELECT is(
  public.current_user_can_link_group_participants(
    'b1000000-0000-4000-8000-000000000001'::uuid),
  false,
  'no caller means no permission'
);

-- 17-19. Active member: allowed by the rule, and connect succeeds.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT is(
  public.current_user_can_link_group_participants(
    'b1000000-0000-4000-8000-000000000001'::uuid),
  true,
  'an active member can link (phone-invite rule)'
);
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c1000000-0000-4000-8000-000000000001'::uuid,
      'a1000000-0000-4000-8000-000000000004'::uuid, 'member',
      'target-b2@example.com')$$,
  'an active member can connect a participant (sync_participant_state runs as owner)'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants
    WHERE group_id = 'b1000000-0000-4000-8000-000000000001'
      AND user_id = 'a1000000-0000-4000-8000-000000000004'
  ),
  'the active member''s connect linked the account'
);

SELECT * FROM finish();
ROLLBACK;
