#!/usr/bin/env bash
# Run with bash supabase/tests/guest_cleanup_sessions.sh. No host connection
# parameters, published ports, shared volumes or access to an external DB.
set -euo pipefail
cd "$(dirname "$0")"
{
cat <<'INIT'
set -euo pipefail
export PGHOST=/tmp PGDATABASE=postgres PGUSER=postgres PGDATA=/tmp/fixture
initdb -A trust > /dev/null
pg_ctl -o "-k /tmp -c listen_addresses='' -c statement_timeout=15000" -l /tmp/db.log -w start
trap 'pg_ctl -m immediate -w stop >/dev/null' EXIT
sql() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
sql <<'SQL'
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY, is_anonymous boolean DEFAULT true, raw_app_meta_data jsonb DEFAULT '{}',
  email text, phone text, email_change text, phone_change text, encrypted_password text,
  email_confirmed_at timestamptz, phone_confirmed_at timestamptz, deleted_at timestamptz,
  invited_at timestamptz, is_super_admin boolean, is_sso_user boolean DEFAULT false
);
CREATE TABLE auth.identities (user_id uuid REFERENCES auth.users ON DELETE CASCADE);
CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
                       last_guest_activity_at timestamptz);
CREATE TABLE groups (created_by uuid REFERENCES auth.users ON DELETE CASCADE);
CREATE FUNCTION prevent_group_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Group deletion is disabled'; END $$;
CREATE TRIGGER trg_prevent_group_delete BEFORE DELETE ON groups
  FOR EACH ROW EXECUTE FUNCTION prevent_group_delete();
CREATE TABLE ledger (account uuid REFERENCES auth.users ON DELETE CASCADE);
CREATE TABLE guest_runtime_config (singleton boolean PRIMARY KEY, cleanup_enabled boolean DEFAULT false);
INSERT INTO guest_runtime_config(singleton) VALUES (true);
CREATE FUNCTION public.purge_inactive_guests(p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE sql AS 'SELECT 0';
REVOKE EXECUTE ON FUNCTION public.purge_inactive_guests(timestamptz) FROM PUBLIC;
CREATE ROLE fixture_service;
GRANT EXECUTE ON FUNCTION public.purge_inactive_guests(timestamptz) TO fixture_service;
CREATE TEMP TABLE acl AS SELECT proacl FROM pg_proc WHERE oid='purge_inactive_guests(timestamptz)'::regprocedure;
INIT
cat ../migrations/20261221140000_guard_guest_cleanup.sql
cat <<'TEST'
DO $$ BEGIN
  ASSERT (SELECT proacl FROM pg_proc WHERE oid='purge_inactive_guests(timestamptz)'::regprocedure)
    IS NOT DISTINCT FROM (SELECT proacl FROM acl);
END $$;

CREATE FUNCTION fixture(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT lpad(n::text,32,'0')::uuid $$;

-- S12: an explicit refusal during a cascade rolls back only the middle guest.
BEGIN;
UPDATE guest_runtime_config SET cleanup_enabled=true;
INSERT INTO auth.users(id) SELECT fixture(n) FROM generate_series(1,3) n;
INSERT INTO profiles SELECT id, now()-interval '61 days' FROM auth.users;
INSERT INTO ledger SELECT id FROM auth.users;
CREATE FUNCTION refuse_second() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.account = public.fixture(2) THEN RAISE EXCEPTION 'fixture refusal'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER refuse_second BEFORE DELETE ON ledger
  FOR EACH ROW EXECUTE FUNCTION refuse_second();
DO $$ BEGIN
  ASSERT purge_inactive_guests() = 2;
  ASSERT (SELECT array_agg(id) FROM auth.users) = ARRAY[fixture(2)];
  ASSERT (SELECT array_agg(id) FROM profiles) = ARRAY[fixture(2)];
  ASSERT (SELECT array_agg(account) FROM ledger) = ARRAY[fixture(2)];
END $$;
ROLLBACK;

-- S12: preserve the guest and their history when the attribution is required.
BEGIN;
UPDATE guest_runtime_config SET cleanup_enabled=true;
INSERT INTO auth.users(id) SELECT fixture(n) FROM generate_series(1,3) n;
INSERT INTO profiles SELECT id, now()-interval '61 days' FROM auth.users;
INSERT INTO ledger SELECT id FROM auth.users;
CREATE TABLE transaction_history (
  changed_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  changes jsonb NOT NULL
);
INSERT INTO transaction_history VALUES (fixture(2), '{"amount":42}');
DO $$ BEGIN
  ASSERT purge_inactive_guests() = 2;
  ASSERT purge_inactive_guests() = 0;
  ASSERT (SELECT array_agg(id) FROM auth.users) = ARRAY[fixture(2)];
  ASSERT (SELECT array_agg(id) FROM profiles) = ARRAY[fixture(2)];
  ASSERT (SELECT last_guest_activity_at FROM profiles) = now()-interval '61 days';
  ASSERT (SELECT array_agg(account) FROM ledger) = ARRAY[fixture(2)];
  ASSERT (SELECT changed_by = fixture(2) AND changes = '{"amount":42}'::jsonb
          FROM transaction_history);
END $$;
ROLLBACK;

INSERT INTO auth.users(id) SELECT fixture(n) FROM generate_series(1,22) n;
INSERT INTO profiles SELECT id, now()-interval '61 days' FROM auth.users;
INSERT INTO groups VALUES (fixture(21));
INSERT INTO ledger SELECT id FROM auth.users;
UPDATE auth.users SET is_anonymous=false, raw_app_meta_data='{"provider":"anonymous"}' WHERE id=fixture(10);
UPDATE auth.users SET is_anonymous=NULL WHERE id=fixture(11);
UPDATE auth.users SET raw_app_meta_data='{"provider":"anonymous","providers":["email"]}' WHERE id=fixture(12);
UPDATE auth.users SET raw_app_meta_data=NULL WHERE id=fixture(13);
UPDATE auth.users SET email_change='pending' WHERE id=fixture(14);
UPDATE profiles SET last_guest_activity_at=NULL WHERE id=fixture(15);
UPDATE profiles SET last_guest_activity_at='-infinity' WHERE id=fixture(16);
UPDATE profiles SET last_guest_activity_at=now() WHERE id=fixture(17);
INSERT INTO auth.identities VALUES (fixture(18));
UPDATE auth.users SET encrypted_password='present' WHERE id=fixture(19);
UPDATE auth.users SET raw_app_meta_data='{"provider":"anonymous"}' WHERE id=fixture(22);
DO $$ BEGIN
  ASSERT purge_inactive_guests() = 0;
  ASSERT (SELECT count(*) FROM ledger) = 22;
END $$;
UPDATE guest_runtime_config SET cleanup_enabled=true;
-- S14: a finite timestamp can still underflow when computing the cutoff.
DO $$ BEGIN
  ASSERT purge_inactive_guests(NULL) = 0;
  ASSERT purge_inactive_guests('infinity') = 0;
  ASSERT purge_inactive_guests('-infinity') = 0;
  ASSERT purge_inactive_guests('4713-01-01 00:00:00+00 BC') = 0;
  ASSERT (SELECT count(*) FROM auth.users) = 22;
  ASSERT (SELECT count(*) FROM profiles) = 22;
  ASSERT (SELECT count(*) FROM ledger) = 22;
END $$;
BEGIN ISOLATION LEVEL REPEATABLE READ;
DO $$ BEGIN ASSERT purge_inactive_guests() = 0; END $$;
COMMIT;

-- Stop after the explicit locks but BEFORE the DELETE locks its first row.
-- A row-level trigger would mask an insufficient parent lock.
CREATE TABLE resume_purge (ready boolean);
CREATE FUNCTION pause_before_rows() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM resume_purge) THEN
    PERFORM pg_advisory_xact_lock(441);
    WHILE NOT EXISTS (SELECT FROM resume_purge) LOOP PERFORM pg_sleep(0.01); END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER pause_before_rows BEFORE DELETE ON auth.users
  FOR EACH STATEMENT EXECUTE FUNCTION pause_before_rows();

CREATE TABLE effects (account uuid);
CREATE FUNCTION suppress_one() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  INSERT INTO effects VALUES (OLD.id);
  IF OLD.id=fixture(9) THEN RETURN NULL; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER suppress_one BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION suppress_one();
SQL

sql -c "SELECT purge_inactive_guests(now()+interval '1 year')" > /tmp/deleted &
purger=$!
sql <<'SQL'
DO $$ BEGIN
  WHILE NOT EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND objid=441 AND granted)
  LOOP PERFORM pg_sleep(0.01); END LOOP;
END $$;
-- A cleanup-first identity insert must conflict with the parent row lock.
SET lock_timeout='200ms';
DO $$ BEGIN
  INSERT INTO auth.identities VALUES (fixture(1));
  RAISE EXCEPTION 'identity crossed the locked parent';
EXCEPTION WHEN lock_not_available THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE profiles SET last_guest_activity_at=now() WHERE id=fixture(1);
  RAISE EXCEPTION 'activity crossed the locked profile';
EXCEPTION WHEN lock_not_available THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE auth.users SET is_anonymous=false WHERE id=fixture(1);
  RAISE EXCEPTION 'conversion crossed the locked parent';
EXCEPTION WHEN lock_not_available THEN NULL;
END $$;
RESET lock_timeout;
-- Commit conversion, identity, activity and a still-expired rewrite after selection.
UPDATE auth.users SET is_anonymous=false WHERE id=fixture(2);
INSERT INTO auth.identities VALUES (fixture(3));
UPDATE profiles SET last_guest_activity_at=now() WHERE id=fixture(4);
UPDATE profiles SET last_guest_activity_at=now()-interval '62 days' WHERE id=fixture(5);
SQL

# Hold real writes through the other session's commit, including an FK key
# share and a blocked cascade. A third connection releases the barrier.
sql <<'SQL' &
BEGIN;
UPDATE auth.users SET is_anonymous=false WHERE id=fixture(6);
INSERT INTO auth.identities VALUES (fixture(7));
UPDATE profiles SET last_guest_activity_at=now() WHERE id=fixture(8);
UPDATE ledger SET account=account WHERE account=fixture(20);
SELECT pg_advisory_xact_lock(442);
DO $$ BEGIN
  WHILE EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND objid=441 AND granted)
  LOOP PERFORM pg_sleep(0.01); END LOOP;
END $$;
COMMIT;
SQL
writer=$!
sql <<'SQL'
DO $$ BEGIN
  WHILE NOT EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND objid=442 AND granted)
  LOOP PERFORM pg_sleep(0.01); END LOOP;
END $$;
INSERT INTO resume_purge VALUES (true);
SQL
wait "$purger"
wait "$writer"
test "$(cat /tmp/deleted)" = 2
sql <<'SQL'
DO $$ BEGIN
  ASSERT (SELECT array_agg(account ORDER BY account) FROM effects)=ARRAY[fixture(1),fixture(22)];
  ASSERT (SELECT count(*) FROM auth.users)=20;
  ASSERT (SELECT count(*) FROM profiles)=20;
  ASSERT (SELECT count(*) FROM ledger)=20;
  ASSERT (SELECT count(*) FROM auth.identities)=3;
  ASSERT (SELECT count(*) FROM groups WHERE created_by=fixture(21))=1;
  ASSERT NOT EXISTS (SELECT FROM generate_series(2,21) n WHERE NOT EXISTS (
    SELECT FROM auth.users u JOIN profiles p USING(id) JOIN ledger l ON l.account=u.id WHERE u.id=fixture(n)
  ));
END $$;
SQL
echo "PASS: two expired controls deleted, 20 skipped intact, three identities preserved, ACL unchanged"
TEST
} | docker run --rm -i --network none --user postgres --entrypoint bash \
    public.ecr.aws/supabase/postgres:17.6.1.038 -s
