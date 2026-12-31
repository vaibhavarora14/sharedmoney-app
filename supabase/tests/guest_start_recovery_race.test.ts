// Multi-connection race checks for guest start recovery (#817,
// 20261231120000_guest_start_recovery.sql) on a real Postgres with every
// repository migration applied (Supabase Postgres image + GoTrue schema).
//
// Opt-in: skipped unless GUEST_START_RACE_DB_URL points at a throwaway
// database. Never point it at a shared or production database: the tests
// flip guest_runtime_config flags, move the watermark and insert users.
//
//   GUEST_START_RACE_DB_URL       role that may SET ROLE service_role (postgres)
//   GUEST_START_RACE_AUTH_DB_URL  role GoTrue uses (supabase_auth_admin), for
//                                 sign-up transactions (defaults to the above)
//   GUEST_START_RACE_GOTRUE_URL   optional: real GoTrue for end-to-end sign-up
//
// Covered: concurrent duplicate create (L9), lookup racing create, prune
// racing lookup and create (L16), auth.users ticket trigger vs cancellation,
// plus randomized stress with deadlock / error detection.
import { assert, assertEquals } from "jsr:@std/assert@1";
import postgres from "npm:postgres@3.4.5";
import { assertLoopbackUrls } from "./guest_start_local_guard.ts";

const DB_URL = Deno.env.get("GUEST_START_RACE_DB_URL") ?? "";
const AUTH_DB_URL = Deno.env.get("GUEST_START_RACE_AUTH_DB_URL") ?? DB_URL;
const GOTRUE_URL = Deno.env.get("GUEST_START_RACE_GOTRUE_URL") ?? "";
const enabled = DB_URL.length > 0;
if (enabled) {
  assertLoopbackUrls({
    GUEST_START_RACE_DB_URL: DB_URL,
    GUEST_START_RACE_AUTH_DB_URL: AUTH_DB_URL,
    GUEST_START_RACE_GOTRUE_URL: GOTRUE_URL,
  });
}
const opts = { sanitizeOps: false, sanitizeResources: false, ignore: !enabled };

type Sql = ReturnType<typeof postgres>;
type Reserved = Awaited<ReturnType<Sql["reserve"]>>;

let pool: Sql | undefined;
let authPool: Sql | undefined;

function sqlPool(): Sql {
  pool ??= postgres(DB_URL, { max: 40, onnotice: () => {}, idle_timeout: 5 });
  return pool;
}
function authSqlPool(): Sql {
  authPool ??= postgres(AUTH_DB_URL, { max: 10, onnotice: () => {}, idle_timeout: 5 });
  return authPool;
}

const enc = new TextEncoder();
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function hex64(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}
async function sha256Hex(value: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Dedicated connection acting as the Edge service role. */
const pids = new WeakMap<Reserved, number>();
async function remember(c: Reserved): Promise<Reserved> {
  pids.set(c, Number((await c`SELECT pg_backend_pid() AS pid`)[0].pid));
  return c;
}
async function svc(): Promise<Reserved> {
  const c = await sqlPool().reserve();
  await c`SET ROLE service_role`;
  return remember(c);
}
async function release(...cs: Reserved[]) {
  for (const c of cs) {
    try {
      await c`ROLLBACK`;
    } catch { /* not in a transaction */ }
    try {
      await c`RESET ROLE`;
    } catch { /* ignore */ }
    c.release();
  }
}
/** Backend pid captured at reservation (the connection may be busy now). */
function pidOf(c: Reserved): number {
  const pid = pids.get(c);
  if (pid === undefined) throw new Error("connection pid unknown");
  return pid;
}
/** Waits until backend `pid` is blocked on a lock (proves real contention). */
async function waitUntilBlocked(pid: number, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await sqlPool()`
      SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`;
    if (r[0]?.wait_event_type === "Lock") return;
    await sleep(20);
  }
  throw new Error(`backend ${pid} never blocked on a lock`);
}

interface Attempt {
  installationHash: string;
  attemptId: string;
  proofHash: string;
  ticket: string;
  ticketHash: string;
  ipHash: string;
}
async function newAttempt(installationHash?: string): Promise<Attempt> {
  const ticket = hex64();
  return {
    installationHash: installationHash ??
      await sha256Hex(`sharedmoney:guest-start-recovery:install:v1:${hex64()}`),
    attemptId: hex64(),
    proofHash: await sha256Hex(`sharedmoney:guest-start-recovery:attempt:v1:${hex64()}`),
    ticket,
    ticketHash: await sha256Hex(ticket),
    ipHash: await sha256Hex(`race-salt:ip:${hex64()}`),
  };
}
async function nowMs(c: Reserved | Sql): Promise<number> {
  return Number((await c`SELECT public.guest_start_recovery_now_ms() AS ms`)[0].ms);
}
async function claim(
  c: Reserved,
  a: Attempt,
  issuedAt: number,
  ticketHash = a.ticketHash,
  ipHash = a.ipHash,
): Promise<string> {
  const r = await c`
    SELECT public.claim_and_reserve_guest_start(
      ${a.installationHash}, ${a.attemptId}, ${a.proofHash}, ${issuedAt}::bigint,
      ${ipHash}, ${ticketHash}, 5, 1000000, 120) AS s`;
  return r[0].s as string;
}
async function resolve(c: Reserved, a: Attempt, issuedAt: number): Promise<string> {
  const r = await c`
    SELECT public.resolve_guest_start_recovery(
      ${a.installationHash}, ${a.attemptId}, ${issuedAt}::bigint, ${a.proofHash}) AS j`;
  return (r[0].j as { status: string }).status;
}
async function recordOutcome(
  c: Reserved,
  a: Attempt,
  outcome: "created" | "not_created",
  guestId?: string,
): Promise<string> {
  const meta = { v: 1, alg: "ECDH-P256+HKDF-SHA256+A256GCM", epk: "AAAA", salt: "BBBB" };
  const r = outcome === "created"
    ? await c`
      SELECT public.record_guest_start_outcome(
        ${a.installationHash}, ${a.attemptId}, ${a.proofHash}, 'created',
        ${guestId!}::uuid, 'Y2lwaGVydGV4dA', 'AAAAAAAAAAAAAAAA', ${c.json(meta)}) AS s`
    : await c`
      SELECT public.record_guest_start_outcome(
        ${a.installationHash}, ${a.attemptId}, ${a.proofHash}, 'not_created') AS s`;
  return r[0].s as string;
}
async function prune(c: Reserved): Promise<number> {
  return Number((await c`SELECT public.prune_guest_start_recoveries() AS n`)[0].n);
}
async function recoveryRow(a: Attempt) {
  const r = await sqlPool()`
    SELECT status, ticket_hash, created_at FROM public.guest_start_recoveries
    WHERE installation_hash = ${a.installationHash} AND attempt_id = ${a.attemptId}`;
  return r[0] as { status: string; ticket_hash: string | null; created_at: Date } | undefined;
}
async function attemptRow(ticketHash: string) {
  const r = await sqlPool()`
    SELECT ticket_used_at, cancelled_at FROM public.guest_start_attempts
    WHERE ticket_hash = ${ticketHash}`;
  return r[0] as { ticket_used_at: Date | null; cancelled_at: Date | null } | undefined;
}
async function watermarkMs(): Promise<number> {
  const r = await sqlPool()`
    SELECT (extract(epoch FROM oldest_unpruned_issued_at) * 1000)::bigint AS ms
    FROM public.guest_start_recovery_watermark`;
  return Number(r[0].ms);
}

/** Simulates GoTrue's anonymous sign-up insert inside an open transaction. */
async function beginSignUp(): Promise<Reserved> {
  const c = await remember(await authSqlPool().reserve());
  await c`BEGIN`;
  await c`SELECT now()`; // pins the transaction timestamp the trigger compares
  return c;
}
async function insertAnonymousUser(c: Reserved, ticket: string, id = crypto.randomUUID()) {
  await c`
    INSERT INTO auth.users (id, aud, role, is_anonymous, raw_app_meta_data, raw_user_meta_data,
                            created_at, updated_at)
    VALUES (${id}::uuid, 'authenticated', 'authenticated', true,
            ${c.json({ provider: "anonymous" })}, ${c.json({ guest_start_ticket: ticket })},
            now(), now())`;
  return id;
}
async function userExists(id: string): Promise<boolean> {
  const r = await sqlPool()`SELECT 1 FROM auth.users WHERE id = ${id}::uuid`;
  return r.length === 1;
}
/** Makes a claimed ticket expire `ms` from now (wall clock). */
async function expireTicketIn(ticketHash: string, ms: number) {
  await sqlPool()`
    UPDATE public.guest_start_attempts
    SET ticket_expires_at = clock_timestamp() + make_interval(secs => ${ms / 1000})
    WHERE ticket_hash = ${ticketHash}`;
}

async function setup() {
  const s = sqlPool();
  await s`UPDATE public.guest_runtime_config SET start_enabled = true, recovery_enabled = true WHERE singleton`;
  await s`UPDATE public.guest_start_recovery_watermark SET oldest_unpruned_issued_at = now() - interval '3 days'`;
}

Deno.test({ name: "setup: flags on, watermark 3 days back", ...opts, fn: setup });

// ---------------------------------------------------------------------------
// L9: concurrent duplicate create
// ---------------------------------------------------------------------------

Deno.test({
  name: "L9: 12 connections create the same attempt at once → exactly one ticket, rest duplicate (40 rounds)",
  ...opts,
  async fn() {
    for (let round = 0; round < 40; round++) {
      const a = await newAttempt();
      const conns = await Promise.all(Array.from({ length: 12 }, () => svc()));
      try {
        const issued = await nowMs(conns[0]);
        const tickets = await Promise.all(conns.map(() => sha256Hex(hex64())));
        const results = await Promise.all(
          conns.map((c, i) => claim(c, a, issued, tickets[i], a.ipHash)),
        );
        assertEquals(results.filter((r) => r === "ok").length, 1, `round ${round}: ${results}`);
        assertEquals(results.filter((r) => r === "duplicate").length, 11);
        const winner = tickets[results.indexOf("ok")];
        const rows = await sqlPool()`
          SELECT ticket_hash FROM public.guest_start_attempts WHERE ticket_hash = ANY(${tickets})`;
        assertEquals(rows.map((r) => r.ticket_hash), [winner]);
        assertEquals((await recoveryRow(a))?.ticket_hash, winner);
      } finally {
        await release(...conns);
      }
    }
  },
});

Deno.test({
  name: "L9: an in-progress create blocks a duplicate; commit → duplicate, rollback → the retry wins",
  ...opts,
  async fn() {
    for (const outcome of ["commit", "rollback"] as const) {
      const a = await newAttempt();
      const [c1, c2] = [await svc(), await svc()];
      try {
        const issued = await nowMs(c1);
        await c1`BEGIN`;
        assertEquals(await claim(c1, a, issued), "ok");
        const t2 = await sha256Hex(hex64());
        const p2 = claim(c2, a, issued, t2);
        await waitUntilBlocked(pidOf(c2));
        await (outcome === "commit" ? c1`COMMIT` : c1`ROLLBACK`);
        const r2 = await p2;
        if (outcome === "commit") {
          assertEquals(r2, "duplicate");
          assertEquals(await attemptRow(t2), undefined);
          assert(await attemptRow(a.ticketHash));
        } else {
          assertEquals(r2, "ok");
          assertEquals(await attemptRow(a.ticketHash), undefined);
          assertEquals((await recoveryRow(a))?.ticket_hash, t2);
        }
      } finally {
        await release(c1, c2);
      }
    }
  },
});

// ---------------------------------------------------------------------------
// Lookup racing create
// ---------------------------------------------------------------------------

Deno.test({
  name: "lookup vs create: lookup during an uncommitted claim waits; commit → unknown, no cancel",
  ...opts,
  async fn() {
    const a = await newAttempt();
    const [c1, c2] = [await svc(), await svc()];
    try {
      const issued = await nowMs(c1);
      await c1`BEGIN`;
      assertEquals(await claim(c1, a, issued), "ok");
      const p = resolve(c2, a, issued);
      await waitUntilBlocked(pidOf(c2));
      await c1`COMMIT`;
      assertEquals(await p, "unknown");
      assertEquals((await recoveryRow(a))?.status, "in_flight");
      assertEquals((await attemptRow(a.ticketHash))?.cancelled_at, null);
    } finally {
      await release(c1, c2);
    }
  },
});

Deno.test({
  name: "lookup vs create: claim rolls back while lookup waits → not-created tombstone; later create refused",
  ...opts,
  async fn() {
    const a = await newAttempt();
    const [c1, c2, c3] = [await svc(), await svc(), await svc()];
    try {
      const issued = await nowMs(c1);
      await c1`BEGIN`;
      assertEquals(await claim(c1, a, issued), "ok");
      const p = resolve(c2, a, issued);
      await waitUntilBlocked(pidOf(c2));
      await c1`ROLLBACK`;
      assertEquals(await p, "not-created");
      assertEquals((await recoveryRow(a))?.status, "not_created");
      assertEquals(await claim(c3, a, issued), "duplicate");
      assertEquals(await attemptRow(a.ticketHash), undefined);
    } finally {
      await release(c1, c2, c3);
    }
  },
});

Deno.test({
  name: "lookup vs create: uncommitted not-created tombstone blocks the create; commit → duplicate, no ticket",
  ...opts,
  async fn() {
    const a = await newAttempt();
    const [c1, c2] = [await svc(), await svc()];
    try {
      const issued = await nowMs(c1);
      await c2`BEGIN`;
      assertEquals(await resolve(c2, a, issued), "not-created");
      const p = claim(c1, a, issued);
      await waitUntilBlocked(pidOf(c1));
      await c2`COMMIT`;
      assertEquals(await p, "duplicate");
      assertEquals(await attemptRow(a.ticketHash), undefined);
    } finally {
      await release(c1, c2);
    }
  },
});

Deno.test({
  name: "lookup vs create stress: 200 random races; not-created ⇒ create refused and no ticket; ok ⇒ never not-created",
  ...opts,
  async fn() {
    const conns = await Promise.all(Array.from({ length: 16 }, () => svc()));
    try {
      let notCreated = 0;
      let created = 0;
      for (let batch = 0; batch < 25; batch++) {
        const work = await Promise.all(Array.from({ length: 8 }, () => newAttempt()));
        const issued = await nowMs(conns[0]);
        const res = await Promise.all(work.map(async (a, i) => {
          const [cc, cl] = [conns[2 * i], conns[2 * i + 1]];
          const jitter = Math.random() < 0.5;
          const [c, l] = await Promise.all([
            (async () => {
              if (jitter) await sleep(Math.random() * 3);
              return claim(cc, a, issued);
            })(),
            (async () => {
              if (!jitter) await sleep(Math.random() * 3);
              return resolve(cl, a, issued);
            })(),
          ]);
          return { a, c, l };
        }));
        for (const { a, c, l } of res) {
          if (l === "not-created") {
            notCreated++;
            assertEquals(c, "duplicate");
            assertEquals(await attemptRow(a.ticketHash), undefined);
            assertEquals((await recoveryRow(a))?.status, "not_created");
          } else {
            created++;
            assertEquals(l, "unknown");
            assertEquals(c, "ok");
            assertEquals((await recoveryRow(a))?.status, "in_flight");
          }
        }
      }
      console.log(`  lookup-first ${notCreated}, create-first ${created}`);
      assertEquals(notCreated + created, 200);
    } finally {
      await release(...conns);
    }
  },
});

// ---------------------------------------------------------------------------
// L16: prune racing lookup and create
// ---------------------------------------------------------------------------

/** Inserts aged rows (expired retention) claimed `ageMs` ago. */
async function agedRows(count: number, ageMs: number, status = "not_created"): Promise<Attempt[]> {
  const out: Attempt[] = [];
  for (let i = 0; i < count; i++) out.push(await newAttempt());
  const s = sqlPool();
  for (const a of out) {
    await s`
      INSERT INTO public.guest_start_recoveries
        (installation_hash, attempt_id, attempt_proof_hash, claim_issued_at, status, retain_until)
      VALUES (${a.installationHash}, ${a.attemptId}, ${a.proofHash},
              now() - make_interval(secs => ${ageMs / 1000}), ${status},
              now() - interval '1 second')`;
  }
  return out;
}
async function issuedMs(a: Attempt): Promise<number> {
  const r = await sqlPool()`
    SELECT (extract(epoch FROM claim_issued_at) * 1000)::bigint AS ms
    FROM public.guest_start_recoveries
    WHERE installation_hash = ${a.installationHash} AND attempt_id = ${a.attemptId}`;
  return Number(r[0].ms);
}

Deno.test({
  name: "L16: lookup waits for an uncommitted prune; after commit a pruned attempt is unknown, never re-tombstoned",
  ...opts,
  async fn() {
    await setup();
    const [x] = await agedRows(1, 26 * 3600_000);
    const issued = await issuedMs(x);
    const [cp, cl] = [await svc(), await svc()];
    try {
      await cp`BEGIN`;
      assert((await prune(cp)) >= 1);
      const p = resolve(cl, x, issued);
      await waitUntilBlocked(pidOf(cl));
      await cp`COMMIT`;
      assertEquals(await p, "unknown");
      assertEquals(await recoveryRow(x), undefined);
      assert((await watermarkMs()) > issued);
    } finally {
      await release(cp, cl);
    }
  },
});

Deno.test({
  name: "L16: prune waits for an open lookup (watermark share); the lookup's answer stays valid",
  ...opts,
  async fn() {
    await setup();
    const [x] = await agedRows(1, 26 * 3600_000);
    const issued = await issuedMs(x);
    const [cp, cl] = [await svc(), await svc()];
    try {
      await cl`BEGIN`;
      assertEquals(await resolve(cl, x, issued), "not-created");
      const p = prune(cp);
      await waitUntilBlocked(pidOf(cp));
      await cl`COMMIT`;
      assert((await p) >= 1);
      assertEquals(await recoveryRow(x), undefined);
      // Now past the watermark: unknown, and a stale create is refused.
      const c3 = await svc();
      try {
        assertEquals(await resolve(c3, x, issued), "unknown");
        assertEquals(await claim(c3, x, issued), "claim_expired");
        assertEquals(await attemptRow(x.ticketHash), undefined);
      } finally {
        await release(c3);
      }
    } finally {
      await release(cp, cl);
    }
  },
});

Deno.test({
  name: "L16: a stale create waits for an uncommitted prune → claim_expired, no ticket; fresh create still ok",
  ...opts,
  async fn() {
    await setup();
    const [x] = await agedRows(1, 26 * 3600_000);
    const issued = await issuedMs(x);
    const [cp, cc] = [await svc(), await svc()];
    try {
      await cp`BEGIN`;
      assert((await prune(cp)) >= 1);
      const stale = await newAttempt();
      const p = claim(cc, stale, issued);
      await waitUntilBlocked(pidOf(cc));
      await cp`COMMIT`;
      assertEquals(await p, "claim_expired");
      assertEquals(await attemptRow(stale.ticketHash), undefined);
      assertEquals(await recoveryRow(stale), undefined);
      const fresh = await newAttempt();
      assertEquals(await claim(cc, fresh, await nowMs(cc)), "ok");
    } finally {
      await release(cp, cc);
    }
  },
});

Deno.test({
  name: "L16 stress: 4 pruners + lookups + creates over 900 aged rows; LIMIT 200, monotonic watermark, no deadlock",
  ...opts,
  async fn() {
    await setup();
    const startedAt = new Date();
    const aged = await agedRows(900, 30 * 3600_000);
    const issuedList = await Promise.all(aged.map(issuedMs));
    const maxIssued = Math.max(...issuedList);
    const pruners = await Promise.all(Array.from({ length: 4 }, () => svc()));
    const lookers = await Promise.all(Array.from({ length: 8 }, () => svc()));
    const creators = await Promise.all(Array.from({ length: 4 }, () => svc()));
    const marks: number[] = [];
    let stop = false;
    try {
      const pruneLoops = pruners.map(async (c) => {
        const counts: number[] = [];
        while (!stop) {
          counts.push(await prune(c));
          marks.push(await watermarkMs());
          await sleep(Math.random() * 5);
        }
        return counts;
      });
      const lookupLoops = lookers.map(async (c, i) => {
        const answers: string[] = [];
        for (let k = i; k < aged.length; k += lookers.length) {
          const ans = await resolve(c, aged[k], issuedList[k]);
          answers.push(ans);
          assert(ans === "not-created" || ans === "unknown", ans);
        }
        return answers;
      });
      const createLoops = creators.map(async (c) => {
        const out: string[] = [];
        for (let k = 0; k < 25; k++) {
          const a = await newAttempt();
          out.push(await claim(c, a, await nowMs(c)));
        }
        return out;
      });
      await Promise.all([...lookupLoops, ...createLoops]);
      const creates = (await Promise.all(createLoops)).flat();
      assert(creates.every((r) => r === "ok"), `fresh creates: ${creates}`);
      // Let pruning drain what is left.
      await sleep(300);
      stop = true;
      const counts = (await Promise.all(pruneLoops)).flat();
      assert(counts.every((n) => n <= 200), `prune batch > 200: ${Math.max(...counts)}`);
      assert(marks.length > 0 && marks.every((m) => m > maxIssued - 31 * 3600_000));
      const left = await sqlPool()`
        SELECT count(*)::int AS n FROM public.guest_start_recoveries
        WHERE attempt_id = ANY(${aged.map((a) => a.attemptId)})`;
      assertEquals(left[0].n, 0, "every aged row pruned");
      // No pruned attempt was re-tombstoned by a racing lookup.
      const reborn = await sqlPool()`
        SELECT count(*)::int AS n FROM public.guest_start_recoveries
        WHERE attempt_id = ANY(${aged.map((a) => a.attemptId)}) AND created_at >= ${startedAt}`;
      assertEquals(reborn[0].n, 0);
      assert((await watermarkMs()) > maxIssued, "watermark past every deleted claim");
      // Every aged attempt is now unknown.
      const c = lookers[0];
      for (let k = 0; k < 20; k++) assertEquals(await resolve(c, aged[k], issuedList[k]), "unknown");
      console.log(`  prune calls ${counts.length}, deleted ${counts.reduce((x, y) => x + y, 0)}`);
    } finally {
      stop = true;
      await release(...pruners, ...lookers, ...creators);
    }
  },
});

Deno.test({
  name: "L16: watermark never moves backwards across concurrent prunes",
  ...opts,
  async fn() {
    await setup();
    const before = await watermarkMs();
    await agedRows(50, 40 * 3600_000);
    await agedRows(50, 28 * 3600_000);
    const cs = await Promise.all(Array.from({ length: 6 }, () => svc()));
    try {
      const seen: number[] = [];
      await Promise.all(cs.map(async (c) => {
        for (let i = 0; i < 5; i++) {
          await c`BEGIN`;
          await prune(c);
          const r = await c`
            SELECT (extract(epoch FROM oldest_unpruned_issued_at) * 1000)::bigint AS ms
            FROM public.guest_start_recovery_watermark`;
          seen.push(Number(r[0].ms));
          await c`COMMIT`;
        }
      }));
      // Commit order equals lock order (FOR UPDATE), so the recorded sequence
      // in commit order must be non-decreasing; check against the final value.
      const final = await watermarkMs();
      assert(final >= before);
      assert(seen.every((m) => m <= final));
    } finally {
      await release(...cs);
    }
  },
});

// ---------------------------------------------------------------------------
// auth.users ticket trigger vs cancellation
// ---------------------------------------------------------------------------

Deno.test({
  name: "trigger vs cancel: sign-up (began before expiry) redeems first → lookup waits → unknown; created can be recorded",
  ...opts,
  async fn() {
    const a = await newAttempt();
    const [c1, cl] = [await svc(), await svc()];
    let su: Reserved | undefined;
    try {
      const issued = await nowMs(c1);
      assertEquals(await claim(c1, a, issued), "ok");
      await expireTicketIn(a.ticketHash, 1500);
      su = await beginSignUp();
      await sleep(1800); // ticket now expired by wall clock; sign-up tx still pre-expiry
      const userId = await insertAnonymousUser(su, a.ticket);
      const p = resolve(cl, a, issued);
      await waitUntilBlocked(pidOf(cl));
      await su`COMMIT`;
      assertEquals(await p, "unknown", "a redeemed ticket is never not-created");
      assert(await userExists(userId));
      const att = await attemptRow(a.ticketHash);
      assert(att?.ticket_used_at);
      assertEquals(att?.cancelled_at, null);
      assertEquals(await recordOutcome(c1, a, "created", userId), "recorded");
      assertEquals(await resolve(cl, a, issued), "created");
    } finally {
      if (su) await release(su);
      await release(c1, cl);
    }
  },
});

Deno.test({
  name: "trigger vs cancel: lookup cancels first (not-created) → late sign-up from a pre-expiry transaction is refused",
  ...opts,
  async fn() {
    const a = await newAttempt();
    const [c1, cl] = [await svc(), await svc()];
    let su: Reserved | undefined;
    try {
      const issued = await nowMs(c1);
      assertEquals(await claim(c1, a, issued), "ok");
      await expireTicketIn(a.ticketHash, 1500);
      su = await beginSignUp();
      await sleep(1800);
      assertEquals(await resolve(cl, a, issued), "not-created");
      const id = crypto.randomUUID();
      let err = "";
      try {
        await insertAnonymousUser(su, a.ticket, id);
      } catch (e) {
        err = String((e as Error).message);
      }
      assert(err.includes("GUEST_START_TICKET_INVALID"), err);
      await su`ROLLBACK`;
      assertEquals(await userExists(id), false);
      assertEquals((await recoveryRow(a))?.status, "not_created");
    } finally {
      if (su) await release(su);
      await release(c1, cl);
    }
  },
});

Deno.test({
  name: "trigger vs cancel: sign-up insert waits for an uncommitted cancel; after commit it is refused",
  ...opts,
  async fn() {
    const a = await newAttempt();
    const [c1, cl] = [await svc(), await svc()];
    let su: Reserved | undefined;
    try {
      const issued = await nowMs(c1);
      assertEquals(await claim(c1, a, issued), "ok");
      await expireTicketIn(a.ticketHash, 1500);
      su = await beginSignUp();
      await sleep(1800);
      await cl`BEGIN`;
      assertEquals(await resolve(cl, a, issued), "not-created");
      const id = crypto.randomUUID();
      const p = insertAnonymousUser(su, a.ticket, id).then(() => "inserted", (e) => String(e.message));
      await waitUntilBlocked(pidOf(su));
      await cl`COMMIT`;
      const r = await p;
      assert(r.includes("GUEST_START_TICKET_INVALID"), r);
      await su`ROLLBACK`;
      assertEquals(await userExists(id), false);
    } finally {
      if (su) await release(su);
      await release(c1, cl);
    }
  },
});

Deno.test({
  name: "trigger vs cancel (Edge failure path): record not_created vs sign-up, both orders",
  ...opts,
  async fn() {
    // Order 1: sign-up redeems (uncommitted) → record waits → ticket_used, row stays in_flight.
    {
      const a = await newAttempt();
      const c1 = await svc();
      const su = await beginSignUp();
      try {
        assertEquals(await claim(c1, a, await nowMs(c1)), "ok");
        const userId = await insertAnonymousUser(su, a.ticket);
        const p = recordOutcome(c1, a, "not_created");
        await waitUntilBlocked(pidOf(c1));
        await su`COMMIT`;
        assertEquals(await p, "ticket_used");
        assertEquals((await recoveryRow(a))?.status, "in_flight");
        assert(await userExists(userId));
      } finally {
        await release(su, c1);
      }
    }
    // Order 2: record not_created first → sign-up refused.
    {
      const a = await newAttempt();
      const c1 = await svc();
      const su = await beginSignUp();
      try {
        assertEquals(await claim(c1, a, await nowMs(c1)), "ok");
        assertEquals(await recordOutcome(c1, a, "not_created"), "recorded");
        const id = crypto.randomUUID();
        const r = await insertAnonymousUser(su, a.ticket, id).then(() => "inserted", (e) => String(e.message));
        assert(r.includes("GUEST_START_TICKET_INVALID"), r);
        await su`ROLLBACK`;
        assertEquals(await userExists(id), false);
      } finally {
        await release(su, c1);
      }
    }
  },
});

Deno.test({
  name: "trigger stress: 60 sign-ups racing lookups after expiry → user exists ⇔ answer is not not-created",
  ...opts,
  async fn() {
    let users = 0;
    let refused = 0;
    for (let batch = 0; batch < 6; batch++) {
      const items = await Promise.all(Array.from({ length: 10 }, () => newAttempt()));
      const c0 = await svc();
      const issued = await nowMs(c0);
      for (const a of items) {
        assertEquals(await claim(c0, a, issued), "ok");
        await expireTicketIn(a.ticketHash, 1200);
      }
      const sus = await Promise.all(items.map(() => beginSignUp()));
      const lks = await Promise.all(items.map(() => svc()));
      try {
        await sleep(1500);
        const res = await Promise.all(items.map(async (a, i) => {
          const id = crypto.randomUUID();
          const [ins, look] = await Promise.all([
            (async () => {
              await sleep(Math.random() * 4);
              try {
                await insertAnonymousUser(sus[i], a.ticket, id);
                await sus[i]`COMMIT`;
                return true;
              } catch {
                await sus[i]`ROLLBACK`;
                return false;
              }
            })(),
            (async () => {
              await sleep(Math.random() * 4);
              return resolve(lks[i], a, issued);
            })(),
          ]);
          return { id, ins, look };
        }));
        for (const { id, ins, look } of res) {
          assertEquals(await userExists(id), ins);
          if (ins) {
            users++;
            assertEquals(look, "unknown");
          } else {
            refused++;
            assertEquals(look, "not-created");
          }
        }
      } finally {
        await release(...sus, ...lks, c0);
      }
    }
    console.log(`  sign-up won ${users}, cancel won ${refused}`);
    assertEquals(users + refused, 60);
  },
});

Deno.test({
  name: "real GoTrue: ticketed anonymous sign-up redeems once; a cancelled ticket is refused end to end",
  ...opts,
  ignore: !enabled || GOTRUE_URL.length === 0,
  async fn() {
    const signUp = (ticket: string) =>
      fetch(`${GOTRUE_URL}/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: { guest_start_ticket: ticket } }),
      });
    const c1 = await svc();
    try {
      const a = await newAttempt();
      const issued = await nowMs(c1);
      assertEquals(await claim(c1, a, issued), "ok");
      const r1 = await signUp(a.ticket);
      const b1 = await r1.json();
      assertEquals(r1.status, 200, JSON.stringify(Object.keys(b1)));
      const userId = b1.user?.id as string;
      assert(userId);
      assertEquals(b1.user?.is_anonymous, true);
      // The trigger strips the ticket from the stored row (GoTrue echoes its
      // in-memory copy in the reply; the ticket is single-use and now spent).
      const stored = await sqlPool()`
        SELECT raw_user_meta_data ? 'guest_start_ticket' AS has FROM auth.users WHERE id = ${userId}::uuid`;
      assertEquals(stored[0].has, false, "ticket stripped from auth.users");
      assertEquals(await resolve(c1, a, issued), "unknown");
      const r2 = await signUp(a.ticket);
      await r2.body?.cancel();
      assert(r2.status >= 400, `replayed ticket refused (${r2.status})`);
      assertEquals(await recordOutcome(c1, a, "created", userId), "recorded");
      assertEquals(await resolve(c1, a, issued), "created");

      const b = await newAttempt();
      assertEquals(await claim(c1, b, issued), "ok");
      assertEquals(await recordOutcome(c1, b, "not_created"), "recorded");
      const r3 = await signUp(b.ticket);
      await r3.body?.cancel();
      assert(r3.status >= 400, `cancelled ticket refused (${r3.status})`);
      assertEquals((await attemptRow(b.ticketHash))?.ticket_used_at, null);
    } finally {
      await release(c1);
    }
  },
});

Deno.test({
  name: "teardown: flags back off",
  ...opts,
  async fn() {
    await sqlPool()`UPDATE public.guest_runtime_config SET start_enabled = false, recovery_enabled = false WHERE singleton`;
    await pool?.end({ timeout: 5 });
    await authPool?.end({ timeout: 5 });
  },
});
