-- keep_linked_participant_details: details of a person linked to an account
-- are managed by the server; ordinary edits keep working.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(22);

INSERT INTO auth.users (id, email) VALUES
  ('a7000000-0000-4000-8000-000000000001', 'owner-lpd@example.com'),
  ('a7000000-0000-4000-8000-000000000002', 'member-lpd@example.com'),
  ('a7000000-0000-4000-8000-000000000003', 'linked-lpd@example.com'),
  ('a7000000-0000-4000-8000-000000000004', 'friend-lpd@example.com');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b7000000-0000-4000-8000-000000000001', 'Linked details', 'a7000000-0000-4000-8000-000000000001'),
  ('b7000000-0000-4000-8000-000000000002', 'Second group', 'a7000000-0000-4000-8000-000000000002');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000002', 'member', 'active'),
  ('b7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000003', 'member', 'active');

INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c7000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000001',
   'member', 'member', 'Friend');

SELECT has_trigger('public', 'participants', 'keep_linked_participant_details',
  'participants has the trigger');
SELECT is(
  (SELECT prosecdef FROM pg_proc
   WHERE oid = 'public.keep_linked_participant_details()'::regprocedure),
  false,
  'the trigger function sees the caller role'
);
SELECT ok(
  NOT has_function_privilege('authenticated',
    'public.keep_linked_participant_details()', 'EXECUTE'),
  'clients cannot call the trigger function'
);

-- Client edits by an active member.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

SELECT throws_ok(
  $$UPDATE public.participants SET email = 'other-lpd@example.com'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  '42501', 'Permission denied: linked members manage their own contact details',
  'the email of a linked person is not edited by a client'
);
SELECT throws_ok(
  $$UPDATE public.participants SET email = 'other-lpd@example.com'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000002'$$,
  '42501', 'Permission denied: linked members manage their own contact details',
  'the same applies to the caller''s own row'
);
SELECT throws_ok(
  $$UPDATE public.participants SET phone = '+15550001111'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  '42501', 'Permission denied: linked members manage their own contact details',
  'the phone of a linked person is not edited by a client'
);
SELECT throws_ok(
  $$UPDATE public.participants SET group_id = 'b7000000-0000-4000-8000-000000000002'
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  '42501', 'Permission denied: a person keeps their place in the group',
  'a linked person stays in their group'
);
SELECT throws_ok(
  $$UPDATE public.participants SET group_id = 'b7000000-0000-4000-8000-000000000002'
    WHERE id = 'c7000000-0000-4000-8000-000000000001'$$,
  '42501', 'Permission denied: a person keeps their place in the group',
  'a person without an account stays in their group'
);

SELECT throws_ok(
  $$UPDATE public.participants SET id = gen_random_uuid()
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  '42501', 'Permission denied: a person keeps their place in the group',
  'a linked person keeps their id'
);
SELECT throws_ok(
  $$UPDATE public.participants SET id = gen_random_uuid()
    WHERE id = 'c7000000-0000-4000-8000-000000000001'$$,
  '42501', 'Permission denied: a person keeps their place in the group',
  'a person without an account keeps their id'
);
SELECT throws_ok(
  $$INSERT INTO public.participants (id, group_id, type, full_name, email)
    SELECT id, group_id, 'member', 'Upsert', 'other-lpd@example.com'
    FROM public.participants
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email$$,
  '42501', 'Permission denied: linked members manage their own contact details',
  'an upsert follows the same rule'
);

SELECT lives_ok(
  $$UPDATE public.participants SET full_name = 'Renamed', updated_at = now()
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  'a linked person can still be renamed in the group'
);
SELECT lives_ok(
  $$UPDATE public.participants
    SET full_name = 'Friend two', email = 'friend-lpd@example.com', phone = '+15550002222'
    WHERE id = 'c7000000-0000-4000-8000-000000000001'$$,
  'a person without an account is edited as before'
);
SELECT lives_ok(
  $$SELECT public.connect_group_participant('c7000000-0000-4000-8000-000000000001',
      'a7000000-0000-4000-8000-000000000004')$$,
  'that person can still be connected to their account'
);
SELECT lives_ok(
  $$UPDATE public.participants SET type = 'former', left_at = now()
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000004' AND type = 'member'$$,
  'a linked person can still be marked as former'
);
SELECT throws_ok(
  $$UPDATE public.participants SET type = 'member', left_at = NULL
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000004'$$,
  '42501', 'Permission denied: linked members manage their own contact details',
  'a former linked person comes back through the server'
);
SELECT lives_ok(
  $$SELECT public.remove_group_member('b7000000-0000-4000-8000-000000000001',
      'a7000000-0000-4000-8000-000000000003')$$,
  'removing a member still works'
);
RESET ROLE;

-- Coming back after leaving.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok(
  $$UPDATE public.group_members SET status = 'active', left_at = NULL
    WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
      AND user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  'a member who left can be active again'
);
SELECT is(
  (SELECT type::text FROM public.participants
   WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
     AND user_id = 'a7000000-0000-4000-8000-000000000003'),
  'member',
  'their place in the group is active again'
);
SELECT lives_ok(
  $$UPDATE public.participants
    SET type = 'former', user_id = NULL, email = NULL, full_name = 'Deleted account'
    WHERE user_id = 'a7000000-0000-4000-8000-000000000003'$$,
  'the server can still close a deleted account''s place'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- Duplicates are matched on the account email.
INSERT INTO public.participants (id, group_id, type, role, full_name, email) VALUES
  ('c7000000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-000000000001',
   'member', 'member', 'Same person', 'Member-LPD@example.com'),
  ('c7000000-0000-4000-8000-000000000003', 'b7000000-0000-4000-8000-000000000001',
   'member', 'member', 'Someone else', 'someone-lpd@example.com');
UPDATE public.participants SET type = 'former', email = 'Someone-LPD@example.com'
WHERE group_id = 'b7000000-0000-4000-8000-000000000001'
  AND user_id = 'a7000000-0000-4000-8000-000000000004';
SELECT is(
  public.repair_participant_duplicates('b7000000-0000-4000-8000-000000000001', NULL),
  1, 'a duplicate with the account email is still merged');
SELECT is(
  (SELECT array_agg(id) FROM public.participants
   WHERE id IN ('c7000000-0000-4000-8000-000000000002', 'c7000000-0000-4000-8000-000000000003')),
  ARRAY['c7000000-0000-4000-8000-000000000003'::uuid],
  'a different person keeps their own row');

SELECT * FROM finish();
ROLLBACK;
