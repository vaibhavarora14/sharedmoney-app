-- #676: clients cannot write participants.user_id directly.
--
-- prevent_client_participant_user_id_change refuses (42501, exact message)
-- a client INSERT that sets user_id and a client UPDATE that changes it, for
-- an active member, a guest who is an active member, and a group creator who
-- has left (since #675 the participants UPDATE policy no longer matches their
-- rows, so that update changes nothing; the INSERT is refused by the trigger).
-- Trusted paths keep working: connect_group_participant by an active member,
-- service_role, direct DB sessions, and SECURITY DEFINER triggers fired by a
-- client write (an owner adding a member creates the member's participant).

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(27);

INSERT INTO auth.users (id, email) VALUES
  ('a6000000-0000-4000-8000-000000000001', 'creator-676@example.com'),
  ('a6000000-0000-4000-8000-000000000002', 'owner-676@example.com'),
  ('a6000000-0000-4000-8000-000000000003', 'member-676@example.com'),
  ('a6000000-0000-4000-8000-000000000004', 'guest-676@example.com'),
  ('a6000000-0000-4000-8000-000000000005', 'target-676@example.com'),
  ('a6000000-0000-4000-8000-000000000006', 'added-676@example.com'),
  ('a6000000-0000-4000-8000-000000000007', 'server-676@example.com');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b6000000-0000-4000-8000-000000000001', 'User id lockdown',
   'a6000000-0000-4000-8000-000000000001');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b6000000-0000-4000-8000-000000000001',
   'a6000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b6000000-0000-4000-8000-000000000001',
   'a6000000-0000-4000-8000-000000000002', 'owner', 'active'),
  ('b6000000-0000-4000-8000-000000000001',
   'a6000000-0000-4000-8000-000000000003', 'member', 'active'),
  ('b6000000-0000-4000-8000-000000000001',
   'a6000000-0000-4000-8000-000000000004', 'member', 'active')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status;

-- The creator left (groups.created_by still points at them).
UPDATE public.group_members
SET status = 'left', left_at = now()
WHERE group_id = 'b6000000-0000-4000-8000-000000000001'
  AND user_id = 'a6000000-0000-4000-8000-000000000001';

INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c6000000-0000-4000-8000-000000000001',
   'b6000000-0000-4000-8000-000000000001', 'member', 'member', 'Placeholder'),
  ('c6000000-0000-4000-8000-000000000002',
   'b6000000-0000-4000-8000-000000000001', 'member', 'member', 'Second');

-- ---------------------------------------------------------------------------
-- Trigger shape
-- ---------------------------------------------------------------------------

SELECT has_trigger('public', 'participants',
  'prevent_client_participant_user_id_change',
  'participants has the client user_id lockdown trigger');

SELECT is(
  (SELECT prosecdef FROM pg_proc
   WHERE oid = 'public.prevent_client_participant_user_id_change()'::regprocedure),
  false,
  'the trigger function is not SECURITY DEFINER (it must see the caller role)'
);

-- ---------------------------------------------------------------------------
-- Client UPDATE of user_id is refused
-- ---------------------------------------------------------------------------

-- 3. Active member.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$UPDATE public.participants
    SET user_id = 'a6000000-0000-4000-8000-000000000005'
    WHERE id = 'c6000000-0000-4000-8000-000000000001'$$,
  '42501',
  'Permission denied: participants.user_id can only be changed by the server (connect the person instead)',
  'an active member cannot set participants.user_id'
);
RESET ROLE;

-- 4. Guest session on an active member row.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":true}', true);
SELECT throws_ok(
  $$UPDATE public.participants
    SET user_id = 'a6000000-0000-4000-8000-000000000005'
    WHERE id = 'c6000000-0000-4000-8000-000000000001'$$,
  '42501',
  'Permission denied: participants.user_id can only be changed by the server (connect the person instead)',
  'a guest cannot set participants.user_id'
);
RESET ROLE;

-- 5. Creator who left: is_user_active_group_member is false for them (#675),
--    so the UPDATE policy matches no row and nothing changes (checked below).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT is_empty(
  $$SELECT id FROM public.participants
    WHERE id = 'c6000000-0000-4000-8000-000000000001'
      AND public.is_user_active_group_member(group_id, auth.uid())$$,
  'a creator who left cannot set participants.user_id (the UPDATE policy matches no row)'
);
UPDATE public.participants
SET user_id = 'a6000000-0000-4000-8000-000000000005'
WHERE id = 'c6000000-0000-4000-8000-000000000001';
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT user_id FROM public.participants
   WHERE id = 'c6000000-0000-4000-8000-000000000001'),
  NULL,
  'the refused updates left the placeholder unlinked'
);

-- ---------------------------------------------------------------------------
-- Client INSERT with user_id is refused
-- ---------------------------------------------------------------------------

-- 7. Active member.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$INSERT INTO public.participants (group_id, user_id, type, role, full_name)
    VALUES ('b6000000-0000-4000-8000-000000000001',
            'a6000000-0000-4000-8000-000000000005', 'member', 'member', 'Forged')$$,
  '42501',
  'Permission denied: participants.user_id can only be set by the server (connect the person instead)',
  'an active member cannot insert a participant with user_id'
);
RESET ROLE;

-- 8. Guest.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":true}', true);
SELECT throws_ok(
  $$INSERT INTO public.participants (group_id, user_id, type, role, full_name)
    VALUES ('b6000000-0000-4000-8000-000000000001',
            'a6000000-0000-4000-8000-000000000005', 'member', 'member', 'Forged')$$,
  '42501',
  'Permission denied: participants.user_id can only be set by the server (connect the person instead)',
  'a guest cannot insert a participant with user_id'
);
RESET ROLE;

-- 9. Creator who left.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT throws_ok(
  $$INSERT INTO public.participants (group_id, user_id, type, role, full_name)
    VALUES ('b6000000-0000-4000-8000-000000000001',
            'a6000000-0000-4000-8000-000000000005', 'member', 'member', 'Forged')$$,
  '42501',
  'Permission denied: participants.user_id can only be set by the server (connect the person instead)',
  'a creator who left cannot insert a participant with user_id'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b6000000-0000-4000-8000-000000000001'
     AND user_id = 'a6000000-0000-4000-8000-000000000005'),
  0,
  'the refused inserts created no linked participant'
);

-- ---------------------------------------------------------------------------
-- Ordinary client writes still work
-- ---------------------------------------------------------------------------

-- 11-12. Active member: unlinked insert and a name edit.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT lives_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('b6000000-0000-4000-8000-000000000001', 'member', 'member', 'Unlinked')$$,
  'an active member can still add an unlinked person'
);
SELECT lives_ok(
  $$UPDATE public.participants SET full_name = 'Placeholder renamed'
    WHERE id = 'c6000000-0000-4000-8000-000000000001'$$,
  'an active member can still rename a person'
);
RESET ROLE;

-- 13. Guest: unlinked insert (guest mode adds people by name).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":true}', true);
SELECT lives_ok(
  $$INSERT INTO public.participants (group_id, type, role, full_name)
    VALUES ('b6000000-0000-4000-8000-000000000001', 'member', 'member', 'Guest added')$$,
  'a guest can still add an unlinked person'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Trusted paths still write user_id
-- ---------------------------------------------------------------------------

-- 14-15. connect_group_participant by an active member (SECURITY DEFINER).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c6000000-0000-4000-8000-000000000001'::uuid,
      'a6000000-0000-4000-8000-000000000005'::uuid, 'member',
      'target-676@example.com')$$,
  'an active member can still connect a placeholder'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b6000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a6000000-0000-4000-8000-000000000005'
      AND p.full_name = 'Placeholder renamed'
      AND gm.status = 'active'
  ),
  'connect linked the placeholder and created an active membership'
);

-- 16-17. A client edit that keeps user_id unchanged on a linked row still works.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT lives_ok(
  $$UPDATE public.participants
    SET full_name = 'Linked renamed',
        user_id = 'a6000000-0000-4000-8000-000000000005'
    WHERE group_id = 'b6000000-0000-4000-8000-000000000001'
      AND user_id = 'a6000000-0000-4000-8000-000000000005'$$,
  'a client edit that leaves user_id unchanged is allowed'
);
SELECT is(
  (SELECT full_name FROM public.participants
   WHERE group_id = 'b6000000-0000-4000-8000-000000000001'
     AND user_id = 'a6000000-0000-4000-8000-000000000005'),
  'Linked renamed',
  'the edit on the linked row was saved'
);

-- 18. Unlinking (user_id -> NULL) from the client is refused too.
SELECT throws_ok(
  $$UPDATE public.participants SET user_id = NULL
    WHERE group_id = 'b6000000-0000-4000-8000-000000000001'
      AND user_id = 'a6000000-0000-4000-8000-000000000005'$$,
  '42501',
  'Permission denied: participants.user_id can only be changed by the server (connect the person instead)',
  'a client cannot unlink a participant'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 19-20. An owner adding a member through add_group_member: the SECURITY
--        DEFINER group_members trigger still creates the linked participant.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a6000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.add_group_member('b6000000-0000-4000-8000-000000000001',
            'a6000000-0000-4000-8000-000000000006', 'member',
            p_contact_email => 'added-676@example.com')$$,
  'an owner can still add a member (definer trigger writes user_id)'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE group_id = 'b6000000-0000-4000-8000-000000000001'
     AND user_id = 'a6000000-0000-4000-8000-000000000006'),
  1,
  'the added member has a linked participant'
);

-- 21-23. service_role (phone-invite link, delete-account) can set, change and
--        insert user_id.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok(
  $$UPDATE public.participants
    SET user_id = 'a6000000-0000-4000-8000-000000000007'
    WHERE id = 'c6000000-0000-4000-8000-000000000002'$$,
  'service_role can set participants.user_id'
);
SELECT lives_ok(
  $$UPDATE public.participants SET user_id = NULL
    WHERE id = 'c6000000-0000-4000-8000-000000000002'$$,
  'service_role can clear participants.user_id (delete-account)'
);
SELECT lives_ok(
  $$INSERT INTO public.participants (group_id, user_id, type, role, full_name)
    VALUES ('b6000000-0000-4000-8000-000000000001',
            'a6000000-0000-4000-8000-000000000007', 'member', 'member', 'Server row')$$,
  'service_role can insert a participant with user_id'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 24-25. Direct DB session without a JWT (migrations, owner SQL).
SELECT lives_ok(
  $$UPDATE public.participants SET user_id = NULL
    WHERE group_id = 'b6000000-0000-4000-8000-000000000001'
      AND user_id = 'a6000000-0000-4000-8000-000000000007'$$,
  'a trusted database session can change participants.user_id'
);
SELECT lives_ok(
  $$INSERT INTO public.participants (group_id, user_id, type, role, full_name)
    VALUES ('b6000000-0000-4000-8000-000000000001',
            'a6000000-0000-4000-8000-000000000007', 'member', 'member', 'Owner SQL row')$$,
  'a trusted database session can insert a participant with user_id'
);

-- 26-27. The trigger function cannot be called as an RPC.
SELECT ok(
  NOT has_function_privilege('authenticated',
    'public.prevent_client_participant_user_id_change()', 'EXECUTE'),
  'authenticated cannot execute the trigger function'
);
SELECT ok(
  NOT has_function_privilege('anon',
    'public.prevent_client_participant_user_id_change()', 'EXECUTE'),
  'anon cannot execute the trigger function'
);

SELECT * FROM finish();
ROLLBACK;
