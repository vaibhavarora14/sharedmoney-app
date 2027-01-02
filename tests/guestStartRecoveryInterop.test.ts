/**
 * Guest start recovery (#817) end to end without a database: the real
 * mobile adapter talks to the real guest-start and guest-start-lookup
 * handlers through an in-memory fetch. The SQL RPCs are replaced by a small
 * in-memory model with the same result contract (the SQL itself is covered
 * by supabase/tests/guest_start_recovery.test.cjs on PGlite).
 *
 * Proves: server encryption ↔ client decryption interop on the same
 * WebCrypto ECDH P-256 primitives, lost-reply recovery without a second
 * user, sign-up failure → not-created, and that a journal copied to another
 * installation resolves nothing.
 */
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  type GuestStartDeps,
  type GuestStartSession,
  handleGuestStart,
} from "../supabase/functions/_shared/guest-start.ts";
import {
  type GuestStartLookupDeps,
  handleGuestStartLookup,
} from "../supabase/functions/_shared/guest-start-lookup.ts";
import type { SavedGuest } from "../mobile/utils/guestStart.ts";
import {
  createGuestStartRecovery,
  PENDING_STORAGE_KEY,
  type RecoveryStorage,
} from "../mobile/utils/guestStartRecovery.ts";

const API_URL = "https://project.example/functions/v1";
const NOW_MS = 1_900_000_000_000;
const ENV: Record<string, string> = {
  TURNSTILE_SECRET_KEY: "turnstile-secret-value-for-tests",
  GUEST_START_IP_SALT: "ip-salt-value-for-tests-0123456789",
  GUEST_START_RECOVERY_CLAIM_KEY: "k1:claim-secret-for-tests-0123456789abcdef",
};

interface Row {
  status: "in_flight" | "created" | "not_created" | "consumed";
  proofHash: string;
  issuedAt: number;
  guestUserId?: string;
  ct?: string;
  nonce?: string;
  meta?: unknown;
}

/** Same body shapes as createSuccessResponse / createErrorResponse (which read env at load). */
function createSuccessResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
}

function createErrorResponse(status: number, error: string, code: string): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** In-memory stand-in for the recovery RPCs (same result values). */
function backend(options: { signUpFails?: boolean } = {}) {
  const rows = new Map<string, Row>();
  const users: string[] = [];
  const key = (i: string, a: string) => `${i}:${a}`;
  const env = { get: (k: string) => ENV[k] };
  const turnstile: typeof fetch = () =>
    Promise.resolve(new Response(JSON.stringify({ success: true, "error-codes": [] }), { status: 200 }));

  const startDeps: GuestStartDeps = {
    env,
    isStartEnabled: () => Promise.resolve(true),
    reserveStart: () => Promise.reject(new Error("legacy path must not run")),
    createAnonymousSession: (): Promise<GuestStartSession & { guest_user_id: string }> => {
      if (options.signUpFails) return Promise.reject(new Error("auth unavailable"));
      const id = crypto.randomUUID();
      users.push(id);
      return Promise.resolve({
        access_token: `access-${id}`,
        refresh_token: `refresh-${id}`,
        expires_in: 3600,
        expires_at: NOW_MS / 1000 + 3600,
        token_type: "bearer",
        guest_user_id: id,
      });
    },
    recovery: {
      isRecoveryEnabled: () => Promise.resolve(true),
      claimAndReserve: (input) => {
        if (NOW_MS - input.claimIssuedAtMs > 120_000) return Promise.resolve("claim_expired");
        const k = key(input.installationHash, input.attemptId);
        if (rows.has(k)) return Promise.resolve("duplicate");
        rows.set(k, { status: "in_flight", proofHash: input.attemptProofHash, issuedAt: input.claimIssuedAtMs });
        return Promise.resolve("ok");
      },
      recordOutcome: (input) => {
        const row = rows.get(key(input.installationHash, input.attemptId));
        if (!row || row.status !== "in_flight" || row.proofHash !== input.attemptProofHash) {
          return Promise.resolve("not_in_flight");
        }
        if (input.outcome === "created") {
          Object.assign(row, {
            status: "created",
            guestUserId: input.guestUserId,
            ct: input.receipt.ciphertext,
            nonce: input.receipt.nonce,
            meta: input.receipt.meta,
          });
        } else {
          row.status = "not_created";
        }
        return Promise.resolve("recorded");
      },
    },
    fetchImpl: turnstile,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  };

  const lookupDeps: GuestStartLookupDeps = {
    env,
    readFlags: () => Promise.resolve({ startEnabled: true, recoveryEnabled: true }),
    checkLimit: () => Promise.resolve("ok"),
    prune: () => Promise.resolve(),
    nowMs: () => Promise.resolve(NOW_MS),
    getMeta: (i, a) => Promise.resolve(rows.get(key(i, a))?.proofHash ?? null),
    resolve: (input) => {
      const row = rows.get(key(input.installationHash, input.attemptId));
      if (!row || row.proofHash !== input.attemptProofHash || row.issuedAt !== input.claimIssuedAtMs) {
        return Promise.resolve({ status: "unknown" as const });
      }
      if (row.status === "created") {
        return Promise.resolve({
          status: "created" as const,
          guestUserId: row.guestUserId!,
          receiptCiphertext: row.ct!,
          receiptNonce: row.nonce!,
          encryptionMeta: row.meta,
        });
      }
      if (row.status === "not_created") return Promise.resolve({ status: "not-created" as const });
      return Promise.resolve({ status: "unknown" as const });
    },
    ack: (input) => {
      const row = rows.get(key(input.installationHash, input.attemptId));
      if (row?.status === "created" && row.proofHash === input.attemptProofHash) {
        row.status = "consumed";
        delete row.ct;
        return Promise.resolve("acked" as const);
      }
      return Promise.resolve("unknown" as const);
    },
  };

  let dropNextCreateReply = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const req = new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.5" },
      body: String((init as { body?: unknown } | undefined)?.body ?? ""),
    });
    if (url === `${API_URL}/guest-start`) {
      const outcome = await handleGuestStart(req, startDeps);
      if (dropNextCreateReply) {
        dropNextCreateReply = false;
        throw new TypeError("connection reset after the server finished");
      }
      if (!outcome.ok) return createErrorResponse(outcome.status, outcome.message, outcome.code);
      return createSuccessResponse(outcome.receipt ?? { session: outcome.session });
    }
    if (url === `${API_URL}/guest-start-lookup`) {
      const outcome = await handleGuestStartLookup(req, lookupDeps);
      if (!outcome.ok) return createErrorResponse(outcome.status, outcome.message, outcome.code);
      return createSuccessResponse(outcome.body);
    }
    return new Response("{}", { status: 404 });
  };

  return {
    rows,
    users,
    fetchImpl,
    dropNextCreateReply: () => {
      dropNextCreateReply = true;
    },
  };
}

function client(fetchImpl: typeof fetch) {
  const map = new Map<string, string>();
  const storage: RecoveryStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
  let session: SavedGuest | null = null;
  const recovery = createGuestStartRecovery({
    apiUrl: API_URL,
    storage,
    readSession: () => Promise.resolve(session),
    setSession: (tokens) => {
      // A real client reads the user from the access token; the test
      // backend embeds the user id in it.
      session = { ...tokens, user: { id: tokens.access_token.slice("access-".length), is_anonymous: true } };
      return Promise.resolve({ error: null });
    },
    fetchImpl,
  });
  return { recovery, map, session: () => session };
}

const live = () => new AbortController().signal;

Deno.test("interop: claim → create → install → finish with real handlers", async () => {
  const b = backend();
  const c = client(b.fetchImpl);
  const id = (await c.recovery.claim(live()))!;
  const receipt = await c.recovery.create(id, "turnstile-proof", live());
  assertEquals(b.users, [receipt.guestId]);
  assertEquals(receipt.tokens, {
    access_token: `access-${receipt.guestId}`,
    refresh_token: `refresh-${receipt.guestId}`,
  });
  assertEquals((await c.recovery.install(id, receipt.tokens, receipt.guestId, live())).error, null);
  await c.recovery.finish(id, live());
  assertEquals(await c.recovery.pending(), null);
  assertEquals([...b.rows.values()].map((r) => r.status), ["consumed"]);
});

Deno.test("interop: lost create reply recovers the same guest with no second user", async () => {
  const b = backend();
  const c = client(b.fetchImpl);
  const id = (await c.recovery.claim(live()))!;
  b.dropNextCreateReply();
  await assertRejects(() => c.recovery.create(id, "turnstile-proof", live()));
  assertEquals(b.users.length, 1);

  const found = await c.recovery.lookup(id, live());
  assertEquals(found.status, "created");
  if (found.status !== "created") return;
  assertEquals(found.guestId, b.users[0]);
  // A replayed create for the same attempt is refused (duplicate → 409).
  await assertRejects(() => c.recovery.create(id, "turnstile-proof", live()));
  assertEquals(b.users.length, 1);

  await c.recovery.install(id, found.tokens, found.guestId, live());
  await c.recovery.finish(id, live());
  assertEquals(c.session()?.user.id, b.users[0]);
  assertEquals([...b.rows.values()].map((r) => r.status), ["consumed"]);
  // After ack the stored ciphertext is gone and the journal is cleared.
  assertEquals([...b.rows.values()][0].ct, undefined);
  assertEquals(await c.recovery.pending(), null);
});

Deno.test("interop: sign-up failure → not-created → journal cleared, no user", async () => {
  const b = backend({ signUpFails: true });
  const c = client(b.fetchImpl);
  const id = (await c.recovery.claim(live()))!;
  await assertRejects(() => c.recovery.create(id, "turnstile-proof", live()));
  assertEquals(await c.recovery.lookup(id, live()), { status: "not-created" });
  await c.recovery.finish(id, live());
  assertEquals(await c.recovery.pending(), null);
  assertEquals(b.users.length, 0);
});

Deno.test("interop: a journal copied to another installation resolves nothing", async () => {
  const b = backend();
  const owner = client(b.fetchImpl);
  const id = (await owner.recovery.claim(live()))!;
  b.dropNextCreateReply();
  await assertRejects(() => owner.recovery.create(id, "turnstile-proof", live()));

  const other = client(b.fetchImpl);
  // Other installation has its own installation proof.
  await other.recovery.claim(live());
  other.map.set(PENDING_STORAGE_KEY, owner.map.get(PENDING_STORAGE_KEY)!);
  assertEquals(await other.recovery.lookup(id, live()), { status: "unknown" });
  await assertRejects(() => other.recovery.finish(id, live()));
  // The owner still recovers.
  const found = await owner.recovery.lookup(id, live());
  assertEquals(found.status, "created");
  assert(b.users.length === 1);
});
