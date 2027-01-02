// In-memory checks for guest start recovery (#817,
// 20261231120000_guest_start_recovery.sql): kill switch, claim + reserve in
// one transaction, lookup outcomes, tombstones, cancelled tickets, receipt
// TTL, ack transitions, pruning and the retention watermark, lookup rate
// limits, privileges, legacy compatibility and the manual rollback.
//
// PGlite runs a single connection, so these checks cover every
// single-session path and the static lock order. Concurrent locking and
// race behavior need a real Postgres (see docs/guest-start.md).
// No network, no production database, no personal data.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

const GUEST_START_MIGRATION = "20261203120000_guest_start.sql";
const RECOVERY_MIGRATION = "20261231120000_guest_start_recovery.sql";
const ROLLBACK_SQL = join(__dirname, "../manual/guest_start_recovery_rollback.sql");

function migrationSql(filename) {
  return readFileSync(join(__dirname, "../migrations", filename), "utf8");
}

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hex64() {
  return randomBytes(32).toString("hex");
}

function ipHash(label) {
  return sha256Hex(`test-salt:ip:${label}`);
}

function installationHash(proof) {
  return sha256Hex(`sharedmoney:guest-start-recovery:install:v1:${proof}`);
}

function attemptProofHash(proof) {
  return sha256Hex(`sharedmoney:guest-start-recovery:attempt:v1:${proof}`);
}

const META = { v: 1, alg: "ECDH-P256+HKDF-SHA256+A256GCM", epk: "AAAA", salt: "BBBB" };
const CIPHERTEXT = "Y2lwaGVydGV4dC1ub3QtYS10b2tlbg";
const NONCE = "AAAAAAAAAAAAAAAA";

async function boot({ start = true, recovery = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text,
      is_anonymous boolean NOT NULL DEFAULT false,
      raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      raw_user_meta_data jsonb
    );
    -- Same shape as 20261118130000_guest_mode.sql.
    CREATE TABLE public.guest_merges (
      guest_user_id uuid PRIMARY KEY,
      permanent_user_id uuid NOT NULL,
      result jsonb NOT NULL,
      completed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.guest_runtime_config (
      singleton boolean PRIMARY KEY DEFAULT true,
      cleanup_enabled boolean NOT NULL DEFAULT false,
      CONSTRAINT guest_runtime_config_singleton CHECK (singleton)
    );
    INSERT INTO public.guest_runtime_config (singleton, cleanup_enabled) VALUES (true, false);
    ALTER TABLE public.guest_runtime_config ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.guest_runtime_config FROM PUBLIC, anon, authenticated;
  `);
  await db.exec(migrationSql(GUEST_START_MIGRATION));
  await db.exec(migrationSql(RECOVERY_MIGRATION));
  await setFlags(db, { start, recovery });
  return db;
}

async function setFlags(db, { start, recovery }) {
  await db.query(
    `UPDATE public.guest_runtime_config SET start_enabled = $1, recovery_enabled = $2 WHERE singleton`,
    [start, recovery],
  );
}

async function nowMs(db) {
  return Number((await db.query(`SELECT public.guest_start_recovery_now_ms() AS ms`)).rows[0].ms);
}

function newAttempt() {
  const installationProof = hex64();
  const attemptProof = hex64();
  const ticket = hex64();
  return {
    installationProof,
    attemptProof,
    installationHash: installationHash(installationProof),
    attemptId: hex64(),
    proofHash: attemptProofHash(attemptProof),
    ticket,
    ticketHash: sha256Hex(ticket),
    ip: ipHash("203.0.113.5"),
  };
}

async function claimAndReserve(db, a, issuedAtMs, { maxPerIp = 5, maxGlobal = 300, ttl = 120 } = {}) {
  const r = await db.query(
    `SELECT public.claim_and_reserve_guest_start($1, $2, $3, $4, $5, $6, $7, $8, $9) AS status`,
    [a.installationHash, a.attemptId, a.proofHash, issuedAtMs, a.ip, a.ticketHash, maxPerIp, maxGlobal, ttl],
  );
  return r.rows[0].status;
}

async function resolve(db, a, issuedAtMs, proofHash = a.proofHash) {
  const r = await db.query(
    `SELECT public.resolve_guest_start_recovery($1, $2, $3, $4) AS out`,
    [a.installationHash, a.attemptId, issuedAtMs, proofHash],
  );
  return r.rows[0].out;
}

async function ack(db, a, proofHash = a.proofHash) {
  const r = await db.query(
    `SELECT public.ack_guest_start_attempt($1, $2, $3) AS out`,
    [a.installationHash, a.attemptId, proofHash],
  );
  return r.rows[0].out;
}

async function recordCreated(db, a, guestId, proofHash = a.proofHash) {
  const r = await db.query(
    `SELECT public.record_guest_start_outcome($1, $2, $3, 'created', $4, $5, $6, $7::jsonb) AS out`,
    [a.installationHash, a.attemptId, proofHash, guestId, CIPHERTEXT, NONCE, JSON.stringify(META)],
  );
  return r.rows[0].out;
}

async function recordNotCreated(db, a, proofHash = a.proofHash) {
  const r = await db.query(
    `SELECT public.record_guest_start_outcome($1, $2, $3, 'not_created') AS out`,
    [a.installationHash, a.attemptId, proofHash],
  );
  return r.rows[0].out;
}

async function insertAnonymous(db, id, ticket) {
  await db.query(
    `INSERT INTO auth.users (id, is_anonymous, raw_app_meta_data, raw_user_meta_data)
     VALUES ($1, true, '{"provider":"anonymous"}'::jsonb, $2::jsonb)`,
    [id, JSON.stringify({ guest_start_ticket: ticket })],
  );
}

async function row(db, a) {
  const r = await db.query(
    `SELECT * FROM public.guest_start_recoveries WHERE installation_hash = $1 AND attempt_id = $2`,
    [a.installationHash, a.attemptId],
  );
  return r.rows[0] ?? null;
}

async function attempt(db, a) {
  const r = await db.query(
    `SELECT * FROM public.guest_start_attempts WHERE ticket_hash = $1`,
    [a.ticketHash],
  );
  return r.rows[0] ?? null;
}

async function count(db, table) {
  return (await db.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n;
}

async function createdAttempt(db) {
  const a = newAttempt();
  const issued = await nowMs(db);
  assert.equal(await claimAndReserve(db, a, issued), "ok");
  const guestId = randomUUID();
  await insertAnonymous(db, guestId, a.ticket);
  assert.equal(await recordCreated(db, a, guestId), "recorded");
  return { a, issued, guestId };
}

// ---------------------------------------------------------------------------

test("migration is inert: recovery defaults off and refuses claim, lookup and ack", async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, is_anonymous boolean NOT NULL DEFAULT false,
      raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb, raw_user_meta_data jsonb);
    CREATE TABLE public.guest_merges (guest_user_id uuid PRIMARY KEY, permanent_user_id uuid NOT NULL,
      result jsonb NOT NULL, completed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.guest_runtime_config (singleton boolean PRIMARY KEY DEFAULT true,
      cleanup_enabled boolean NOT NULL DEFAULT false);
    INSERT INTO public.guest_runtime_config (singleton) VALUES (true);
  `);
  await db.exec(migrationSql(GUEST_START_MIGRATION));
  await db.exec(migrationSql(RECOVERY_MIGRATION));
  const cfg = (await db.query(`SELECT start_enabled, recovery_enabled FROM public.guest_runtime_config`)).rows[0];
  assert.deepEqual(cfg, { start_enabled: false, recovery_enabled: false });
  assert.deepEqual(
    (await db.query(`SELECT public.guest_start_recovery_flags() AS f`)).rows[0].f,
    { start_enabled: false, recovery_enabled: false },
  );
  assert.equal(await count(db, "guest_start_recovery_watermark"), 1);

  const a = newAttempt();
  const issued = await nowMs(db);
  // start on, recovery off: still disabled (L12).
  await db.query(`UPDATE public.guest_runtime_config SET start_enabled = true`);
  assert.equal(await claimAndReserve(db, a, issued), "disabled");
  assert.deepEqual(await resolve(db, a, issued), { status: "disabled" });
  assert.equal(await ack(db, a), "disabled");
  assert.equal(await count(db, "guest_start_recoveries"), 0);
  assert.equal(await count(db, "guest_start_attempts"), 0);
  // recovery on, start off: claim+reserve disabled, but lookup still answers.
  await db.query(`UPDATE public.guest_runtime_config SET start_enabled = false, recovery_enabled = true`);
  assert.equal(await claimAndReserve(db, a, issued), "disabled");
  assert.equal(await count(db, "guest_start_attempts"), 0);
  assert.deepEqual(await resolve(db, a, issued), { status: "not-created" });
  await db.close();
});

test("tables have RLS and no client grants; RPCs are service-role only", async () => {
  const db = await boot();
  for (const table of ["guest_start_recoveries", "guest_start_lookup_hits", "guest_start_recovery_watermark"]) {
    const rls = (await db.query(
      `SELECT relrowsecurity AS on FROM pg_class WHERE oid = $1::regclass`,
      [`public.${table}`],
    )).rows[0].on;
    assert.equal(rls, true, `${table} RLS`);
    const policies = (await db.query(
      `SELECT count(*)::int AS n FROM pg_policies WHERE tablename = $1`,
      [table],
    )).rows[0].n;
    assert.equal(policies, 0, `${table} has no policies`);
    for (const role of ["anon", "authenticated"]) {
      const ok = (await db.query(
        `SELECT has_table_privilege($1, $2, 'select') OR has_table_privilege($1, $2, 'insert')
             OR has_table_privilege($1, $2, 'update') OR has_table_privilege($1, $2, 'delete') AS ok`,
        [role, `public.${table}`],
      )).rows[0].ok;
      assert.equal(ok, false, `${role} on ${table}`);
    }
  }
  const fns = [
    "public.guest_start_recovery_enabled()",
    "public.guest_start_recovery_flags()",
    "public.guest_start_recovery_now_ms()",
    "public.check_guest_start_lookup_limit(text, text, integer, integer)",
    "public.claim_and_reserve_guest_start(text, text, text, bigint, text, text, integer, integer, integer)",
    "public.record_guest_start_outcome(text, text, text, text, uuid, text, text, jsonb)",
    "public.get_guest_start_recovery_meta(text, text)",
    "public.resolve_guest_start_recovery(text, text, bigint, text)",
    "public.ack_guest_start_attempt(text, text, text)",
    "public.prune_guest_start_recoveries()",
  ];
  for (const fn of fns) {
    for (const role of ["anon", "authenticated", "public"]) {
      const ok = (await db.query(
        `SELECT has_function_privilege($1, $2, 'execute') AS ok`,
        [role === "public" ? "anon" : role, fn],
      )).rows[0].ok;
      assert.equal(ok, false, `${role} execute ${fn}`);
    }
    assert.equal(
      (await db.query(`SELECT has_function_privilege('service_role', $1, 'execute') AS ok`, [fn])).rows[0].ok,
      true,
      `service_role execute ${fn}`,
    );
    const def = (await db.query(
      `SELECT prosecdef, proconfig FROM pg_proc WHERE oid = $1::regprocedure`,
      [fn],
    )).rows[0];
    assert.equal(def.prosecdef, true, `${fn} SECURITY DEFINER`);
    assert.deepEqual(def.proconfig, ['search_path=""'], `${fn} search_path`);
  }
  await db.close();
});

test("no foreign key or cascade links recoveries to guest_start_attempts", async () => {
  const db = await boot();
  const fks = (await db.query(
    `SELECT count(*)::int AS n FROM pg_constraint
     WHERE contype = 'f' AND (conrelid = 'public.guest_start_recoveries'::regclass
        OR confrelid = 'public.guest_start_recoveries'::regclass)`,
  )).rows[0].n;
  assert.equal(fks, 0);
  const a = newAttempt();
  assert.equal(await claimAndReserve(db, a, await nowMs(db)), "ok");
  await db.query(`DELETE FROM public.guest_start_attempts`);
  assert.equal((await row(db, a)).status, "in_flight");
  await db.close();
});

test("L1/L13: created receipt is non-destructive until ack; ack clears receipt and guest id", async () => {
  const db = await boot();
  const { a, issued, guestId } = await createdAttempt(db);
  const stored = await row(db, a);
  assert.equal(stored.status, "created");
  assert.equal(stored.ticket_hash, a.ticketHash);
  assert.ok(stored.receipt_expires_at > new Date(Date.now() - 60_000));

  const first = await resolve(db, a, issued);
  const second = await resolve(db, a, issued);
  assert.deepEqual(first, {
    status: "created",
    guest_user_id: guestId,
    receipt_ciphertext: CIPHERTEXT,
    receipt_nonce: NONCE,
    encryption_meta: META,
  });
  assert.deepEqual(second, first, "second lookup after a dropped reply returns the same envelope");

  assert.equal(await ack(db, a), "acked");
  const after = await row(db, a);
  assert.equal(after.status, "consumed");
  assert.equal(after.guest_user_id, null);
  assert.equal(after.receipt_ciphertext, null);
  assert.equal(after.receipt_nonce, null);
  assert.equal(after.encryption_meta, null);
  assert.deepEqual(await resolve(db, a, issued), { status: "unknown" }, "third lookup after ack");
  assert.equal(await ack(db, a), "acked", "ack is idempotent on consumed");
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n, 1);
  await db.close();
});

test("L4: lookup before a delayed create tombstones; the delayed create inserts nothing and uses no quota", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  assert.deepEqual(await resolve(db, a, issued), { status: "not-created" });
  const tomb = await row(db, a);
  assert.equal(tomb.status, "not_created");
  assert.equal(tomb.ticket_hash, null);
  assert.equal(tomb.guest_user_id, null);
  assert.equal(tomb.receipt_ciphertext, null);
  assert.equal(await claimAndReserve(db, a, issued), "duplicate");
  assert.equal(await count(db, "guest_start_attempts"), 0, "no ticket, no quota");
  assert.deepEqual(await resolve(db, a, issued), { status: "not-created" }, "stable");
  await db.close();
});

test("L9: a duplicate claim for the same attempt is refused without a second ticket", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  assert.equal(await claimAndReserve(db, a, issued), "ok");
  const dup = { ...a, ticket: hex64() };
  dup.ticketHash = sha256Hex(dup.ticket);
  assert.equal(await claimAndReserve(db, dup, issued), "duplicate");
  assert.equal(await count(db, "guest_start_attempts"), 1);
  assert.equal(await count(db, "guest_start_recoveries"), 1);
  await insertAnonymous(db, randomUUID(), a.ticket);
  await assert.rejects(insertAnonymous(db, randomUUID(), dup.ticket), /GUEST_START_TICKET_INVALID/);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n, 1);
  await db.close();
});

test("L18: ip_limited, global_limited, disabled and claim_expired leave zero rows", async () => {
  const db = await boot();
  const issued = await nowMs(db);
  for (let i = 0; i < 5; i += 1) {
    await db.query(
      `INSERT INTO public.guest_start_attempts (ip_hash, ticket_hash, ticket_expires_at)
       VALUES ($1, $2, now() + interval '2 minutes')`,
      [ipHash("203.0.113.5"), sha256Hex(hex64())],
    );
  }
  const before = await count(db, "guest_start_attempts");
  assert.equal(await claimAndReserve(db, newAttempt(), issued), "ip_limited");
  const other = { ...newAttempt(), ip: ipHash("198.51.100.9") };
  assert.equal(await claimAndReserve(db, other, issued, { maxGlobal: 5 }), "global_limited");
  await setFlags(db, { start: true, recovery: false });
  assert.equal(await claimAndReserve(db, other, issued), "disabled");
  await setFlags(db, { start: true, recovery: true });
  await db.query(`UPDATE public.guest_start_recovery_watermark SET oldest_unpruned_issued_at = now() + interval '1 minute'`);
  assert.equal(await claimAndReserve(db, other, issued), "claim_expired");
  await db.query(`UPDATE public.guest_start_recovery_watermark SET oldest_unpruned_issued_at = now() - interval '1 day'`);
  assert.equal(await claimAndReserve(db, other, issued + 3_600_000), "claim_expired", "future claim");
  assert.equal(await count(db, "guest_start_recoveries"), 0);
  assert.equal(await count(db, "guest_start_attempts"), before);
  await db.close();
});

test("L5: an expired unused ticket resolves not-created, is cancelled, and a late sign-up is refused", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  assert.equal(await claimAndReserve(db, a, issued), "ok");
  assert.deepEqual(await resolve(db, a, issued), { status: "unknown" }, "unexpired ticket is still redeemable");
  await db.query(`UPDATE public.guest_start_attempts SET ticket_expires_at = now() - interval '1 second'`);
  assert.deepEqual(await resolve(db, a, issued), { status: "not-created" });
  assert.ok((await attempt(db, a)).cancelled_at, "cancelled");
  assert.equal((await row(db, a)).status, "not_created");
  // Even if the expiry were extended again, the cancelled ticket stays dead.
  await db.query(`UPDATE public.guest_start_attempts SET ticket_expires_at = now() + interval '1 minute'`);
  await assert.rejects(insertAnonymous(db, randomUUID(), a.ticket), /GUEST_START_TICKET_INVALID/);
  assert.equal(await count(db, "guest_start_attempts"), 1, "no quota refund");
  await db.close();
});

test("pre-insert failure: record not_created cancels the unexpired ticket so a delayed sign-up fails", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  assert.equal(await claimAndReserve(db, a, issued), "ok");
  assert.equal(await recordNotCreated(db, a), "recorded");
  assert.ok((await attempt(db, a)).cancelled_at);
  await assert.rejects(insertAnonymous(db, randomUUID(), a.ticket), /GUEST_START_TICKET_INVALID/);
  assert.deepEqual(await resolve(db, a, issued), { status: "not-created" });
  assert.equal(await recordNotCreated(db, a), "not_in_flight", "never overwrites not_created");
  assert.equal(await recordCreated(db, a, randomUUID()), "not_in_flight");
  await db.close();
});

test("L6/L17: ticket redeemed but no receipt recorded stays in_flight and resolves unknown", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  assert.equal(await claimAndReserve(db, a, issued), "ok");
  await insertAnonymous(db, randomUUID(), a.ticket);
  assert.equal(await recordNotCreated(db, a), "ticket_used", "a redeemed ticket is never not_created");
  assert.equal((await row(db, a)).status, "in_flight");
  assert.deepEqual(await resolve(db, a, issued), { status: "unknown" });
  await db.query(`UPDATE public.guest_start_attempts SET ticket_expires_at = now() - interval '1 hour'`);
  assert.deepEqual(await resolve(db, a, issued), { status: "unknown" }, "still unknown after expiry");
  assert.equal(await claimAndReserve(db, a, issued), "duplicate");
  await db.close();
});

test("record created requires a redeemed ticket and an existing anonymous user", async () => {
  const db = await boot();
  const a = newAttempt();
  assert.equal(await claimAndReserve(db, a, await nowMs(db)), "ok");
  assert.equal(await recordCreated(db, a, randomUUID()), "ticket_unused");
  const registered = randomUUID();
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'x@example.test')`, [registered]);
  await insertAnonymous(db, randomUUID(), a.ticket);
  assert.equal(await recordCreated(db, a, registered), "ticket_unused", "non-anonymous user refused");
  assert.equal(await recordCreated(db, a, randomUUID()), "ticket_unused", "missing user refused");
  assert.equal((await row(db, a)).status, "in_flight");
  await db.close();
});

test("L15: in_flight with a pruned or missing admission row resolves unknown, never not-created", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  assert.equal(await claimAndReserve(db, a, issued), "ok");
  await db.query(`DELETE FROM public.guest_start_attempts WHERE ticket_hash = $1`, [a.ticketHash]);
  assert.deepEqual(await resolve(db, a, issued), { status: "unknown" });
  assert.equal((await row(db, a)).status, "in_flight");
  await db.close();
});

test("L16: a claim window older than the watermark resolves unknown and writes nothing", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  await db.query(`UPDATE public.guest_start_recovery_watermark SET oldest_unpruned_issued_at = now() + interval '1 second'`);
  assert.deepEqual(await resolve(db, a, issued), { status: "unknown" });
  assert.equal(await count(db, "guest_start_recoveries"), 0);
  await db.close();
});

test("L8: a merged or deleted guest drops the receipt and resolves unknown", async () => {
  const db = await boot();
  const merged = await createdAttempt(db);
  await db.query(
    `INSERT INTO public.guest_merges (guest_user_id, permanent_user_id, result) VALUES ($1, $2, '{}'::jsonb)`,
    [merged.guestId, randomUUID()],
  );
  assert.deepEqual(await resolve(db, merged.a, merged.issued), { status: "unknown" });
  const r1 = await row(db, merged.a);
  assert.equal(r1.status, "unknown");
  assert.equal(r1.guest_user_id, null);
  assert.equal(r1.receipt_ciphertext, null);

  const deleted = await createdAttempt(db);
  await db.query(`DELETE FROM auth.users WHERE id = $1`, [deleted.guestId]);
  assert.deepEqual(await resolve(db, deleted.a, deleted.issued), { status: "unknown" });
  assert.equal((await row(db, deleted.a)).receipt_ciphertext, null);
  await db.close();
});

test("L21: an expired receipt is cleared by lookup and by prune", async () => {
  const db = await boot();
  const viaLookup = await createdAttempt(db);
  await db.query(
    `UPDATE public.guest_start_recoveries SET receipt_expires_at = now() - interval '1 second'
     WHERE attempt_id = $1`,
    [viaLookup.a.attemptId],
  );
  assert.deepEqual(await resolve(db, viaLookup.a, viaLookup.issued), { status: "unknown" });
  const r1 = await row(db, viaLookup.a);
  assert.equal(r1.status, "expired");
  assert.equal(r1.guest_user_id, null);

  const viaPrune = await createdAttempt(db);
  await db.query(
    `UPDATE public.guest_start_recoveries SET receipt_expires_at = now() - interval '1 second'
     WHERE attempt_id = $1`,
    [viaPrune.a.attemptId],
  );
  assert.equal((await db.query(`SELECT public.prune_guest_start_recoveries() AS n`)).rows[0].n, 0);
  const r2 = await row(db, viaPrune.a);
  assert.equal(r2.status, "expired");
  assert.equal(r2.receipt_ciphertext, null);
  assert.equal(r2.receipt_nonce, null);
  assert.equal(r2.encryption_meta, null);
  assert.equal(r2.guest_user_id, null);
  assert.equal(await ack(db, viaPrune.a), "unknown", "cannot ack an expired receipt");
  await db.close();
});

test("L20: ack never changes in_flight or not_created rows", async () => {
  const db = await boot();
  const inflight = newAttempt();
  const issued = await nowMs(db);
  assert.equal(await claimAndReserve(db, inflight, issued), "ok");
  const before = await row(db, inflight);
  assert.equal(await ack(db, inflight), "unknown");
  assert.deepEqual(await row(db, inflight), before);

  const tomb = newAttempt();
  assert.deepEqual(await resolve(db, tomb, issued), { status: "not-created" });
  const tombBefore = await row(db, tomb);
  assert.equal(await ack(db, tomb), "unknown");
  assert.deepEqual(await row(db, tomb), tombBefore);
  assert.equal(await ack(db, newAttempt()), "unknown", "absent row");
  await db.close();
});

test("L7: wrong proof or another installation leaves rows byte-for-byte untouched", async () => {
  const db = await boot();
  const { a, issued } = await createdAttempt(db);
  const snapshot = await row(db, a);
  const attemptSnapshot = await attempt(db, a);
  const wrong = attemptProofHash(hex64());
  assert.deepEqual(await resolve(db, a, issued, wrong), { status: "unknown" });
  assert.equal(await ack(db, a, wrong), "unknown");
  assert.equal(await recordNotCreated(db, a, wrong), "not_in_flight");
  assert.deepEqual(await row(db, a), snapshot);
  assert.deepEqual(await attempt(db, a), attemptSnapshot);

  // Installation B with A's attempt id sees nothing of A.
  const b = { ...a, installationHash: installationHash(hex64()) };
  assert.equal(
    (await db.query(`SELECT public.get_guest_start_recovery_meta($1, $2) AS h`, [b.installationHash, b.attemptId])).rows[0].h,
    null,
  );
  assert.equal(await ack(db, b), "unknown");
  assert.deepEqual(await row(db, a), snapshot, "A unchanged");
  assert.equal((await resolve(db, a, issued)).status, "created", "A still recoverable");
  await db.close();
});

test("get_guest_start_recovery_meta is a pure stable read", async () => {
  const db = await boot();
  const { a } = await createdAttempt(db);
  const vol = (await db.query(
    `SELECT provolatile FROM pg_proc WHERE oid = 'public.get_guest_start_recovery_meta(text, text)'::regprocedure`,
  )).rows[0].provolatile;
  assert.equal(vol, "s");
  const before = await row(db, a);
  const xminBefore = (await db.query(
    `SELECT xmin::text AS x FROM public.guest_start_recoveries WHERE attempt_id = $1`, [a.attemptId],
  )).rows[0].x;
  const got = (await db.query(
    `SELECT public.get_guest_start_recovery_meta($1, $2) AS h`, [a.installationHash, a.attemptId],
  )).rows[0].h;
  assert.equal(got, a.proofHash);
  assert.deepEqual(await row(db, a), before);
  const xminAfter = (await db.query(
    `SELECT xmin::text AS x FROM public.guest_start_recoveries WHERE attempt_id = $1`, [a.attemptId],
  )).rows[0].x;
  assert.equal(xminAfter, xminBefore);
  const src = (await db.query(
    `SELECT prosrc FROM pg_proc WHERE oid = 'public.get_guest_start_recovery_meta(text, text)'::regprocedure`,
  )).rows[0].prosrc;
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE|FOR UPDATE|FOR SHARE)\b/i);
  await db.close();
});

test("prune deletes expired tombstones and advances the watermark monotonically past them", async () => {
  const db = await boot();
  const issued = await nowMs(db);
  const startMark = (await db.query(`SELECT oldest_unpruned_issued_at AS w FROM public.guest_start_recovery_watermark`)).rows[0].w;

  assert.equal((await db.query(`SELECT public.prune_guest_start_recoveries() AS n`)).rows[0].n, 0);
  assert.deepEqual(
    (await db.query(`SELECT oldest_unpruned_issued_at AS w FROM public.guest_start_recovery_watermark`)).rows[0].w,
    startMark,
    "no deletion, no advance",
  );

  const old = newAttempt();
  assert.deepEqual(await resolve(db, old, issued), { status: "not-created" });
  const keep = newAttempt();
  assert.deepEqual(await resolve(db, keep, issued), { status: "not-created" });
  await db.query(
    `UPDATE public.guest_start_recoveries SET retain_until = now() - interval '1 second',
       claim_issued_at = now() + interval '5 seconds'
     WHERE attempt_id = $1`,
    [old.attemptId],
  );
  assert.equal((await db.query(`SELECT public.prune_guest_start_recoveries() AS n`)).rows[0].n, 1);
  assert.equal(await row(db, old), null);
  assert.ok(await row(db, keep));
  const mark = (await db.query(
    `SELECT w.oldest_unpruned_issued_at > now() + interval '5.5 seconds' AS past FROM public.guest_start_recovery_watermark w`,
  )).rows[0].past;
  assert.equal(mark, true, "watermark = deleted claim + 1 second");

  // The pruned attempt can never become not-created again.
  assert.deepEqual(await resolve(db, old, issued), { status: "unknown" });
  assert.equal(await claimAndReserve(db, old, issued), "claim_expired");

  // Monotonic: pruning an older claim never moves the watermark back.
  const older = newAttempt();
  await db.query(`UPDATE public.guest_start_recovery_watermark SET oldest_unpruned_issued_at = now() - interval '1 day'`);
  assert.deepEqual(await resolve(db, older, issued), { status: "not-created" });
  await db.query(`UPDATE public.guest_start_recovery_watermark SET oldest_unpruned_issued_at = now() + interval '1 hour'`);
  await db.query(
    `UPDATE public.guest_start_recoveries SET retain_until = now() - interval '1 second' WHERE attempt_id = $1`,
    [older.attemptId],
  );
  assert.equal((await db.query(`SELECT public.prune_guest_start_recoveries() AS n`)).rows[0].n, 1);
  assert.equal(
    (await db.query(`SELECT oldest_unpruned_issued_at > now() + interval '59 minutes' AS kept FROM public.guest_start_recovery_watermark`)).rows[0].kept,
    true,
  );
  await db.close();
});

test("prune deletes at most 200 rows per call", async () => {
  const db = await boot();
  await db.query(`
    INSERT INTO public.guest_start_recoveries (installation_hash, attempt_id, attempt_proof_hash, claim_issued_at, status, retain_until)
    SELECT encode(sha256(convert_to('i' || g, 'UTF8')), 'hex'), encode(sha256(convert_to('a' || g, 'UTF8')), 'hex'),
           encode(sha256(convert_to('p' || g, 'UTF8')), 'hex'), now() - interval '2 days', 'not_created', now() - interval '1 hour'
    FROM generate_series(1, 250) g`);
  assert.equal((await db.query(`SELECT public.prune_guest_start_recoveries() AS n`)).rows[0].n, 200);
  assert.equal(await count(db, "guest_start_recoveries"), 50);
  await db.close();
});

test("L19: lookup rate limits are per kind, per IP and global, separate from creation caps", async () => {
  const db = await boot();
  const limit = async (kind, ip, perIp, global) =>
    (await db.query(`SELECT public.check_guest_start_lookup_limit($1, $2, $3, $4) AS s`, [kind, ip, perIp, global])).rows[0].s;
  const ipA = ipHash("a");
  const ipB = ipHash("b");
  for (let i = 0; i < 30; i += 1) assert.equal(await limit("lookup", ipA, 30, 1200), "ok");
  assert.equal(await limit("lookup", ipA, 30, 1200), "ip_limited");
  assert.equal(await limit("ack", ipA, 30, 1200), "ok", "ack counted separately");
  // Refused calls are not counted: 30 lookups recorded globally so far.
  assert.equal(await limit("lookup", ipB, 30, 30), "global_limited");
  assert.equal(await limit("lookup", ipB, 30, 31), "ok");
  for (let i = 0; i < 15; i += 1) assert.equal(await limit("claim", ipB, 15, 600), "ok");
  assert.equal(await limit("claim", ipB, 15, 600), "ip_limited");
  assert.equal(await count(db, "guest_start_attempts"), 0, "creation ledger untouched");
  await db.query(`UPDATE public.guest_start_lookup_hits SET created_at = now() - interval '3 hours'`);
  assert.equal(await limit("lookup", ipA, 30, 1200), "ok");
  assert.equal(await count(db, "guest_start_lookup_hits"), 1, "pruned after 2 hours");
  await assert.rejects(limit("other", ipA, 30, 1200), /GUEST_START_INVALID_INPUT/);
  await assert.rejects(limit("lookup", "203.0.113.5", 30, 1200), /GUEST_START_INVALID_INPUT/);
  await db.close();
});

test("L11: legacy reserve + ticket and non-anonymous sign-ups are unchanged", async () => {
  const db = await boot({ start: true, recovery: false });
  const ticket = hex64();
  const status = (await db.query(
    `SELECT public.reserve_guest_start($1, $2, 5, 300, 120) AS s`, [ipHash("legacy"), sha256Hex(ticket)],
  )).rows[0].s;
  assert.equal(status, "ok");
  const id = randomUUID();
  await insertAnonymous(db, id, ticket);
  const meta = (await db.query(`SELECT raw_user_meta_data AS m FROM auth.users WHERE id = $1`, [id])).rows[0].m;
  assert.deepEqual(meta, {}, "ticket stripped");
  await assert.rejects(insertAnonymous(db, randomUUID(), ticket), /GUEST_START_TICKET_INVALID/);
  await assert.rejects(insertAnonymous(db, randomUUID(), hex64()), /GUEST_START_TICKET_INVALID/);
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'person@example.test')`, [randomUUID()]);
  assert.equal(await count(db, "guest_start_recoveries"), 0);
  // Legacy and recovery reservations share the same caps.
  await setFlags(db, { start: true, recovery: true });
  for (let i = 0; i < 4; i += 1) {
    await db.query(`SELECT public.reserve_guest_start($1, $2, 5, 300, 120)`, [ipHash("legacy"), sha256Hex(hex64())]);
  }
  const a = { ...newAttempt(), ip: ipHash("legacy") };
  assert.equal(await claimAndReserve(db, a, await nowMs(db)), "ip_limited");
  await db.close();
});

test("invalid inputs are refused before any write", async () => {
  const db = await boot();
  const a = newAttempt();
  const issued = await nowMs(db);
  await assert.rejects(claimAndReserve(db, { ...a, installationHash: "XYZ" }, issued), /GUEST_START_INVALID_INPUT/);
  await assert.rejects(claimAndReserve(db, { ...a, ip: "203.0.113.5" }, issued), /GUEST_START_INVALID_INPUT/);
  await assert.rejects(claimAndReserve(db, a, 0), /GUEST_START_INVALID_INPUT/);
  await assert.rejects(resolve(db, { ...a, attemptId: "short" }, issued), /GUEST_START_INVALID_INPUT/);
  await assert.rejects(ack(db, a, "nothex"), /GUEST_START_INVALID_INPUT/);
  await assert.rejects(
    db.query(`SELECT public.record_guest_start_outcome($1, $2, $3, 'created')`, [a.installationHash, a.attemptId, a.proofHash]),
    /GUEST_START_INVALID_INPUT/,
  );
  assert.equal(await count(db, "guest_start_recoveries"), 0);
  assert.equal(await count(db, "guest_start_attempts"), 0);
  await db.close();
});

test("receipt shape constraint: no receipt or guest id outside status created", async () => {
  const db = await boot();
  const a = newAttempt();
  await assert.rejects(
    db.query(
      `INSERT INTO public.guest_start_recoveries (installation_hash, attempt_id, attempt_proof_hash, claim_issued_at, status, guest_user_id)
       VALUES ($1, $2, $3, now(), 'consumed', $4)`,
      [a.installationHash, a.attemptId, a.proofHash, randomUUID()],
    ),
    /guest_start_recoveries_receipt_shape/,
  );
  await assert.rejects(
    db.query(
      `INSERT INTO public.guest_start_recoveries (installation_hash, attempt_id, attempt_proof_hash, claim_issued_at, status)
       VALUES ($1, $2, $3, now(), 'created')`,
      [a.installationHash, a.attemptId, a.proofHash],
    ),
    /guest_start_recoveries_receipt_shape/,
  );
  await db.close();
});

test("static lock order: watermark -> recoveries -> attempts; advisory locks never nested", async () => {
  const db = await boot();
  const src = async (sig) =>
    (await db.query(`SELECT prosrc FROM pg_proc WHERE oid = $1::regprocedure`, [sig])).rows[0].prosrc;
  const order = (text, markers) => {
    const positions = markers.map((m) => {
      const i = text.search(m);
      assert.ok(i >= 0, `missing ${m}`);
      return i;
    });
    for (let i = 1; i < positions.length; i += 1) {
      assert.ok(positions[i - 1] < positions[i], `${markers[i - 1]} before ${markers[i]}`);
    }
  };
  const claim = await src("public.claim_and_reserve_guest_start(text, text, text, bigint, text, text, integer, integer, integer)");
  order(claim, [
    /pg_advisory_xact_lock\(52401524\)/,
    /guest_start_recovery_watermark w[\s\S]*?FOR SHARE/,
    /INSERT INTO public\.guest_start_recoveries/,
    /DELETE FROM public\.guest_start_attempts/,
    /INSERT INTO public\.guest_start_attempts/,
  ]);
  assert.doesNotMatch(claim, /52401525/);

  const resolveSrc = await src("public.resolve_guest_start_recovery(text, text, bigint, text)");
  order(resolveSrc, [
    /guest_start_recovery_watermark w[\s\S]*?FOR SHARE/,
    /FROM public\.guest_start_recoveries r[\s\S]*?FOR UPDATE/,
    /FROM public\.guest_start_attempts a[\s\S]*?FOR UPDATE/,
  ]);
  assert.doesNotMatch(resolveSrc, /pg_advisory/);

  const record = await src("public.record_guest_start_outcome(text, text, text, text, uuid, text, text, jsonb)");
  order(record, [/FROM public\.guest_start_recoveries r/, /FROM public\.guest_start_attempts a/]);
  assert.doesNotMatch(record, /guest_start_recovery_watermark|pg_advisory/);

  const prune = await src("public.prune_guest_start_recoveries()");
  order(prune, [/guest_start_recovery_watermark w[\s\S]*?FOR UPDATE/, /UPDATE public\.guest_start_recoveries/]);
  assert.doesNotMatch(prune, /guest_start_attempts|pg_advisory/);

  const ackSrc = await src("public.ack_guest_start_attempt(text, text, text)");
  assert.doesNotMatch(ackSrc, /guest_start_attempts|guest_start_recovery_watermark|pg_advisory/);

  const limitSrc = await src("public.check_guest_start_lookup_limit(text, text, integer, integer)");
  assert.match(limitSrc, /pg_advisory_xact_lock\(52401525\)/);
  assert.doesNotMatch(limitSrc, /52401524|guest_start_recoveries|guest_start_attempts/);

  const trigger = await src("public.require_guest_start_ticket()");
  assert.match(trigger, /AND cancelled_at IS NULL/);
  assert.doesNotMatch(trigger, /guest_start_recoveries|guest_start_recovery_watermark/);
  await db.close();
});

test("L22: manual rollback refuses while recovery is on or a cancelled ticket is unexpired, then restores the old gate", async () => {
  const db = await boot();
  const rollback = readFileSync(ROLLBACK_SQL, "utf8");
  await assert.rejects(db.exec(rollback), /Disable guest_runtime_config.recovery_enabled first/);
  await db.exec("ROLLBACK").catch(() => {});

  const a = newAttempt();
  assert.equal(await claimAndReserve(db, a, await nowMs(db)), "ok");
  assert.equal(await recordNotCreated(db, a), "recorded");
  await setFlags(db, { start: true, recovery: false });
  await assert.rejects(db.exec(rollback), /cancelled ticket is still unexpired/);
  await db.exec("ROLLBACK").catch(() => {});
  await assert.rejects(insertAnonymous(db, randomUUID(), a.ticket), /GUEST_START_TICKET_INVALID/);

  // After the wait (> 120 s ticket TTL), the cancelled ticket has expired.
  await db.query(`UPDATE public.guest_start_attempts SET ticket_expires_at = now() - interval '1 second'`);
  await db.exec(rollback);
  const trigger = (await db.query(
    `SELECT prosrc FROM pg_proc WHERE oid = 'public.require_guest_start_ticket()'::regprocedure`,
  )).rows[0].prosrc;
  assert.doesNotMatch(trigger, /cancelled_at/);
  await assert.rejects(insertAnonymous(db, randomUUID(), a.ticket), /GUEST_START_TICKET_INVALID/, "expired stays refused");
  for (const table of ["guest_start_recoveries", "guest_start_lookup_hits", "guest_start_recovery_watermark"]) {
    assert.equal((await db.query(`SELECT to_regclass($1) AS t`, [`public.${table}`])).rows[0].t, null);
  }
  // Legacy path still works after rollback.
  const ticket = hex64();
  assert.equal(
    (await db.query(`SELECT public.reserve_guest_start($1, $2, 5, 300, 120) AS s`, [ipHash("after"), sha256Hex(ticket)])).rows[0].s,
    "ok",
  );
  await insertAnonymous(db, randomUUID(), ticket);
  await db.close();
});
