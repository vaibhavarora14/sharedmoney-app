// Guest start recovery (#817) end to end over HTTP: the real mobile adapter
// (mobile/utils/guestStartRecovery.ts) against the real guest-start and
// guest-start-lookup entrypoints (served by guest_start_edge_gateway.ts),
// real PostgREST, real GoTrue and a Postgres with every migration applied.
//
// Opt-in: skipped unless GUEST_START_EDGE_URL and GUEST_START_RACE_DB_URL
// point at a throwaway local stack. The tests flip guest_runtime_config
// flags and create anonymous users; never point them at a shared database.
//
//   GUEST_START_EDGE_URL     gateway base URL (e.g. http://127.0.0.1:55400)
//   GUEST_START_RACE_DB_URL  postgres role for direct assertions
//
// Covered: happy path, lost create reply → same guest via lookup with no
// second user, replay refused, Turnstile rejection writes nothing, the
// receipt's tokens are accepted by GoTrue, cross-installation isolation
// (copied journal, wrong attempt proof, two installations at once), flag
// gates, and the unchanged legacy { captchaToken } body.
import { assert, assertEquals, assertNotEquals, assertRejects } from "jsr:@std/assert@1";
import postgres from "npm:postgres@3.4.5";
import { requestGuestStart, type SavedGuest } from "../../mobile/utils/guestStart.ts";
import {
  createGuestStartRecovery,
  INSTALLATION_STORAGE_KEY,
  PENDING_STORAGE_KEY,
  type RecoveryStorage,
} from "../../mobile/utils/guestStartRecovery.ts";
import { assertLoopbackUrls } from "./guest_start_local_guard.ts";

const EDGE_URL = (Deno.env.get("GUEST_START_EDGE_URL") ?? "").replace(/\/$/, "");
const DB_URL = Deno.env.get("GUEST_START_RACE_DB_URL") ?? "";
const enabled = EDGE_URL.length > 0 && DB_URL.length > 0;
if (enabled) {
  assertLoopbackUrls({ GUEST_START_EDGE_URL: EDGE_URL, GUEST_START_RACE_DB_URL: DB_URL });
}
const opts = { sanitizeOps: false, sanitizeResources: false, ignore: !enabled };
const API_URL = `${EDGE_URL}/functions/v1`;
const PASS = "turnstile-pass";

type Sql = ReturnType<typeof postgres>;
let pool: Sql | undefined;
const db = (): Sql => (pool ??= postgres(DB_URL, { max: 4, onnotice: () => {}, idle_timeout: 5 }));
const live = () => new AbortController().signal;

// Distinct documentation-range client IPs keep the 5/hour per-IP cap out of the way.
let ipSeq = 0;
const nextIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;

function jwtSub(token: string): string {
  const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4))).sub;
}

function client(ip = nextIp()) {
  const map = new Map<string, string>();
  const storage: RecoveryStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
  let session: SavedGuest | null = null;
  let dropNextCreateReply = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers((init as { headers?: HeadersInit } | undefined)?.headers);
    headers.set("x-real-ip", ip);
    const response = await fetch(input, { ...init, headers });
    if (dropNextCreateReply && String(input).endsWith("/guest-start")) {
      dropNextCreateReply = false;
      // The server finished; the reply is lost on the way back.
      await response.body?.cancel();
      throw new TypeError("connection reset after the server finished");
    }
    return response;
  };
  const recovery = createGuestStartRecovery({
    apiUrl: API_URL,
    storage,
    readSession: () => Promise.resolve(session),
    setSession: (tokens) => {
      session = { ...tokens, user: { id: jwtSub(tokens.access_token), is_anonymous: true } };
      return Promise.resolve({ error: null });
    },
    fetchImpl,
  });
  return {
    ip,
    map,
    recovery,
    fetchImpl,
    session: () => session,
    dropNextCreateReply: () => void (dropNextCreateReply = true),
  };
}

async function anonymousUserCount(): Promise<number> {
  return Number((await db()`SELECT count(*)::int AS n FROM auth.users WHERE is_anonymous`)[0].n);
}
async function rowFor(attemptId: string) {
  const r = await db()`
    SELECT status, guest_user_id, receipt_ciphertext IS NOT NULL AS has_ct, ticket_hash
    FROM public.guest_start_recoveries WHERE attempt_id = ${attemptId}`;
  return Array.from(r) as unknown as { status: string; guest_user_id: string | null; has_ct: boolean; ticket_hash: string }[];
}
async function storedMetadata(userId: string) {
  const r = await db()`SELECT raw_user_meta_data AS m, is_anonymous FROM auth.users WHERE id = ${userId}::uuid`;
  return r[0] as { m: Record<string, unknown>; is_anonymous: boolean } | undefined;
}
async function setFlags(start: boolean, recovery: boolean) {
  await db()`UPDATE public.guest_runtime_config SET start_enabled = ${start}, recovery_enabled = ${recovery} WHERE singleton`;
}
async function post(path: string, body: unknown, ip = nextIp()) {
  const r = await fetch(`${API_URL}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
/** GoTrue accepts the recovered access token as that guest. */
async function gotrueUserId(accessToken: string): Promise<string> {
  const r = await fetch(`${EDGE_URL}/auth/v1/user`, { headers: { authorization: `Bearer ${accessToken}` } });
  assertEquals(r.status, 200);
  return (await r.json()).id;
}

Deno.test({
  name: "edge setup: flags on, watermark 3 days back, empty hourly windows",
  ...opts,
  fn: async () => {
    await setFlags(true, true);
    // Earlier suites on the same throwaway database fill the real hourly caps
    // (5/IP, 300 global); move their rows out of the window instead of
    // raising the caps.
    await db()`UPDATE public.guest_start_attempts SET created_at = created_at - interval '2 hours'`;
    await db()`UPDATE public.guest_start_lookup_hits SET created_at = created_at - interval '2 hours'`;
    await db()`UPDATE public.guest_start_recovery_watermark SET oldest_unpruned_issued_at = now() - interval '3 days'`;
  },
});

Deno.test({
  name: "edge: claim → create → install → finish over real HTTP, GoTrue and Postgres",
  ...opts,
  fn: async () => {
    const before = await anonymousUserCount();
    const c = client();
    const id = (await c.recovery.claim(live()))!;
    assert(/^[0-9a-f]{64}$/.test(id));
    assertEquals(await rowFor(id), []); // claim alone writes no recovery row

    const receipt = await c.recovery.create(id, PASS, live());
    assertEquals(await anonymousUserCount(), before + 1);
    const [row] = await rowFor(id);
    assertEquals([row.status, row.guest_user_id, row.has_ct], ["created", receipt.guestId, true]);
    const meta = await storedMetadata(receipt.guestId);
    assertEquals(meta?.is_anonymous, true);
    assertEquals("guest_start_ticket" in (meta?.m ?? {}), false); // trigger strips the ticket
    assertEquals(await gotrueUserId(receipt.tokens.access_token), receipt.guestId);

    assertEquals((await c.recovery.install(id, receipt.tokens, receipt.guestId, live())).error, null);
    await c.recovery.finish(id, live());
    assertEquals(c.session()?.user.id, receipt.guestId);
    assertEquals(await c.recovery.pending(), null);
    const [done] = await rowFor(id);
    assertEquals([done.status, done.has_ct], ["consumed", false]);
  },
});

Deno.test({
  name: "edge: lost create reply → lookup returns the same guest, replay refused, one user",
  ...opts,
  fn: async () => {
    const before = await anonymousUserCount();
    const c = client();
    const id = (await c.recovery.claim(live()))!;
    c.dropNextCreateReply();
    await assertRejects(() => c.recovery.create(id, PASS, live()));
    assertEquals(await anonymousUserCount(), before + 1);
    const [row] = await rowFor(id);
    assertEquals(row.status, "created");

    const found = await c.recovery.lookup(id, live());
    assertEquals(found.status, "created");
    if (found.status !== "created") return;
    assertEquals(found.guestId, row.guest_user_id);

    // Replaying the same attempt is refused before any quota or sign-up.
    const replay = await assertRejects(() => c.recovery.create(id, PASS, live()));
    assertEquals((replay as { status?: number }).status, 409);
    assertEquals(await anonymousUserCount(), before + 1);

    assertEquals(await gotrueUserId(found.tokens.access_token), found.guestId);
    await c.recovery.install(id, found.tokens, found.guestId, live());
    await c.recovery.finish(id, live());
    assertEquals(c.session()?.user.id, found.guestId);
    const [done] = await rowFor(id);
    assertEquals([done.status, done.has_ct], ["consumed", false]);
  },
});

Deno.test({
  name: "edge: Turnstile rejection writes no row and no user; the attempt can still be created once",
  ...opts,
  fn: async () => {
    const before = await anonymousUserCount();
    const c = client();
    const id = (await c.recovery.claim(live()))!;
    const err = await assertRejects(() => c.recovery.create(id, "turnstile-fail", live()));
    assertEquals((err as { status?: number }).status, 403);
    assertEquals(await rowFor(id), []);
    assertEquals(await anonymousUserCount(), before);
    const receipt = await c.recovery.create(id, PASS, live());
    assertEquals(await anonymousUserCount(), before + 1);
    await c.recovery.install(id, receipt.tokens, receipt.guestId, live());
    await c.recovery.finish(id, live());
  },
});

Deno.test({
  name: "edge: lookup before any create answers not-created and tombstones the attempt",
  ...opts,
  fn: async () => {
    const before = await anonymousUserCount();
    const c = client();
    const id = (await c.recovery.claim(live()))!;
    const err = await assertRejects(() => c.recovery.create(id, "turnstile-fail", live()));
    assertEquals((err as { status?: number }).status, 403);
    assertEquals(await c.recovery.lookup(id, live()), { status: "not-created" });
    assertEquals((await rowFor(id)).map((r) => r.status), ["not_created"]);
    // The answer stays true: a later create for this attempt is refused.
    const replay = await assertRejects(() => c.recovery.create(id, PASS, live()));
    assertEquals((replay as { status?: number }).status, 409);
    assertEquals(await anonymousUserCount(), before);
    await c.recovery.finish(id, live());
    assertEquals(await c.recovery.pending(), null);
  },
});

Deno.test({
  name: "edge isolation: a journal copied to another installation resolves nothing and writes nothing",
  ...opts,
  fn: async () => {
    const owner = client();
    const id = (await owner.recovery.claim(live()))!;
    owner.dropNextCreateReply();
    await assertRejects(() => owner.recovery.create(id, PASS, live()));
    const [before] = await rowFor(id);
    assertEquals(before.status, "created");

    const other = client();
    await other.recovery.claim(live()); // its own installation proof
    other.map.set(PENDING_STORAGE_KEY, owner.map.get(PENDING_STORAGE_KEY)!);
    assertEquals(await other.recovery.lookup(id, live()), { status: "unknown" });
    await assertRejects(() => other.recovery.finish(id, live())); // ack refused
    assertEquals(await rowFor(id), [before]); // untouched, ciphertext kept

    const found = await owner.recovery.lookup(id, live());
    assertEquals(found.status, "created");
    if (found.status !== "created") return;
    assertEquals(found.guestId, before.guest_user_id);
    await owner.recovery.install(id, found.tokens, found.guestId, live());
    await owner.recovery.finish(id, live());
  },
});

Deno.test({
  name: "edge isolation: copied installation proof without the attempt proof, or a wrong attempt proof, resolves nothing",
  ...opts,
  fn: async () => {
    const owner = client();
    const id = (await owner.recovery.claim(live()))!;
    owner.dropNextCreateReply();
    await assertRejects(() => owner.recovery.create(id, PASS, live()));
    const [before] = await rowFor(id);

    // Same installation proof, tampered attempt proof.
    const journal = JSON.parse(owner.map.get(PENDING_STORAGE_KEY)!);
    const tampered = client();
    tampered.map.set(INSTALLATION_STORAGE_KEY, owner.map.get(INSTALLATION_STORAGE_KEY)!);
    tampered.map.set(PENDING_STORAGE_KEY, JSON.stringify({ ...journal, attemptProof: "0".repeat(64) }));
    assertEquals(await tampered.recovery.lookup(id, live()), { status: "unknown" });
    await assertRejects(() => tampered.recovery.finish(id, live()));

    // Same proofs, tampered claim window time.
    const shifted = client();
    shifted.map.set(INSTALLATION_STORAGE_KEY, owner.map.get(INSTALLATION_STORAGE_KEY)!);
    shifted.map.set(
      PENDING_STORAGE_KEY,
      JSON.stringify({ ...journal, claimWindow: { ...journal.claimWindow, issuedAt: journal.claimWindow.issuedAt + 1 } }),
    );
    assertNotEquals((await shifted.recovery.lookup(id, live()).catch(() => ({ status: "refused" }))).status, "created");
    assertEquals(await rowFor(id), [before]);

    const found = await owner.recovery.lookup(id, live());
    assertEquals(found.status, "created");
    if (found.status !== "created") return;
    await owner.recovery.install(id, found.tokens, found.guestId, live());
    await owner.recovery.finish(id, live());
  },
});

Deno.test({
  name: "edge isolation: installations racing at once each recover only their own guest",
  ...opts,
  fn: async () => {
    const before = await anonymousUserCount();
    const clients = Array.from({ length: 6 }, () => client());
    const ids = await Promise.all(clients.map((c) => c.recovery.claim(live()).then((id) => id!)));
    clients.forEach((c) => c.dropNextCreateReply());
    await Promise.all(clients.map((c, i) => assertRejects(() => c.recovery.create(ids[i], PASS, live()))));
    assertEquals(await anonymousUserCount(), before + clients.length);

    const found = await Promise.all(clients.map((c, i) => c.recovery.lookup(ids[i], live())));
    const guests = found.map((f) => (f.status === "created" ? f.guestId : ""));
    assertEquals(new Set(guests).size, clients.length);
    for (let i = 0; i < clients.length; i++) {
      assertEquals(guests[i], (await rowFor(ids[i]))[0].guest_user_id);
      // Neighbour's journal under this installation: nothing.
      const j = (i + 1) % clients.length;
      const probe = client();
      probe.map.set(INSTALLATION_STORAGE_KEY, clients[i].map.get(INSTALLATION_STORAGE_KEY)!);
      probe.map.set(PENDING_STORAGE_KEY, clients[j].map.get(PENDING_STORAGE_KEY)!);
      assertEquals(await probe.recovery.lookup(ids[j], live()), { status: "unknown" });
    }
    for (let i = 0; i < clients.length; i++) {
      const f = found[i];
      if (f.status !== "created") throw new Error("expected created");
      await clients[i].recovery.install(ids[i], f.tokens, f.guestId, live());
      await clients[i].recovery.finish(ids[i], live());
      assertEquals(clients[i].session()?.user.id, guests[i]);
    }
  },
});

Deno.test({
  name: "edge: legacy { captchaToken } body still returns a plain session",
  ...opts,
  fn: async () => {
    for (const recoveryOn of [true, false]) {
      await setFlags(true, recoveryOn);
      const before = await anonymousUserCount();
      const ip = nextIp();
      const tokens = await requestGuestStart({
        apiUrl: API_URL,
        captchaToken: PASS,
        fetchImpl: (input, init) => {
          const headers = new Headers((init as { headers?: HeadersInit } | undefined)?.headers);
          headers.set("x-real-ip", ip);
          return fetch(input, { ...init, headers });
        },
      });
      assertEquals(await anonymousUserCount(), before + 1);
      const id = await gotrueUserId(tokens.access_token);
      assertEquals("guest_start_ticket" in ((await storedMetadata(id))?.m ?? {}), false);
    }
    await setFlags(true, true);
  },
});

Deno.test({
  name: "edge gates: recovery off → claim 404, lookup 503, recovery create refused; start off → 404",
  ...opts,
  fn: async () => {
    const c = client();
    const id = (await c.recovery.claim(live()))!;
    const journal = JSON.parse(c.map.get(PENDING_STORAGE_KEY)!);
    const before = await anonymousUserCount();

    await setFlags(true, false);
    assertEquals((await post("guest-start-lookup", { action: "claim" })).status, 404);
    const lookupErr = await assertRejects(() => c.recovery.lookup(id, live()));
    assertEquals((lookupErr as { status?: number }).status, 503);
    const createErr = await assertRejects(() => c.recovery.create(id, PASS, live()));
    assert([404, 503].includes((createErr as { status?: number }).status ?? 0));
    assertEquals(await rowFor(journal.attemptId), []);

    await setFlags(false, true);
    assertEquals((await post("guest-start-lookup", { action: "claim" })).status, 404);
    assertEquals((await post("guest-start", { captchaToken: PASS })).status, 404);
    assertEquals(await anonymousUserCount(), before);

    await setFlags(true, true);
    const receipt = await c.recovery.create(id, PASS, live());
    await c.recovery.install(id, receipt.tokens, receipt.guestId, live());
    await c.recovery.finish(id, live());
  },
});

Deno.test({
  name: "edge teardown: flags back off",
  ...opts,
  fn: async () => {
    await setFlags(false, false);
    await pool?.end();
  },
});
