import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1';
import {
  BUDGET_ALERT_MAX_FUTURE_SECONDS,
  BUDGET_ALERT_SEEN_NONCES_CAP,
  budgetAlertSigMessage,
  computeBudgetAlertSig,
  decodeBase64UrlToken,
  encodeBase64Url,
  hmacSha256,
  parseStrictExp,
  sha256,
  timingSafeEqual,
  verifyBudgetAlertHint,
  type BudgetAlertVerifierState,
} from '../../../shared/budgetAlertHint.ts';

const hex = (bytes: Uint8Array) => Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (value: string) => new Uint8Array(value.match(/../g)!.map((h) => parseInt(h, 16)));
const ascii = (value: string) => new TextEncoder().encode(value);

// Fixed synthetic vectors shared with the server signer tests.
export const VECTOR_1 = {
  secret: new Uint8Array(32).map((_, i) => i),
  nonce: 'oKGio6SlpqeoqaqrrK2urw',
  exp: 1798700000,
  sig: 'QpTKgcX7O6Zqt2TKZIRgrQ',
};
export const VECTOR_2 = {
  secret: new Uint8Array(32).fill(0x5a),
  nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
  exp: 0,
  sig: 'GWKJXKfBCR6Uum0SUB-LCw',
};

const NOW = VECTOR_1.exp - 3600;

function payload(overrides: Record<string, unknown> = {}) {
  return {
    event_type: 'budget_update',
    nonce: VECTOR_1.nonce,
    exp: String(VECTOR_1.exp),
    sig: VECTOR_1.sig,
    ...overrides,
  };
}

function state(overrides: Partial<BudgetAlertVerifierState> = {}): BudgetAlertVerifierState {
  return { hintSecret: VECTOR_1.secret, seenNonces: {}, ...overrides };
}

async function subtleSig(secret: Uint8Array, nonce: string, exp: number) {
  const key = await crypto.subtle.importKey('raw', new Uint8Array(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new Uint8Array(budgetAlertSigMessage(nonce, exp))),
  );
  return encodeBase64Url(mac.subarray(0, 16));
}

Deno.test('sha256 matches the FIPS 180-2 "abc" vector', () => {
  assertEquals(hex(sha256(ascii('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assertEquals(hex(sha256(new Uint8Array(0))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

Deno.test('hmacSha256 matches RFC 4231 test cases 1, 2 and 6', () => {
  assertEquals(
    hex(hmacSha256(new Uint8Array(20).fill(0x0b), ascii('Hi There'))),
    'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
  );
  assertEquals(
    hex(hmacSha256(ascii('Jefe'), ascii('what do ya want for nothing?'))),
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  );
  assertEquals(
    hex(hmacSha256(new Uint8Array(131).fill(0xaa), ascii('Test Using Larger Than Block-Size Key - Hash Key First'))),
    '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
  );
});

Deno.test('signature message is domain, NUL, nonce, NUL, exp', () => {
  assertEquals(
    new TextDecoder().decode(budgetAlertSigMessage('n', 12)),
    'budget_update_v1\u0000n\u000012',
  );
  assertThrows(() => budgetAlertSigMessage('né', 1));
});

Deno.test('fixed vectors: pure signer matches crypto.subtle and the fixed values', async () => {
  for (const v of [VECTOR_1, VECTOR_2]) {
    assertEquals(computeBudgetAlertSig(v.secret, v.nonce, v.exp), v.sig);
    assertEquals(await subtleSig(v.secret, v.nonce, v.exp), v.sig);
  }
  for (let i = 0; i < 20; i++) {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const nonce = encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    assertEquals(computeBudgetAlertSig(secret, nonce, 1000 + i), await subtleSig(secret, nonce, 1000 + i));
  }
});

Deno.test('fixed vector 1 verifies and records the nonce', () => {
  const result = verifyBudgetAlertHint(payload(), state(), NOW);
  assert(result.accept);
  assertEquals(result.nonce, VECTOR_1.nonce);
  assertEquals(result.exp, VECTOR_1.exp);
  assertEquals(result.seenNonces, { [VECTOR_1.nonce]: VECTOR_1.exp });
});

Deno.test('fixed vector 2 verifies at exp = 0, now = 0', () => {
  const result = verifyBudgetAlertHint(
    { event_type: 'budget_update', nonce: VECTOR_2.nonce, exp: '0', sig: VECTOR_2.sig },
    { hintSecret: VECTOR_2.secret, seenNonces: null },
    0,
  );
  assert(result.accept);
});

Deno.test('strict base64url: only 22 unpadded url-safe chars with zero trailing bits', () => {
  assertEquals(decodeBase64UrlToken(VECTOR_1.nonce)?.length, 16);
  for (
    const bad of [
      VECTOR_1.nonce + '==',
      VECTOR_1.nonce.slice(0, 21),
      VECTOR_1.nonce + 'A',
      'oKGio6SlpqeoqaqrrK2ur+',
      'oKGio6SlpqeoqaqrrK2ur/',
      'oKGio6SlpqeoqaqrrK2urx', // nonzero trailing bits
      'oKGio6SlpqeoqaqrrK2ur w',
      '',
      16,
      null,
    ]
  ) {
    assertEquals(decodeBase64UrlToken(bad), null, String(bad));
  }
});

Deno.test('S22: non-canonical encodings of nonce or sig are dropped', () => {
  for (
    const p of [
      payload({ sig: VECTOR_1.sig + '==' }),
      payload({ sig: 'QpTKgcX7O6Zqt2TKZIRgrR' }), // same bytes, nonzero trailing bits
      payload({ nonce: 'oKGio6SlpqeoqaqrrK2urx' }),
      payload({ sig: VECTOR_2.sig.replace('-', '+') }), // standard alphabet
      payload({ nonce: ` ${VECTOR_1.nonce}` }),
    ]
  ) {
    const result = verifyBudgetAlertHint(p, state(), NOW);
    assert(!result.accept);
  }
});

Deno.test('exp must be a canonical decimal string', () => {
  assertEquals(parseStrictExp('0'), 0);
  assertEquals(parseStrictExp('1798700000'), 1798700000);
  for (const bad of ['01', '+1', '-1', '1.0', ' 1', '1e3', '', '99999999999999999', 1798700000, null]) {
    assertEquals(parseStrictExp(bad), null, String(bad));
  }
  const result = verifyBudgetAlertHint(payload({ exp: VECTOR_1.exp }), state(), NOW);
  assertEquals(result, { accept: false, reason: 'malformed' });
  assertEquals(verifyBudgetAlertHint(payload({ exp: '0' + VECTOR_1.exp }), state(), NOW).accept, false);
});

Deno.test('S22: wrong event type, tampered sig and wrong secret are dropped', () => {
  assertEquals(verifyBudgetAlertHint(payload({ event_type: 'expense' }), state(), NOW), {
    accept: false,
    reason: 'malformed',
  });
  assertEquals(verifyBudgetAlertHint(payload({ sig: 'QpTKgcX7O6Zqt2TKZIRgrA' }), state(), NOW), {
    accept: false,
    reason: 'bad_sig',
  });
  assertEquals(verifyBudgetAlertHint(payload({ exp: String(VECTOR_1.exp - 1) }), state(), NOW), {
    accept: false,
    reason: 'bad_sig',
  });
  assertEquals(verifyBudgetAlertHint(payload(), state({ hintSecret: VECTOR_2.secret }), NOW), {
    accept: false,
    reason: 'bad_sig',
  });
});

Deno.test('S21: missing or corrupt secret fails closed', () => {
  for (const hintSecret of [null, new Uint8Array(31), new Uint8Array(33)]) {
    assertEquals(verifyBudgetAlertHint(payload(), state({ hintSecret }), NOW), {
      accept: false,
      reason: 'no_secret',
    });
  }
  assertEquals(
    verifyBudgetAlertHint(payload(), state({ hintSecret: 'x' as unknown as Uint8Array }), NOW).accept,
    false,
  );
});

Deno.test('S22: skew edges — exp = now accepted, expired and far-future dropped', () => {
  assert(verifyBudgetAlertHint(payload(), state(), VECTOR_1.exp).accept);
  assertEquals(verifyBudgetAlertHint(payload(), state(), VECTOR_1.exp + 1), { accept: false, reason: 'expired' });
  assert(verifyBudgetAlertHint(payload(), state(), VECTOR_1.exp - BUDGET_ALERT_MAX_FUTURE_SECONDS).accept);
  assertEquals(verifyBudgetAlertHint(payload(), state(), VECTOR_1.exp - BUDGET_ALERT_MAX_FUTURE_SECONDS - 1), {
    accept: false,
    reason: 'too_far_ahead',
  });
});

Deno.test('S22: a reused nonce is dropped, even after the clock moves backwards', () => {
  const first = verifyBudgetAlertHint(payload(), state(), NOW);
  assert(first.accept);
  assertEquals(verifyBudgetAlertHint(payload(), state({ seenNonces: first.seenNonces }), NOW), {
    accept: false,
    reason: 'replay',
  });
  assertEquals(verifyBudgetAlertHint(payload(), state({ seenNonces: first.seenNonces }), NOW - 100), {
    accept: false,
    reason: 'replay',
  });
});

Deno.test('expired entries are pruned on accept', () => {
  const result = verifyBudgetAlertHint(payload(), state({ seenNonces: { old: NOW - 1, live: NOW } }), NOW);
  assert(result.accept);
  assertEquals(result.seenNonces, { live: NOW, [VECTOR_1.nonce]: VECTOR_1.exp });
});

Deno.test('S35: 512 unexpired nonces fails closed; 511 accepts', () => {
  const full: Record<string, number> = {};
  for (let i = 0; i < BUDGET_ALERT_SEEN_NONCES_CAP; i++) full[`n${i}`] = NOW + 10;
  assertEquals(verifyBudgetAlertHint(payload(), state({ seenNonces: full }), NOW), {
    accept: false,
    reason: 'full',
  });
  delete full.n0;
  const result = verifyBudgetAlertHint(payload(), state({ seenNonces: full }), NOW);
  assert(result.accept);
  assertEquals(Object.keys(result.seenNonces).length, BUDGET_ALERT_SEEN_NONCES_CAP);
});

Deno.test('S35: a full map with expired entries is pruned and accepts', () => {
  const full: Record<string, number> = {};
  for (let i = 0; i < BUDGET_ALERT_SEEN_NONCES_CAP; i++) full[`n${i}`] = i === 0 ? NOW - 1 : NOW + 10;
  assert(verifyBudgetAlertHint(payload(), state({ seenNonces: full }), NOW).accept);
});

Deno.test('S21: corrupt seen-nonce state and bad inputs never throw and never accept', () => {
  for (
    const seenNonces of [
      [] as unknown,
      { a: 'x' } as unknown,
      { a: 1.5 } as unknown,
      'x' as unknown,
    ]
  ) {
    assertEquals(
      verifyBudgetAlertHint(payload(), state({ seenNonces: seenNonces as Record<string, number> }), NOW),
      { accept: false, reason: 'error' },
    );
  }
  for (const p of [null, undefined, [], 'x', 1, {}]) {
    assertEquals(verifyBudgetAlertHint(p, state(), NOW).accept, false);
  }
  assertEquals(verifyBudgetAlertHint(payload(), state(), Number.NaN), { accept: false, reason: 'error' });
  assertEquals(verifyBudgetAlertHint(payload(), null as unknown as BudgetAlertVerifierState, NOW).accept, false);
});

Deno.test('timingSafeEqual compares length and content', () => {
  assert(timingSafeEqual(fromHex('0102'), fromHex('0102')));
  assert(!timingSafeEqual(fromHex('0102'), fromHex('0103')));
  assert(!timingSafeEqual(fromHex('0102'), fromHex('010200')));
});
