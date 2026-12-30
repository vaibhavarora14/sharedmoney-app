import { assert, assertEquals, assertNotEquals, assertRejects } from "jsr:@std/assert@1";
import {
  GUEST_START_FAILED_MESSAGE,
  GuestStartError,
  type GuestStartTokens,
  type SavedGuest,
} from "./guestStart.ts";
import {
  createGuestStartRecovery,
  INSTALLATION_STORAGE_KEY,
  PENDING_STORAGE_KEY,
  type RecoveryStorage,
} from "./guestStartRecovery.ts";

const API_URL = "https://project.example/functions/v1";
const CAPTCHA = "turnstile-proof-value";
const TOKENS: GuestStartTokens = { access_token: "access-jwt-value", refresh_token: "refresh-value" };
const GUEST = "0f8fad5b-d9cb-469f-a165-70867728950e";
const WINDOW = { issuedAt: 1_900_000_000_123, keyId: "k1", sig: "A".repeat(43) };
const HKDF_INFO = "sharedmoney:guest-start-recovery:receipt:v1";

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of view) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Test double of the server's encryptReceipt (the real one is covered in tests/). */
async function encryptFor(
  spki: string,
  installationProof: string,
  attemptId: string,
  guestId: string,
  plaintext: Record<string, unknown>,
) {
  const client = await crypto.subtle.importKey(
    "spki",
    unb64url(spki),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]) as CryptoKeyPair;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: client }, eph.privateKey, 256);
  const hkdf = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(HKDF_INFO) },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const installationHash = await sha256Hex("sharedmoney:guest-start-recovery:install:v1:" + installationProof);
  const ct = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: new TextEncoder().encode(`${installationHash}:${attemptId}:${guestId}`),
    },
    key,
    new TextEncoder().encode(JSON.stringify(plaintext)),
  );
  return {
    v: 1,
    alg: "ECDH-P256+HKDF-SHA256+A256GCM",
    epk: b64url(await crypto.subtle.exportKey("raw", eph.publicKey)),
    salt: b64url(salt),
    nonce: b64url(nonce),
    ct: b64url(ct),
  };
}

function memoryStorage(options: { async?: boolean; failGet?: boolean } = {}) {
  const map = new Map<string, string>();
  const wrap = <T>(v: T) => (options.async ? Promise.resolve(v) : v);
  const storage: RecoveryStorage = {
    getItem: (k) => {
      if (options.failGet) throw new Error("storage unreadable");
      return wrap(map.has(k) ? map.get(k)! : null) as string | null;
    },
    setItem: (k, v) => {
      map.set(k, v);
      return wrap(undefined) as void;
    },
    removeItem: (k) => {
      map.delete(k);
      return wrap(undefined) as void;
    },
  };
  return { storage, map };
}

type Mode = {
  create?: "ok" | "lost-reply" | Response | "wrong-guest" | "wrong-install" | "tampered";
  lookup?: "created" | "not-created" | "unknown" | Response;
  ack?: "acked" | "unknown" | Response | "network";
  claim?: Response | "network" | "abort";
};

interface Call {
  path: string;
  body: Record<string, unknown>;
}

function fakeServer(mode: Mode = {}) {
  const calls: Call[] = [];
  let created: { envelope: unknown } | null = null;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const fetchImpl: typeof fetch = async (input, init) => {
    const path = String(input).slice(API_URL.length + 1);
    const body = JSON.parse(String((init as { body?: unknown } | undefined)?.body ?? "{}"));
    calls.push({ path, body });
    if (path === "guest-start") {
      const plaintext = { ...TOKENS, expires_in: 3600, expires_at: 1, token_type: "bearer", guest_user_id: GUEST };
      const m = mode.create ?? "ok";
      if (m instanceof Response) return m;
      const install = m === "wrong-install" ? "9".repeat(64) : body.installationProof;
      const envelope = await encryptFor(
        body.wrappingPublicKey,
        install,
        body.attemptId,
        GUEST,
        m === "wrong-guest" ? { ...plaintext, guest_user_id: "00000000-0000-4000-8000-000000000000" } : plaintext,
      );
      if (m === "tampered") envelope.ct = envelope.ct.startsWith("A") ? "B" + envelope.ct.slice(1) : "A" + envelope.ct.slice(1);
      created = { envelope };
      if (m === "lost-reply") throw new TypeError("network lost");
      return json({ status: "created", guestId: GUEST, encryptedReceipt: envelope });
    }
    if (path !== "guest-start-lookup") return json({}, 404);
    if (body.action === "claim") {
      if (mode.claim === "network") throw new TypeError("offline");
      if (mode.claim instanceof Response) return mode.claim;
      return json({ status: "claimed", claimWindow: WINDOW });
    }
    if (body.action === "lookup") {
      const m = mode.lookup ?? (created ? "created" : "unknown");
      if (m instanceof Response) return m;
      if (m === "created") return json({ status: "created", guestId: GUEST, encryptedReceipt: created!.envelope });
      return json({ status: m });
    }
    if (body.action === "ack") {
      const m = mode.ack ?? "acked";
      if (m === "network") throw new TypeError("offline");
      if (m instanceof Response) return m;
      return json({ status: m });
    }
    return json({}, 400);
  };
  return { fetchImpl, calls };
}

function setup(mode: Mode = {}, options: { async?: boolean; failGet?: boolean; upgrade?: () => void } = {}) {
  const { storage, map } = memoryStorage(options);
  const server = fakeServer(mode);
  let session: SavedGuest | null = null;
  const setCalls: GuestStartTokens[] = [];
  const recovery = createGuestStartRecovery({
    apiUrl: API_URL,
    storage,
    readSession: () => Promise.resolve(session),
    setSession: (tokens) => {
      setCalls.push(tokens);
      session = { ...tokens, user: { id: GUEST, is_anonymous: true } };
      return Promise.resolve({ error: null });
    },
    appVersion: "2.96.3",
    fetchImpl: server.fetchImpl,
    onUpgradeRequired: options.upgrade,
  });
  return {
    recovery,
    map,
    server,
    setCalls,
    setSession: (s: SavedGuest | null) => {
      session = s;
    },
  };
}

const live = () => new AbortController().signal;

async function rejectsFailed(fn: () => Promise<unknown>, code = "GUEST_START_FAILED") {
  const error = await assertRejects(fn, GuestStartError);
  assertEquals((error as GuestStartError).code, code);
  return error as GuestStartError;
}

// ---------------------------------------------------------------------------
// pending / claim
// ---------------------------------------------------------------------------

Deno.test("pending: null when absent, '' when corrupt, throws when unreadable", async () => {
  const { recovery, map } = setup();
  assertEquals(await recovery.pending(), null);
  map.set(PENDING_STORAGE_KEY, "{not json");
  assertEquals(await recovery.pending(), "");
  map.set(PENDING_STORAGE_KEY, JSON.stringify({ v: 2 }));
  assertEquals(await recovery.pending(), "");
  const broken = setup({}, { failGet: true });
  await assertRejects(() => broken.recovery.pending());
});

Deno.test("claim: one installation proof, fresh attempt, journal read back", async () => {
  const t = setup();
  const id = await t.recovery.claim(live());
  assert(id && /^[0-9a-f]{64}$/.test(id));
  assertEquals(await t.recovery.pending(), id);
  const install = t.map.get(INSTALLATION_STORAGE_KEY)!;
  assert(/^[0-9a-f]{64}$/.test(install));
  const journal = JSON.parse(t.map.get(PENDING_STORAGE_KEY)!);
  assertEquals(journal.v, 1);
  assertEquals(journal.attemptId, id);
  assertEquals(journal.claimWindow, WINDOW);
  assertEquals(journal.privateKeyJwk.crv, "P-256");
  const claim = t.server.calls[0];
  assertEquals(claim.path, "guest-start-lookup");
  assertEquals(claim.body.action, "claim");
  assertEquals(claim.body.installationProof, install);
  assertEquals(claim.body.attemptId, id);
  // The server only ever sees the proof hash at claim time, never the proof.
  assertEquals(claim.body.attemptProofHash, await sha256Hex("sharedmoney:guest-start-recovery:attempt:v1:" + journal.attemptProof));
  assert(!JSON.stringify(claim.body).includes(journal.attemptProof));

  // Finish, then claim again: same installation, new attempt.
  t.map.delete(PENDING_STORAGE_KEY);
  const second = await t.recovery.claim(live());
  assertNotEquals(second, id);
  assertEquals(t.map.get(INSTALLATION_STORAGE_KEY), install);
});

Deno.test("claim refuses while a journal exists (no network, no overwrite)", async () => {
  const t = setup();
  t.map.set(PENDING_STORAGE_KEY, "{corrupt");
  assertEquals(await t.recovery.claim(live()), null);
  assertEquals(t.server.calls.length, 0);
  assertEquals(t.map.get(PENDING_STORAGE_KEY), "{corrupt");
});

Deno.test("claim aborted after the reply writes nothing", async () => {
  const t = setup();
  const controller = new AbortController();
  const origFetch = t.server.fetchImpl;
  const recovery = createGuestStartRecovery({
    apiUrl: API_URL,
    storage: memoryStorage().storage,
    readSession: () => Promise.resolve(null),
    setSession: () => Promise.resolve({ error: null }),
    fetchImpl: async (i, init) => {
      const r = await origFetch(i, init);
      controller.abort();
      return r;
    },
  });
  await rejectsFailed(() => recovery.claim(controller.signal), "TIMEOUT_ERROR");
  assertEquals(await recovery.pending(), null);
});

Deno.test("claim errors: offline → NETWORK, 404 → UNAVAILABLE, 429 → RATE_LIMITED, 503 → FAILED", async () => {
  await rejectsFailed(() => setup({ claim: "network" }).recovery.claim(live()), "NETWORK_ERROR");
  const json = (status: number, code: string) => new Response(JSON.stringify({ code }), { status });
  await rejectsFailed(
    () => setup({ claim: json(404, "GUEST_START_UNAVAILABLE") }).recovery.claim(live()),
    "GUEST_START_UNAVAILABLE",
  );
  await rejectsFailed(() => setup({ claim: json(429, "GUEST_START_RATE_LIMITED") }).recovery.claim(live()), "RATE_LIMITED");
  const e = await rejectsFailed(() => setup({ claim: json(503, "RECOVERY_UNAVAILABLE") }).recovery.claim(live()));
  assertEquals(e.message, GUEST_START_FAILED_MESSAGE);
  for (const mode of [{ claim: "network" as const }, { claim: json(429, "x") }]) {
    const t = setup(mode);
    await assertRejects(() => t.recovery.claim(live()));
    assertEquals(await t.recovery.pending(), null);
  }
});

Deno.test("426 on claim routes to the update screen", async () => {
  let upgraded = 0;
  const t = setup({ claim: new Response(JSON.stringify({ error: "Update" }), { status: 426 }) }, {
    upgrade: () => {
      upgraded += 1;
    },
  });
  await assertRejects(() => t.recovery.claim(live()));
  assertEquals(upgraded, 1);
});

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

Deno.test("create: decrypts the receipt; never journals the captcha or tokens", async () => {
  const t = setup();
  const id = (await t.recovery.claim(live()))!;
  const receipt = await t.recovery.create(id, CAPTCHA, live());
  assertEquals(receipt, { guestId: GUEST, tokens: TOKENS });
  const call = t.server.calls[1];
  assertEquals(call.path, "guest-start");
  assertEquals(call.body.captchaToken, CAPTCHA);
  assertEquals(call.body.attemptId, id);
  assertEquals(call.body.claimWindow, WINDOW);
  assertEquals(typeof call.body.wrappingPublicKey, "string");
  const stored = JSON.stringify([...t.map.entries()]);
  for (const secret of [CAPTCHA, TOKENS.access_token, TOKENS.refresh_token]) {
    assert(!stored.includes(secret), "storage must not hold " + secret);
  }
});

Deno.test("create: id mismatch or no journal → FAILED without network", async () => {
  const t = setup();
  await rejectsFailed(() => t.recovery.create("1".repeat(64), CAPTCHA, live()));
  const id = (await t.recovery.claim(live()))!;
  await rejectsFailed(() => t.recovery.create("1".repeat(64), CAPTCHA, live()));
  assertEquals(t.server.calls.length, 1);
  assertEquals(await t.recovery.pending(), id);
});

Deno.test("create: receipt for another guest, installation, or tampered → FAILED", async () => {
  for (const create of ["wrong-guest", "wrong-install", "tampered"] as const) {
    const t = setup({ create });
    const id = (await t.recovery.claim(live()))!;
    await rejectsFailed(() => t.recovery.create(id, CAPTCHA, live()));
    assertEquals(await t.recovery.pending(), id, "journal kept for lookup");
  }
});

Deno.test("create: server errors map to the existing guest messages", async () => {
  const cases: Array<[number, string, string]> = [
    [409, "GUEST_START_FAILED", "GUEST_START_FAILED"],
    [502, "GUEST_START_FAILED", "GUEST_START_FAILED"],
    [403, "CAPTCHA_FAILED", "CAPTCHA_FAILED"],
    [429, "GUEST_START_RATE_LIMITED", "RATE_LIMITED"],
    [404, "GUEST_START_UNAVAILABLE", "GUEST_START_UNAVAILABLE"],
  ];
  for (const [status, code, expected] of cases) {
    const t = setup({ create: new Response(JSON.stringify({ code }), { status }) });
    const id = (await t.recovery.claim(live()))!;
    await rejectsFailed(() => t.recovery.create(id, CAPTCHA, live()), expected);
  }
});

// ---------------------------------------------------------------------------
// Lost reply → lookup (the core #817 recovery)
// ---------------------------------------------------------------------------

Deno.test("lost create reply: lookup returns the same guest; finish acks and clears", async () => {
  const t = setup({ create: "lost-reply" });
  const id = (await t.recovery.claim(live()))!;
  await rejectsFailed(() => t.recovery.create(id, CAPTCHA, live()), "NETWORK_ERROR");
  assertEquals(await t.recovery.pending(), id);

  const found = await t.recovery.lookup(id, live());
  assertEquals(found, { status: "created", guestId: GUEST, tokens: TOKENS });
  const lookupCall = t.server.calls.at(-1)!;
  assertEquals(lookupCall.body.action, "lookup");
  assertEquals(lookupCall.body.attemptId, id);
  assertEquals(lookupCall.body.claimWindow, WINDOW);
  assertEquals(t.server.calls.filter((c) => c.path === "guest-start").length, 1, "no second creation");

  assertEquals(await t.recovery.install(id, TOKENS, GUEST, live()), { error: null });
  await t.recovery.finish(id, live());
  assertEquals(t.server.calls.at(-1)!.body.action, "ack");
  assertEquals(await t.recovery.pending(), null);
});

Deno.test("lookup not-created: finish clears the journal without ack", async () => {
  const t = setup({ lookup: "not-created" });
  const id = (await t.recovery.claim(live()))!;
  assertEquals(await t.recovery.lookup(id, live()), { status: "not-created" });
  await t.recovery.finish(id, live());
  assertEquals(await t.recovery.pending(), null);
  assertEquals(t.server.calls.filter((c) => c.body.action === "ack").length, 0);
});

Deno.test("lookup unknown: journal kept; finish refuses without a verified session", async () => {
  const t = setup({ lookup: "unknown" });
  const id = (await t.recovery.claim(live()))!;
  assertEquals(await t.recovery.lookup(id, live()), { status: "unknown" });
  await rejectsFailed(() => t.recovery.finish(id, live()));
  assertEquals(await t.recovery.pending(), id);
});

Deno.test("lookup: 503 RECOVERY_UNAVAILABLE → FAILED; unexpected body → FAILED", async () => {
  const t = setup({ lookup: new Response(JSON.stringify({ code: "RECOVERY_UNAVAILABLE" }), { status: 503 }) });
  const id = (await t.recovery.claim(live()))!;
  await rejectsFailed(() => t.recovery.lookup(id, live()));
  const odd = setup({ lookup: new Response(JSON.stringify({ status: "consumed" }), { status: 200 }) });
  const oddId = (await odd.recovery.claim(live()))!;
  await rejectsFailed(() => odd.recovery.lookup(oddId, live()));
});

// ---------------------------------------------------------------------------
// install / finish
// ---------------------------------------------------------------------------

Deno.test("install never overwrites a saved session and only installs the decrypted receipt", async () => {
  const t = setup();
  const id = (await t.recovery.claim(live()))!;
  // No receipt yet.
  assert((await t.recovery.install(id, TOKENS, GUEST, live())).error);
  await t.recovery.create(id, CAPTCHA, live());
  assert((await t.recovery.install("1".repeat(64), TOKENS, GUEST, live())).error, "wrong id");
  assert((await t.recovery.install(id, { ...TOKENS, access_token: "other" }, GUEST, live())).error);
  assert((await t.recovery.install(id, TOKENS, "00000000-0000-4000-8000-000000000000", live())).error);
  t.setSession({ access_token: "x", refresh_token: "y", user: { id: "registered", is_anonymous: false } });
  assert((await t.recovery.install(id, TOKENS, GUEST, live())).error, "saved session kept");
  assertEquals(t.setCalls.length, 0);
  t.setSession(null);
  const aborted = new AbortController();
  aborted.abort();
  assert((await t.recovery.install(id, TOKENS, GUEST, aborted.signal)).error, "abort honored");
  assertEquals(t.setCalls.length, 0);
  assertEquals(await t.recovery.install(id, TOKENS, GUEST, live()), { error: null });
  assertEquals(t.setCalls, [TOKENS]);
});

Deno.test("finish: ack only after the saved session reads back as this guest", async () => {
  const t = setup();
  const id = (await t.recovery.claim(live()))!;
  await t.recovery.create(id, CAPTCHA, live());
  // Not installed yet → refuse, keep journal.
  await rejectsFailed(() => t.recovery.finish(id, live()));
  t.setSession({ ...TOKENS, user: { id: "someone-else", is_anonymous: true } });
  await rejectsFailed(() => t.recovery.finish(id, live()));
  t.setSession({ ...TOKENS, user: { id: GUEST, is_anonymous: false } });
  await rejectsFailed(() => t.recovery.finish(id, live()));
  assertEquals(t.server.calls.filter((c) => c.body.action === "ack").length, 0);
  t.setSession({ ...TOKENS, user: { id: GUEST, is_anonymous: true } });
  await t.recovery.finish(id, live());
  const ack = t.server.calls.at(-1)!;
  assertEquals(ack.body.action, "ack");
  assertEquals(ack.body.attemptId, id);
  assertEquals(await t.recovery.pending(), null);
  // Idempotent once cleared.
  await t.recovery.finish(id, live());
});

Deno.test("finish: ack failure keeps the journal; ack unknown still clears", async () => {
  for (const ack of ["network", new Response("{}", { status: 503 })] as const) {
    const t = setup({ ack });
    const id = (await t.recovery.claim(live()))!;
    await t.recovery.create(id, CAPTCHA, live());
    await t.recovery.install(id, TOKENS, GUEST, live());
    await assertRejects(() => t.recovery.finish(id, live()));
    assertEquals(await t.recovery.pending(), id);
  }
  const t = setup({ ack: "unknown" });
  const id = (await t.recovery.claim(live()))!;
  await t.recovery.create(id, CAPTCHA, live());
  await t.recovery.install(id, TOKENS, GUEST, live());
  await t.recovery.finish(id, live());
  assertEquals(await t.recovery.pending(), null);
});

Deno.test("finish: different pending id → FAILED, journal untouched", async () => {
  const t = setup();
  const id = (await t.recovery.claim(live()))!;
  await rejectsFailed(() => t.recovery.finish("1".repeat(64), live()));
  assertEquals(await t.recovery.pending(), id);
});

Deno.test("async storage (AsyncStorage-style) works end to end", async () => {
  const t = setup({}, { async: true });
  const id = (await t.recovery.claim(live()))!;
  await t.recovery.create(id, CAPTCHA, live());
  await t.recovery.install(id, TOKENS, GUEST, live());
  await t.recovery.finish(id, live());
  assertEquals(await t.recovery.pending(), null);
  assert(t.map.has(INSTALLATION_STORAGE_KEY));
});

Deno.test("missing API URL → UNAVAILABLE without network", async () => {
  const recovery = createGuestStartRecovery({
    apiUrl: undefined,
    storage: memoryStorage().storage,
    readSession: () => Promise.resolve(null),
    setSession: () => Promise.resolve({ error: null }),
    fetchImpl: () => Promise.reject(new Error("must not be called")),
  });
  await rejectsFailed(() => recovery.claim(live()), "GUEST_START_UNAVAILABLE");
});
