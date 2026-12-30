/**
 * Guest start recovery (#817): shared server helpers.
 *
 * - Domain-separated SHA-256 of the installation and attempt proofs. The
 *   server stores and compares hashes only.
 * - Claim window: { issuedAt, keyId, sig } where issuedAt is Postgres now()
 *   in integer epoch milliseconds and sig is HMAC-SHA256 over
 *   "claim:v1:" keyId ":" installation_hash ":" attemptId ":"
 *   attempt_proof_hash ":" issuedAt. Verified with crypto.subtle.verify
 *   (constant time).
 * - Receipt encryption to the client's per-attempt ECDH P-256 public key:
 *   ephemeral server key → ECDH → HKDF-SHA-256 → AES-256-GCM with
 *   AAD = installation_hash ":" attempt_id ":" guest_user_id. The ephemeral
 *   private key is never exported, so the server cannot decrypt afterwards.
 *
 * Pure module: no env reads at load and no network. Never log a proof, a
 * claim secret, a signature, a key, or a session token.
 */

export const GUEST_START_RECOVERY_CLAIM_KEY_ENV = 'GUEST_START_RECOVERY_CLAIM_KEY';
export const INSTALLATION_HASH_DOMAIN = 'sharedmoney:guest-start-recovery:install:v1:';
export const ATTEMPT_PROOF_HASH_DOMAIN = 'sharedmoney:guest-start-recovery:attempt:v1:';
export const RECEIPT_HKDF_INFO = 'sharedmoney:guest-start-recovery:receipt:v1';
export const RECEIPT_ALG = 'ECDH-P256+HKDF-SHA256+A256GCM';
export const RECEIPT_VERSION = 1;
export const CLAIM_KEY_SECRET_MIN_LENGTH = 32;
/** Same bound as the receipt_ciphertext column check. */
export const RECEIPT_CIPHERTEXT_MAX_LENGTH = 8192;
/** DER SPKI of an uncompressed P-256 point is always 91 bytes. */
const P256_SPKI_BYTES = 91;
/** Uncompressed P-256 point: 0x04 || X || Y. */
const P256_RAW_BYTES = 65;

const HEX64 = /^[0-9a-f]{64}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
/** HMAC-SHA256 is 32 bytes: 43 unpadded base64url characters. */
const SIG_B64URL = /^[A-Za-z0-9_-]{43}$/;

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX64.test(value);
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function base64UrlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const b of view) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Strict unpadded base64url. Returns null on anything else. */
export function base64UrlDecode(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== 'string' || !value || !B64URL.test(value) || value.length % 4 === 1) {
    return null;
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    // Reject non-canonical encodings (stray bits in the last character).
    if (base64UrlEncode(out) !== value) return null;
    return out;
  } catch {
    return null;
  }
}

async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** SHA-256(domain || installationProof hex), as lowercase hex. */
export function hashInstallationProof(installationProof: string): Promise<string> {
  return sha256Hex(INSTALLATION_HASH_DOMAIN + installationProof);
}

/** SHA-256(domain || attemptProof hex), as lowercase hex. */
export function hashAttemptProof(attemptProof: string): Promise<string> {
  return sha256Hex(ATTEMPT_PROOF_HASH_DOMAIN + attemptProof);
}

/**
 * Constant-time comparison of two 64-character lowercase hex digests.
 * Any malformed input compares unequal (after the same amount of work).
 */
export function constantTimeEqualHex(a: unknown, b: unknown): boolean {
  const left = typeof a === 'string' ? a : '';
  const right = typeof b === 'string' ? b : '';
  let diff = left.length === 64 && right.length === 64 ? 0 : 1;
  for (let i = 0; i < 64; i += 1) {
    diff |= (left.charCodeAt(i) | 0) ^ (right.charCodeAt(i) | 0);
  }
  return diff === 0 && HEX64.test(left) && HEX64.test(right);
}

// ---------------------------------------------------------------------------
// Claim keys
// ---------------------------------------------------------------------------

export interface ClaimKey {
  keyId: string;
  key: CryptoKey;
}

export interface ClaimKeyRing {
  /** Signs new claim windows. */
  active: ClaimKey;
  /** Verifies: the active key plus retired keys kept for rotation. */
  byId: Map<string, ClaimKey>;
}

/**
 * Parse GUEST_START_RECOVERY_CLAIM_KEY: comma-separated `keyId:secret`
 * entries. The first entry signs; the others only verify (keep the previous
 * key for at least 24 hours after rotation). Any malformed entry, short
 * secret, or duplicate keyId makes the whole value invalid (null), which
 * the handlers treat as a missing secret (503, fail closed).
 */
export async function readClaimKeyRing(
  env: { get(key: string): string | undefined },
): Promise<ClaimKeyRing | null> {
  const raw = env.get(GUEST_START_RECOVERY_CLAIM_KEY_ENV)?.trim();
  if (!raw) return null;
  const entries = raw.split(',').map((part) => part.trim());
  const byId = new Map<string, ClaimKey>();
  let active: ClaimKey | null = null;
  for (const entry of entries) {
    const sep = entry.indexOf(':');
    if (sep <= 0) return null;
    const keyId = entry.slice(0, sep);
    const secret = entry.slice(sep + 1);
    if (!KEY_ID.test(keyId) || secret.length < CLAIM_KEY_SECRET_MIN_LENGTH) return null;
    if (byId.has(keyId)) return null;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    );
    const claimKey = { keyId, key };
    byId.set(keyId, claimKey);
    active ??= claimKey;
  }
  return active ? { active, byId } : null;
}

// ---------------------------------------------------------------------------
// Claim window
// ---------------------------------------------------------------------------

export interface ClaimWindow {
  issuedAt: number;
  keyId: string;
  sig: string;
}

export interface ClaimBinding {
  installationHash: string;
  attemptId: string;
  attemptProofHash: string;
}

export function claimWindowMessage(
  keyId: string,
  binding: ClaimBinding,
  issuedAt: number,
): string {
  return `claim:v1:${keyId}:${binding.installationHash}:${binding.attemptId}:${binding.attemptProofHash}:${issuedAt}`;
}

/** Shape check only. A valid shape still needs verifyClaimWindow. */
export function parseClaimWindow(value: unknown): ClaimWindow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const { issuedAt, keyId, sig } = v;
  if (
    typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt) || issuedAt <= 0
  ) return null;
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) return null;
  if (typeof sig !== 'string' || !SIG_B64URL.test(sig)) return null;
  return { issuedAt, keyId, sig };
}

export async function signClaimWindow(
  ring: ClaimKeyRing,
  binding: ClaimBinding,
  issuedAt: number,
): Promise<ClaimWindow> {
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) {
    throw new Error('Invalid claim issue time');
  }
  const { keyId, key } = ring.active;
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(claimWindowMessage(keyId, binding, issuedAt)),
  );
  return { issuedAt, keyId, sig: base64UrlEncode(mac) };
}

/** Constant-time HMAC check. Unknown keyId or bad signature → false. */
export async function verifyClaimWindow(
  ring: ClaimKeyRing,
  window: ClaimWindow,
  binding: ClaimBinding,
): Promise<boolean> {
  const claimKey = ring.byId.get(window.keyId);
  const sig = base64UrlDecode(window.sig);
  if (!claimKey || !sig || sig.length !== 32) return false;
  try {
    return await crypto.subtle.verify(
      'HMAC',
      claimKey.key,
      sig,
      new TextEncoder().encode(claimWindowMessage(window.keyId, binding, window.issuedAt)),
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Receipt encryption
// ---------------------------------------------------------------------------

/**
 * Import the client's SPKI public key. Must be a 91-byte P-256 ECDH key;
 * importKey validates the curve and that the point is on it.
 */
export async function importWrappingPublicKey(value: unknown): Promise<CryptoKey | null> {
  const spki = base64UrlDecode(value);
  if (!spki || spki.length !== P256_SPKI_BYTES) return null;
  try {
    const key = await crypto.subtle.importKey(
      'spki',
      spki,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      [],
    );
    const algorithm = key.algorithm as EcKeyAlgorithm;
    if (key.type !== 'public' || algorithm.name !== 'ECDH' || algorithm.namedCurve !== 'P-256') {
      return null;
    }
    return key;
  } catch {
    return null;
  }
}

export function receiptAad(
  installationHash: string,
  attemptId: string,
  guestUserId: string,
): string {
  return `${installationHash}:${attemptId}:${guestUserId}`;
}

export interface ReceiptPlaintext {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number | null;
  token_type: string;
  guest_user_id: string;
}

export interface EncryptionMeta {
  v: 1;
  alg: typeof RECEIPT_ALG;
  /** Server ephemeral public key, raw uncompressed point, base64url. */
  epk: string;
  /** HKDF salt, 32 random bytes, base64url. */
  salt: string;
}

export interface StoredReceipt {
  ciphertext: string;
  /** 12-byte AES-GCM nonce, base64url (16 characters). */
  nonce: string;
  meta: EncryptionMeta;
}

/** Response envelope: everything the client needs to decrypt. */
export interface EncryptedReceipt {
  v: 1;
  alg: typeof RECEIPT_ALG;
  epk: string;
  salt: string;
  nonce: string;
  ct: string;
}

async function deriveReceiptKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  salt: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: new TextEncoder().encode(RECEIPT_HKDF_INFO),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
}

/**
 * Encrypt the session receipt to the client's public key. The ephemeral
 * private key is non-extractable and dropped when this returns.
 */
export async function encryptReceipt(input: {
  wrappingPublicKey: CryptoKey;
  installationHash: string;
  attemptId: string;
  plaintext: ReceiptPlaintext;
}): Promise<StoredReceipt> {
  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  ) as CryptoKeyPair;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveReceiptKey(ephemeral.privateKey, input.wrappingPublicKey, salt);
  const aad = new TextEncoder().encode(
    receiptAad(input.installationHash, input.attemptId, input.plaintext.guest_user_id),
  );
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
    aesKey,
    new TextEncoder().encode(JSON.stringify(input.plaintext)),
  );
  const epk = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  if (epk.length !== P256_RAW_BYTES) throw new Error('Unexpected ephemeral key length');
  const ct = base64UrlEncode(ciphertext);
  if (ct.length > RECEIPT_CIPHERTEXT_MAX_LENGTH) throw new Error('Receipt too large');
  return {
    ciphertext: ct,
    nonce: base64UrlEncode(nonce),
    meta: { v: RECEIPT_VERSION, alg: RECEIPT_ALG, epk: base64UrlEncode(epk), salt: base64UrlEncode(salt) },
  };
}

/** Validate a stored encryption_meta object read back from the database. */
export function parseEncryptionMeta(value: unknown): EncryptionMeta | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const m = value as Record<string, unknown>;
  if (m.v !== RECEIPT_VERSION || m.alg !== RECEIPT_ALG) return null;
  const epk = base64UrlDecode(m.epk);
  const salt = base64UrlDecode(m.salt);
  if (!epk || epk.length !== P256_RAW_BYTES || !salt || salt.length !== 32) return null;
  return { v: RECEIPT_VERSION, alg: RECEIPT_ALG, epk: m.epk as string, salt: m.salt as string };
}

export function toEncryptedReceipt(stored: StoredReceipt): EncryptedReceipt {
  return {
    v: stored.meta.v,
    alg: stored.meta.alg,
    epk: stored.meta.epk,
    salt: stored.meta.salt,
    nonce: stored.nonce,
    ct: stored.ciphertext,
  };
}

// ---------------------------------------------------------------------------
// Recovery-mode guest-start body
// ---------------------------------------------------------------------------

export const RECOVERY_CREATE_FIELDS = [
  'attemptId',
  'installationProof',
  'attemptProofHash',
  'claimWindow',
  'wrappingPublicKey',
] as const;

export interface RecoveryCreateFields {
  attemptId: string;
  installationProof: string;
  attemptProofHash: string;
  claimWindow: ClaimWindow;
  wrappingPublicKey: string;
}

export type RecoveryCreateParse =
  | { mode: 'legacy' }
  | { mode: 'recovery'; fields: RecoveryCreateFields }
  | { mode: 'invalid' };

/**
 * Legacy when no recovery field is present. If any is present, all must be
 * present and well formed; otherwise invalid (400, nothing reserved).
 */
export function parseRecoveryCreateFields(body: unknown): RecoveryCreateParse {
  const b = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<
    string,
    unknown
  >;
  const present = RECOVERY_CREATE_FIELDS.filter((field) => b[field] !== undefined);
  if (present.length === 0) return { mode: 'legacy' };
  if (present.length !== RECOVERY_CREATE_FIELDS.length) return { mode: 'invalid' };
  const claimWindow = parseClaimWindow(b.claimWindow);
  if (
    !isHex64(b.attemptId) || !isHex64(b.installationProof) || !isHex64(b.attemptProofHash) ||
    !claimWindow || typeof b.wrappingPublicKey !== 'string' || b.wrappingPublicKey.length > 256
  ) {
    return { mode: 'invalid' };
  }
  return {
    mode: 'recovery',
    fields: {
      attemptId: b.attemptId,
      installationProof: b.installationProof,
      attemptProofHash: b.attemptProofHash,
      claimWindow,
      wrappingPublicKey: b.wrappingPublicKey,
    },
  };
}
