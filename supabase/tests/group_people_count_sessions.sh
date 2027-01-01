#!/usr/bin/env bash
# Concurrent roster changes against groups.people_count (#827).
#
#   bash supabase/tests/group_people_count_sessions.sh
#
# Needs a local Supabase stack with the migrations applied. It always connects
# to 127.0.0.1:54322 and leaves fixture rows behind: run `supabase db reset`
# afterwards. Several sessions change the same groups at once; the stored
# counts must end exact, and the only error allowed is a deadlock (40P01),
# which is retried.
set -euo pipefail

ROUNDS="${ROUNDS:-60}"
LOGS="$(mktemp -d)"
trap 'rm -rf "$LOGS"' EXIT

sql() {
  env -u PGSERVICE -u PGHOSTADDR -u PGOPTIONS PGPASSWORD=postgres \
    psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -XqAt -v ON_ERROR_STOP=1 "$@"
}

sql <<'SQL'
SET client_min_messages = warning;
DROP SCHEMA IF EXISTS pc_test CASCADE;
CREATE SCHEMA pc_test;
CREATE TABLE pc_test.deadlocks (worker text);
CREATE TABLE pc_test.ledgers (kind text, n int, id uuid);

CREATE FUNCTION pc_test.id(kind int, n int) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT format('8270%s000-0000-4000-8000-%s', kind, lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pc_test.act_as(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', pc_test.id(1, n)::text, true),
         set_config('request.jwt.claim.role', 'authenticated', true) $$;

-- Accounts 1-80, guests 101-120.
INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT pc_test.id(1, n), 'race-' || n || '@example.com', now() FROM generate_series(1, 80) n
  ON CONFLICT DO NOTHING;
INSERT INTO auth.users (id, email) SELECT pc_test.id(1, n), NULL FROM generate_series(101, 120) n
  ON CONFLICT DO NOTHING;
UPDATE auth.users SET is_anonymous = true
  WHERE id IN (SELECT pc_test.id(1, n) FROM generate_series(101, 120) n);

-- Groups 1 and 2 are busy; each guest owns groups 100+n.
INSERT INTO public.groups (id, name, created_by) VALUES
  (pc_test.id(2, 1), 'Busy one', pc_test.id(1, 1)), (pc_test.id(2, 2), 'Busy two', pc_test.id(1, 1));
INSERT INTO public.groups (id, name, created_by)
  SELECT pc_test.id(2, n), 'Guest ' || n, pc_test.id(1, n) FROM generate_series(101, 120) n;
INSERT INTO public.participants (group_id, type, role, full_name)
  SELECT pc_test.id(2, g), 'member', 'member', 'Seat ' || n
  FROM unnest(ARRAY[1, 2] || ARRAY(SELECT generate_series(101, 120))) g, generate_series(1, 10) n;
INSERT INTO public.group_members (group_id, user_id, role, status)
  SELECT pc_test.id(2, g), pc_test.id(1, n), 'member', 'active'
  FROM generate_series(1, 2) g, generate_series(2, 20) n;
INSERT INTO public.group_invitations (id, group_id, email, invited_by, token)
  SELECT pc_test.id(3, n), pc_test.id(2, 1), 'race-' || n || '@example.com', pc_test.id(1, 1), 'race-' || n
  FROM generate_series(21, 60) n;
INSERT INTO public.guest_merge_tokens (token_hash, guest_user_id, expires_at)
  SELECT public.guest_token_hash('race-' || n), pc_test.id(1, n), now() + interval '1 hour'
  FROM generate_series(101, 120) n;

-- One one-off ledger, and 20 direct ledgers with a name-only person each.
UPDATE public.app_feature_flags SET enabled = true WHERE key = 'oneoff_groups';
BEGIN;
SELECT pc_test.act_as(1) \g /dev/null
INSERT INTO pc_test.ledgers SELECT 'oneoff', 0, (public.create_oneoff_group(jsonb_build_array(
  jsonb_build_object('user_id', pc_test.id(1, 2), 'email', 'race-2@example.com'),
  jsonb_build_object('user_id', pc_test.id(1, 3), 'email', 'race-3@example.com'))) ->> 'group_id')::uuid;
INSERT INTO pc_test.ledgers
  SELECT 'direct', n, (public.create_or_get_direct_group(NULL, 'Direct ' || n, NULL, NULL) ->> 'group_id')::uuid
  FROM generate_series(0, 19) n;
COMMIT;
UPDATE public.app_feature_flags SET enabled = false WHERE key = 'oneoff_groups';
INSERT INTO public.participants (group_id, type, role, full_name)
  SELECT id, 'member', 'member', 'Seat ' || k FROM pc_test.ledgers, generate_series(1, 5) k WHERE kind = 'oneoff';

-- One change per call. w is the session, i the round.
CREATE FUNCTION pc_test.step(kind text, w int, i int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  g uuid := CASE i / 4 % 3 WHEN 2 THEN (SELECT l.id FROM pc_test.ledgers l WHERE l.kind = 'oneoff')
            ELSE pc_test.id(2, 1 + i / 4 % 3) END;
  d uuid := (SELECT l.id FROM pc_test.ledgers l WHERE l.kind = 'direct' AND l.n = i % 20);
  t public.transactions.id%TYPE;
BEGIN
  CASE kind
  WHEN 'roster' THEN
    CASE i % 4
    WHEN 0 THEN INSERT INTO public.participants (group_id, type, role, full_name)
                VALUES (g, 'member', 'member', format('W%s', w));
    WHEN 1 THEN UPDATE public.group_members SET status = 'left'
                WHERE group_id = g AND user_id = pc_test.id(1, 2 + (w * 7 + i) % 19);
    WHEN 2 THEN UPDATE public.group_members SET status = 'active'
                WHERE group_id = g AND user_id = pc_test.id(1, 2 + (w * 7 + i) % 19);
    ELSE        DELETE FROM public.participants WHERE id = (
                  SELECT id FROM public.participants WHERE group_id = g AND full_name = format('W%s', w) LIMIT 1);
    END CASE;
  WHEN 'both' THEN  -- one statement across both busy groups
    INSERT INTO public.participants (group_id, type, role, full_name)
      SELECT pc_test.id(2, x), 'member', 'member', format('B%s', w) FROM unnest(ARRAY[2, 1]) x;
    IF i % 2 = 1 THEN
      DELETE FROM public.participants WHERE full_name = format('B%s', w);
    END IF;
  WHEN 'accept' THEN  -- each invite once; its roster row becomes the account's
    IF i < 20 THEN
      PERFORM pc_test.act_as(21 + w * 20 + i);
      PERFORM public.accept_group_invitation(pc_test.id(3, 21 + w * 20 + i), pc_test.id(1, 21 + w * 20 + i));
    END IF;
  WHEN 'guest' THEN  -- merge a guest while 'seats' changes the same roster
    IF i < 20 THEN
      PERFORM pc_test.act_as(1);
      PERFORM public.merge_guest_into_user(pc_test.id(1, 101 + i), 'race-' || (101 + i));
    END IF;
  WHEN 'seats' THEN
    UPDATE public.participants SET type = CASE type WHEN 'former' THEN 'member' ELSE 'former' END,
                                   full_name = coalesce(full_name, 'Guest seat')
      WHERE group_id = pc_test.id(2, 101 + i % 20);
  WHEN 'connect' THEN  -- link a direct ledger's person while 'direct' changes it
    IF i < 20 THEN
      PERFORM public.connect_group_participant(
        (SELECT id FROM public.participants WHERE group_id = d AND full_name LIKE 'Direct%'), pc_test.id(1, 61 + i));
    END IF;
  WHEN 'direct' THEN
    UPDATE public.participants SET type = CASE type WHEN 'former' THEN 'member' ELSE 'former' END
      WHERE group_id = d AND user_id = pc_test.id(1, 1);
  WHEN 'repair' THEN
    -- Never the first busy group or the ledgers: a repair would hide a lost
    -- update there. It pauses so that it overlaps the other sessions.
    IF i < 20 THEN
      PERFORM public.recount_group_people(ARRAY[pc_test.id(2, 101 + i), pc_test.id(2, 2)]);
      PERFORM pg_sleep(0.005);
    END IF;
  WHEN 'bill' THEN
    INSERT INTO public.transactions (user_id, group_id, amount, description, date, type, category, currency, paid_by_participant_id)
      SELECT pc_test.id(1, 1), g, 10, 'Race', current_date, 'expense', 'Food', 'INR', id
      FROM public.participants WHERE group_id = g AND full_name = 'Seat 1' RETURNING id INTO t;
    INSERT INTO public.transaction_splits (transaction_id, participant_id, amount)
      SELECT t, id, 1 FROM public.participants WHERE group_id = g AND full_name LIKE 'Seat%' LIMIT 5;
  END CASE;
END $$;
SQL

worker() { # kind, session number
  sql -v kind="$1" -v w="$2" -v rounds="$ROUNDS" <<'SQL'
SELECT set_config('pc.kind', :'kind', false), set_config('pc.w', :'w', false), set_config('pc.rounds', :'rounds', false) \g /dev/null
DO $$
DECLARE done boolean;
BEGIN
  FOR i IN 0 .. current_setting('pc.rounds')::int - 1 LOOP
    done := false;
    WHILE NOT done LOOP
      BEGIN
        PERFORM pc_test.step(current_setting('pc.kind'), current_setting('pc.w')::int, i);
        done := true;
      EXCEPTION WHEN deadlock_detected THEN
        INSERT INTO pc_test.deadlocks VALUES (current_setting('pc.kind'));
      END;
      COMMIT;
    END LOOP;
  END LOOP;
END $$;
SQL
}

pids=()
start() { worker "$1" "$2" > "$LOGS/$1-$2" 2>&1 & pids+=("$!"); }
for w in 1 2 3 4 5 6 7 8; do start roster "$w"; done
start both 1; start both 2
start accept 0; start accept 1
start guest 0; start seats 0
start connect 0; start direct 0
start repair 0
start bill 0; start bill 1

failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
if [ "$failed" = 1 ]; then
  echo "FAIL: a session stopped with an error other than a deadlock" >&2
  cat "$LOGS"/* >&2
  exit 1
fi

echo "deadlocks retried: $(sql -c "SELECT coalesce(string_agg(worker || '=' || n, ' '), 'none') FROM (SELECT worker, count(*) n FROM pc_test.deadlocks GROUP BY 1) d")"
echo "busy groups: $(sql -c "SELECT string_agg(name || '=' || people_count, ' ' ORDER BY name) FROM public.groups WHERE id IN (pc_test.id(2, 1), pc_test.id(2, 2))")"
merged="$(sql -c "SELECT count(*) FROM public.guest_merges WHERE guest_user_id IN (SELECT pc_test.id(1, n) FROM generate_series(101, 120) n)")"
accepted="$(sql -c "SELECT count(*) FROM public.group_invitations WHERE status = 'accepted' AND token LIKE 'race-%'")"
linked="$(sql -c "SELECT count(*) FROM pc_test.ledgers l WHERE kind = 'direct' AND EXISTS (SELECT 1 FROM public.participants p WHERE p.group_id = l.id AND p.user_id = pc_test.id(1, 61 + l.n))")"
drift="$(sql -c 'SELECT count(*) FROM public.group_people_count_drift()')"
sql -c 'DROP SCHEMA pc_test CASCADE' 2>/dev/null
echo "guest merges: $merged/20, invites accepted: $accepted/40, people linked: $linked/20, groups with a wrong count: $drift"
if [ "$drift" != 0 ] || { [ "$ROUNDS" -ge 20 ] && [ "$merged $accepted $linked" != "20 40 20" ]; }; then
  echo "FAIL" >&2
  exit 1
fi
echo "PASS"
