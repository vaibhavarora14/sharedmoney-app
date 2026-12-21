/**
 * Contract tests for guest-start (#524). index.ts only wires env, fetch,
 * and Supabase clients into handleGuestStart, which is tested here with
 * fakes. No network, no database.
 */
import { assert, assertEquals, assertMatch, assertThrows } from 'jsr:@std/assert@1';
import { hashRequestIp } from '../_shared/client-ip.ts';
import {
  GUEST_START_MAX_GLOBAL_HOUR,
  GUEST_START_MAX_PER_IP_HOUR,
  GUEST_START_TICKET_TTL_SECONDS,
  type GuestStartDeps,
  type GuestStartOutcome,
  type GuestStartReserveInput,
  type GuestStartReserveResult,
  type GuestStartSession,
  TURNSTILE_SITEVERIFY_URL,
  generateGuestStartTicket,
  handleGuestStart,
  hashGuestStartTicket,
  parseGuestStartReserveResult,
  readGuestStartIpSalt,
  toGuestStartSession,
  verifyTurnstileToken,
} from '../_shared/guest-start.ts';

const TURNSTILE_SECRET = 'turnstile-secret-value-for-tests';
const IP_SALT = 'ip-salt-value-for-tests-0123456789';
const CLIENT_IP = '203.0.113.5';
const CAPTCHA_TOKEN = 'captcha-token-value-for-tests';
const TICKET = 'a'.repeat(64);

const SESSION: GuestStartSession = {
  access_token: 'access-jwt',
  refresh_token: 'refresh-token',
  expires_in: 3600,
  expires_at: 1_900_000_000,
  token_type: 'bearer',
};

interface FetchCall {
  url: string;
  form: URLSearchParams;
}

interface LogLine {
  level: string;
  message: string;
  data?: Record<string, unknown>;
}

interface Harness {
  deps: GuestStartDeps;
  fetchCalls: FetchCall[];
  reserveCalls: GuestStartReserveInput[];
  sessionTickets: string[];
  logs: LogLine[];
  gateReads: () => number;
}

function siteverify(body: unknown, status = 200): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
}

function harness(options: {
  enabled?: boolean | Error;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  reserve?: GuestStartReserveResult | Error;
  session?: unknown | Error;
  turnstileTimeoutMs?: number;
} = {}): Harness {
  const fetchCalls: FetchCall[] = [];
  const reserveCalls: GuestStartReserveInput[] = [];
  const sessionTickets: string[] = [];
  const logs: LogLine[] = [];
  let reads = 0;
  const env: Record<string, string | undefined> = options.env ?? {
    TURNSTILE_SECRET_KEY: TURNSTILE_SECRET,
    GUEST_START_IP_SALT: IP_SALT,
  };
  const inner = options.fetchImpl ?? siteverify({ success: true, 'error-codes': [] });
  const record = (level: string) => (message: string, _ctx?: string, data?: Record<string, unknown>) => {
    logs.push({ level, message, data });
  };

  const deps: GuestStartDeps = {
    env: { get: (key) => env[key] },
    isStartEnabled: () => {
      reads += 1;
      const value = options.enabled ?? true;
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    },
    reserveStart: (input) => {
      reserveCalls.push(input);
      const value = options.reserve ?? 'ok';
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    },
    createAnonymousSession: (ticket) => {
      sessionTickets.push(ticket);
      const value = options.session === undefined ? { ...SESSION, user: { id: 'u' } } : options.session;
      return value instanceof Error
        ? Promise.reject(value)
        : Promise.resolve(value as GuestStartSession);
    },
    fetchImpl: (input, init) => {
      fetchCalls.push({
        url: String(input),
        form: new URLSearchParams(String(init?.body ?? '')),
      });
      return inner(input, init);
    },
    turnstileTimeoutMs: options.turnstileTimeoutMs,
    randomTicket: () => TICKET,
    log: { info: record('info'), warn: record('warn'), error: record('error') },
  };
  return { deps, fetchCalls, reserveCalls, sessionTickets, logs, gateReads: () => reads };
}

function request(options: {
  method?: string;
  body?: string | null;
  headers?: Record<string, string>;
} = {}): Request {
  const method = options.method ?? 'POST';
  const body = options.body === undefined
    ? JSON.stringify({ captchaToken: CAPTCHA_TOKEN })
    : options.body;
  return new Request('https://example.test/functions/v1/guest-start', {
    method,
    headers: {
      'content-type': 'application/json',
      'x-real-ip': CLIENT_IP,
      ...(options.headers ?? {}),
    },
    body: method === 'GET' || body === null ? undefined : body,
  });
}

function expectError(outcome: GuestStartOutcome, status: number, code: string): void {
  assertEquals(outcome.ok, false, JSON.stringify(outcome));
  if (outcome.ok) return;
  assertEquals(outcome.status, status);
  assertEquals(outcome.code, code);
}

/** Nothing sensitive may appear in any log line. */
function assertLogsClean(logs: LogLine[]): void {
  const text = JSON.stringify(logs);
  for (const secret of [TURNSTILE_SECRET, IP_SALT, CLIENT_IP, CAPTCHA_TOKEN, TICKET]) {
    assert(!text.includes(secret), `log leaked a sensitive value: ${text}`);
  }
}

// ---------------------------------------------------------------------------
// Gate
// ---------------------------------------------------------------------------

Deno.test('gate off: 404 before secrets, body, Turnstile, rate limit, or sign-up', async () => {
  const h = harness({ enabled: false, env: {} });
  const outcome = await handleGuestStart(request(), h.deps);
  expectError(outcome, 404, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.fetchCalls.length, 0);
  assertEquals(h.reserveCalls.length, 0);
  assertEquals(h.sessionTickets.length, 0);
  assertEquals(h.logs.filter((l) => l.level === 'error').length, 0);
});

Deno.test('gate read error fails closed with 503', async () => {
  const h = harness({ enabled: new Error('db down') });
  expectError(await handleGuestStart(request(), h.deps), 503, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.fetchCalls.length, 0);
  assertEquals(h.reserveCalls.length, 0);
});

Deno.test('reserve reports disabled (gate flipped mid-request) → 404, no session', async () => {
  const h = harness({ reserve: 'disabled' });
  expectError(await handleGuestStart(request(), h.deps), 404, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.sessionTickets.length, 0);
});

Deno.test('only POST is accepted', async () => {
  const h = harness();
  expectError(await handleGuestStart(request({ method: 'GET' }), h.deps), 405, 'METHOD_NOT_ALLOWED');
  assertEquals(h.gateReads(), 0);
});

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

Deno.test('missing TURNSTILE_SECRET_KEY fails closed and logs only the name', async () => {
  const h = harness({ env: { GUEST_START_IP_SALT: IP_SALT } });
  expectError(await handleGuestStart(request(), h.deps), 503, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.fetchCalls.length, 0);
  assertEquals(h.logs[0].data?.secret, 'TURNSTILE_SECRET_KEY');
  assertLogsClean(h.logs);
});

Deno.test('missing GUEST_START_IP_SALT fails closed before any verification', async () => {
  for (const salt of [undefined, '', '   ', 'too-short']) {
    const h = harness({ env: { TURNSTILE_SECRET_KEY: TURNSTILE_SECRET, GUEST_START_IP_SALT: salt } });
    expectError(await handleGuestStart(request(), h.deps), 503, 'GUEST_START_UNAVAILABLE');
    assertEquals(h.fetchCalls.length, 0, `salt=${salt}`);
    assertEquals(h.reserveCalls.length, 0);
    assertEquals(h.logs[0].data?.secret, 'GUEST_START_IP_SALT');
    assertLogsClean(h.logs);
  }
  assertEquals(readGuestStartIpSalt({ get: () => IP_SALT }), IP_SALT);
});

// ---------------------------------------------------------------------------
// Token
// ---------------------------------------------------------------------------

Deno.test('missing captcha token → 400 CAPTCHA_REQUIRED without calling Turnstile', async () => {
  for (const body of [null, '{}', JSON.stringify({ captchaToken: '' }), JSON.stringify({ captchaToken: '  ' }), JSON.stringify({ captchaToken: 42 })]) {
    const h = harness();
    expectError(await handleGuestStart(request({ body }), h.deps), 400, 'CAPTCHA_REQUIRED');
    assertEquals(h.fetchCalls.length, 0);
  }
});

Deno.test('malformed body is rejected', async () => {
  let h = harness();
  expectError(await handleGuestStart(request({ body: '{not json' }), h.deps), 400, 'VALIDATION_ERROR');
  h = harness();
  const long = JSON.stringify({ captchaToken: 'x'.repeat(2049) });
  expectError(await handleGuestStart(request({ body: long }), h.deps), 400, 'VALIDATION_ERROR');
  h = harness();
  const huge = JSON.stringify({ captchaToken: 'x', pad: 'y'.repeat(9000) });
  expectError(await handleGuestStart(request({ body: huge }), h.deps), 413, 'VALIDATION_ERROR');
  assertEquals(h.fetchCalls.length, 0);
});

Deno.test('valid token → session; siteverify gets secret, token, and remoteip', async () => {
  const h = harness();
  const outcome = await handleGuestStart(request(), h.deps);
  assertEquals(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assertEquals(outcome.session, SESSION, 'only token fields, no user object');

  assertEquals(h.fetchCalls.length, 1);
  assertEquals(h.fetchCalls[0].url, TURNSTILE_SITEVERIFY_URL);
  assertEquals(h.fetchCalls[0].form.get('secret'), TURNSTILE_SECRET);
  assertEquals(h.fetchCalls[0].form.get('response'), CAPTCHA_TOKEN);
  assertEquals(h.fetchCalls[0].form.get('remoteip'), CLIENT_IP);

  assertEquals(h.reserveCalls.length, 1);
  const reserve = h.reserveCalls[0];
  assertEquals(reserve.maxPerIp, GUEST_START_MAX_PER_IP_HOUR);
  assertEquals(reserve.maxGlobal, GUEST_START_MAX_GLOBAL_HOUR);
  assertEquals(reserve.ticketTtlSeconds, GUEST_START_TICKET_TTL_SECONDS);
  assertEquals(reserve.ticketHash, await hashGuestStartTicket(TICKET));
  assertEquals(h.sessionTickets, [TICKET]);
  assertLogsClean(h.logs);
});

Deno.test('rejected token → 403 CAPTCHA_FAILED, no rate-limit slot used', async () => {
  const h = harness({
    fetchImpl: siteverify({ success: false, 'error-codes': ['invalid-input-response', 'x'.repeat(100), 7] }),
  });
  expectError(await handleGuestStart(request(), h.deps), 403, 'CAPTCHA_FAILED');
  assertEquals(h.reserveCalls.length, 0);
  assertEquals(h.sessionTickets.length, 0);
  assertEquals(h.logs[0].data?.error_codes, ['invalid-input-response']);
  assertLogsClean(h.logs);
});

Deno.test('Turnstile network failure fails closed (503)', async () => {
  const h = harness({ fetchImpl: () => Promise.reject(new TypeError('connection reset')) });
  expectError(await handleGuestStart(request(), h.deps), 503, 'CAPTCHA_UNAVAILABLE');
  assertEquals(h.reserveCalls.length, 0);
  assertEquals(h.sessionTickets.length, 0);
});

Deno.test('Turnstile timeout fails closed (503) and aborts the request', async () => {
  let aborted = false;
  const hanging: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  const h = harness({ fetchImpl: hanging, turnstileTimeoutMs: 20 });
  expectError(await handleGuestStart(request(), h.deps), 503, 'CAPTCHA_UNAVAILABLE');
  assertEquals(aborted, true);
  assertEquals(h.logs.find((l) => l.level === 'warn')?.data?.detail, 'timeout');
  assertEquals(h.sessionTickets.length, 0);
});

Deno.test('Turnstile timeout still wins when fetch ignores the abort signal', async () => {
  const result = await verifyTurnstileToken({
    token: CAPTCHA_TOKEN,
    secret: TURNSTILE_SECRET,
    remoteIp: CLIENT_IP,
    fetchImpl: () => new Promise(() => {}),
    timeoutMs: 20,
  });
  assertEquals(result, { ok: false, reason: 'unavailable', detail: 'timeout' });
});

Deno.test('Turnstile non-2xx or malformed body fails closed', async () => {
  for (const fetchImpl of [siteverify({ success: true }, 500), siteverify('<html>', 200), siteverify('null', 200)]) {
    const h = harness({ fetchImpl });
    expectError(await handleGuestStart(request(), h.deps), 503, 'CAPTCHA_UNAVAILABLE');
    assertEquals(h.reserveCalls.length, 0);
  }
  // success must be literally true
  const h = harness({ fetchImpl: siteverify({ success: 'true' }) });
  expectError(await handleGuestStart(request(), h.deps), 403, 'CAPTCHA_FAILED');
});

// ---------------------------------------------------------------------------
// Client IP and rate limit
// ---------------------------------------------------------------------------

Deno.test('rate limit sees only a salted SHA-256 of the IP', async () => {
  const h = harness();
  await handleGuestStart(request(), h.deps);
  const { ipHash } = h.reserveCalls[0];
  assertMatch(ipHash, /^[0-9a-f]{64}$/);
  assert(!ipHash.includes(CLIENT_IP));
  assertEquals(ipHash, await hashRequestIp(CLIENT_IP, IP_SALT));
  assert(ipHash !== await hashRequestIp(CLIENT_IP, 'another-salt-value-0123'));
});

Deno.test('client IP: x-real-ip, else rightmost x-forwarded-for hop (leftmost is spoofable)', async () => {
  const h = harness();
  const req = new Request('https://example.test/functions/v1/guest-start', {
    method: 'POST',
    headers: {
      'x-forwarded-for': '1.1.1.1, 198.51.100.20',
      'cf-connecting-ip': '9.9.9.9',
    },
    body: JSON.stringify({ captchaToken: CAPTCHA_TOKEN }),
  });
  await handleGuestStart(req, h.deps);
  assertEquals(h.fetchCalls[0].form.get('remoteip'), '198.51.100.20');
  assertEquals(h.reserveCalls[0].ipHash, await hashRequestIp('198.51.100.20', IP_SALT));
});

Deno.test('no platform IP header → refuse (per-IP limit cannot apply)', async () => {
  const h = harness();
  const req = new Request('https://example.test/functions/v1/guest-start', {
    method: 'POST',
    body: JSON.stringify({ captchaToken: CAPTCHA_TOKEN }),
  });
  expectError(await handleGuestStart(req, h.deps), 503, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.fetchCalls.length, 0);
});

Deno.test('per-IP limit exceeded → 429, no session', async () => {
  const h = harness({ reserve: 'ip_limited' });
  expectError(await handleGuestStart(request(), h.deps), 429, 'GUEST_START_RATE_LIMITED');
  assertEquals(h.sessionTickets.length, 0);
  assertEquals(h.logs.find((l) => l.message.includes('rate limited'))?.data?.limit, 'ip_limited');
});

Deno.test('global cap reached → 429, no session', async () => {
  const h = harness({ reserve: 'global_limited' });
  expectError(await handleGuestStart(request(), h.deps), 429, 'GUEST_START_RATE_LIMITED');
  assertEquals(h.sessionTickets.length, 0);
});

Deno.test('rate-limit RPC error fails closed (503), no session', async () => {
  const h = harness({ reserve: new Error('permission denied for function reserve_guest_start') });
  expectError(await handleGuestStart(request(), h.deps), 503, 'GUEST_START_UNAVAILABLE');
  assertEquals(h.sessionTickets.length, 0);
});

Deno.test('unexpected reserve result throws (fails closed in index.ts)', () => {
  assertEquals(parseGuestStartReserveResult('ok'), 'ok');
  assertEquals(parseGuestStartReserveResult('global_limited'), 'global_limited');
  assertThrows(() => parseGuestStartReserveResult(null));
  assertThrows(() => parseGuestStartReserveResult('OK'));
  assertThrows(() => parseGuestStartReserveResult(true));
});

// ---------------------------------------------------------------------------
// Session creation
// ---------------------------------------------------------------------------

Deno.test('session creation failure → 502 GUEST_START_FAILED', async () => {
  const h = harness({ session: new Error('Anonymous sign-ins are disabled') });
  expectError(await handleGuestStart(request(), h.deps), 502, 'GUEST_START_FAILED');
  assertEquals(h.sessionTickets, [TICKET]);
  assertLogsClean(h.logs);
});

Deno.test('session without tokens is treated as a failure', async () => {
  const h = harness({ session: { access_token: 'a' } });
  expectError(await handleGuestStart(request(), h.deps), 502, 'GUEST_START_FAILED');
  assertThrows(() => toGuestStartSession(null));
  assertThrows(() => toGuestStartSession({ refresh_token: 'r' }));
});

Deno.test('session shape keeps token fields with safe defaults', () => {
  assertEquals(
    toGuestStartSession({ access_token: 'a', refresh_token: 'r', user: { id: 'u' } }),
    { access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: null, token_type: 'bearer' },
  );
});

Deno.test('tickets are 64 hex chars, unique, and hash like Postgres sha256', async () => {
  const a = generateGuestStartTicket();
  const b = generateGuestStartTicket();
  assertMatch(a, /^[0-9a-f]{64}$/);
  assert(a !== b);
  // sha256('abc') — the same value encode(sha256(convert_to('abc','UTF8')),'hex') returns.
  assertEquals(
    await hashGuestStartTicket('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

Deno.test('verifyTurnstileToken omits remoteip when unknown', async () => {
  let form = new URLSearchParams();
  await verifyTurnstileToken({
    token: CAPTCHA_TOKEN,
    secret: TURNSTILE_SECRET,
    remoteIp: null,
    fetchImpl: (_input, init) => {
      form = new URLSearchParams(String(init?.body ?? ''));
      return Promise.resolve(new Response(JSON.stringify({ success: true })));
    },
  });
  assertEquals(form.has('remoteip'), false);
});
