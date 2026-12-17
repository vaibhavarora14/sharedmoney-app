-- Slice 0 (people-first redesign): participant linking is locked down.
--
-- * connect_group_participant: outsiders, former members and guests cannot
--   link; an active member can, including the merge path; an already linked
--   person cannot be re-pointed; service_role still works.
-- * participants.user_id cannot be set or changed by a direct client
--   INSERT/UPDATE; service_role can.
-- * The participants UPDATE policy only lets active members edit.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(20);

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'owner-s0@example.com'),
  ('a0000000-0000-4000-8000-000000000002', 'member-s0@example.com'),
  ('a0000000-0000-4000-8000-000000000003', 'former-s0@example.com'),
  ('a0000000-0000-4000-8000-000000000004', 'outsider-s0@example.com'),
  ('a0000000-0000-4000-8000-000000000005', 'target-s0@example.com'),
  ('a0000000-0000-4000-8000-000000000006', 'second-s0@example.com');

INSERT INTO public.groups (id, name, created_by) VALUES
  ('b0000000-0000-4000-8000-000000000001', 'Slice 0 flat',
   'a0000000-0000-4000-8000-000000000001');

INSERT INTO public.group_members (group_id, user_id, role, status) VALUES
  ('b0000000-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('b0000000-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000002', 'member', 'active'),
  ('b0000000-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000003', 'member', 'active')
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = EXCLUDED.role, status = EXCLUDED.status;

-- The former member left the group.
UPDATE public.group_members
SET status = 'left', left_at = now()
WHERE group_id = 'b0000000-0000-4000-8000-000000000001'
  AND user_id = 'a0000000-0000-4000-8000-000000000003';

-- Placeholders: two name-only people, and one carrying the active member's
-- email (connecting it merges into the member's row).
INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c0000000-0000-4000-8000-000000000001',
   'b0000000-0000-4000-8000-000000000001', 'member', 'member', 'Dev'),
  ('c0000000-0000-4000-8000-000000000002',
   'b0000000-0000-4000-8000-000000000001', 'member', 'member', 'Isha');

INSERT INTO public.participants (id, group_id, email, type, role, full_name) VALUES
  ('c0000000-0000-4000-8000-000000000003',
   'b0000000-0000-4000-8000-000000000001', 'member-s0@example.com',
   'member', 'member', 'Member placeholder');

-- ---------------------------------------------------------------------------
-- connect_group_participant: who may call it
-- ---------------------------------------------------------------------------

-- 1. Outsider (never a member).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      'c0000000-0000-4000-8000-000000000001'::uuid,
      'a0000000-0000-4000-8000-000000000004'::uuid, 'member')$$,
  '42501', NULL,
  'a non-member cannot link a participant'
);
RESET ROLE;

-- 2. Former member.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      'c0000000-0000-4000-8000-000000000001'::uuid,
      'a0000000-0000-4000-8000-000000000003'::uuid, 'member')$$,
  '42501', NULL,
  'a former member cannot link a participant'
);
RESET ROLE;

-- 3. Anonymous (guest) session, even for an active member row.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":true}', true);
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      'c0000000-0000-4000-8000-000000000001'::uuid,
      'a0000000-0000-4000-8000-000000000005'::uuid, 'member')$$,
  '42501', NULL,
  'a guest session cannot link a participant'
);
RESET ROLE;

-- 4. anon has no EXECUTE.
SELECT ok(
  NOT has_function_privilege('anon',
    'public.connect_group_participant(uuid, uuid, text)', 'EXECUTE'),
  'anon cannot execute connect_group_participant'
);

-- 5. Nothing was linked by the rejected calls.
SELECT is(
  (SELECT user_id FROM public.participants
   WHERE id = 'c0000000-0000-4000-8000-000000000001'),
  NULL,
  'rejected calls left the placeholder unlinked'
);

SELECT is(
  (SELECT count(*)::int FROM public.group_members
   WHERE group_id = 'b0000000-0000-4000-8000-000000000001'
     AND user_id IN ('a0000000-0000-4000-8000-000000000004',
                     'a0000000-0000-4000-8000-000000000005')),
  0,
  'rejected calls created no memberships'
);

-- 7-8. Active member links Dev to the target account (edge function path).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c0000000-0000-4000-8000-000000000001'::uuid,
      'a0000000-0000-4000-8000-000000000005'::uuid, 'member')$$,
  'an active member can link a placeholder'
);
RESET ROLE;

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.participants p
    JOIN public.group_members gm
      ON gm.group_id = p.group_id AND gm.user_id = p.user_id
    WHERE p.group_id = 'b0000000-0000-4000-8000-000000000001'
      AND p.user_id = 'a0000000-0000-4000-8000-000000000005'
      AND p.full_name = 'Dev'
      AND gm.status = 'active'
  ),
  'the linked account keeps the placeholder name and is an active member'
);

-- 9. Active owner connects the email duplicate: merges into the member's row
--    (sync_participant_state + merge_participant_into_canonical still work
--    under a client JWT).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT is(
  public.connect_group_participant(
    'c0000000-0000-4000-8000-000000000003'::uuid,
    'a0000000-0000-4000-8000-000000000002'::uuid, 'member'),
  (SELECT id FROM public.participants
   WHERE group_id = 'b0000000-0000-4000-8000-000000000001'
     AND user_id = 'a0000000-0000-4000-8000-000000000002'),
  'an active member can connect a duplicate and it merges into the canonical row'
);
RESET ROLE;

SELECT is(
  (SELECT count(*)::int FROM public.participants
   WHERE id = 'c0000000-0000-4000-8000-000000000003'),
  0,
  'the merged duplicate is gone'
);

-- 11. A linked person cannot be re-pointed to another account.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.connect_group_participant(
      (SELECT id FROM public.participants
       WHERE group_id = 'b0000000-0000-4000-8000-000000000001'
         AND user_id = 'a0000000-0000-4000-8000-000000000005'),
      'a0000000-0000-4000-8000-000000000006'::uuid, 'member')$$,
  '23505', NULL,
  'a linked participant cannot be re-pointed to a different account'
);
RESET ROLE;

-- 12. service_role (server) can still link.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok(
  $$SELECT public.connect_group_participant(
      'c0000000-0000-4000-8000-000000000002'::uuid,
      'a0000000-0000-4000-8000-000000000006'::uuid, 'member')$$,
  'service_role can link a placeholder'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- participants.user_id is server-only
-- ---------------------------------------------------------------------------

INSERT INTO public.participants (id, group_id, type, role, full_name) VALUES
  ('c0000000-0000-4000-8000-000000000004',
   'b0000000-0000-4000-8000-000000000001', 'member', 'member', 'Kabir');

-- 13. Active member cannot set user_id directly.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT throws_ok(
  $$UPDATE public.participants
    SET user_id = 'a0000000-0000-4000-8000-000000000004'
    WHERE id = 'c0000000-0000-4000-8000-000000000004'$$,
  '42501', NULL,
  'a direct client UPDATE of participants.user_id is rejected'
);

-- 14. ...nor clear it on a linked row.
SELECT throws_ok(
  $$UPDATE public.participants
    SET user_id = NULL
    WHERE group_id = 'b0000000-0000-4000-8000-000000000001'
      AND user_id = 'a0000000-0000-4000-8000-000000000005'$$,
  '42501', NULL,
  'a direct client UPDATE cannot unlink a participant'
);

-- 15. ...nor insert a participant already linked to an account.
SELECT throws_ok(
  $$INSERT INTO public.participants (group_id, user_id, type, role, full_name)
    VALUES ('b0000000-0000-4000-8000-000000000001',
            'a0000000-0000-4000-8000-000000000004', 'member', 'member', 'X')$$,
  '42501', NULL,
  'a direct client INSERT with user_id is rejected'
);

-- 16-17. Ordinary edits by an active member still work.
SELECT lives_ok(
  $$UPDATE public.participants SET full_name = 'Kabir S'
    WHERE id = 'c0000000-0000-4000-8000-000000000004'$$,
  'an active member can still edit a participant'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT full_name FROM public.participants
   WHERE id = 'c0000000-0000-4000-8000-000000000004'),
  'Kabir S',
  'the active member''s edit was saved'
);

-- 18. A former member can no longer edit participants (policy is active-only).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
UPDATE public.participants SET full_name = 'Hijacked'
WHERE id = 'c0000000-0000-4000-8000-000000000004';
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT full_name FROM public.participants
   WHERE id = 'c0000000-0000-4000-8000-000000000004'),
  'Kabir S',
  'a former member cannot update participants'
);

-- 19. service_role can still write user_id (phone-invite link, delete-account).
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok(
  $$UPDATE public.participants
    SET user_id = 'a0000000-0000-4000-8000-000000000004'
    WHERE id = 'c0000000-0000-4000-8000-000000000004'$$,
  'service_role can set participants.user_id'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- 20. Trusted SQL (no JWT) still writes user_id, e.g. migrations/backfills.
SELECT lives_ok(
  $$UPDATE public.participants
    SET user_id = NULL
    WHERE id = 'c0000000-0000-4000-8000-000000000004'$$,
  'a trusted database session can change participants.user_id'
);

SELECT * FROM finish();
ROLLBACK;
