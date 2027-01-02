/**
 * Unit tests for guest start recovery helpers (#817): proof hashing, claim
 * key ring, claim window HMAC, receipt encryption, and request parsing.
 * Pure WebCrypto; no network, no database.
 */
import { assert, assertEquals, assertNotEquals, assertRejects } from 'jsr:@std/assert@1';
import {
  base64UrlDecode,
  base64UrlEncode,
  type ClaimBinding,
  claimWindowMessage,
  constantTimeEqualHex,
  encryptReceipt,
  hashAttemptProof,
  hashInstallationProof,
  importWrappingPublicKey,
  isHex64,
  parseClaimWindow,
  parseEncryptionMeta,
  parseRecoveryCreateFields,
  RECEIPT_ALG,
  RECEIPT_HKDF_INFO,
  type ReceiptPlaintext,
  readClaimKeyRing,
  signClaimWindow,
  type StoredReceipt,
  toEncryptedReceipt,
  verifyClaimWindow,
} from './guest-start-recovery.ts';

const SECRET_A = 'claim-secret-a-0123456789abcdefghijklmnop';
const SECRET_B = 'claim-secret-b-0123456789abcdefghijklmnop';
const INSTALL = '1'.repeat(64);
const ATTEMPT = '2'.repeat(64);
const PROOF = '3'.repeat(64);
const GUEST = '0f8fad5b-d9cb-469f-a165-70867728950e';

function env(value: string | undefined) {
  return { get: (key: string) => (key === 'GUEST_START_RECOVERY_CLAIM_KEY' ? value : undefined) };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function binding(): Promise<ClaimBinding> {
  return {
    installationHash: await hashInstallationProof(INSTALL),
    attemptId: ATTEMPT,
    attemptProofHash: await hashAttemptProof(PROOF),
  };
}

async function clientKeyPair() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  ) as CryptoKeyPair;
  const spki = base64UrlEncode(await crypto.subtle.exportKey('spki', pair.publicKey));
  return { pair, spki };
}

/** Reference client-side decryption (mirrors mobile/utils/guestStartRecovery.ts). */
async function decrypt(
  privateKey: CryptoKey,
  stored: StoredReceipt,
  aad: string,
): Promise<ReceiptPlaintext> {
  const epk = base64UrlDecode(stored.meta.epk)!;
  const salt = base64UrlDecode(stored.meta.salt)!;
  const nonce = base64UrlDecode(stored.nonce)!;
  const ct = base64UrlDecode(stored.ciphertext)!;
  const server = await crypto.subtle.importKey('raw', epk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: server }, privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode(RECEIPT_HKDF_INFO) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(aad) },
    key,
    ct,
  );
  return JSON.parse(new TextDecoder().decode(clear));
}

const PLAINTEXT: ReceiptPlaintext = {
  access_token: 'access-jwt-value',
  refresh_token: 'refresh-token-value',
  expires_in: 3600,
  expires_at: 1_900_000_000,
  token_type: 'bearer',
  guest_user_id: GUEST,
};

// ---------------------------------------------------------------------------
// Hashing and encoding
// ---------------------------------------------------------------------------

Deno.test('proof hashes are domain-separated SHA-256 hex (same as SQL sha256)', async () => {
  assertEquals(
    await hashInstallationProof(INSTALL),
    await sha256Hex('sharedmoney:guest-start-recovery:install:v1:' + INSTALL),
  );
  assertEquals(
    await hashAttemptProof(PROOF),
    await sha256Hex('sharedmoney:guest-start-recovery:attempt:v1:' + PROOF),
  );
  // Same input, different domains → different hashes.
  assertNotEquals(await hashInstallationProof(INSTALL), await hashAttemptProof(INSTALL));
  assert(isHex64(await hashInstallationProof(INSTALL)));
});

Deno.test('base64url decode is strict and canonical', () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const encoded = base64UrlEncode(bytes);
  assertEquals(Array.from(base64UrlDecode(encoded)!), Array.from(bytes));
  for (const bad of ['', 'a', 'ab=', 'a+b/', 'ab cd', 42, null, 'AB']) {
    // 'AB' has stray low bits (non-canonical for one byte).
    assertEquals(base64UrlDecode(bad), null, String(bad));
  }
});

Deno.test('constantTimeEqualHex compares only well-formed digests', () => {
  const a = 'a'.repeat(64);
  assert(constantTimeEqualHex(a, a));
  assert(!constantTimeEqualHex(a, 'b'.repeat(64)));
  assert(!constantTimeEqualHex(a, a.slice(1)));
  assert(!constantTimeEqualHex('A'.repeat(64), 'A'.repeat(64)));
  assert(!constantTimeEqualHex(null, null));
  assert(!constantTimeEqualHex('', ''));
});

// ---------------------------------------------------------------------------
// Claim key ring
// ---------------------------------------------------------------------------

Deno.test('claim key ring: first entry signs, later entries verify only', async () => {
  const ring = await readClaimKeyRing(env(`k2:${SECRET_B}, k1:${SECRET_A}`));
  assert(ring);
  assertEquals(ring.active.keyId, 'k2');
  assertEquals([...ring.byId.keys()], ['k2', 'k1']);
});

Deno.test('claim key ring: missing, short, malformed or duplicate → null (fail closed)', async () => {
  for (
    const value of [
      undefined,
      '',
      '   ',
      SECRET_A, // no keyId
      `:${SECRET_A}`,
      'k1:short',
      `bad id:${SECRET_A}`,
      `${'k'.repeat(33)}:${SECRET_A}`,
      `k1:${SECRET_A},k1:${SECRET_B}`,
      `k1:${SECRET_A},`,
    ]
  ) {
    assertEquals(await readClaimKeyRing(env(value)), null, String(value));
  }
});

// ---------------------------------------------------------------------------
// Claim window
// ---------------------------------------------------------------------------

Deno.test('claim window message binds key, installation, attempt, proof and time', async () => {
  const b = await binding();
  assertEquals(
    claimWindowMessage('k1', b, 1_700_000_000_123),
    `claim:v1:k1:${b.installationHash}:${ATTEMPT}:${b.attemptProofHash}:1700000000123`,
  );
});

Deno.test('claim window: sign → verify; any tamper fails', async () => {
  const ring = (await readClaimKeyRing(env(`k1:${SECRET_A}`)))!;
  const b = await binding();
  const window = await signClaimWindow(ring, b, 1_700_000_000_123);
  assertEquals(window.keyId, 'k1');
  assertEquals(window.issuedAt, 1_700_000_000_123);
  assertEquals(window.sig.length, 43);
  assert(await verifyClaimWindow(ring, window, b));

  assert(!(await verifyClaimWindow(ring, { ...window, issuedAt: window.issuedAt + 1 }, b)));
  assert(!(await verifyClaimWindow(ring, { ...window, keyId: 'k9' }, b)));
  assert(!(await verifyClaimWindow(ring, window, { ...b, attemptId: '4'.repeat(64) })));
  assert(!(await verifyClaimWindow(ring, window, { ...b, attemptProofHash: '5'.repeat(64) })));
  assert(!(await verifyClaimWindow(ring, window, { ...b, installationHash: '6'.repeat(64) })));
  const flipped = window.sig[0] === 'A' ? 'B' + window.sig.slice(1) : 'A' + window.sig.slice(1);
  assert(!(await verifyClaimWindow(ring, { ...window, sig: flipped }, b)));
  assert(!(await verifyClaimWindow(ring, { ...window, sig: 'not-base64!' }, b)));
});

Deno.test('claim window: rotation keeps old windows valid; removed key fails', async () => {
  const b = await binding();
  const old = (await readClaimKeyRing(env(`k1:${SECRET_A}`)))!;
  const window = await signClaimWindow(old, b, 1_700_000_000_000);
  const rotated = (await readClaimKeyRing(env(`k2:${SECRET_B},k1:${SECRET_A}`)))!;
  assert(await verifyClaimWindow(rotated, window, b));
  assertEquals((await signClaimWindow(rotated, b, 1_700_000_000_000)).keyId, 'k2');
  const retired = (await readClaimKeyRing(env(`k2:${SECRET_B}`)))!;
  assert(!(await verifyClaimWindow(retired, window, b)));
  // Same keyId, different secret: fails.
  const swapped = (await readClaimKeyRing(env(`k1:${SECRET_B}`)))!;
  assert(!(await verifyClaimWindow(swapped, window, b)));
});

Deno.test('signClaimWindow refuses a non-integer or non-positive time', async () => {
  const ring = (await readClaimKeyRing(env(`k1:${SECRET_A}`)))!;
  const b = await binding();
  for (const t of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
    await assertRejects(() => signClaimWindow(ring, b, t));
  }
});

Deno.test('parseClaimWindow checks shape only', () => {
  const sig = 'A'.repeat(43);
  assertEquals(parseClaimWindow({ issuedAt: 1, keyId: 'k1', sig }), { issuedAt: 1, keyId: 'k1', sig });
  for (
    const bad of [
      null,
      [],
      'x',
      { issuedAt: '1', keyId: 'k1', sig },
      { issuedAt: 0, keyId: 'k1', sig },
      { issuedAt: 1.5, keyId: 'k1', sig },
      { issuedAt: 1, keyId: '', sig },
      { issuedAt: 1, keyId: 'k 1', sig },
      { issuedAt: 1, keyId: 'k1', sig: 'A'.repeat(42) },
      { issuedAt: 1, keyId: 'k1', sig: 'A'.repeat(44) },
      { issuedAt: 1, keyId: 'k1', sig: '+'.repeat(43) },
    ]
  ) {
    assertEquals(parseClaimWindow(bad), null, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------------------
// Receipt encryption
// ---------------------------------------------------------------------------

Deno.test('importWrappingPublicKey accepts P-256 SPKI only', async () => {
  const { spki } = await clientKeyPair();
  assert(await importWrappingPublicKey(spki));
  const p384 = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-384' }, true, ['deriveBits']) as CryptoKeyPair;
  const spki384 = base64UrlEncode(await crypto.subtle.exportKey('spki', p384.publicKey));
  assertEquals(await importWrappingPublicKey(spki384), null);
  const raw = base64UrlEncode(
    await crypto.subtle.exportKey('raw', (await clientKeyPair()).pair.publicKey),
  );
  assertEquals(await importWrappingPublicKey(raw), null);
  // Right length, not a valid point / DER.
  assertEquals(await importWrappingPublicKey(base64UrlEncode(new Uint8Array(91))), null);
  for (const bad of [undefined, null, '', 'x', 12]) {
    assertEquals(await importWrappingPublicKey(bad), null);
  }
});

Deno.test('encryptReceipt: client private key + AAD decrypts; shape bounded', async () => {
  const { pair, spki } = await clientKeyPair();
  const installationHash = await hashInstallationProof(INSTALL);
  const stored = await encryptReceipt({
    wrappingPublicKey: (await importWrappingPublicKey(spki))!,
    installationHash,
    attemptId: ATTEMPT,
    plaintext: PLAINTEXT,
  });
  assertEquals(stored.meta.v, 1);
  assertEquals(stored.meta.alg, RECEIPT_ALG);
  assertEquals(base64UrlDecode(stored.meta.epk)!.length, 65);
  assertEquals(base64UrlDecode(stored.meta.epk)![0], 4);
  assertEquals(base64UrlDecode(stored.meta.salt)!.length, 32);
  assertEquals(stored.nonce.length, 16);
  assert(stored.ciphertext.length <= 8192);
  assert(!stored.ciphertext.includes(PLAINTEXT.access_token));
  assertEquals(parseEncryptionMeta(stored.meta), stored.meta);

  const aad = `${installationHash}:${ATTEMPT}:${GUEST}`;
  assertEquals(await decrypt(pair.privateKey, stored, aad), PLAINTEXT);
});

Deno.test('encryptReceipt: wrong AAD, wrong key or tampered ciphertext fails', async () => {
  const { pair, spki } = await clientKeyPair();
  const other = await clientKeyPair();
  const installationHash = await hashInstallationProof(INSTALL);
  const stored = await encryptReceipt({
    wrappingPublicKey: (await importWrappingPublicKey(spki))!,
    installationHash,
    attemptId: ATTEMPT,
    plaintext: PLAINTEXT,
  });
  const aad = `${installationHash}:${ATTEMPT}:${GUEST}`;
  await assertRejects(() => decrypt(pair.privateKey, stored, `${installationHash}:${'9'.repeat(64)}:${GUEST}`));
  await assertRejects(() =>
    decrypt(pair.privateKey, stored, `${'8'.repeat(64)}:${ATTEMPT}:${GUEST}`)
  );
  await assertRejects(() =>
    decrypt(pair.privateKey, stored, `${installationHash}:${ATTEMPT}:00000000-0000-4000-8000-000000000000`)
  );
  await assertRejects(() => decrypt(other.pair.privateKey, stored, aad));
  const ct = base64UrlDecode(stored.ciphertext)!;
  ct[0] ^= 1;
  await assertRejects(() => decrypt(pair.privateKey, { ...stored, ciphertext: base64UrlEncode(ct) }, aad));
});

Deno.test('encryptReceipt: fresh ephemeral key, salt and nonce per receipt', async () => {
  const { spki } = await clientKeyPair();
  const key = (await importWrappingPublicKey(spki))!;
  const installationHash = await hashInstallationProof(INSTALL);
  const input = { wrappingPublicKey: key, installationHash, attemptId: ATTEMPT, plaintext: PLAINTEXT };
  const a = await encryptReceipt(input);
  const b = await encryptReceipt(input);
  assertNotEquals(a.meta.epk, b.meta.epk);
  assertNotEquals(a.meta.salt, b.meta.salt);
  assertNotEquals(a.nonce, b.nonce);
  assertNotEquals(a.ciphertext, b.ciphertext);
});

Deno.test('parseEncryptionMeta and toEncryptedReceipt', async () => {
  const epk = base64UrlEncode(new Uint8Array(65).fill(4));
  const salt = base64UrlEncode(new Uint8Array(32));
  const meta = { v: 1, alg: RECEIPT_ALG, epk, salt };
  assertEquals(parseEncryptionMeta(meta), meta);
  for (
    const bad of [
      null,
      [],
      { ...meta, v: 2 },
      { ...meta, alg: 'A256GCM' },
      { ...meta, epk: base64UrlEncode(new Uint8Array(64)) },
      { ...meta, salt: base64UrlEncode(new Uint8Array(16)) },
      { ...meta, salt: 'not base64' },
    ]
  ) {
    assertEquals(parseEncryptionMeta(bad), null, JSON.stringify(bad));
  }
  assertEquals(
    toEncryptedReceipt({ ciphertext: 'ct', nonce: 'n', meta: meta as never }),
    { v: 1, alg: RECEIPT_ALG, epk, salt, nonce: 'n', ct: 'ct' },
  );
  await Promise.resolve();
});

// ---------------------------------------------------------------------------
// Recovery-mode guest-start body
// ---------------------------------------------------------------------------

Deno.test('parseRecoveryCreateFields: none → legacy; all → recovery; partial or bad → invalid', async () => {
  const { spki } = await clientKeyPair();
  const claimWindow = { issuedAt: 1, keyId: 'k1', sig: 'A'.repeat(43) };
  const full = {
    captchaToken: 't',
    attemptId: ATTEMPT,
    installationProof: INSTALL,
    attemptProofHash: '4'.repeat(64),
    claimWindow,
    wrappingPublicKey: spki,
  };
  assertEquals(parseRecoveryCreateFields({ captchaToken: 't' }), { mode: 'legacy' });
  assertEquals(parseRecoveryCreateFields(null), { mode: 'legacy' });
  const parsed = parseRecoveryCreateFields(full);
  assertEquals(parsed.mode, 'recovery');

  for (const field of ['attemptId', 'installationProof', 'attemptProofHash', 'claimWindow', 'wrappingPublicKey']) {
    const partial: Record<string, unknown> = { ...full };
    delete partial[field];
    assertEquals(parseRecoveryCreateFields(partial), { mode: 'invalid' }, field);
  }
  for (
    const patch of [
      { attemptId: 'A'.repeat(64) },
      { installationProof: '1'.repeat(63) },
      { attemptProofHash: 7 },
      { claimWindow: { ...claimWindow, sig: 'x' } },
      { wrappingPublicKey: 'a'.repeat(257) },
      { wrappingPublicKey: 5 },
      { attemptId: null },
    ]
  ) {
    assertEquals(parseRecoveryCreateFields({ ...full, ...patch }), { mode: 'invalid' }, JSON.stringify(patch));
  }
});
