/**
 * Contract tests for guest-start recovery mode (#817). Legacy behavior is
 * covered by index.test.ts and must stay unchanged. Fakes only: no network,
 * no database.
 */
import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { hashRequestIp } from '../_shared/client-ip.ts';
import {
  type GuestStartClaimReserveInput,
  type GuestStartClaimReserveResult,
  type GuestStartDeps,
  type GuestStartOutcome,
  type GuestStartRecordInput,
  type GuestStartRecordResult,
  type GuestStartSession,
  hashGuestStartTicket,
  handleGuestStart,
  parseGuestStartClaimReserveResult,
  parseGuestStartRecordResult,
} from '../_shared/guest-start.ts';
import {
  base64UrlDecode,
  base64UrlEncode,
  hashAttemptProof,
  hashInstallationProof,
  RECEIPT_HKDF_INFO,
  readClaimKeyRing,
  signClaimWindow,
} from '../_shared/guest-start-recovery.ts';

const TURNSTILE_SECRET = 'turnstile-secret-value-for-tests';
const IP_SALT = 'ip-salt-value-for-tests-0123456789';
const CLAIM_SECRET = 'claim-secret-for-tests-0123456789abcdef';
const CLIENT_IP = '203.0.113.5';
const CAPTCHA_TOKEN = 'captcha-token-value-for-tests';
const TICKET = 'a'.repeat(64);
const INSTALL = 'a1'.repeat(32);
const ATTEMPT = 'b2'.repeat(32);
const PROOF = 'c3'.repeat(32);
const ISSUED_AT = 1_900_000_000_123;
const GUEST = '0f8fad5b-d9cb-469f-a165-70867728950e';

const SESSION: GuestStartSession = {
  access_token: 'access-jwt-secret-value',
  refresh_token: 'refresh-token-secret-value',
  expires_in: 3600,
  expires_at: 1_900_000_000,
  token_type: 'bearer',
};

interface LogLine {
  level: string;
  message: string;
  data?: Record<string, unknown>;
}

const keyPair = await crypto.subtle.generateKey(
  { name: 'ECDH', namedCurve: 'P-256' },
  true,
  ['deriveBits'],
) as CryptoKeyPair;
const WRAPPING_KEY = base64UrlEncode(await crypto.subtle.exportKey('spki', keyPair.publicKey));

async function claimWindow(overrides: { secret?: string; proof?: string; issuedAt?: number } = {}) {
  const ring = (await readClaimKeyRing({ get: () => overrides.secret ?? `k1:${CLAIM_SECRET}` }))!;
  return signClaimWindow(ring, {
    installationHash: await hashInstallationProof(INSTALL),
    attemptId: ATTEMPT,
    attemptProofHash: await hashAttemptProof(overrides.proof ?? PROOF),
  }, overrides.issuedAt ?? ISSUED_AT);
}

async function recoveryBody(patch: Record<string, unknown> = {}) {
  return {
    captchaToken: CAPTCHA_TOKEN,
    attemptId: ATTEMPT,
    installationProof: INSTALL,
    attemptProofHash: await hashAttemptProof(PROOF),
    claimWindow: await claimWindow(),
    wrappingPublicKey: WRAPPING_KEY,
    ...patch,
  };
}

function harness(options: {
  env?: Record<string, string | undefined>;
  recovery?: false;
  recoveryEnabled?: boolean | Error;
  claim?: GuestStartClaimReserveResult | Error;
  session?: unknown | Error;
  record?: GuestStartRecordResult | Error;
  recordNotCreated?: GuestStartRecordResult | Error;
} = {}) {
  const claimCalls: GuestStartClaimReserveInput[] = [];
  const recordCalls: GuestStartRecordInput[] = [];
  const sessionTickets: string[] = [];
  const legacyReserves: unknown[] = [];
  const siteverifyCalls: string[] = [];
  const logs: LogLine[] = [];
  const env = options.env ?? {
    TURNSTILE_SECRET_KEY: TURNSTILE_SECRET,
    GUEST_START_IP_SALT: IP_SALT,
    GUEST_START_RECOVERY_CLAIM_KEY: `k1:${CLAIM_SECRET}`,
  };
  const settle = <T>(value: T | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  const record = (level: string) => (message: string, _ctx?: string, data?: Record<string, unknown>) => {
    logs.push({ level, message, data });
  };
  const deps: GuestStartDeps = {
    env: { get: (key) => env[key] },
    isStartEnabled: () => Promise.resolve(true),
    reserveStart: (input) => {
      legacyReserves.push(input);
      return Promise.resolve('ok');
    },
    createAnonymousSession: (ticket) => {
      sessionTickets.push(ticket);
      const value = options.session === undefined ? { ...SESSION, guest_user_id: GUEST } : options.session;
      return settle(value) as Promise<GuestStartSession>;
    },
    recovery: options.recovery === false ? undefined : {
      isRecoveryEnabled: () => settle(options.recoveryEnabled ?? true),
      claimAndReserve: (input) => {
        claimCalls.push(input);
        return settle(options.claim ?? 'ok');
      },
      recordOutcome: (input) => {
        recordCalls.push(input);
        if (input.outcome === 'not_created') return settle(options.recordNotCreated ?? 'recorded');
        return settle(options.record ?? 'recorded');
      },
    },
    fetchImpl: (input) => {
      siteverifyCalls.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify({ success: true, 'error-codes': [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    },
    randomTicket: () => TICKET,
    log: { info: record('info'), warn: record('warn'), error: record('error') },
  };
  return { deps, claimCalls, recordCalls, sessionTickets, legacyReserves, siteverifyCalls, logs };
}

function request(body: unknown): Request {
  return new Request('https://example.test/functions/v1/guest-start', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': CLIENT_IP },
    body: JSON.stringify(body),
  });
}

function expectError(outcome: GuestStartOutcome, status: number, code: string): void {
  assertEquals(outcome.ok, false, JSON.stringify(outcome));
  if (outcome.ok) return;
  assertEquals(outcome.status, status);
  assertEquals(outcome.code, code);
}

function assertLogsClean(logs: LogLine[]): void {
  const text = JSON.stringify(logs);
  for (
    const value of [
      TURNSTILE_SECRET,
      IP_SALT,
      CLAIM_SECRET,
      CLIENT_IP,
      CAPTCHA_TOKEN,
      TICKET,
      INSTALL,
      PROOF,
      SESSION.access_token,
      SESSION.refresh_token,
    ]
  ) {
    assert(!text.includes(value), `log leaked a sensitive value: ${text}`);
  }
}

async function decrypt(envelope: Record<string, string>, guestId: string) {
  const server = await crypto.subtle.importKey(
    'raw',
    base64UrlDecode(envelope.epk)!,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: server }, keyPair.privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: base64UrlDecode(envelope.salt)!,
      info: new TextEncoder().encode(RECEIPT_HKDF_INFO),
    },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const aad = `${await hashInstallationProof(INSTALL)}:${ATTEMPT}:${guestId}`;
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64UrlDecode(envelope.nonce)!, additionalData: new TextEncoder().encode(aad) },
    key,
    base64UrlDecode(envelope.ct)!,
  );
  return JSON.parse(new TextDecoder().decode(clear));
}

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

Deno.test('recovery create: one claim+reserve, one sign-up, one record; reply has no plaintext tokens', async () => {
  const h = harness();
  const outcome = await handleGuestStart(request(await recoveryBody()), h.deps);
  assertEquals(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assertEquals(outcome.session, undefined);
  assert(outcome.receipt);
  assertEquals(outcome.receipt.status, 'created');
  assertEquals(outcome.receipt.guestId, GUEST);
  const text = JSON.stringify(outcome);
  assert(!text.includes(SESSION.access_token) && !text.includes(SESSION.refresh_token));

  assertEquals(h.legacyReserves.length, 0, 'legacy reserve must not run in recovery mode');
  assertEquals(h.sessionTickets, [TICKET]);
  assertEquals(h.claimCalls, [{
    installationHash: await hashInstallationProof(INSTALL),
    attemptId: ATTEMPT,
    attemptProofHash: await hashAttemptProof(PROOF),
    claimIssuedAtMs: ISSUED_AT,
    ipHash: await hashRequestIp(CLIENT_IP, IP_SALT),
    ticketHash: await hashGuestStartTicket(TICKET),
    maxPerIp: 5,
    maxGlobal: 300,
    ticketTtlSeconds: 120,
  }]);
  assertEquals(h.recordCalls.length, 1);
  const recorded = h.recordCalls[0];
  assertEquals(recorded.outcome, 'created');
  if (recorded.outcome !== 'created') return;
  assertEquals(recorded.guestUserId, GUEST);
  assertEquals(recorded.receipt.ciphertext, outcome.receipt.encryptedReceipt.ct);
  assertEquals(recorded.receipt.nonce, outcome.receipt.encryptedReceipt.nonce);

  const plaintext = await decrypt(outcome.receipt.encryptedReceipt as unknown as Record<string, string>, GUEST);
  assertEquals(plaintext, { ...SESSION, guest_user_id: GUEST });
  assertLogsClean(h.logs);
});

Deno.test('legacy body is unchanged when recovery deps exist', async () => {
  const h = harness();
  const outcome = await handleGuestStart(request({ captchaToken: CAPTCHA_TOKEN }), h.deps);
  assertEquals(outcome.ok, true);
  if (!outcome.ok) return;
  assertEquals(outcome.receipt, undefined);
  assertEquals(outcome.session, SESSION);
  assertEquals(h.legacyReserves.length, 1);
  assertEquals(h.claimCalls.length, 0);
  assertEquals(h.recordCalls.length, 0);
});

Deno.test('legacy body works without recovery deps or claim key', async () => {
  const h = harness({
    recovery: false,
    env: { TURNSTILE_SECRET_KEY: TURNSTILE_SECRET, GUEST_START_IP_SALT: IP_SALT },
  });
  const outcome = await handleGuestStart(request({ captchaToken: CAPTCHA_TOKEN }), h.deps);
  assertEquals(outcome.ok, true);
});

// ---------------------------------------------------------------------------
// Refusals before quota, ticket or Turnstile
// ---------------------------------------------------------------------------

Deno.test('partial or malformed recovery fields → 400; nothing reserved', async () => {
  const full = await recoveryBody();
  const bodies: Record<string, unknown>[] = [];
  for (const field of ['attemptId', 'installationProof', 'attemptProofHash', 'claimWindow', 'wrappingPublicKey']) {
    const partial: Record<string, unknown> = { ...full };
    delete partial[field];
    bodies.push(partial);
  }
  bodies.push({ ...full, attemptId: 'X'.repeat(64) });
  for (const body of bodies) {
    const h = harness();
    expectError(await handleGuestStart(request(body), h.deps), 400, 'VALIDATION_ERROR');
    assertEquals(h.siteverifyCalls.length, 0);
    assertEquals(h.claimCalls.length + h.legacyReserves.length + h.sessionTickets.length, 0);
  }
});

Deno.test('recovery gate off → 404 GUEST_START_UNAVAILABLE; gate read error → 503', async () => {
  const off = harness({ recoveryEnabled: false });
  expectError(await handleGuestStart(request(await recoveryBody()), off.deps), 404, 'GUEST_START_UNAVAILABLE');
  assertEquals(off.siteverifyCalls.length, 0);
  assertEquals(off.claimCalls.length, 0);
  const broken = harness({ recoveryEnabled: new Error('db') });
  expectError(await handleGuestStart(request(await recoveryBody()), broken.deps), 503, 'GUEST_START_UNAVAILABLE');
});

Deno.test('missing or invalid claim key → 503 (fail closed), logs name only', async () => {
  for (const value of [undefined, 'k1:short', `k1:${CLAIM_SECRET},k1:${CLAIM_SECRET}`]) {
    const h = harness({
      env: {
        TURNSTILE_SECRET_KEY: TURNSTILE_SECRET,
        GUEST_START_IP_SALT: IP_SALT,
        GUEST_START_RECOVERY_CLAIM_KEY: value,
      },
    });
    expectError(await handleGuestStart(request(await recoveryBody()), h.deps), 503, 'GUEST_START_UNAVAILABLE');
    assertEquals(h.claimCalls.length, 0);
    assertLogsClean(h.logs);
  }
});

Deno.test('recovery deps not wired → 503', async () => {
  const h = harness({ recovery: false });
  expectError(await handleGuestStart(request(await recoveryBody()), h.deps), 503, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.legacyReserves.length, 0);
});

Deno.test('bad claim signature or wrong public key → 400; no Turnstile, quota or ticket', async () => {
  const p384 = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-384' }, true, ['deriveBits']) as CryptoKeyPair;
  const patches = [
    { claimWindow: await claimWindow({ secret: `k1:${'z'.repeat(40)}` }) },
    { claimWindow: await claimWindow({ proof: 'd4'.repeat(32) }) },
    { claimWindow: { ...(await claimWindow()), issuedAt: ISSUED_AT - 1 } },
    { claimWindow: { ...(await claimWindow()), keyId: 'k2' } },
    { attemptProofHash: 'e5'.repeat(32) },
    { installationProof: 'f6'.repeat(32) },
    { wrappingPublicKey: base64UrlEncode(await crypto.subtle.exportKey('spki', p384.publicKey)) },
    { wrappingPublicKey: base64UrlEncode(new Uint8Array(91)) },
  ];
  for (const patch of patches) {
    const h = harness();
    expectError(await handleGuestStart(request(await recoveryBody(patch)), h.deps), 400, 'VALIDATION_ERROR');
    assertEquals(h.siteverifyCalls.length, 0);
    assertEquals(h.claimCalls.length + h.sessionTickets.length, 0);
  }
});

// ---------------------------------------------------------------------------
// claim_and_reserve results
// ---------------------------------------------------------------------------

Deno.test('claim_and_reserve refusals map to 404 / 429 / 409 with no sign-up', async () => {
  const cases: Array<[GuestStartClaimReserveResult, number, string]> = [
    ['disabled', 404, 'GUEST_START_UNAVAILABLE'],
    ['ip_limited', 429, 'GUEST_START_RATE_LIMITED'],
    ['global_limited', 429, 'GUEST_START_RATE_LIMITED'],
    ['claim_expired', 409, 'GUEST_START_FAILED'],
    ['duplicate', 409, 'GUEST_START_FAILED'],
  ];
  for (const [claim, status, code] of cases) {
    const h = harness({ claim });
    expectError(await handleGuestStart(request(await recoveryBody()), h.deps), status, code);
    assertEquals(h.sessionTickets.length, 0, claim);
    assertEquals(h.recordCalls.length, 0, claim);
  }
});

Deno.test('claim_and_reserve RPC error → 503, no sign-up', async () => {
  const h = harness({ claim: new Error('rpc') });
  expectError(await handleGuestStart(request(await recoveryBody()), h.deps), 503, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.sessionTickets.length, 0);
});

// ---------------------------------------------------------------------------
// After the reservation
// ---------------------------------------------------------------------------

Deno.test('sign-up throws → record not_created (best effort) → 502', async () => {
  for (const recordNotCreated of ['recorded', 'ticket_used', new Error('rpc')] as const) {
    const h = harness({ session: new Error('auth down'), recordNotCreated });
    expectError(await handleGuestStart(request(await recoveryBody()), h.deps), 502, 'GUEST_START_FAILED');
    assertEquals(h.recordCalls.map((c) => c.outcome), ['not_created']);
    assertLogsClean(h.logs);
  }
});

Deno.test('L17: user created but record fails or is refused → 502, never a plaintext session', async () => {
  for (const record of ['not_in_flight', 'ticket_unused', 'ticket_used', new Error('rpc')] as const) {
    const h = harness({ record });
    const outcome = await handleGuestStart(request(await recoveryBody()), h.deps);
    expectError(outcome, 502, 'GUEST_START_FAILED');
    assertEquals(h.recordCalls.map((c) => c.outcome), ['created']);
    assert(!JSON.stringify(outcome).includes(SESSION.access_token));
    assertLogsClean(h.logs);
  }
});

Deno.test('sign-up without a user id or tokens → 502, no not_created record', async () => {
  for (const session of [{ ...SESSION }, { guest_user_id: GUEST }]) {
    const h = harness({ session });
    expectError(await handleGuestStart(request(await recoveryBody()), h.deps), 502, 'GUEST_START_FAILED');
    // A user may exist: leave the row in_flight (lookup → unknown).
    assertEquals(h.recordCalls.length, 0);
  }
});

Deno.test('claim + record result parsers throw on unknown values', () => {
  for (const v of ['ok', 'ip_limited', 'global_limited', 'disabled', 'claim_expired', 'duplicate']) {
    assertEquals(parseGuestStartClaimReserveResult(v), v);
  }
  assertThrows(() => parseGuestStartClaimReserveResult('created'));
  for (const v of ['recorded', 'not_in_flight', 'ticket_used', 'ticket_unused']) {
    assertEquals(parseGuestStartRecordResult(v), v);
  }
  assertThrows(() => parseGuestStartRecordResult(undefined));
});
