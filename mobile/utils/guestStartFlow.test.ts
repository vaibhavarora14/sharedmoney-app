import { assert, assertEquals } from "jsr:@std/assert@1";
import { recoverableGuestStart, toSavedGuest } from "./guestStartFlow.ts";
import {
  GuestStartError,
  type GuestStartRecovery,
  type GuestStartTokens,
  type SavedGuest,
} from "./guestStart.ts";
import {
  createGuestStartRecovery,
  PENDING_STORAGE_KEY,
  RECOVERY_WINDOW_MS,
} from "./guestStartRecovery.ts";

const tokens: GuestStartTokens = { access_token: "access", refresh_token: "refresh" };
const guest: SavedGuest = { ...tokens, user: { id: "guest", is_anonymous: true } };

/** One browser: storage survives, each start() is a new tap. */
function browser() {
  const state = {
    journal: null as string | null,
    isolated: null as SavedGuest | null,
    committed: null as SavedGuest | null,
    gate: true,
    lookup: "created" as "created" | "unknown" | "not-created" | "offline" | "off",
    expired: false,
    ackFails: false,
    checks: 0, plain: 0, creates: 0, acks: 0,
  };
  const save = (pair: GuestStartTokens) => {
    state.isolated = { ...guest, ...pair };
    return Promise.resolve({ error: null });
  };
  const tap = () => {
    state.isolated = null;
    return recoverableGuestStart({
      platform: "web",
      siteKey: "key",
      getCaptchaToken: () => Promise.resolve(`proof-${++state.checks}`),
      postGuestStart: (proof) => {
        assertEquals(proof, `proof-${state.checks}`);
        state.plain++;
        return Promise.resolve(tokens);
      },
      setSession: save,
      readIsolated: () => Promise.resolve(state.isolated),
      readCommitted: () => Promise.resolve(state.committed),
      createRecovery: (readSession): GuestStartRecovery => ({
        scope: state,
        isCurrent: () => true,
        readSession,
        pending: () => Promise.resolve(state.journal),
        claim: () => {
          if (!state.gate) throw new GuestStartError("off", "GUEST_START_UNAVAILABLE", 404);
          state.journal = "a";
          return Promise.resolve("a");
        },
        create: () => {
          state.creates++;
          return Promise.resolve({ tokens, guestId: "guest" });
        },
        lookup: () => {
          if (state.lookup === "offline") throw new GuestStartError("offline", "NETWORK_ERROR");
          if (state.lookup === "off") throw new GuestStartError("off", "GUEST_START_FAILED", 503);
          return Promise.resolve(
            state.lookup === "created"
              ? { status: "created", tokens, guestId: "guest" }
              : { status: state.lookup },
          );
        },
        install: (_id, pair) => save(pair),
        finish: async () => {
          const created = state.lookup !== "not-created";
          // As the real adapter: only a saved session may be acknowledged.
          if (created && (await readSession())?.user.id !== "guest") throw new Error("not saved");
          if (created && state.ackFails) throw new Error("ack lost");
          if (created) state.acks++;
          state.journal = null;
        },
        expired: () => Promise.resolve(state.expired),
        forget: () => {
          state.journal = null;
          return Promise.resolve();
        },
      }),
    });
  };
  return { state, tap };
}

Deno.test("the attempt stays recoverable until the session is committed", async () => {
  const { state, tap } = browser();
  const start = tap();
  assertEquals((await start.start()).ok, true);
  assertEquals([state.journal, state.acks], ["a", 0]);
  state.committed = state.isolated;
  await start.settle();
  assertEquals([state.journal, state.acks, state.creates], [null, 1, 1]);
});

Deno.test("a start whose commit was lost returns the same guest on the next tap", async () => {
  const { state, tap } = browser();
  await tap().start(); // never committed, never settled
  const again = tap();
  assertEquals((await again.start()).ok, true);
  state.committed = state.isolated;
  await again.settle();
  assertEquals([state.creates, state.checks, state.journal], [1, 1, null]);
});

Deno.test("a lost acknowledgement doesn't block a later guest start", async () => {
  const { state, tap } = browser();
  state.ackFails = true;
  const start = tap();
  await start.start();
  state.committed = state.isolated;
  await start.settle();
  assertEquals([state.journal, state.acks], [null, 0]);
});

Deno.test("recovery off on the server: plain start with the same browser check", async () => {
  const { state, tap } = browser();
  state.gate = false;
  const start = tap();
  assertEquals((await start.start()).ok, true);
  await start.settle();
  assertEquals([state.checks, state.plain, state.creates, state.journal], [1, 1, 0, null]);
});

Deno.test("no WebCrypto or storage: plain start", async () => {
  let posts = 0;
  const start = recoverableGuestStart({
    platform: "web",
    siteKey: "key",
    getCaptchaToken: () => Promise.resolve("proof"),
    postGuestStart: () => Promise.resolve((posts++, tokens)),
    setSession: () => Promise.resolve({ error: null }),
    createRecovery: () => null,
    readIsolated: () => Promise.resolve(null),
    readCommitted: () => Promise.resolve(null),
  });
  assertEquals((await start.start()).ok, true);
  await start.settle();
  assertEquals(posts, 1);
});

for (const lookup of ["unknown", "off"] as const) {
  Deno.test(`an unanswerable attempt (${lookup}) is dropped only after its window, never retried on the same tap`, async () => {
    const { state, tap } = browser();
    state.journal = "a";
    state.lookup = lookup;
    assertEquals((await tap().start()).ok, false);
    assertEquals(state.journal, "a");
    state.expired = true;
    assertEquals((await tap().start()).ok, false);
    assertEquals([state.journal, state.creates, state.plain], [null, 0, 0]);
    assertEquals((await tap().start()).ok, true);
    assertEquals(state.creates, 1);
  });
}

Deno.test("being offline never drops an attempt", async () => {
  const { state, tap } = browser();
  state.journal = "a";
  state.lookup = "offline";
  state.expired = true;
  const result = await tap().start();
  assert(!result.ok);
  assertEquals([result.error.message, state.journal], ["offline", "a"]);
});

Deno.test("toSavedGuest keeps only the id, guest flag and tokens", () => {
  assertEquals(toSavedGuest(null), null);
  assertEquals(toSavedGuest({ ...guest, expires_at: 1, user: { ...guest.user, email: "x" } }), guest);
});

Deno.test("the real adapter expires and forgets only its own attempt", async () => {
  const store = new Map<string, string>();
  const issuedAt = 1_000_000;
  let clock = issuedAt + RECOVERY_WINDOW_MS;
  const id = "a".repeat(64);
  store.set(PENDING_STORAGE_KEY, JSON.stringify({
    v: 1, attemptId: id, attemptProof: "b".repeat(64), publicKey: "AAAA",
    claimWindow: { issuedAt, keyId: "k", sig: "c".repeat(43) },
    privateKeyJwk: { kty: "EC", crv: "P-256", d: "d", x: "x", y: "y" },
  }));
  const recovery = createGuestStartRecovery({
    apiUrl: "https://synthetic.invalid",
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    },
    readSession: () => Promise.resolve(null),
    setSession: () => Promise.resolve({ error: null }),
    now: () => clock,
  });
  assertEquals(await recovery.expired!(id), false);
  clock += 1;
  assertEquals(await recovery.expired!(id), true);
  assertEquals(await recovery.expired!("other"), false);
  await recovery.forget!("other");
  assert(store.has(PENDING_STORAGE_KEY));
  await recovery.forget!(id);
  assert(!store.has(PENDING_STORAGE_KEY));
});
