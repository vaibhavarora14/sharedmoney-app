/**
 * Server-side guest start (#524).
 *
 * Replaces client `supabase.auth.signInAnonymously`. Order of checks:
 *   1. guest_runtime_config.start_enabled (off → 404, nothing else runs)
 *   2. TURNSTILE_SECRET_KEY and GUEST_START_IP_SALT present (else 503)
 *   3. body has a captchaToken
 *   4. Cloudflare Turnstile siteverify with remoteip (fail closed)
 *   5. reserve_guest_start: 5/hour per salted IP hash, 300/hour global,
 *      and a single-use ticket that the auth.users trigger consumes
 *   6. anonymous sign-up carrying that ticket → session tokens
 *
 * Pure module: no env reads at load and no Response objects, so tests
 * import it without SUPABASE_URL. index.ts wires env, fetch, and clients.
 *
 * Never log the captcha token, a secret, the raw IP, or the ticket.
 */
import { extractClientIp, hashRequestIp } from './client-ip.ts';
import { validateBodySize } from './validation.ts';

export const TURNSTILE_SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_SECRET_ENV = 'TURNSTILE_SECRET_KEY';
export const GUEST_START_IP_SALT_ENV = 'GUEST_START_IP_SALT';

export const GUEST_START_MAX_PER_IP_HOUR = 5;
export const GUEST_START_MAX_GLOBAL_HOUR = 300;
export const GUEST_START_TICKET_TTL_SECONDS = 120;
export const TURNSTILE_TIMEOUT_MS = 5000;
/** Cloudflare documents tokens up to 2048 characters. */
export const CAPTCHA_TOKEN_MAX_LENGTH = 2048;
/** A short salt makes the IP hash easy to reverse. Treat it as missing. */
export const GUEST_START_IP_SALT_MIN_LENGTH = 16;
const GUEST_START_MAX_BODY_BYTES = 8 * 1024;

/** user_metadata key read and removed by public.require_guest_start_ticket(). */
export const GUEST_START_TICKET_METADATA_KEY = 'guest_start_ticket';

export type GuestStartErrorCode =
  | 'METHOD_NOT_ALLOWED'
  | 'GUEST_START_UNAVAILABLE'
  | 'VALIDATION_ERROR'
  | 'CAPTCHA_REQUIRED'
  | 'CAPTCHA_FAILED'
  | 'CAPTCHA_UNAVAILABLE'
  | 'GUEST_START_RATE_LIMITED'
  | 'GUEST_START_FAILED';

export interface GuestStartSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number | null;
  token_type: string;
}

export type GuestStartOutcome =
  | { ok: true; status: 200; session: GuestStartSession }
  | { ok: false; status: number; code: GuestStartErrorCode; message: string };

export type GuestStartReserveResult =
  | 'ok'
  | 'ip_limited'
  | 'global_limited'
  | 'disabled';

export interface GuestStartReserveInput {
  ipHash: string;
  ticketHash: string;
  maxPerIp: number;
  maxGlobal: number;
  ticketTtlSeconds: number;
}

interface GuestStartLogger {
  info: (message: string, context?: string, data?: Record<string, unknown>) => void;
  warn: (message: string, context?: string, data?: Record<string, unknown>) => void;
  error: (message: string, context?: string, data?: Record<string, unknown>) => void;
}

export interface GuestStartDeps {
  env: { get(key: string): string | undefined };
  /** Reads guest_runtime_config.start_enabled. Throw on a read error. */
  isStartEnabled: () => Promise<boolean>;
  /** Calls public.reserve_guest_start. Throw on an RPC error. */
  reserveStart: (input: GuestStartReserveInput) => Promise<GuestStartReserveResult>;
  /** Anonymous sign-up carrying the ticket in user metadata. Throw on failure. */
  createAnonymousSession: (ticket: string) => Promise<GuestStartSession>;
  fetchImpl?: typeof fetch;
  turnstileTimeoutMs?: number;
  randomTicket?: () => string;
  log?: GuestStartLogger;
}

const LOG_CONTEXT = 'guest-start';

const silentLog: GuestStartLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

function fail(
  status: number,
  code: GuestStartErrorCode,
  message: string,
): GuestStartOutcome {
  return { ok: false, status, code, message };
}

const UNAVAILABLE_MESSAGE = 'Guest start unavailable';

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 32 random bytes as 64 lowercase hex characters. */
export function generateGuestStartTicket(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/** SHA-256 hex of the ticket. Matches encode(sha256(convert_to(t, 'UTF8')), 'hex'). */
export async function hashGuestStartTicket(ticket: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(ticket),
  );
  return toHex(digest);
}

/** Secret from env, trimmed. Empty or whitespace counts as missing. */
export function readGuestStartSecret(
  env: { get(key: string): string | undefined },
  key: string,
): string | null {
  const value = env.get(key)?.trim();
  return value ? value : null;
}

/** Salt from env. Missing or shorter than the minimum fails closed. */
export function readGuestStartIpSalt(
  env: { get(key: string): string | undefined },
): string | null {
  const salt = readGuestStartSecret(env, GUEST_START_IP_SALT_ENV);
  if (!salt || salt.length < GUEST_START_IP_SALT_MIN_LENGTH) return null;
  return salt;
}

/** Narrow an RPC result to a known reserve status. Unknown values throw. */
export function parseGuestStartReserveResult(value: unknown): GuestStartReserveResult {
  if (
    value === 'ok'
    || value === 'ip_limited'
    || value === 'global_limited'
    || value === 'disabled'
  ) {
    return value;
  }
  throw new Error('Unexpected reserve_guest_start result');
}

/** Keep only the token fields. The user object stays out of the response. */
export function toGuestStartSession(session: unknown): GuestStartSession {
  const s = (session && typeof session === 'object' ? session : {}) as Record<string, unknown>;
  const accessToken = s.access_token;
  const refreshToken = s.refresh_token;
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new Error('Session has no access token');
  }
  if (typeof refreshToken !== 'string' || !refreshToken) {
    throw new Error('Session has no refresh token');
  }
  const expiresIn = typeof s.expires_in === 'number' && Number.isFinite(s.expires_in)
    ? s.expires_in
    : 3600;
  const expiresAt = typeof s.expires_at === 'number' && Number.isFinite(s.expires_at)
    ? s.expires_at
    : null;
  const tokenType = typeof s.token_type === 'string' && s.token_type ? s.token_type : 'bearer';
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: expiresIn,
    expires_at: expiresAt,
    token_type: tokenType,
  };
}

export type TurnstileResult =
  | { ok: true }
  | { ok: false; reason: 'rejected'; errorCodes: string[] }
  | { ok: false; reason: 'unavailable'; detail: 'timeout' | 'network' | 'http' | 'malformed' };

/** Cloudflare error codes are short kebab-case strings. Drop anything else. */
function safeErrorCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((code): code is string => typeof code === 'string' && /^[a-z0-9-]{1,64}$/.test(code))
    .slice(0, 5);
}

/**
 * Server-side Turnstile check. Success only when siteverify answers 2xx
 * with `success: true`. A timeout, network error, non-2xx, or bad JSON is
 * `unavailable`, which the handler turns into a refusal (fail closed).
 */
export async function verifyTurnstileToken(input: {
  token: string;
  secret: string;
  remoteIp: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<TurnstileResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? TURNSTILE_TIMEOUT_MS;
  const form = new URLSearchParams();
  form.set('secret', input.secret);
  form.set('response', input.token);
  if (input.remoteIp) form.set('remoteip', input.remoteIp);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, timeoutMs);
  });

  const call = (async (): Promise<TurnstileResult> => {
    let response: Response;
    try {
      response = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: controller.signal,
      });
    } catch {
      return { ok: false, reason: 'unavailable', detail: 'network' };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, reason: 'unavailable', detail: 'http' };
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, reason: 'unavailable', detail: 'malformed' };
    }
    if (!payload || typeof payload !== 'object') {
      return { ok: false, reason: 'unavailable', detail: 'malformed' };
    }
    const body = payload as { success?: unknown; 'error-codes'?: unknown };
    if (body.success === true) return { ok: true };
    return { ok: false, reason: 'rejected', errorCodes: safeErrorCodes(body['error-codes']) };
  })();
  // The losing branch of the race must not surface as an unhandled rejection.
  call.catch(() => {});

  try {
    const result = await Promise.race([call, timedOut]);
    if (result === 'timeout') {
      return { ok: false, reason: 'unavailable', detail: 'timeout' };
    }
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function readCaptchaToken(bodyText: string | null):
  | { ok: true; token: string }
  | { ok: false; outcome: GuestStartOutcome } {
  const size = validateBodySize(bodyText, GUEST_START_MAX_BODY_BYTES);
  if (!size.valid) {
    return { ok: false, outcome: fail(413, 'VALIDATION_ERROR', 'Request body too large') };
  }
  let parsed: unknown = {};
  if (bodyText) {
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return { ok: false, outcome: fail(400, 'VALIDATION_ERROR', 'Invalid JSON in request body') };
    }
  }
  const raw = parsed && typeof parsed === 'object'
    ? (parsed as { captchaToken?: unknown }).captchaToken
    : undefined;
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, outcome: fail(400, 'CAPTCHA_REQUIRED', 'Captcha token required') };
  }
  const token = raw.trim();
  if (token.length > CAPTCHA_TOKEN_MAX_LENGTH) {
    return { ok: false, outcome: fail(400, 'VALIDATION_ERROR', 'Captcha token too long') };
  }
  return { ok: true, token };
}

export async function handleGuestStart(
  req: Request,
  deps: GuestStartDeps,
): Promise<GuestStartOutcome> {
  const log = deps.log ?? silentLog;

  if (req.method !== 'POST') {
    return fail(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
  }

  // 1. Launch gate. Nothing else is read or verified while this is off.
  let enabled: boolean;
  try {
    enabled = await deps.isStartEnabled();
  } catch (error) {
    log.warn('Guest start config read failed', LOG_CONTEXT, {
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
    return fail(503, 'GUEST_START_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }
  if (enabled !== true) {
    return fail(404, 'GUEST_START_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }

  // 2. Secrets. Names only in logs.
  const secret = readGuestStartSecret(deps.env, TURNSTILE_SECRET_ENV);
  if (!secret) {
    log.error('Guest start secret missing', LOG_CONTEXT, { secret: TURNSTILE_SECRET_ENV });
    return fail(503, 'GUEST_START_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }
  const salt = readGuestStartIpSalt(deps.env);
  if (!salt) {
    log.error('Guest start secret missing or too short', LOG_CONTEXT, {
      secret: GUEST_START_IP_SALT_ENV,
    });
    return fail(503, 'GUEST_START_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }

  // 3. Body.
  const bodyText = await req.text().catch(() => null);
  const captcha = readCaptchaToken(bodyText);
  if (!captcha.ok) return captcha.outcome;

  // The per-IP limit needs a platform-set IP. Without one, refuse.
  const clientIp = extractClientIp(req);
  if (!clientIp) {
    log.warn('Guest start request has no client IP header', LOG_CONTEXT);
    return fail(503, 'GUEST_START_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }

  // 4. Turnstile. Verified before the rate limit so unverified traffic
  //    cannot use up the global cap.
  const turnstile = await verifyTurnstileToken({
    token: captcha.token,
    secret,
    remoteIp: clientIp,
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.turnstileTimeoutMs,
  });
  if (!turnstile.ok) {
    if (turnstile.reason === 'rejected') {
      log.info('Guest start captcha rejected', LOG_CONTEXT, {
        error_codes: turnstile.errorCodes,
      });
      return fail(403, 'CAPTCHA_FAILED', 'Captcha verification failed');
    }
    log.warn('Guest start captcha check unavailable', LOG_CONTEXT, {
      detail: turnstile.detail,
    });
    return fail(503, 'CAPTCHA_UNAVAILABLE', 'Captcha verification unavailable');
  }

  // 5. Rate limit + single-use ticket, in one locked RPC.
  const ticket = (deps.randomTicket ?? generateGuestStartTicket)();
  let reserve: GuestStartReserveResult;
  try {
    const [ipHash, ticketHash] = await Promise.all([
      hashRequestIp(clientIp, salt),
      hashGuestStartTicket(ticket),
    ]);
    reserve = await deps.reserveStart({
      ipHash,
      ticketHash,
      maxPerIp: GUEST_START_MAX_PER_IP_HOUR,
      maxGlobal: GUEST_START_MAX_GLOBAL_HOUR,
      ticketTtlSeconds: GUEST_START_TICKET_TTL_SECONDS,
    });
  } catch (error) {
    log.warn('Guest start reserve failed', LOG_CONTEXT, {
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
    return fail(503, 'GUEST_START_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }
  if (reserve === 'disabled') {
    return fail(404, 'GUEST_START_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }
  if (reserve === 'ip_limited' || reserve === 'global_limited') {
    log.info('Guest start rate limited', LOG_CONTEXT, { limit: reserve });
    return fail(429, 'GUEST_START_RATE_LIMITED', 'Too many guest sessions. Try again later.');
  }

  // 6. Session.
  try {
    const session = toGuestStartSession(await deps.createAnonymousSession(ticket));
    log.info('Guest session started', LOG_CONTEXT);
    return { ok: true, status: 200, session };
  } catch (error) {
    log.error('Guest session creation failed', LOG_CONTEXT, {
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
    return fail(502, 'GUEST_START_FAILED', 'Could not start a guest session');
  }
}
