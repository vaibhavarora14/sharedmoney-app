#!/usr/bin/env bash
# LOCAL ONLY. Adds people_home screenshot data on top of supabase/seed.sql:
#   - "NYC weekend" (USD): Alice paid US$80, split with Bob -> Bob owes Alice US$40.
#     Gives Alice a second currency, so the People card shows "Kept separate".
#   - "College reunion" (INR): Alice and Charlie, then Alice leaves.
#     Shows under Groups -> "Former groups" and must NOT appear in People or Settle up.
#
# Usage (repo root, after `npx supabase start` and `npx supabase db reset --local`):
#   scripts/seed-people-home-local.sh
#
# It refuses to run against anything but the local Supabase database
# (127.0.0.1 / localhost, port 54322). Never point it at a hosted project.
set -euo pipefail

DB_URL="${PEOPLE_HOME_SEED_DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"

case "$DB_URL" in
  *\?*|*\#*|*@*@*|*,*)
    # Query options (host=, hostaddr=) or multi-host lists could redirect psql elsewhere.
    echo "Refusing: the database URL must be a plain local URL with no options." >&2; exit 1 ;;
  *supabase.co*|*supabase.com*|*pooler*)
    echo "Refusing: $DB_URL looks like a hosted database." >&2; exit 1 ;;
esac
case "$DB_URL" in
  *@127.0.0.1:54322/*|*@localhost:54322/*) ;;
  *) echo "Refusing: only the local Supabase DB (127.0.0.1:54322) is allowed." >&2; exit 1 ;;
esac

read -r -d '' SQL <<'SQL' || true
DO $$
DECLARE
  alice uuid := '11111111-1111-1111-1111-111111111111';
  bob uuid := '22222222-2222-2222-2222-222222222222';
  charlie uuid := '33333333-3333-3333-3333-333333333333';
  nyc uuid := 'cccccccc-0000-4000-8000-000000000684';
  reunion uuid := 'dddddddd-0000-4000-8000-000000000684';
  alice_nyc uuid; bob_nyc uuid; alice_reunion uuid; charlie_reunion uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = alice) THEN
    RAISE EXCEPTION 'Seed users missing. Run npx supabase db reset --local first.';
  END IF;

  -- Second currency
  INSERT INTO groups (id, name, description, created_by, settlement_currency, created_at, updated_at)
  VALUES (nyc, 'NYC weekend', 'people_home screenshot data (USD)', alice, 'USD', NOW(), NOW())
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES
    (nyc, alice, 'owner', NOW()), (nyc, bob, 'member', NOW())
  ON CONFLICT (group_id, user_id) DO NOTHING;
  alice_nyc := public.sync_participant_state(nyc, alice, NULL);
  bob_nyc := public.sync_participant_state(nyc, bob, NULL);
  INSERT INTO transactions (id, amount, description, date, type, category, user_id, group_id, paid_by_participant_id, currency, created_at)
  VALUES (968401, 80.00, 'Broadway tickets', CURRENT_DATE, 'expense', 'Entertainment', alice, nyc, alice_nyc, 'USD', NOW())
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO transaction_splits (transaction_id, participant_id, amount)
  SELECT 968401, pid, 40.00 FROM unnest(ARRAY[alice_nyc, bob_nyc]) AS pid
  WHERE NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = 968401 AND s.participant_id = pid);

  -- Former group (Alice left)
  INSERT INTO groups (id, name, description, created_by, created_at, updated_at)
  VALUES (reunion, 'College reunion', 'people_home screenshot data (left group)', alice, NOW(), NOW())
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES
    (reunion, alice, 'owner', NOW()), (reunion, charlie, 'member', NOW())
  ON CONFLICT (group_id, user_id) DO NOTHING;
  alice_reunion := public.sync_participant_state(reunion, alice, NULL);
  charlie_reunion := public.sync_participant_state(reunion, charlie, NULL);
  INSERT INTO transactions (id, amount, description, date, type, category, user_id, group_id, paid_by_participant_id, currency, created_at)
  VALUES (968402, 1000.00, 'Reunion dinner', CURRENT_DATE, 'expense', 'Food', alice, reunion, alice_reunion, 'INR', NOW())
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO transaction_splits (transaction_id, participant_id, amount)
  SELECT 968402, pid, 500.00 FROM unnest(ARRAY[alice_reunion, charlie_reunion]) AS pid
  WHERE NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = 968402 AND s.participant_id = pid);
  UPDATE group_members SET status = 'left', left_at = COALESCE(left_at, NOW())
  WHERE group_id = reunion AND user_id = alice;
  PERFORM public.sync_participant_state(reunion, alice, NULL, 'member', 'former');

  -- Keep later app inserts clear of the explicit ids above.
  PERFORM setval(pg_get_serial_sequence('public.transactions', 'id'),
                 GREATEST((SELECT MAX(id) FROM transactions), 968402));
END $$;
SQL

if command -v psql >/dev/null 2>&1; then
  printf '%s\n' "$SQL" | psql "$DB_URL" -v ON_ERROR_STOP=1 -q
else
  # No local psql: use the Supabase CLI's database container that publishes port 54322.
  container="$(docker ps --filter 'name=supabase_db_' --filter 'publish=54322' --format '{{.Names}}' | head -n 1)"
  if [ -z "$container" ]; then
    echo "No psql and no local supabase_db_* container on port 54322. Run npx supabase start." >&2
    exit 1
  fi
  printf '%s\n' "$SQL" | docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q
fi

echo "Seeded NYC weekend (Bob owes Alice US\$40) and College reunion (Alice left). Sign in as alice@test.com."
