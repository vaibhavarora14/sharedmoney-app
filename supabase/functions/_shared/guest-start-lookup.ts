/**
 * guest-start-lookup (#817): claim, lookup and ack for guest start recovery.
 *
 * POST { action: "claim",  installationProof, attemptId, attemptProofHash }
 *   → 200 { status: "claimed", claimWindow }
 * POST { action: "lookup", installationProof, attemptId, attemptProof, claimWindow }
 *   → 200 { status: "created", guestId, encryptedReceipt }
 *   | 200 { status: "not-created" } | 200 { status: "unknown" }
 * POST { action: "ack",    installationProof, attemptId, attemptProof, claimWindow }
 *   → 200 { status: "acked" } | 200 { status: "unknown" }
 *
 * Order: method → body (≤ 8 KB, JSON, action) → gates → secrets → client
 * IP → field validation → per-kind rate limit → best-effort prune →
 * action. Lookup and ack verify the claim window HMAC, then compare the
 * stored attempt proof hash in constant time (pure read) before any
 * mutating RPC; a mismatch answers unknown with zero writes.
 *
 * Gates: claim needs start_enabled and recovery_enabled (else 404).
 * lookup and ack need recovery_enabled only (else 503 RECOVERY_UNAVAILABLE),
 * so in-flight attempts still resolve after new creations stop.
 *
 * Pure module: no env reads at load, no Response objects. Logs carry
 * bounded enums only: never a proof, signature, key, IP, or token.
 */
import { extractClientIp, hashRequestIp } from './client-ip.ts';
import { readGuestStartIpSalt } from './guest-start.ts';
import {
  base64UrlDecode,
  type ClaimWindow,
  constantTimeEqualHex,
  type EncryptedReceipt,
  hashAttemptProof,
  hashInstallationProof,
  isHex64,
  parseClaimWindow,
  parseEncryptionMeta,
  RECEIPT_CIPHERTEXT_MAX_LENGTH,
  readClaimKeyRing,
  signClaimWindow,
  toEncryptedReceipt,
  verifyClaimWindow,
} from './guest-start-recovery.ts';
import { validateBodySize } from './validation.ts';

export const GUEST_START_LOOKUP_MAX_BODY_BYTES = 8 * 1024;

export const LOOKUP_LIMITS = {
  claim: { maxPerIp: 15, maxGlobal: 600 },
  lookup: { maxPerIp: 30, maxGlobal: 1200 },
  ack: { maxPerIp: 30, maxGlobal: 1200 },
} as const;

export type LookupAction = keyof typeof LOOKUP_LIMITS;

export type GuestStartLookupErrorCode =
  | 'METHOD_NOT_ALLOWED'
  | 'VALIDATION_ERROR'
  | 'GUEST_START_UNAVAILABLE'
  | 'RECOVERY_UNAVAILABLE'
  | 'GUEST_START_RATE_LIMITED';

export type GuestStartLookupBody =
  | { status: 'claimed'; claimWindow: ClaimWindow }
  | { status: 'created'; guestId: string; encryptedReceipt: EncryptedReceipt }
  | { status: 'not-created' }
  | { status: 'unknown' }
  | { status: 'acked' };

export type GuestStartLookupOutcome =
  | { ok: true; status: 200; body: GuestStartLookupBody }
  | { ok: false; status: number; code: GuestStartLookupErrorCode; message: string };

export type LookupLimitResult = 'ok' | 'ip_limited' | 'global_limited';

export type ResolveResult =
  | {
    status: 'created';
    guestUserId: string;
    receiptCiphertext: string;
    receiptNonce: string;
    encryptionMeta: unknown;
  }
  | { status: 'not-created' | 'unknown' | 'disabled' };

export type AckResult = 'acked' | 'unknown' | 'disabled';

interface Logger {
  info: (message: string, context?: string, data?: Record<string, unknown>) => void;
  warn: (message: string, context?: string, data?: Record<string, unknown>) => void;
  error: (message: string, context?: string, data?: Record<string, unknown>) => void;
}

export interface GuestStartLookupDeps {
  env: { get(key: string): string | undefined };
  /** public.guest_start_recovery_flags(). Throw on error. */
  readFlags: () => Promise<{ startEnabled: boolean; recoveryEnabled: boolean }>;
  /** public.check_guest_start_lookup_limit(). Throw on error. */
  checkLimit: (input: {
    kind: LookupAction;
    ipHash: string;
    maxPerIp: number;
    maxGlobal: number;
  }) => Promise<LookupLimitResult>;
  /** public.prune_guest_start_recoveries(), separate statement. Throw on error. */
  prune: () => Promise<void>;
  /** public.guest_start_recovery_now_ms(). Throw on error. */
  nowMs: () => Promise<number>;
  /** public.get_guest_start_recovery_meta() (pure read). Throw on error. */
  getMeta: (installationHash: string, attemptId: string) => Promise<string | null>;
  /** public.resolve_guest_start_recovery(). Throw on error. */
  resolve: (input: {
    installationHash: string;
    attemptId: string;
    claimIssuedAtMs: number;
    attemptProofHash: string;
  }) => Promise<ResolveResult>;
  /** public.ack_guest_start_attempt(). Throw on error. */
  ack: (input: {
    installationHash: string;
    attemptId: string;
    attemptProofHash: string;
  }) => Promise<AckResult>;
  log?: Logger;
}

const LOG_CONTEXT = 'guest-start-lookup';
const silentLog: Logger = { info: () => {}, warn: () => {}, error: () => {} };
const UNAVAILABLE = 'Guest start unavailable';
const RECOVERY_UNAVAILABLE = 'Guest start recovery unavailable';
const UNKNOWN: GuestStartLookupOutcome = { ok: true, status: 200, body: { status: 'unknown' } };

function fail(
  status: number,
  code: GuestStartLookupErrorCode,
  message: string,
): GuestStartLookupOutcome {
  return { ok: false, status, code, message };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : 'unknown';
}

/** Narrow check_guest_start_lookup_limit output. Unknown values throw. */
export function parseLookupLimitResult(value: unknown): LookupLimitResult {
  if (value === 'ok' || value === 'ip_limited' || value === 'global_limited') return value;
  throw new Error('Unexpected check_guest_start_lookup_limit result');
}

/** Narrow ack_guest_start_attempt output. Unknown values throw. */
export function parseAckResult(value: unknown): AckResult {
  if (value === 'acked' || value === 'unknown' || value === 'disabled') return value;
  throw new Error('Unexpected ack_guest_start_attempt result');
}

/** Narrow guest_start_recovery_flags output. Anything malformed throws. */
export function parseRecoveryFlags(value: unknown): { startEnabled: boolean; recoveryEnabled: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Unexpected guest_start_recovery_flags result');
  }
  const v = value as Record<string, unknown>;
  if (typeof v.start_enabled !== 'boolean' || typeof v.recovery_enabled !== 'boolean') {
    throw new Error('Unexpected guest_start_recovery_flags result');
  }
  return { startEnabled: v.start_enabled, recoveryEnabled: v.recovery_enabled };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Narrow resolve_guest_start_recovery output. Unknown shapes throw. */
export function parseResolveResult(value: unknown): ResolveResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Unexpected resolve_guest_start_recovery result');
  }
  const v = value as Record<string, unknown>;
  if (v.status === 'not-created' || v.status === 'unknown' || v.status === 'disabled') {
    return { status: v.status };
  }
  if (
    v.status === 'created' && typeof v.guest_user_id === 'string' &&
    typeof v.receipt_ciphertext === 'string' && typeof v.receipt_nonce === 'string'
  ) {
    return {
      status: 'created',
      guestUserId: v.guest_user_id,
      receiptCiphertext: v.receipt_ciphertext,
      receiptNonce: v.receipt_nonce,
      encryptionMeta: v.encryption_meta,
    };
  }
  throw new Error('Unexpected resolve_guest_start_recovery result');
}

/** Stored receipt → response envelope, or null if anything is malformed. */
function toEnvelope(result: Extract<ResolveResult, { status: 'created' }>): EncryptedReceipt | null {
  const meta = parseEncryptionMeta(result.encryptionMeta);
  const nonce = base64UrlDecode(result.receiptNonce);
  const ct = base64UrlDecode(result.receiptCiphertext);
  if (
    !meta || !nonce || nonce.length !== 12 || !ct || ct.length < 17 ||
    result.receiptCiphertext.length > RECEIPT_CIPHERTEXT_MAX_LENGTH || !UUID.test(result.guestUserId)
  ) {
    return null;
  }
  return toEncryptedReceipt({ ciphertext: result.receiptCiphertext, nonce: result.receiptNonce, meta });
}

type ParsedRequest =
  | { action: 'claim'; installationProof: string; attemptId: string; attemptProofHash: string }
  | {
    action: 'lookup' | 'ack';
    installationProof: string;
    attemptId: string;
    attemptProof: string;
    claimWindow: ClaimWindow;
  };

function parseFields(action: LookupAction, body: Record<string, unknown>): ParsedRequest | null {
  if (!isHex64(body.installationProof) || !isHex64(body.attemptId)) return null;
  if (action === 'claim') {
    if (!isHex64(body.attemptProofHash)) return null;
    return {
      action,
      installationProof: body.installationProof,
      attemptId: body.attemptId,
      attemptProofHash: body.attemptProofHash,
    };
  }
  const claimWindow = parseClaimWindow(body.claimWindow);
  if (!isHex64(body.attemptProof) || !claimWindow) return null;
  return {
    action,
    installationProof: body.installationProof,
    attemptId: body.attemptId,
    attemptProof: body.attemptProof,
    claimWindow,
  };
}

export async function handleGuestStartLookup(
  req: Request,
  deps: GuestStartLookupDeps,
): Promise<GuestStartLookupOutcome> {
  const log = deps.log ?? silentLog;

  if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');

  // 1. Body: size, JSON object, explicit action.
  const bodyText = await req.text().catch(() => null);
  if (!validateBodySize(bodyText, GUEST_START_LOOKUP_MAX_BODY_BYTES).valid) {
    return fail(413, 'VALIDATION_ERROR', 'Request body too large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText ?? '');
  } catch {
    return fail(400, 'VALIDATION_ERROR', 'Invalid JSON in request body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail(400, 'VALIDATION_ERROR', 'Invalid request body');
  }
  const body = parsed as Record<string, unknown>;
  const action = body.action;
  if (action !== 'claim' && action !== 'lookup' && action !== 'ack') {
    return fail(400, 'VALIDATION_ERROR', 'Invalid action');
  }

  // 2. Gates.
  let flags: { startEnabled: boolean; recoveryEnabled: boolean };
  try {
    flags = await deps.readFlags();
  } catch (error) {
    log.warn('Recovery config read failed', LOG_CONTEXT, { action, error: errorDetail(error) });
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }
  if (action === 'claim') {
    if (flags.startEnabled !== true || flags.recoveryEnabled !== true) {
      return fail(404, 'GUEST_START_UNAVAILABLE', UNAVAILABLE);
    }
  } else if (flags.recoveryEnabled !== true) {
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }

  // 3. Secrets (names only in logs) and the platform-set client IP.
  const ring = await readClaimKeyRing(deps.env).catch(() => null);
  if (!ring) {
    log.error('Recovery secret missing or invalid', LOG_CONTEXT, {
      secret: 'GUEST_START_RECOVERY_CLAIM_KEY',
    });
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }
  const salt = readGuestStartIpSalt(deps.env);
  if (!salt) {
    log.error('Recovery secret missing or too short', LOG_CONTEXT, { secret: 'GUEST_START_IP_SALT' });
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }
  const clientIp = extractClientIp(req);
  if (!clientIp) {
    log.warn('Recovery request has no client IP header', LOG_CONTEXT, { action });
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }

  // 4. Fields.
  const request = parseFields(action, body);
  if (!request) return fail(400, 'VALIDATION_ERROR', 'Invalid request');

  // 5. Rate limit, counted per action kind and separate from creation caps.
  try {
    const limit = await deps.checkLimit({
      kind: action,
      ipHash: await hashRequestIp(clientIp, salt),
      ...LOOKUP_LIMITS[action],
    });
    if (limit !== 'ok') {
      log.info('Recovery rate limited', LOG_CONTEXT, { action, limit });
      return fail(429, 'GUEST_START_RATE_LIMITED', 'Too many requests. Try again later.');
    }
  } catch (error) {
    log.warn('Recovery rate limit check failed', LOG_CONTEXT, { action, error: errorDetail(error) });
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }

  // 6. Opportunistic retention prune, its own statement. Never blocks.
  try {
    await deps.prune();
  } catch (error) {
    log.warn('Recovery prune failed', LOG_CONTEXT, { error: errorDetail(error) });
  }

  const installationHash = await hashInstallationProof(request.installationProof);

  // 7a. Claim: sign a window with Postgres now(). No row is written.
  if (request.action === 'claim') {
    try {
      const issuedAt = await deps.nowMs();
      const claimWindow = await signClaimWindow(ring, {
        installationHash,
        attemptId: request.attemptId,
        attemptProofHash: request.attemptProofHash,
      }, issuedAt);
      log.info('Recovery claim issued', LOG_CONTEXT, { action });
      return { ok: true, status: 200, body: { status: 'claimed', claimWindow } };
    } catch (error) {
      log.warn('Recovery claim failed', LOG_CONTEXT, { error: errorDetail(error) });
      return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
    }
  }

  // 7b. Lookup / ack: signature, then constant-time proof check, then RPC.
  const attemptProofHash = await hashAttemptProof(request.attemptProof);
  const binding = { installationHash, attemptId: request.attemptId, attemptProofHash };
  if (!(await verifyClaimWindow(ring, request.claimWindow, binding))) {
    log.info('Recovery request refused', LOG_CONTEXT, { action, reason: 'signature' });
    return UNKNOWN;
  }
  let stored: string | null;
  try {
    stored = await deps.getMeta(installationHash, request.attemptId);
  } catch (error) {
    log.warn('Recovery meta read failed', LOG_CONTEXT, { action, error: errorDetail(error) });
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }
  if (stored !== null && !constantTimeEqualHex(stored, attemptProofHash)) {
    log.info('Recovery request refused', LOG_CONTEXT, { action, reason: 'proof' });
    return UNKNOWN;
  }

  if (request.action === 'ack') {
    let result: AckResult;
    try {
      result = await deps.ack(binding);
    } catch (error) {
      log.warn('Recovery ack failed', LOG_CONTEXT, { error: errorDetail(error) });
      return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
    }
    if (result === 'disabled') return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
    log.info('Recovery ack', LOG_CONTEXT, { outcome: result });
    return result === 'acked' ? { ok: true, status: 200, body: { status: 'acked' } } : UNKNOWN;
  }

  let result: ResolveResult;
  try {
    result = await deps.resolve({
      ...binding,
      claimIssuedAtMs: request.claimWindow.issuedAt,
    });
  } catch (error) {
    log.warn('Recovery lookup failed', LOG_CONTEXT, { error: errorDetail(error) });
    return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  }
  if (result.status === 'disabled') return fail(503, 'RECOVERY_UNAVAILABLE', RECOVERY_UNAVAILABLE);
  log.info('Recovery lookup', LOG_CONTEXT, { outcome: result.status });
  if (result.status === 'created') {
    const encryptedReceipt = toEnvelope(result);
    if (!encryptedReceipt) {
      log.error('Recovery receipt malformed', LOG_CONTEXT);
      return UNKNOWN;
    }
    return {
      ok: true,
      status: 200,
      body: { status: 'created', guestId: result.guestUserId, encryptedReceipt },
    };
  }
  return { ok: true, status: 200, body: { status: result.status } };
}
