/**
 * Contract tests for guest-start-lookup (#817). index.ts only wires env and
 * a Supabase service client into handleGuestStartLookup, tested here with
 * fakes. No network, no database.
 */
import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { hashRequestIp } from '../_shared/client-ip.ts';
import {
  type AckResult,
  type GuestStartLookupDeps,
  type GuestStartLookupOutcome,
  handleGuestStartLookup,
  LOOKUP_LIMITS,
  type LookupLimitResult,
  parseAckResult,
  parseLookupLimitResult,
  parseRecoveryFlags,
  parseResolveResult,
  type ResolveResult,
} from '../_shared/guest-start-lookup.ts';
import {
  base64UrlEncode,
  hashAttemptProof,
  hashInstallationProof,
  RECEIPT_ALG,
  readClaimKeyRing,
  signClaimWindow,
} from '../_shared/guest-start-recovery.ts';

const CLAIM_SECRET = 'claim-secret-for-tests-0123456789abcdef';
const CLAIM_KEY = `k1:${CLAIM_SECRET}`;
const IP_SALT = 'ip-salt-value-for-tests-0123456789';
const CLIENT_IP = '203.0.113.5';
const INSTALL = 'a1'.repeat(32);
const ATTEMPT = 'b2'.repeat(32);
const PROOF = 'c3'.repeat(32);
const NOW_MS = 1_900_000_000_123;
const GUEST = '0f8fad5b-d9cb-469f-a165-70867728950e';

const STORED_META = {
  v: 1,
  alg: RECEIPT_ALG,
  epk: base64UrlEncode(new Uint8Array(65).fill(4)),
  salt: base64UrlEncode(new Uint8Array(32).fill(7)),
};
const STORED_NONCE = base64UrlEncode(new Uint8Array(12).fill(9));
const STORED_CT = base64UrlEncode(new Uint8Array(64).fill(1));

interface LogLine {
  level: string;
  message: string;
  data?: Record<string, unknown>;
}

interface Calls {
  flags: number;
  limit: Array<{ kind: string; ipHash: string; maxPerIp: number; maxGlobal: number }>;
  prune: number;
  now: number;
  meta: Array<[string, string]>;
  resolve: Array<Record<string, unknown>>;
  ack: Array<Record<string, unknown>>;
}

function harness(options: {
  env?: Record<string, string | undefined>;
  flags?: { startEnabled: boolean; recoveryEnabled: boolean } | Error;
  limit?: LookupLimitResult | Error;
  prune?: Error;
  now?: number | Error;
  meta?: string | null | Error;
  resolve?: ResolveResult | Error;
  ack?: AckResult | Error;
} = {}) {
  const calls: Calls = { flags: 0, limit: [], prune: 0, now: 0, meta: [], resolve: [], ack: [] };
  const logs: LogLine[] = [];
  const env = options.env ?? { GUEST_START_RECOVERY_CLAIM_KEY: CLAIM_KEY, GUEST_START_IP_SALT: IP_SALT };
  const settle = <T>(value: T | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  const record = (level: string) => (message: string, _ctx?: string, data?: Record<string, unknown>) => {
    logs.push({ level, message, data });
  };
  const deps: GuestStartLookupDeps = {
    env: { get: (key) => env[key] },
    readFlags: () => {
      calls.flags += 1;
      return settle(options.flags ?? { startEnabled: true, recoveryEnabled: true });
    },
    checkLimit: (input) => {
      calls.limit.push(input);
      return settle(options.limit ?? 'ok');
    },
    prune: () => {
      calls.prune += 1;
      return options.prune ? Promise.reject(options.prune) : Promise.resolve();
    },
    nowMs: () => {
      calls.now += 1;
      return settle(options.now ?? NOW_MS);
    },
    getMeta: (installationHash, attemptId) => {
      calls.meta.push([installationHash, attemptId]);
      return options.meta === undefined
        ? hashAttemptProof(PROOF)
        : settle(options.meta);
    },
    resolve: (input) => {
      calls.resolve.push(input);
      return settle(options.resolve ?? { status: 'not-created' });
    },
    ack: (input) => {
      calls.ack.push(input);
      return settle(options.ack ?? 'acked');
    },
    log: { info: record('info'), warn: record('warn'), error: record('error') },
  };
  return { deps, calls, logs };
}

function request(body: unknown, options: { method?: string; headers?: Record<string, string> } = {}) {
  const method = options.method ?? 'POST';
  return new Request('https://example.test/functions/v1/guest-start-lookup', {
    method,
    headers: { 'content-type': 'application/json', 'x-real-ip': CLIENT_IP, ...(options.headers ?? {}) },
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function claimBody() {
  return {
    action: 'claim',
    installationProof: INSTALL,
    attemptId: ATTEMPT,
    attemptProofHash: await hashAttemptProof(PROOF),
  };
}

async function signedWindow(secret = CLAIM_KEY, proof = PROOF) {
  const ring = (await readClaimKeyRing({ get: () => secret }))!;
  return signClaimWindow(ring, {
    installationHash: await hashInstallationProof(INSTALL),
    attemptId: ATTEMPT,
    attemptProofHash: await hashAttemptProof(proof),
  }, NOW_MS);
}

async function lookupBody(action: 'lookup' | 'ack' = 'lookup', patch: Record<string, unknown> = {}) {
  return {
    action,
    installationProof: INSTALL,
    attemptId: ATTEMPT,
    attemptProof: PROOF,
    claimWindow: await signedWindow(),
    ...patch,
  };
}

function expectError(outcome: GuestStartLookupOutcome, status: number, code: string) {
  assertEquals(outcome.ok, false, JSON.stringify(outcome));
  if (outcome.ok) return;
  assertEquals(outcome.status, status);
  assertEquals(outcome.code, code);
}

function expectBody(outcome: GuestStartLookupOutcome, body: unknown) {
  assertEquals(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assertEquals(outcome.status, 200);
  assertEquals(outcome.body, body);
}

function noWrites(calls: Calls) {
  assertEquals(calls.resolve.length, 0, 'resolve called');
  assertEquals(calls.ack.length, 0, 'ack called');
}

function assertLogsClean(logs: LogLine[], extra: string[] = []) {
  const text = JSON.stringify(logs);
  for (const value of [CLAIM_SECRET, IP_SALT, CLIENT_IP, INSTALL, PROOF, ...extra]) {
    assert(!text.includes(value), `log leaked a sensitive value: ${text}`);
  }
}

// ---------------------------------------------------------------------------
// Request shape
// ---------------------------------------------------------------------------

Deno.test('only POST is accepted', async () => {
  const h = harness();
  expectError(await handleGuestStartLookup(request(null, { method: 'GET' }), h.deps), 405, 'METHOD_NOT_ALLOWED');
  assertEquals(h.calls.flags, 0);
});

Deno.test('oversized, non-JSON, non-object or unknown action → 4xx before any read', async () => {
  const h = harness();
  expectError(
    await handleGuestStartLookup(request({ action: 'claim', pad: 'x'.repeat(9000) }), h.deps),
    413,
    'VALIDATION_ERROR',
  );
  for (const body of ['not json', '[]', 'null', '42', JSON.stringify({ action: 'create' }), '{}']) {
    expectError(await handleGuestStartLookup(request(body), h.deps), 400, 'VALIDATION_ERROR');
  }
  assertEquals(h.calls.flags, 0);
});

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

Deno.test('claim needs start and recovery gates (404 GUEST_START_UNAVAILABLE)', async () => {
  for (
    const flags of [
      { startEnabled: false, recoveryEnabled: true },
      { startEnabled: true, recoveryEnabled: false },
      { startEnabled: false, recoveryEnabled: false },
    ]
  ) {
    const h = harness({ flags, env: {} });
    expectError(await handleGuestStartLookup(request(await claimBody()), h.deps), 404, 'GUEST_START_UNAVAILABLE');
    assertEquals(h.calls.limit.length, 0);
    assertEquals(h.calls.now, 0);
  }
});

Deno.test('lookup and ack: recovery off → 503 RECOVERY_UNAVAILABLE; start gate ignored', async () => {
  for (const action of ['lookup', 'ack'] as const) {
    const off = harness({ flags: { startEnabled: true, recoveryEnabled: false } });
    expectError(await handleGuestStartLookup(request(await lookupBody(action)), off.deps), 503, 'RECOVERY_UNAVAILABLE');
    assertEquals(off.calls.limit.length, 0);
    noWrites(off.calls);

    // Creation stopped but recovery on: in-flight attempts still resolve.
    const startOff = harness({ flags: { startEnabled: false, recoveryEnabled: true } });
    const outcome = await handleGuestStartLookup(request(await lookupBody(action)), startOff.deps);
    assertEquals(outcome.ok, true, JSON.stringify(outcome));
  }
});

Deno.test('flag read error → 503 RECOVERY_UNAVAILABLE for every action', async () => {
  for (const body of [await claimBody(), await lookupBody('lookup'), await lookupBody('ack')]) {
    const h = harness({ flags: new Error('db down') });
    expectError(await handleGuestStartLookup(request(body), h.deps), 503, 'RECOVERY_UNAVAILABLE');
  }
});

Deno.test('missing or invalid claim key, missing salt, or no client IP → 503', async () => {
  const cases: Array<{ env?: Record<string, string>; headers?: Record<string, string> }> = [
    { env: { GUEST_START_IP_SALT: IP_SALT } },
    { env: { GUEST_START_IP_SALT: IP_SALT, GUEST_START_RECOVERY_CLAIM_KEY: 'k1:short' } },
    { env: { GUEST_START_RECOVERY_CLAIM_KEY: CLAIM_KEY } },
    { headers: { 'x-real-ip': '' } },
  ];
  for (const c of cases) {
    const h = harness({ env: c.env });
    const outcome = await handleGuestStartLookup(request(await claimBody(), { headers: c.headers }), h.deps);
    expectError(outcome, 503, 'RECOVERY_UNAVAILABLE');
    assertEquals(h.calls.limit.length, 0);
    assertLogsClean(h.logs);
  }
});

// ---------------------------------------------------------------------------
// Validation and rate limit
// ---------------------------------------------------------------------------

Deno.test('malformed fields → 400 before the rate limit', async () => {
  const claim = await claimBody();
  const lookup = await lookupBody();
  const bad = [
    { ...claim, installationProof: 'A'.repeat(64) },
    { ...claim, attemptId: '1'.repeat(63) },
    { ...claim, attemptProofHash: undefined },
    { ...lookup, attemptProof: 'z'.repeat(64) },
    { ...lookup, claimWindow: { ...lookup.claimWindow, sig: 'short' } },
    { ...lookup, claimWindow: undefined },
  ];
  for (const body of bad) {
    const h = harness();
    expectError(await handleGuestStartLookup(request(body), h.deps), 400, 'VALIDATION_ERROR');
    assertEquals(h.calls.limit.length, 0);
  }
});

Deno.test('rate limit is per action kind with salted IP hash only', async () => {
  const expectedIp = await hashRequestIp(CLIENT_IP, IP_SALT);
  for (const body of [await claimBody(), await lookupBody('lookup'), await lookupBody('ack')]) {
    const h = harness();
    await handleGuestStartLookup(request(body), h.deps);
    const action = body.action as keyof typeof LOOKUP_LIMITS;
    assertEquals(h.calls.limit, [{ kind: action, ipHash: expectedIp, ...LOOKUP_LIMITS[action] }]);
  }
  assertEquals(LOOKUP_LIMITS, {
    claim: { maxPerIp: 15, maxGlobal: 600 },
    lookup: { maxPerIp: 30, maxGlobal: 1200 },
    ack: { maxPerIp: 30, maxGlobal: 1200 },
  });
});

Deno.test('rate limited → 429 with no further work; limit RPC error → 503', async () => {
  for (const limit of ['ip_limited', 'global_limited'] as const) {
    const h = harness({ limit });
    expectError(await handleGuestStartLookup(request(await lookupBody()), h.deps), 429, 'GUEST_START_RATE_LIMITED');
    assertEquals(h.calls.prune, 0);
    assertEquals(h.calls.meta.length, 0);
    noWrites(h.calls);
  }
  const h = harness({ limit: new Error('rpc') });
  expectError(await handleGuestStartLookup(request(await claimBody()), h.deps), 503, 'RECOVERY_UNAVAILABLE');
  assertEquals(h.calls.now, 0);
});

Deno.test('prune failure never blocks the request', async () => {
  const h = harness({ prune: new Error('prune failed') });
  const outcome = await handleGuestStartLookup(request(await claimBody()), h.deps);
  assertEquals(outcome.ok, true);
  assertEquals(h.calls.prune, 1);
  assert(h.logs.some((l) => l.message === 'Recovery prune failed'));
});

// ---------------------------------------------------------------------------
// Claim
// ---------------------------------------------------------------------------

Deno.test('claim signs a window with database time; writes no recovery row', async () => {
  const h = harness();
  const outcome = await handleGuestStartLookup(request(await claimBody()), h.deps);
  expectBody(outcome, { status: 'claimed', claimWindow: await signedWindow() });
  assertEquals(h.calls.now, 1);
  assertEquals(h.calls.meta.length, 0);
  noWrites(h.calls);
  assertLogsClean(h.logs, [(await signedWindow()).sig]);
});

Deno.test('claim: time RPC error → 503', async () => {
  const h = harness({ now: new Error('rpc') });
  expectError(await handleGuestStartLookup(request(await claimBody()), h.deps), 503, 'RECOVERY_UNAVAILABLE');
});

// ---------------------------------------------------------------------------
// Lookup / ack proof checks (L10, L12)
// ---------------------------------------------------------------------------

Deno.test('bad claim signature → 200 unknown with zero reads or writes', async () => {
  for (const action of ['lookup', 'ack'] as const) {
    const wrongKey = await signedWindow(`k1:${'z'.repeat(40)}`);
    const otherProof = await signedWindow(CLAIM_KEY, 'd4'.repeat(32));
    for (
      const patch of [
        { claimWindow: wrongKey },
        { claimWindow: otherProof },
        { claimWindow: { ...(await signedWindow()), issuedAt: NOW_MS + 1 } },
        { claimWindow: { ...(await signedWindow()), keyId: 'k2' } },
        { attemptId: 'e5'.repeat(32) },
        { installationProof: 'f6'.repeat(32) },
      ]
    ) {
      const h = harness();
      expectBody(await handleGuestStartLookup(request(await lookupBody(action, patch)), h.deps), {
        status: 'unknown',
      });
      assertEquals(h.calls.meta.length, 0);
      noWrites(h.calls);
    }
  }
});

Deno.test('stored proof hash mismatch → 200 unknown; no resolve or ack call', async () => {
  for (const action of ['lookup', 'ack'] as const) {
    const h = harness({ meta: '0'.repeat(64) });
    expectBody(await handleGuestStartLookup(request(await lookupBody(action)), h.deps), { status: 'unknown' });
    assertEquals(h.calls.meta, [[await hashInstallationProof(INSTALL), ATTEMPT]]);
    noWrites(h.calls);
  }
});

Deno.test('no stored row → mutating RPC still decides (tombstone or unknown)', async () => {
  const h = harness({ meta: null, resolve: { status: 'unknown' } });
  expectBody(await handleGuestStartLookup(request(await lookupBody()), h.deps), { status: 'unknown' });
  assertEquals(h.calls.resolve.length, 1);
});

Deno.test('meta read error → 503', async () => {
  const h = harness({ meta: new Error('rpc') });
  expectError(await handleGuestStartLookup(request(await lookupBody()), h.deps), 503, 'RECOVERY_UNAVAILABLE');
  noWrites(h.calls);
});

// ---------------------------------------------------------------------------
// Lookup results
// ---------------------------------------------------------------------------

Deno.test('lookup passes the hashed binding and claim time to resolve', async () => {
  const h = harness();
  await handleGuestStartLookup(request(await lookupBody()), h.deps);
  assertEquals(h.calls.resolve, [{
    installationHash: await hashInstallationProof(INSTALL),
    attemptId: ATTEMPT,
    attemptProofHash: await hashAttemptProof(PROOF),
    claimIssuedAtMs: NOW_MS,
  }]);
  assertLogsClean(h.logs);
});

Deno.test('lookup created → encrypted receipt envelope only', async () => {
  const h = harness({
    resolve: {
      status: 'created',
      guestUserId: GUEST,
      receiptCiphertext: STORED_CT,
      receiptNonce: STORED_NONCE,
      encryptionMeta: STORED_META,
    },
  });
  expectBody(await handleGuestStartLookup(request(await lookupBody()), h.deps), {
    status: 'created',
    guestId: GUEST,
    encryptedReceipt: { ...STORED_META, nonce: STORED_NONCE, ct: STORED_CT },
  });
  assertLogsClean(h.logs, [STORED_CT, GUEST]);
});

Deno.test('lookup created with a malformed stored receipt → unknown', async () => {
  const good = {
    status: 'created' as const,
    guestUserId: GUEST,
    receiptCiphertext: STORED_CT,
    receiptNonce: STORED_NONCE,
    encryptionMeta: STORED_META as unknown,
  };
  for (
    const patch of [
      { encryptionMeta: { ...STORED_META, alg: 'other' } },
      { encryptionMeta: null },
      { receiptNonce: base64UrlEncode(new Uint8Array(8)) },
      { receiptCiphertext: base64UrlEncode(new Uint8Array(8)) },
      { receiptCiphertext: 'A'.repeat(8193) },
      { guestUserId: 'not-a-uuid' },
    ]
  ) {
    const h = harness({ resolve: { ...good, ...patch } });
    expectBody(await handleGuestStartLookup(request(await lookupBody()), h.deps), { status: 'unknown' });
  }
});

Deno.test('lookup not-created / unknown pass through; disabled or error → 503', async () => {
  for (const status of ['not-created', 'unknown'] as const) {
    const h = harness({ resolve: { status } });
    expectBody(await handleGuestStartLookup(request(await lookupBody()), h.deps), { status });
  }
  expectError(
    await handleGuestStartLookup(request(await lookupBody()), harness({ resolve: { status: 'disabled' } }).deps),
    503,
    'RECOVERY_UNAVAILABLE',
  );
  expectError(
    await handleGuestStartLookup(request(await lookupBody()), harness({ resolve: new Error('x') }).deps),
    503,
    'RECOVERY_UNAVAILABLE',
  );
});

// ---------------------------------------------------------------------------
// Ack
// ---------------------------------------------------------------------------

Deno.test('ack → acked | unknown; disabled or error → 503', async () => {
  const acked = harness();
  expectBody(await handleGuestStartLookup(request(await lookupBody('ack')), acked.deps), { status: 'acked' });
  assertEquals(acked.calls.ack, [{
    installationHash: await hashInstallationProof(INSTALL),
    attemptId: ATTEMPT,
    attemptProofHash: await hashAttemptProof(PROOF),
  }]);
  assertEquals(acked.calls.resolve.length, 0);
  expectBody(
    await handleGuestStartLookup(request(await lookupBody('ack')), harness({ ack: 'unknown' }).deps),
    { status: 'unknown' },
  );
  expectError(
    await handleGuestStartLookup(request(await lookupBody('ack')), harness({ ack: 'disabled' }).deps),
    503,
    'RECOVERY_UNAVAILABLE',
  );
  expectError(
    await handleGuestStartLookup(request(await lookupBody('ack')), harness({ ack: new Error('x') }).deps),
    503,
    'RECOVERY_UNAVAILABLE',
  );
});

// ---------------------------------------------------------------------------
// RPC result parsers (index.ts fails closed on anything unexpected)
// ---------------------------------------------------------------------------

Deno.test('RPC result parsers accept known values and throw otherwise', () => {
  for (const v of ['ok', 'ip_limited', 'global_limited']) assertEquals(parseLookupLimitResult(v), v);
  assertThrows(() => parseLookupLimitResult('maybe'));
  for (const v of ['acked', 'unknown', 'disabled']) assertEquals(parseAckResult(v), v);
  assertThrows(() => parseAckResult(null));
  assertEquals(parseRecoveryFlags({ start_enabled: true, recovery_enabled: false }), {
    startEnabled: true,
    recoveryEnabled: false,
  });
  assertThrows(() => parseRecoveryFlags({ start_enabled: 'true', recovery_enabled: false }));
  assertThrows(() => parseRecoveryFlags(null));
  assertEquals(parseResolveResult({ status: 'not-created' }), { status: 'not-created' });
  assertEquals(parseResolveResult({
    status: 'created',
    guest_user_id: GUEST,
    receipt_ciphertext: 'ct',
    receipt_nonce: 'n',
    encryption_meta: { v: 1 },
  }), {
    status: 'created',
    guestUserId: GUEST,
    receiptCiphertext: 'ct',
    receiptNonce: 'n',
    encryptionMeta: { v: 1 },
  });
  assertThrows(() => parseResolveResult({ status: 'created' }));
  assertThrows(() => parseResolveResult({ status: 'consumed' }));
  assertThrows(() => parseResolveResult([]));
});
