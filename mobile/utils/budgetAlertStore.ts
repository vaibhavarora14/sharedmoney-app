/**
 * Budget alert local state (#828): identity file shape, the revoke queue and
 * the typed view of the `BudgetAlertStore` native module.
 *
 * All reads and writes go through the native module; nothing here touches
 * files directly. Every function is synchronous so callers can finish a wipe
 * or a read-modify-write before awaiting anything.
 */

import { encodeBase64Url } from "./budgetAlertHint";

export const BUDGET_ALERT_IDENTITY_VERSION = 1;
export const BUDGET_ALERT_PENDING_REVOKE_CAP = 5;
export const BUDGET_ALERT_REVOKE_BASE_BACKOFF_MS = 30_000;
export const BUDGET_ALERT_REVOKE_MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
/** Identifier prefix of locally posted budget notifications (both platforms). */
export const BUDGET_ALERT_NOTIFICATION_PREFIX = "budget_update:";
export const BUDGET_ALERT_TITLE = "Budget update";
export const BUDGET_ALERT_TEXT = "Open the app to check the latest status.";

export type NativeReadStatus = "ok" | "missing" | "unreadable";
export type RecordNonceResult = "ok" | "changed" | "replay" | "full" | "error";

/** Synchronous functions exported by the local `BudgetAlertStore` module. */
export interface BudgetAlertNative {
  readIdentity(): { status: NativeReadStatus; json: string | null };
  writeIdentity(json: string): boolean;
  currentEpoch(): number;
  /** Clears hint secret and seen nonces, raises the epoch, cancels budget banners. */
  wipe(): number;
  writeHintSecret(secret: string, expectedEpoch: number): boolean;
  hasHintSecret(): boolean;
  readVerification(): {
    status: NativeReadStatus;
    hintSecret: string | null;
    seenNonces: Record<string, number> | null;
  };
  recordNonce(secret: string, nonce: string, exp: number, now: number): RecordNonceResult;
  cancelBudgetNotifications(): void;
}

export interface PendingRevoke {
  installation_id: string;
  installation_key: string;
  seq: number;
  /** `bound_account_marker` at the time the revoke was queued. */
  marker: string | null;
  attempts: number;
  next_attempt_at: number;
  queued_at: number;
}

export interface BudgetAlertIdentity {
  v: number;
  installation_id: string;
  installation_key: string;
  next_seq: number;
  push_token: string | null;
  bound_account_marker: string | null;
  local_session_epoch: number;
  last_confirmed_at: number | null;
  pending_revokes: PendingRevoke[];
}

export type IdentityRead =
  | { status: "ok"; identity: BudgetAlertIdentity }
  /** No installation yet. Marker, epoch and queued revokes that survived are kept. */
  | { status: "missing"; carry: IdentityCarry }
  | { status: "unreadable" };

export interface IdentityCarry {
  bound_account_marker: string | null;
  local_session_epoch: number;
  pending_revokes: PendingRevoke[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parsePendingRevoke(value: unknown): PendingRevoke | null {
  if (!isObject(value)) return null;
  const { installation_id, installation_key, seq, marker, attempts, next_attempt_at, queued_at } = value;
  if (typeof installation_id !== "string" || !UUID_RE.test(installation_id)) return null;
  if (typeof installation_key !== "string" || !KEY_RE.test(installation_key)) return null;
  if (!isNonNegativeInt(seq) || seq < 1) return null;
  if (marker !== null && typeof marker !== "string") return null;
  return {
    installation_id,
    installation_key,
    seq,
    marker,
    attempts: isNonNegativeInt(attempts) ? attempts : 0,
    next_attempt_at: isNonNegativeInt(next_attempt_at) ? next_attempt_at : 0,
    queued_at: isNonNegativeInt(queued_at) ? queued_at : 0,
  };
}

/** Parses the identity file contents returned by `readIdentity`. */
export function parseIdentity(read: { status: NativeReadStatus; json: string | null }): IdentityRead {
  if (read.status === "unreadable") return { status: "unreadable" };
  if (read.status === "missing" || read.json === null) {
    return { status: "missing", carry: { bound_account_marker: null, local_session_epoch: 0, pending_revokes: [] } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.json);
  } catch {
    return { status: "unreadable" };
  }
  if (!isObject(parsed)) return { status: "unreadable" };

  const pending = Array.isArray(parsed.pending_revokes)
    ? parsed.pending_revokes.map(parsePendingRevoke).filter((entry): entry is PendingRevoke => entry !== null)
    : [];
  const marker = typeof parsed.bound_account_marker === "string" ? parsed.bound_account_marker : null;
  const epoch = isNonNegativeInt(parsed.local_session_epoch) ? parsed.local_session_epoch : 0;
  const carry: IdentityCarry = { bound_account_marker: marker, local_session_epoch: epoch, pending_revokes: pending };

  const { installation_id, installation_key, next_seq } = parsed;
  if (
    typeof installation_id !== "string" || !UUID_RE.test(installation_id) ||
    typeof installation_key !== "string" || !KEY_RE.test(installation_key) ||
    !isNonNegativeInt(next_seq) || next_seq < 1
  ) {
    // A wipe before any installation existed leaves only the epoch behind.
    return { status: "missing", carry };
  }
  return {
    status: "ok",
    identity: {
      v: BUDGET_ALERT_IDENTITY_VERSION,
      installation_id,
      installation_key,
      next_seq,
      push_token: typeof parsed.push_token === "string" ? parsed.push_token : null,
      bound_account_marker: marker,
      local_session_epoch: epoch,
      last_confirmed_at: isNonNegativeInt(parsed.last_confirmed_at) ? parsed.last_confirmed_at : null,
      pending_revokes: pending,
    },
  };
}

export function serializeIdentity(identity: BudgetAlertIdentity): string {
  return JSON.stringify(identity);
}

export interface IdentityRandomness {
  randomUUID: () => string;
  randomBytes: (count: number) => Uint8Array;
}

/** A fresh installation, keeping the carried marker, epoch and revoke queue. */
export function createIdentity(random: IdentityRandomness, carry: IdentityCarry): BudgetAlertIdentity {
  const installationId = random.randomUUID().toLowerCase();
  const keyBytes = random.randomBytes(32);
  if (!UUID_RE.test(installationId) || keyBytes.length !== 32) {
    throw new Error("Unable to create a budget alert installation");
  }
  return {
    v: BUDGET_ALERT_IDENTITY_VERSION,
    installation_id: installationId,
    installation_key: encodeBase64Url(keyBytes),
    next_seq: 1,
    push_token: null,
    bound_account_marker: carry.bound_account_marker,
    local_session_epoch: carry.local_session_epoch,
    last_confirmed_at: null,
    pending_revokes: carry.pending_revokes.slice(),
  };
}

/**
 * Adds a revoke, collapsing by installation (highest `seq` wins) and keeping
 * at most five distinct installations, dropping the oldest.
 */
export function enqueueRevoke(queue: readonly PendingRevoke[], entry: PendingRevoke): PendingRevoke[] {
  const byInstallation = new Map<string, PendingRevoke>();
  for (const item of [...queue, entry]) {
    const existing = byInstallation.get(item.installation_id);
    if (!existing || item.seq >= existing.seq) byInstallation.set(item.installation_id, item);
  }
  const collapsed = [...byInstallation.values()].sort((a, b) => a.queued_at - b.queued_at);
  return collapsed.slice(Math.max(0, collapsed.length - BUDGET_ALERT_PENDING_REVOKE_CAP));
}

export function revokeBackoffMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 20));
  return Math.min(BUDGET_ALERT_REVOKE_BASE_BACKOFF_MS * 2 ** exponent, BUDGET_ALERT_REVOKE_MAX_BACKOFF_MS);
}

const STANDARD_B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Strict decode of the server's hint secret: standard base64 with padding,
 * exactly 44 characters, 32 bytes, zero unused trailing bits.
 */
export function decodeHintSecret(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length !== 44 || value[43] !== "=" || value[42] === "=") return null;
  const out = new Uint8Array(32);
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (let i = 0; i < 43; i++) {
    const v = STANDARD_B64.indexOf(value[i]);
    if (v < 0) return null;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
    buffer &= (1 << bits) - 1;
  }
  if (index !== 32 || buffer !== 0) return null;
  return out;
}
