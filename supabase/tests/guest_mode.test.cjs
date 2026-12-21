// In-memory checks for #524: caps, invite-link gate, transactional merge,
// discard, delete-guest-data, the disabled 60-day purge, and the
// server-side guest start (gate, rate limits, single-use sign-up ticket).
// No network, no production database, no personal data.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

const GUEST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function migrationSql(filename = "20261118130000_guest_mode.sql") {
  return readFileSync(
    join(__dirname, "../migrations", filename),
    "utf8",
  );
}

async function boot() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text, phone text, email_change text, phone_change text,
      email_confirmed_at timestamptz, phone_confirmed_at timestamptz,
      deleted_at timestamptz, invited_at timestamptz, encrypted_password text,
      is_super_admin boolean, is_sso_user boolean DEFAULT false,
      is_anonymous boolean NOT NULL DEFAULT false,
      raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      raw_user_meta_data jsonb
    );
    CREATE TABLE auth.identities (
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE
    );
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb
    $$;
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      profile_completed boolean NOT NULL DEFAULT false,
      full_name text,
      preferred_currency varchar(3)
    );
    CREATE TABLE public.groups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      kind text NOT NULL DEFAULT 'standard'
    );
    CREATE TABLE public.direct_group_keys (
      group_id uuid PRIMARY KEY REFERENCES public.groups(id) ON DELETE CASCADE,
      user_low uuid,
      user_high uuid,
      owner_user_id uuid,
      name_key text,
      CONSTRAINT direct_group_keys_shape CHECK (
        (
          user_low IS NOT NULL AND user_high IS NOT NULL AND user_low < user_high
          AND owner_user_id IS NULL AND name_key IS NULL
        )
        OR (
          user_low IS NULL AND user_high IS NULL
          AND owner_user_id IS NOT NULL AND name_key IS NOT NULL
        )
      )
    );
    CREATE UNIQUE INDEX direct_group_keys_name_uidx
      ON public.direct_group_keys (owner_user_id, name_key) WHERE name_key IS NOT NULL;
    CREATE UNIQUE INDEX direct_group_keys_pair_uidx
      ON public.direct_group_keys (user_low, user_high) WHERE user_low IS NOT NULL;
    CREATE TABLE public.group_members (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'member',
      status text NOT NULL DEFAULT 'active',
      left_at timestamptz,
      UNIQUE (group_id, user_id)
    );
    CREATE TABLE public.participants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
      user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      full_name text,
      email text,
      type text NOT NULL DEFAULT 'member'
    );
    CREATE TABLE public.transactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      group_id uuid REFERENCES public.groups(id) ON DELETE CASCADE,
      amount numeric NOT NULL,
      description text
    );
    CREATE TABLE public.settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_id uuid REFERENCES public.groups(id) ON DELETE CASCADE,
      created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      amount numeric NOT NULL
    );
    CREATE TABLE public.transaction_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_id uuid,
      changed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
    );
    CREATE TABLE public.bill_split_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE
    );
    CREATE TABLE public.group_invitations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_id uuid,
      email text,
      invited_by uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      status text,
      expires_at timestamptz,
      token text
    );
    CREATE TABLE public.notification_preferences (user_id uuid PRIMARY KEY);
    CREATE TABLE public.push_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
    CREATE TABLE public.whatsapp_reminder_prefs (user_id uuid PRIMARY KEY);
    CREATE FUNCTION public.get_user_id_by_email(p_email text) RETURNS uuid
      LANGUAGE sql AS $$ SELECT NULL::uuid $$;
    CREATE FUNCTION public.get_user_emails_by_ids(p_ids uuid[])
      RETURNS TABLE(id uuid, email text) LANGUAGE sql AS $$
        SELECT NULL::uuid, NULL::text WHERE false $$;
    CREATE FUNCTION public.create_group_share_link(
      p_group_id uuid, p_max_uses integer DEFAULT 1, p_valid_days integer DEFAULT 7
    ) RETURNS text LANGUAGE sql AS $$ SELECT 'token'::text $$;
    CREATE FUNCTION public.redeem_group_invite_link(p_token text)
      RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"status":"joined"}'::jsonb $$;
  `);
  await db.exec(migrationSql("20261118130000_guest_mode.sql"));
  await db.exec(migrationSql("20261130120000_guest_purge_schedule.sql"));
  await db.exec(migrationSql("20261221140000_guard_guest_cleanup.sql"));
  await db.exec(`
    CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
  `);
  return db;
}

async function become(db, id, anonymous) {
  const claims = JSON.stringify({ sub: id, is_anonymous: anonymous });
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [id]);
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [claims]);
}

async function addUser(db, id, { anonymous, name, currency, email = null }) {
  await db.query(
    `INSERT INTO auth.users (id, email, is_anonymous, raw_app_meta_data)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [
      id,
      email,
      anonymous,
      anonymous ? JSON.stringify({ provider: "anonymous" }) : JSON.stringify({ provider: "email" }),
    ],
  );
  if (name || currency) {
    await db.query(
      `UPDATE public.profiles SET full_name = $2, preferred_currency = $3 WHERE id = $1`,
      [id, name, currency],
    );
  }
}

test("guest collision names stay separate and do not rename the existing account", async () => {
  const db = await boot();
  const once = await db.query(
    `SELECT public.guest_collision_name('Flat 4B', ARRAY['Flat 4B']) AS name`,
  );
  assert.equal(once.rows[0].name, "Flat 4B (guest)");
  const twice = await db.query(
    `SELECT public.guest_collision_name('Flat 4B', ARRAY['Flat 4B', 'Flat 4B (guest)']) AS name`,
  );
  assert.equal(twice.rows[0].name, "Flat 4B (guest 2)");
  const free = await db.query(
    `SELECT public.guest_collision_name('Goa trip', ARRAY['Flat 4B']) AS name`,
  );
  assert.equal(free.rows[0].name, "Goa trip");
  await db.close();
});

test("anonymous session cannot create or redeem invite links; a registered session can", async () => {
  const db = await boot();
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await addUser(db, OWNER, { anonymous: false, name: "Permanent" });
  const group = (await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Goa trip', $1) RETURNING id`,
    [OWNER],
  )).rows[0].id;

  await become(db, GUEST, true);
  await assert.rejects(
    db.query(`SELECT public.create_group_share_link($1, 1, 7)`, [group]),
    /GUEST_SIGNIN_REQUIRED/,
  );
  await assert.rejects(
    db.query(`SELECT public.redeem_group_invite_link('secret')`),
    /GUEST_SIGNIN_REQUIRED/,
  );

  await become(db, OWNER, false);
  const created = await db.query(`SELECT public.create_group_share_link($1, 1, 7) AS token`, [group]);
  assert.equal(created.rows[0].token, "token");
  const redeemed = await db.query(`SELECT public.redeem_group_invite_link('secret') AS result`);
  assert.equal(redeemed.rows[0].result.status, "joined");
  await db.close();
});

test("email lookup functions are not executable by authenticated or anon", async () => {
  const db = await boot();
  for (const role of ["authenticated", "anon"]) {
    const byEmail = await db.query(
      `SELECT has_function_privilege($1, 'public.get_user_id_by_email(text)', 'execute') AS ok`,
      [role],
    );
    const byId = await db.query(
      `SELECT has_function_privilege($1, 'public.get_user_emails_by_ids(uuid[])', 'execute') AS ok`,
      [role],
    );
    assert.equal(byEmail.rows[0].ok, false, role);
    assert.equal(byId.rows[0].ok, false, role);
  }
  await db.close();
});

test("guests stop at 5 groups and 200 expenses; registered users do not", async () => {
  const db = await boot();
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await addUser(db, OWNER, { anonymous: false, name: "Permanent" });
  await become(db, GUEST, true);
  for (let i = 0; i < 5; i += 1) {
    await db.query(
      `INSERT INTO public.groups (name, created_by) VALUES ($1, $2)`,
      [`Group ${i}`, GUEST],
    );
  }
  await assert.rejects(
    db.query(`INSERT INTO public.groups (name, created_by) VALUES ('Sixth', $1)`, [GUEST]),
    /GUEST_GROUP_CAP/,
  );
  await db.query(
    `INSERT INTO public.groups (name, created_by, kind) VALUES ('Hidden', $1, 'direct')`,
    [GUEST],
  );

  const groupId = (await db.query(
    `SELECT id FROM public.groups WHERE created_by = $1 LIMIT 1`,
    [GUEST],
  )).rows[0].id;
  await db.query(
    `INSERT INTO public.transactions (user_id, group_id, amount, description)
     SELECT $1, $2, 1, 'expense' FROM generate_series(1, 200)`,
    [GUEST, groupId],
  );
  await assert.rejects(
    db.query(
      `INSERT INTO public.transactions (user_id, group_id, amount, description) VALUES ($1, $2, 1, 'one more')`,
      [GUEST, groupId],
    ),
    /GUEST_EXPENSE_CAP/,
  );

  await become(db, OWNER, false);
  for (let i = 0; i < 6; i += 1) {
    await db.query(
      `INSERT INTO public.groups (name, created_by) VALUES ($1, $2)`,
      [`Owner ${i}`, OWNER],
    );
  }
  const ownerCount = await db.query(
    `SELECT count(*)::int AS n FROM public.groups WHERE created_by = $1`,
    [OWNER],
  );
  assert.equal(ownerCount.rows[0].n, 6);
  await db.close();
});

test("writes move the guest activity clock and a read does not", async () => {
  const db = await boot();
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await db.query(
    `UPDATE public.profiles SET last_guest_activity_at = now() - interval '3 days' WHERE id = $1`,
    [GUEST],
  );
  const before = (await db.query(
    `SELECT last_guest_activity_at FROM public.profiles WHERE id = $1`,
    [GUEST],
  )).rows[0].last_guest_activity_at;
  await db.query(`SELECT * FROM public.groups`);
  const afterRead = (await db.query(
    `SELECT last_guest_activity_at FROM public.profiles WHERE id = $1`,
    [GUEST],
  )).rows[0].last_guest_activity_at;
  assert.equal(new Date(afterRead).toISOString(), new Date(before).toISOString());

  await become(db, GUEST, true);
  await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Goa trip', $1)`,
    [GUEST],
  );
  const afterWrite = (await db.query(
    `SELECT last_guest_activity_at FROM public.profiles WHERE id = $1`,
    [GUEST],
  )).rows[0].last_guest_activity_at;
  assert.ok(new Date(afterWrite).getTime() > new Date(before).getTime());
  await db.close();
});

test("anonymous sign-in creates a profile and skips email invite auto-accept", async () => {
  const db = await boot();
  await db.query(`
    CREATE FUNCTION public.sync_participant_state(uuid, uuid, text, text, text)
    RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'invite path should not run'; END $$;
  `);
  await db.query(
    `INSERT INTO auth.users (id, email, is_anonymous, raw_app_meta_data)
     VALUES ($1, 'alex@example.com', true, '{"provider":"anonymous"}'::jsonb)`,
    [GUEST],
  );
  const profile = (await db.query(
    `SELECT profile_completed, last_guest_activity_at IS NOT NULL AS stamped
     FROM public.profiles WHERE id = $1`,
    [GUEST],
  )).rows[0];
  assert.equal(profile.profile_completed, false);
  assert.equal(profile.stamped, true);
  await db.close();
});

test("merge moves guest rows, suffixes a same-name group, and leaves the account untouched", async () => {
  const db = await boot();
  await addUser(db, OWNER, { anonymous: false, name: "Permanent", currency: "INR" });
  await addUser(db, GUEST, { anonymous: true, name: "Alex", currency: "USD" });
  const kept = (await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Flat 4B', $1) RETURNING id`,
    [OWNER],
  )).rows[0].id;
  await db.query(
    `INSERT INTO public.group_members (group_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [kept, OWNER],
  );
  await db.query(
    `INSERT INTO public.transactions (user_id, group_id, amount, description)
     VALUES ($1, $2, 999, 'rent already there')`,
    [OWNER, kept],
  );
  await db.query(
    `INSERT INTO public.settlements (group_id, created_by, amount) VALUES ($1, $2, 10)`,
    [kept, OWNER],
  );
  const keptParticipant = (await db.query(
    `INSERT INTO public.participants (group_id, user_id, full_name, type)
     VALUES ($1, $2, 'Permanent', 'member') RETURNING id`,
    [kept, OWNER],
  )).rows[0].id;

  await become(db, GUEST, true);
  const goa = (await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Goa trip', $1) RETURNING id`,
    [GUEST],
  )).rows[0].id;
  const clash = (await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Flat 4B', $1) RETURNING id`,
    [GUEST],
  )).rows[0].id;
  await db.query(
    `INSERT INTO public.group_members (group_id, user_id, role) VALUES ($1, $2, 'owner'), ($3, $2, 'owner')`,
    [goa, GUEST, clash],
  );
  await db.query(
    `INSERT INTO public.participants (group_id, user_id, full_name, type)
     VALUES ($1, $2, 'Alex', 'member'), ($3, NULL, 'Rahul', 'member')`,
    [goa, GUEST, goa],
  );
  await db.query(
    `INSERT INTO public.transactions (user_id, group_id, amount, description)
     VALUES ($1, $2, 50, 'dinner')`,
    [GUEST, goa],
  );
  await db.query(
    `INSERT INTO public.settlements (group_id, created_by, amount) VALUES ($1, $2, 3)`,
    [goa, GUEST],
  );
  await db.query(
    `INSERT INTO public.transaction_history (group_id, changed_by) VALUES ($1, $2)`,
    [goa, GUEST],
  );

  const token = (await db.query(`SELECT public.mint_guest_merge_token() AS token`)).rows[0].token;
  await become(db, OWNER, false);
  const preview = (await db.query(
    `SELECT public.preview_guest_merge($1, $2) AS preview`,
    [GUEST, token],
  )).rows[0].preview;
  const labels = preview.groups.map((group) => group.name).sort();
  assert.deepEqual(labels, ["Flat 4B (guest)", "Goa trip"]);
  assert.equal(preview.groups.find((group) => group.name.startsWith("Flat")).note, "Same name, kept separate");

  const first = (await db.query(
    `SELECT public.merge_guest_into_user($1, $2) AS result`,
    [GUEST, token],
  )).rows[0].result;
  const second = (await db.query(
    `SELECT public.merge_guest_into_user($1, $2) AS result`,
    [GUEST, token],
  )).rows[0].result;
  assert.deepEqual(second, first);
  assert.equal(first.groups_moved, 2);
  assert.equal(first.expenses_moved, 1);
  assert.equal(first.payments_moved, 1);
  assert.equal(first.already_merged, false);

  const account = (await db.query(
    `SELECT full_name, preferred_currency FROM public.profiles WHERE id = $1`,
    [OWNER],
  )).rows[0];
  assert.equal(account.full_name, "Permanent");
  assert.equal(account.preferred_currency, "INR");

  const keptGroup = (await db.query(`SELECT name, created_by FROM public.groups WHERE id = $1`, [kept])).rows[0];
  assert.equal(keptGroup.name, "Flat 4B");
  assert.equal(keptGroup.created_by, OWNER);
  const keptExpense = (await db.query(
    `SELECT amount, user_id, description FROM public.transactions WHERE group_id = $1`,
    [kept],
  )).rows[0];
  assert.equal(Number(keptExpense.amount), 999);
  assert.equal(keptExpense.user_id, OWNER);
  assert.equal(keptExpense.description, "rent already there");
  const keptSettlement = (await db.query(
    `SELECT amount, created_by FROM public.settlements WHERE group_id = $1`,
    [kept],
  )).rows[0];
  assert.equal(Number(keptSettlement.amount), 10);
  assert.equal(keptSettlement.created_by, OWNER);
  const keptPerson = (await db.query(
    `SELECT user_id, full_name FROM public.participants WHERE id = $1`,
    [keptParticipant],
  )).rows[0];
  assert.equal(keptPerson.user_id, OWNER);
  assert.equal(keptPerson.full_name, "Permanent");

  const movedClash = (await db.query(`SELECT name, created_by FROM public.groups WHERE id = $1`, [clash])).rows[0];
  assert.equal(movedClash.name, "Flat 4B (guest)");
  assert.equal(movedClash.created_by, OWNER);
  const movedGoa = (await db.query(`SELECT name, created_by FROM public.groups WHERE id = $1`, [goa])).rows[0];
  assert.equal(movedGoa.name, "Goa trip");
  assert.equal(movedGoa.created_by, OWNER);
  const movedExpense = (await db.query(
    `SELECT user_id FROM public.transactions WHERE group_id = $1`,
    [goa],
  )).rows[0];
  assert.equal(movedExpense.user_id, OWNER);
  const nameOnly = (await db.query(
    `SELECT user_id, full_name FROM public.participants WHERE group_id = $1 AND full_name = 'Rahul'`,
    [goa],
  )).rows[0];
  assert.equal(nameOnly.user_id, null);
  const guestPerson = (await db.query(
    `SELECT user_id FROM public.participants WHERE group_id = $1 AND full_name = 'Alex'`,
    [goa],
  )).rows[0];
  assert.equal(guestPerson.user_id, OWNER);
  const history = (await db.query(
    `SELECT changed_by FROM public.transaction_history WHERE group_id = $1`,
    [goa],
  )).rows[0];
  assert.equal(history.changed_by, OWNER);

  const guestGone = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(guestGone.rows[0].n, 0);
  const ownerRemains = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [OWNER]);
  assert.equal(ownerRemains.rows[0].n, 1);
  await db.close();
});

test("a merge failure rolls back and keeps both the guest and the existing account", async () => {
  const db = await boot();
  await addUser(db, OWNER, { anonymous: false, name: "Permanent", currency: "INR" });
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Flat 4B', $1)`,
    [OWNER],
  );
  await become(db, GUEST, true);
  await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Flat 4B', $1)`,
    [GUEST],
  );
  const token = (await db.query(`SELECT public.mint_guest_merge_token() AS token`)).rows[0].token;
  await db.exec(`
    CREATE FUNCTION public.fail_guest_rename() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.name LIKE '%(guest)%' THEN
        RAISE EXCEPTION 'forced failure';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fail_guest_rename
      BEFORE UPDATE ON public.groups
      FOR EACH ROW EXECUTE FUNCTION public.fail_guest_rename();
  `);
  await become(db, OWNER, false);
  await assert.rejects(
    db.query(`SELECT public.merge_guest_into_user($1, $2)`, [GUEST, token]),
    /forced failure/,
  );
  const guest = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(guest.rows[0].n, 1);
  const guestGroup = await db.query(
    `SELECT name, created_by FROM public.groups WHERE created_by = $1`,
    [GUEST],
  );
  assert.equal(guestGroup.rows[0].name, "Flat 4B");
  const kept = await db.query(
    `SELECT name, created_by FROM public.groups WHERE created_by = $1`,
    [OWNER],
  );
  assert.equal(kept.rows[0].name, "Flat 4B");
  const profile = (await db.query(
    `SELECT full_name, preferred_currency FROM public.profiles WHERE id = $1`,
    [OWNER],
  )).rows[0];
  assert.equal(profile.full_name, "Permanent");
  assert.equal(profile.preferred_currency, "INR");
  const used = await db.query(
    `SELECT used_at IS NULL AS open FROM public.guest_merge_tokens WHERE guest_user_id = $1`,
    [GUEST],
  );
  assert.equal(used.rows[0].open, true);
  const merges = await db.query(`SELECT count(*)::int AS n FROM public.guest_merges`);
  assert.equal(merges.rows[0].n, 0);
  await db.close();
});

test("discard deletes the guest ledger and does not remove the existing account", async () => {
  const db = await boot();
  await addUser(db, OWNER, { anonymous: false, name: "Permanent", currency: "INR" });
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await db.query(`INSERT INTO public.groups (name, created_by) VALUES ('Kept', $1)`, [OWNER]);
  await become(db, GUEST, true);
  await db.query(`INSERT INTO public.groups (name, created_by) VALUES ('Phone only', $1)`, [GUEST]);
  const token = (await db.query(`SELECT public.mint_guest_merge_token() AS token`)).rows[0].token;
  await become(db, OWNER, false);
  const discarded = (await db.query(
    `SELECT public.discard_guest_data($1, $2) AS result`,
    [GUEST, token],
  )).rows[0].result;
  assert.equal(discarded.discarded, true);
  const guestGroups = await db.query(`SELECT count(*)::int AS n FROM public.groups WHERE name = 'Phone only'`);
  assert.equal(guestGroups.rows[0].n, 0);
  const kept = await db.query(`SELECT name, created_by FROM public.groups WHERE name = 'Kept'`);
  assert.equal(kept.rows[0].created_by, OWNER);
  const profile = (await db.query(
    `SELECT full_name FROM public.profiles WHERE id = $1`,
    [OWNER],
  )).rows[0];
  assert.equal(profile.full_name, "Permanent");
  const guest = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(guest.rows[0].n, 0);
  await db.close();
});

test("delete own guest data removes that guest and nobody else", async () => {
  const db = await boot();
  await addUser(db, OWNER, { anonymous: false, name: "Permanent" });
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await db.query(`INSERT INTO public.groups (name, created_by) VALUES ('Kept', $1)`, [OWNER]);
  await become(db, GUEST, true);
  await db.query(`INSERT INTO public.groups (name, created_by) VALUES ('Phone only', $1)`, [GUEST]);
  const deleted = (await db.query(`SELECT public.delete_own_guest_data() AS result`)).rows[0].result;
  assert.equal(deleted.deleted, true);
  const guest = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(guest.rows[0].n, 0);
  const phone = await db.query(`SELECT count(*)::int AS n FROM public.groups WHERE name = 'Phone only'`);
  assert.equal(phone.rows[0].n, 0);
  const owner = await db.query(`SELECT full_name FROM public.profiles WHERE id = $1`, [OWNER]);
  assert.equal(owner.rows[0].full_name, "Permanent");
  const kept = await db.query(`SELECT count(*)::int AS n FROM public.groups WHERE name = 'Kept'`);
  assert.equal(kept.rows[0].n, 1);

  await become(db, OWNER, false);
  await assert.rejects(db.query(`SELECT public.delete_own_guest_data()`), /GUEST_SIGNIN_REQUIRED/);
  await db.close();
});

test("guest purge skips identities, conflicting guest signals and the exact cutoff", async () => {
  const db = await boot();
  for (const id of [GUEST, OWNER, OTHER]) await addUser(db, id, { anonymous: true });
  await db.exec(`
    BEGIN;
    UPDATE public.guest_runtime_config SET cleanup_enabled = true;
    UPDATE public.profiles SET last_guest_activity_at = now() - interval '61 days';
  `);
  await db.query("INSERT INTO auth.identities VALUES ($1)", [GUEST]);
  await db.query("UPDATE auth.users SET is_anonymous = false WHERE id = $1", [OWNER]);
  await db.query("UPDATE public.profiles SET last_guest_activity_at = now() - interval '60 days' WHERE id = $1", [OTHER]);
  const result = await db.query("SELECT public.purge_inactive_guests() AS n");
  assert.equal(result.rows[0].n, 0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM public.profiles")).rows[0].n, 3);
  await db.exec("ROLLBACK");
  await db.close();
});

test("cleanup leaves protected groups and their expired guest owners intact", async () => {
  const db = await boot();
  await addUser(db, GUEST, { anonymous: true });
  await addUser(db, OTHER, { anonymous: true });
  await db.query("INSERT INTO public.groups (name, created_by) VALUES ('Kept', $1)", [GUEST]);
  await db.exec(`
    UPDATE public.profiles SET last_guest_activity_at = now() - interval '61 days';
    UPDATE public.guest_runtime_config SET cleanup_enabled = true;
  `);
  assert.equal((await db.query("SELECT public.purge_inactive_guests() AS n")).rows[0].n, 1);
  assert.equal((await db.query("SELECT id FROM auth.users")).rows[0].id, GUEST);
  assert.equal((await db.query("SELECT created_by FROM public.groups")).rows[0].created_by, GUEST);
  await db.close();
});

test("purge stays off and deletes nobody until cleanup_enabled is set", async () => {
  const db = await boot();
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await addUser(db, OTHER, { anonymous: true, name: "Recent" });
  await addUser(db, OWNER, { anonymous: false, name: "Permanent" });
  await db.query(
    `UPDATE public.profiles SET last_guest_activity_at = now() - interval '61 days' WHERE id = $1`,
    [GUEST],
  );
  await db.query(
    `UPDATE public.profiles SET last_guest_activity_at = now() - interval '10 days' WHERE id = $1`,
    [OTHER],
  );
  await db.query(`INSERT INTO public.groups (name, created_by) VALUES ('Kept', $1)`, [OWNER]);

  const dormant = await db.query(`SELECT public.purge_inactive_guests(now()) AS n`);
  assert.equal(dormant.rows[0].n, 0);
  const stillThere = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(stillThere.rows[0].n, 1);

  await db.query(`UPDATE public.guest_runtime_config SET cleanup_enabled = true WHERE singleton`);
  const purged = await db.query(`SELECT public.purge_inactive_guests(now()) AS n`);
  assert.equal(purged.rows[0].n, 1);
  const guest = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(guest.rows[0].n, 0);
  const recent = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [OTHER]);
  assert.equal(recent.rows[0].n, 1);
  const owner = await db.query(`SELECT count(*)::int AS n FROM public.groups WHERE name = 'Kept'`);
  assert.equal(owner.rows[0].n, 1);
  await db.close();
});

test("guest purge schedule migration stays a no-op without pg_cron and leaves cleanup_enabled false", async () => {
  const db = await boot();
  const cfg = (await db.query(
    `SELECT cleanup_enabled FROM public.guest_runtime_config WHERE singleton = true`,
  )).rows[0];
  assert.equal(cfg.cleanup_enabled, false);

  const fnComment = (await db.query(
    `SELECT obj_description('public.purge_inactive_guests(timestamptz)'::regprocedure, 'pg_proc') AS comment`,
  )).rows[0].comment;
  assert.ok(fnComment);
  assert.equal(fnComment.includes("Not scheduled."), false);
  assert.match(fnComment, /22:30 UTC/);

  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await db.query(
    `UPDATE public.profiles SET last_guest_activity_at = now() - interval '61 days' WHERE id = $1`,
    [GUEST],
  );
  const purged = await db.query(`SELECT public.purge_inactive_guests(now()) AS n`);
  assert.equal(purged.rows[0].n, 0);
  const stillThere = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(stillThere.rows[0].n, 1);
  await db.close();
});

test("guest purge schedule migration unschedules old jobs and registers daily pg_cron job when available", async () => {
  const db = await boot();
  await db.exec(`
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (
      jobid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      jobname text NOT NULL,
      schedule text NOT NULL,
      command text NOT NULL
    );
    INSERT INTO cron.job (jobname, schedule, command)
    VALUES
      ('purge-inactive-guests', '0 0 * * *', 'SELECT 1;'),
      ('unrelated-job', '0 9 * * *', 'SELECT 2;');

    CREATE FUNCTION cron.unschedule(p_jobid bigint)
    RETURNS boolean
    LANGUAGE plpgsql
    AS $$
    DECLARE
      v_deleted integer;
    BEGIN
      DELETE FROM cron.job WHERE jobid = p_jobid;
      GET DIAGNOSTICS v_deleted = ROW_COUNT;
      RETURN v_deleted > 0;
    END;
    $$;

    CREATE FUNCTION cron.schedule(p_jobname text, p_schedule text, p_command text)
    RETURNS bigint
    LANGUAGE plpgsql
    AS $$
    DECLARE
      v_id bigint;
    BEGIN
      INSERT INTO cron.job (jobname, schedule, command)
      VALUES (p_jobname, p_schedule, p_command)
      RETURNING jobid INTO v_id;
      RETURN v_id;
    END;
    $$;
  `);

  await db.exec(migrationSql("20261130120000_guest_purge_schedule.sql"));

  const jobs = (await db.query(
    `SELECT jobname, schedule, command FROM cron.job ORDER BY jobid`,
  )).rows;
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    jobname: "unrelated-job",
    schedule: "0 9 * * *",
    command: "SELECT 2;",
  });
  assert.equal(jobs[1].jobname, "purge-inactive-guests");
  assert.equal(jobs[1].schedule, "30 22 * * *");
  assert.match(jobs[1].command, /^SELECT\s+public\.purge_inactive_guests\(\)\s*;?$/);

  const cfg = (await db.query(
    `SELECT cleanup_enabled FROM public.guest_runtime_config WHERE singleton = true`,
  )).rows[0];
  assert.equal(cfg.cleanup_enabled, false);

  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  await db.query(
    `UPDATE public.profiles SET last_guest_activity_at = now() - interval '61 days' WHERE id = $1`,
    [GUEST],
  );
  const disabledRun = await db.query(jobs[1].command);
  assert.equal(disabledRun.rows[0].purge_inactive_guests, 0);
  const stillThere = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(stillThere.rows[0].n, 1);

  await db.query(`UPDATE public.guest_runtime_config SET cleanup_enabled = true WHERE singleton = true`);
  const enabledRun = await db.query(jobs[1].command);
  assert.equal(enabledRun.rows[0].purge_inactive_guests, 1);
  const gone = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(gone.rows[0].n, 0);
  await db.close();
});

test("a null preferred currency is filled from the guest and a set one is not", async () => {
  const db = await boot();
  await addUser(db, OWNER, { anonymous: false, name: "Permanent", currency: null });
  await addUser(db, GUEST, { anonymous: true, name: "Alex", currency: "USD" });
  await become(db, GUEST, true);
  await db.query(`INSERT INTO public.groups (name, created_by) VALUES ('Goa trip', $1)`, [GUEST]);
  const token = (await db.query(`SELECT public.mint_guest_merge_token() AS token`)).rows[0].token;
  await become(db, OWNER, false);
  await db.query(`SELECT public.merge_guest_into_user($1, $2)`, [GUEST, token]);
  const currency = (await db.query(
    `SELECT preferred_currency, full_name FROM public.profiles WHERE id = $1`,
    [OWNER],
  )).rows[0];
  assert.equal(currency.preferred_currency, "USD");
  assert.equal(currency.full_name, "Permanent");
  await db.close();
});

test("merge moves a hidden direct group and leaves the account's direct ledger unchanged", async () => {
  const db = await boot();
  await addUser(db, OWNER, { anonymous: false, name: "Permanent", currency: "INR" });
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  const kept = (await db.query(
    `INSERT INTO public.groups (name, created_by, kind) VALUES ('Rahul', $1, 'direct') RETURNING id`,
    [OWNER],
  )).rows[0].id;
  await db.query(
    `INSERT INTO public.direct_group_keys (group_id, owner_user_id, name_key) VALUES ($1, $2, 'rahul')`,
    [kept, OWNER],
  );
  await db.query(
    `INSERT INTO public.settlements (group_id, created_by, amount) VALUES ($1, $2, 10)`,
    [kept, OWNER],
  );

  await become(db, GUEST, true);
  const hidden = (await db.query(
    `INSERT INTO public.groups (name, created_by, kind) VALUES ('Rahul', $1, 'direct') RETURNING id`,
    [GUEST],
  )).rows[0].id;
  await db.query(
    `INSERT INTO public.direct_group_keys (group_id, owner_user_id, name_key) VALUES ($1, $2, 'rahul')`,
    [hidden, GUEST],
  );
  await db.query(
    `INSERT INTO public.settlements (group_id, created_by, amount) VALUES ($1, $2, 3)`,
    [hidden, GUEST],
  );
  await db.query(
    `INSERT INTO public.groups (name, created_by) VALUES ('Goa trip', $1)`,
    [GUEST],
  );
  const token = (await db.query(`SELECT public.mint_guest_merge_token() AS token`)).rows[0].token;

  await become(db, OWNER, false);
  await db.query(`SELECT public.merge_guest_into_user($1, $2)`, [GUEST, token]);

  const keptKey = (await db.query(
    `SELECT owner_user_id, name_key FROM public.direct_group_keys WHERE group_id = $1`,
    [kept],
  )).rows[0];
  assert.equal(keptKey.owner_user_id, OWNER);
  assert.equal(keptKey.name_key, "rahul");
  const keptPay = (await db.query(
    `SELECT amount::float AS amount, created_by FROM public.settlements WHERE group_id = $1`,
    [kept],
  )).rows[0];
  assert.equal(keptPay.amount, 10);
  assert.equal(keptPay.created_by, OWNER);
  const keptGroup = (await db.query(`SELECT name, created_by, kind FROM public.groups WHERE id = $1`, [kept])).rows[0];
  assert.equal(keptGroup.name, "Rahul");
  assert.equal(keptGroup.created_by, OWNER);

  const movedKey = (await db.query(
    `SELECT owner_user_id, name_key, user_low FROM public.direct_group_keys WHERE group_id = $1`,
    [hidden],
  )).rows[0];
  assert.equal(movedKey.owner_user_id, OWNER);
  assert.equal(movedKey.name_key, "rahul (guest)");
  assert.equal(movedKey.user_low, null);
  const movedPay = (await db.query(
    `SELECT amount::float AS amount, created_by FROM public.settlements WHERE group_id = $1`,
    [hidden],
  )).rows[0];
  assert.equal(movedPay.amount, 3);
  assert.equal(movedPay.created_by, OWNER);
  const movedGroup = (await db.query(`SELECT created_by, kind FROM public.groups WHERE id = $1`, [hidden])).rows[0];
  assert.equal(movedGroup.created_by, OWNER);
  assert.equal(movedGroup.kind, "direct");

  const orphan = await db.query(
    `SELECT count(*)::int AS n FROM public.direct_group_keys WHERE owner_user_id = $1 OR user_low = $1 OR user_high = $1`,
    [GUEST],
  );
  assert.equal(orphan.rows[0].n, 0);
  const guest = await db.query(`SELECT count(*)::int AS n FROM auth.users WHERE id = $1`, [GUEST]);
  assert.equal(guest.rows[0].n, 0);
  await db.close();
});

test("deleting a guest removes their hidden direct group and not the account's", async () => {
  const db = await boot();
  await addUser(db, OWNER, { anonymous: false, name: "Permanent" });
  await addUser(db, GUEST, { anonymous: true, name: "Alex" });
  const kept = (await db.query(
    `INSERT INTO public.groups (name, created_by, kind) VALUES ('Rahul', $1, 'direct') RETURNING id`,
    [OWNER],
  )).rows[0].id;
  await db.query(
    `INSERT INTO public.direct_group_keys (group_id, owner_user_id, name_key) VALUES ($1, $2, 'rahul')`,
    [kept, OWNER],
  );
  await become(db, GUEST, true);
  const hidden = (await db.query(
    `INSERT INTO public.groups (name, created_by, kind) VALUES ('Kabir', $1, 'direct') RETURNING id`,
    [GUEST],
  )).rows[0].id;
  await db.query(
    `INSERT INTO public.direct_group_keys (group_id, owner_user_id, name_key) VALUES ($1, $2, 'kabir')`,
    [hidden, GUEST],
  );
  await db.query(`SELECT public.delete_own_guest_data()`);
  const gone = await db.query(`SELECT count(*)::int AS n FROM public.groups WHERE id = $1`, [hidden]);
  assert.equal(gone.rows[0].n, 0);
  const keys = await db.query(`SELECT count(*)::int AS n FROM public.direct_group_keys WHERE group_id = $1`, [hidden]);
  assert.equal(keys.rows[0].n, 0);
  const keptRow = (await db.query(
    `SELECT g.name, k.owner_user_id, k.name_key
     FROM public.groups g JOIN public.direct_group_keys k ON k.group_id = g.id
     WHERE g.id = $1`,
    [kept],
  )).rows[0];
  assert.equal(keptRow.name, "Rahul");
  assert.equal(keptRow.owner_user_id, OWNER);
  assert.equal(keptRow.name_key, "rahul");
  await db.close();
});

// ---------------------------------------------------------------------------
// Server-side guest start (20261203120000_guest_start.sql)
// ---------------------------------------------------------------------------

const GUEST_START_MIGRATION = "20261203120000_guest_start.sql";

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Stand-in for hashRequestIp output: 64 hex chars, never a raw IP. */
function ipHash(label) {
  return sha256Hex(`test-salt:ip:${label}`);
}

function newTicket() {
  return randomBytes(32).toString("hex");
}

async function bootGuestStart({ enabled }) {
  const db = await boot();
  await db.exec(`CREATE ROLE service_role;`);
  await db.exec(migrationSql(GUEST_START_MIGRATION));
  if (enabled) {
    await db.query(`UPDATE public.guest_runtime_config SET start_enabled = true WHERE singleton`);
  }
  return db;
}

async function reserve(db, ip, ticketHash, { maxPerIp = 5, maxGlobal = 300, ttl = 120 } = {}) {
  const result = await db.query(
    `SELECT public.reserve_guest_start($1, $2, $3, $4, $5) AS status`,
    [ip, ticketHash, maxPerIp, maxGlobal, ttl],
  );
  return result.rows[0].status;
}

async function insertAnonymous(db, id, metadata) {
  await db.query(
    `INSERT INTO auth.users (id, is_anonymous, raw_app_meta_data, raw_user_meta_data)
     VALUES ($1, true, '{"provider":"anonymous"}'::jsonb, $2::jsonb)`,
    [id, metadata === null ? null : JSON.stringify(metadata)],
  );
}

test("guest start migration is inert: gate defaults off and nothing is reserved", async () => {
  const db = await bootGuestStart({ enabled: false });
  const config = (await db.query(
    `SELECT start_enabled, cleanup_enabled FROM public.guest_runtime_config`,
  )).rows[0];
  assert.equal(config.start_enabled, false);
  assert.equal(config.cleanup_enabled, false);
  assert.equal((await db.query(`SELECT public.guest_start_enabled() AS on`)).rows[0].on, false);

  assert.equal(await reserve(db, ipHash("a"), sha256Hex(newTicket())), "disabled");
  const rows = (await db.query(`SELECT count(*)::int AS n FROM public.guest_start_attempts`)).rows[0];
  assert.equal(rows.n, 0);

  // With the gate off no ticket exists, so no anonymous user can be created.
  await assert.rejects(
    insertAnonymous(db, GUEST, { guest_start_ticket: newTicket() }),
    /GUEST_START_TICKET_INVALID/,
  );
  await db.close();
});

test("guest start allows 5 starts per IP hash per hour, then refuses that IP only", async () => {
  const db = await bootGuestStart({ enabled: true });
  const ip = ipHash("198.51.100.7");
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await reserve(db, ip, sha256Hex(newTicket())), "ok", `start ${i + 1}`);
  }
  assert.equal(await reserve(db, ip, sha256Hex(newTicket())), "ip_limited");
  assert.equal(await reserve(db, ipHash("198.51.100.8"), sha256Hex(newTicket())), "ok");
  await db.close();
});

test("guest start enforces the global hourly cap across IPs", async () => {
  const db = await bootGuestStart({ enabled: true });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(
      await reserve(db, ipHash(`ip-${i}`), sha256Hex(newTicket()), { maxGlobal: 3 }),
      "ok",
    );
  }
  assert.equal(
    await reserve(db, ipHash("ip-fresh"), sha256Hex(newTicket()), { maxGlobal: 3 }),
    "global_limited",
  );
  await db.close();
});

test("guest start counts only the last hour and prunes rows older than 2 hours", async () => {
  const db = await bootGuestStart({ enabled: true });
  const ip = ipHash("203.0.113.9");
  for (const minutesAgo of [70, 80, 90, 100, 110]) {
    await db.query(
      `INSERT INTO public.guest_start_attempts (ip_hash, ticket_hash, created_at, ticket_expires_at)
       VALUES ($1, $2, now() - make_interval(mins => $3), now() - make_interval(mins => $3 - 2))`,
      [ip, sha256Hex(newTicket()), minutesAgo],
    );
  }
  await db.query(
    `INSERT INTO public.guest_start_attempts (ip_hash, ticket_hash, created_at, ticket_expires_at)
     VALUES ($1, $2, now() - interval '3 hours', now() - interval '3 hours')`,
    [ip, sha256Hex(newTicket())],
  );
  // Five rows sit between 1 and 2 hours old: they no longer count.
  assert.equal(await reserve(db, ip, sha256Hex(newTicket())), "ok");
  const ages = (await db.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE created_at < now() - interval '2 hours')::int AS stale
     FROM public.guest_start_attempts`,
  )).rows[0];
  assert.equal(ages.stale, 0, "rows older than 2 hours are pruned");
  assert.equal(ages.total, 6);
  await db.close();
});

test("guest start stores only hashes: raw IPs and bad inputs are refused", async () => {
  const db = await bootGuestStart({ enabled: true });
  await assert.rejects(
    reserve(db, "203.0.113.10", sha256Hex(newTicket())),
    /GUEST_START_INVALID_INPUT/,
  );
  await assert.rejects(
    reserve(db, ipHash("a"), "not-a-hash"),
    /GUEST_START_INVALID_INPUT/,
  );
  await assert.rejects(
    reserve(db, ipHash("a"), sha256Hex(newTicket()), { ttl: 3600 }),
    /GUEST_START_INVALID_INPUT/,
  );
  await assert.rejects(
    db.query(
      `INSERT INTO public.guest_start_attempts (ip_hash, ticket_hash, ticket_expires_at)
       VALUES ('203.0.113.10', $1, now())`,
      [sha256Hex(newTicket())],
    ),
    /check constraint/i,
  );
  const columns = (await db.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'guest_start_attempts'
     ORDER BY ordinal_position`,
  )).rows.map((row) => row.column_name);
  assert.deepEqual(columns, [
    "id",
    "ip_hash",
    "ticket_hash",
    "created_at",
    "ticket_expires_at",
    "ticket_used_at",
  ]);
  await db.close();
});

test("guest start RPCs and ledger are service-role only", async () => {
  const db = await bootGuestStart({ enabled: false });
  const fns = [
    "public.guest_start_enabled()",
    "public.reserve_guest_start(text, text, integer, integer, integer)",
    "public.require_guest_start_ticket()",
  ];
  for (const role of ["anon", "authenticated"]) {
    for (const fn of fns) {
      const ok = (await db.query(
        `SELECT has_function_privilege($1, $2, 'execute') AS ok`,
        [role, fn],
      )).rows[0].ok;
      assert.equal(ok, false, `${role} ${fn}`);
    }
    const table = (await db.query(
      `SELECT has_table_privilege($1, 'public.guest_start_attempts', 'select')
           OR has_table_privilege($1, 'public.guest_start_attempts', 'insert') AS ok`,
      [role],
    )).rows[0].ok;
    assert.equal(table, false, `${role} table`);
  }
  for (const fn of fns.slice(0, 2)) {
    const ok = (await db.query(
      `SELECT has_function_privilege('service_role', $1, 'execute') AS ok`,
      [fn],
    )).rows[0].ok;
    assert.equal(ok, true, `service_role ${fn}`);
  }
  const rls = (await db.query(
    `SELECT relrowsecurity FROM pg_class WHERE oid = 'public.guest_start_attempts'::regclass`,
  )).rows[0].relrowsecurity;
  assert.equal(rls, true);
  await db.close();
});

test("anonymous user needs a valid ticket; the ticket is single use and stripped", async () => {
  const db = await bootGuestStart({ enabled: true });

  await assert.rejects(insertAnonymous(db, GUEST, null), /GUEST_START_TICKET_REQUIRED/);
  await assert.rejects(insertAnonymous(db, GUEST, {}), /GUEST_START_TICKET_REQUIRED/);
  await assert.rejects(
    insertAnonymous(db, GUEST, { guest_start_ticket: "short" }),
    /GUEST_START_TICKET_REQUIRED/,
  );
  await assert.rejects(
    insertAnonymous(db, GUEST, { guest_start_ticket: newTicket() }),
    /GUEST_START_TICKET_INVALID/,
  );

  const ticket = newTicket();
  assert.equal(await reserve(db, ipHash("a"), sha256Hex(ticket)), "ok");
  await insertAnonymous(db, GUEST, { guest_start_ticket: ticket, locale: "en" });

  const user = (await db.query(
    `SELECT is_anonymous, raw_user_meta_data FROM auth.users WHERE id = $1`,
    [GUEST],
  )).rows[0];
  assert.equal(user.is_anonymous, true);
  assert.deepEqual(user.raw_user_meta_data, { locale: "en" });
  const used = (await db.query(
    `SELECT ticket_used_at IS NOT NULL AS used FROM public.guest_start_attempts WHERE ticket_hash = $1`,
    [sha256Hex(ticket)],
  )).rows[0].used;
  assert.equal(used, true);

  // Still a guest for the existing guest code paths.
  assert.equal(
    (await db.query(`SELECT public.user_is_anonymous($1) AS anon`, [GUEST])).rows[0].anon,
    true,
  );
  const profile = (await db.query(
    `SELECT last_guest_activity_at IS NOT NULL AS stamped FROM public.profiles WHERE id = $1`,
    [GUEST],
  )).rows[0];
  assert.equal(profile.stamped, true);
  await become(db, GUEST, true);
  const token = (await db.query(`SELECT public.mint_guest_merge_token() AS t`)).rows[0].t;
  assert.equal(typeof token, "string");
  await db.query(`RESET ALL`);

  // Replay of the same ticket is refused.
  await assert.rejects(
    insertAnonymous(db, OTHER, { guest_start_ticket: ticket }),
    /GUEST_START_TICKET_INVALID/,
  );
  await db.close();
});

test("an expired guest start ticket is refused", async () => {
  const db = await bootGuestStart({ enabled: true });
  const ticket = newTicket();
  await db.query(
    `INSERT INTO public.guest_start_attempts (ip_hash, ticket_hash, created_at, ticket_expires_at)
     VALUES ($1, $2, now() - interval '5 minutes', now() - interval '3 minutes')`,
    [ipHash("a"), sha256Hex(ticket)],
  );
  await assert.rejects(
    insertAnonymous(db, GUEST, { guest_start_ticket: ticket }),
    /GUEST_START_TICKET_INVALID/,
  );
  await db.close();
});

test("the ticket gate does not touch email, OAuth, or admin-created users", async () => {
  const db = await bootGuestStart({ enabled: false });
  await db.query(
    `INSERT INTO auth.users (id, email, is_anonymous, raw_app_meta_data, raw_user_meta_data)
     VALUES ($1, 'owner@example.com', false, '{"provider":"email"}'::jsonb, '{"full_name":"Owner"}'::jsonb)`,
    [OWNER],
  );
  const row = (await db.query(
    `SELECT raw_user_meta_data FROM auth.users WHERE id = $1`,
    [OWNER],
  )).rows[0];
  assert.deepEqual(row.raw_user_meta_data, { full_name: "Owner" });
  await db.close();
});
