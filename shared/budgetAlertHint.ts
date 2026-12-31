/**
 * Budget alert hint format and the on-device verification rule (#828),
 * shared by edge functions (signing tests) and the app (verifier).
 *
 * A budget alert payload carries only:
 * - `event_type`: "budget_update"
 * - `nonce`: 16 random bytes, unpadded base64url (22 characters)
 * - `exp`: Unix seconds as a strict decimal string, send time + 3600
 * - `sig`: first 16 bytes of
 *   HMAC-SHA256(hint_secret, "budget_update_v1\0" || nonce || "\0" || exp),
 *   unpadded base64url (22 characters)
 *
 * Pure TypeScript with no platform crypto, so the same code runs in Deno,
 * Node and Hermes. Every failure path returns a rejection; callers drop the
 * alert silently on any rejection or thrown error.
 */

export const BUDGET_ALERT_EVENT_TYPE = "budget_update";
export const BUDGET_ALERT_SIG_DOMAIN = "budget_update_v1";
export const BUDGET_ALERT_HINT_TTL_SECONDS = 3600;
/** 120-second clock-skew ceiling over the 3600-second TTL. */
export const BUDGET_ALERT_MAX_FUTURE_SECONDS = 3720;
export const BUDGET_ALERT_SEEN_NONCES_CAP = 512;
export const BUDGET_ALERT_HINT_SECRET_BYTES = 32;
export const BUDGET_ALERT_TOKEN_BYTES = 16;
export const BUDGET_ALERT_TOKEN_CHARS = 22;

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function b64urlValue(code: number): number {
  if (code >= 65 && code <= 90) return code - 65; // A-Z
  if (code >= 97 && code <= 122) return code - 71; // a-z
  if (code >= 48 && code <= 57) return code + 4; // 0-9
  if (code === 45) return 62; // -
  if (code === 95) return 63; // _
  return -1;
}

/** Unpadded base64url (RFC 4648 section 5) of any byte array. */
export function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63] + B64URL[(n >> 6) & 63] + B64URL[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63] + B64URL[(n >> 6) & 63];
  }
  return out;
}

/**
 * Strict decode of a 22-character unpadded base64url string to 16 bytes.
 * Rejects any other length, padding, characters outside the URL-safe
 * alphabet and non-zero unused trailing bits.
 */
export function decodeBase64UrlToken(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length !== BUDGET_ALERT_TOKEN_CHARS) return null;
  const out = new Uint8Array(BUDGET_ALERT_TOKEN_BYTES);
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < value.length; i++) {
    const v = b64urlValue(value.charCodeAt(i));
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  // 22 * 6 = 132 bits = 16 bytes + 4 unused bits, which must be zero.
  if (o !== BUDGET_ALERT_TOKEN_BYTES || bits !== 4 || acc !== 0) return null;
  return out;
}

/** Strict `exp`: a string of ASCII digits, no leading zeros, safe integer. */
export function parseStrictExp(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 16) return null;
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function asciiBytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c > 0x7f) throw new Error("non-ascii");
    out[i] = c;
  }
  return out;
}

/** `"budget_update_v1\0" || nonce || "\0" || exp` as bytes. */
export function budgetAlertSigMessage(nonce: string, exp: number): Uint8Array {
  if (!Number.isSafeInteger(exp) || exp < 0) throw new Error("invalid exp");
  return asciiBytes(`${BUDGET_ALERT_SIG_DOMAIN}\0${nonce}\0${String(exp)}`);
}

// ---------------------------------------------------------------------------
// SHA-256 / HMAC-SHA256 (FIPS 180-4, RFC 2104)
// ---------------------------------------------------------------------------

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256(data: Uint8Array): Uint8Array {
  const bitLength = data.length * 8;
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]);
  return out;
}

export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? sha256(key) : key);
  const inner = new Uint8Array(64 + message.length);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    inner[i] = block[i] ^ 0x36;
    outer[i] = block[i] ^ 0x5c;
  }
  inner.set(message, 64);
  outer.set(sha256(inner), 64);
  return sha256(outer);
}

/** Expected `sig` for a nonce and exp under one installation's hint secret. */
export function computeBudgetAlertSig(hintSecret: Uint8Array, nonce: string, exp: number): string {
  return encodeBase64Url(hmacSha256(hintSecret, budgetAlertSigMessage(nonce, exp)).subarray(0, 16));
}

/** Compares two byte arrays without an early exit on the first difference. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Remote verification rule
// ---------------------------------------------------------------------------

/** `nonce -> exp` for alerts already accepted on this phone. */
export type SeenNonces = Readonly<Record<string, number>>;

export type BudgetAlertRejectReason =
  | "malformed"
  | "no_secret"
  | "expired"
  | "too_far_ahead"
  | "bad_sig"
  | "replay"
  | "full"
  | "error";

export type BudgetAlertVerifyResult =
  | { accept: true; nonce: string; exp: number; seenNonces: Record<string, number> }
  | { accept: false; reason: BudgetAlertRejectReason };

export interface BudgetAlertVerifierState {
  /** 32-byte secret for the current binding, or null after a wipe. */
  hintSecret: Uint8Array | null;
  seenNonces: SeenNonces | null;
}

function readSeenNonces(value: SeenNonces | null): Map<string, number> | null {
  const map = new Map<string, number>();
  if (value === null) return map;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  for (const key of Object.keys(value)) {
    const exp = (value as Record<string, unknown>)[key];
    if (typeof exp !== "number" || !Number.isSafeInteger(exp)) return null;
    map.set(key, exp);
  }
  return map;
}

function verify(payload: unknown, state: BudgetAlertVerifierState, now: number): BudgetAlertVerifyResult {
  if (!Number.isSafeInteger(now) || now < 0) return { accept: false, reason: "error" };
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return { accept: false, reason: "malformed" };
  }
  const data = payload as Record<string, unknown>;

  // 1. Shape.
  if (data.event_type !== BUDGET_ALERT_EVENT_TYPE) return { accept: false, reason: "malformed" };
  const nonce = data.nonce;
  const sig = data.sig;
  const nonceBytes = decodeBase64UrlToken(nonce);
  const sigBytes = decodeBase64UrlToken(sig);
  const exp = parseStrictExp(data.exp);
  if (!nonceBytes || !sigBytes || exp === null || typeof nonce !== "string") {
    return { accept: false, reason: "malformed" };
  }

  // 2. Secret present.
  const secret = state.hintSecret;
  if (!(secret instanceof Uint8Array) || secret.length !== BUDGET_ALERT_HINT_SECRET_BYTES) {
    return { accept: false, reason: "no_secret" };
  }

  // 3. Time window.
  if (now > exp) return { accept: false, reason: "expired" };
  if (exp > now + BUDGET_ALERT_MAX_FUTURE_SECONDS) return { accept: false, reason: "too_far_ahead" };

  // 4. Signature.
  const expected = hmacSha256(secret, budgetAlertSigMessage(nonce, exp)).subarray(0, 16);
  if (!timingSafeEqual(expected, sigBytes)) return { accept: false, reason: "bad_sig" };

  // 5. Replay, checked before pruning so a clock moved backwards still blocks.
  const seen = readSeenNonces(state.seenNonces);
  if (!seen) return { accept: false, reason: "error" };
  if (seen.has(nonce)) return { accept: false, reason: "replay" };

  // 6. Prune expired entries; fail closed when still full.
  for (const [key, keyExp] of seen) {
    if (keyExp < now) seen.delete(key);
  }
  if (seen.size >= BUDGET_ALERT_SEEN_NONCES_CAP) return { accept: false, reason: "full" };

  const next: Record<string, number> = {};
  for (const [key, keyExp] of seen) next[key] = keyExp;
  next[nonce] = exp;
  return { accept: true, nonce, exp, seenNonces: next };
}

/**
 * Runs the remote verification rule (steps 1-6). On accept, the caller must
 * persist the returned `seenNonces` before posting the local notification.
 * Never throws: any unexpected error is a rejection.
 */
export function verifyBudgetAlertHint(
  payload: unknown,
  state: BudgetAlertVerifierState,
  nowSeconds: number,
): BudgetAlertVerifyResult {
  try {
    return verify(payload, state, nowSeconds);
  } catch {
    return { accept: false, reason: "error" };
  }
}
