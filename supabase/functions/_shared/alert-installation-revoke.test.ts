import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1';
import {
  ALERT_REVOKE_IP_SALT_ENV,
  type AlertRevokeRpcInput,
  type AlertRevokeRpcResult,
  handleAlertInstallationRevoke,
  parseAlertRevokeRpcResult,
} from './alert-installation-revoke.ts';
import { hashRequestIp } from './client-ip.ts';

const SALT = 'synthetic-salt-0123456789';
const INSTALLATION = 'c8280000-0000-4000-8000-000000000001';
const KEY = 'synthetic-installation-key-xxxxxxxxxxxxxxxx'.slice(0, 43);

function run(
  body: unknown,
  options: {
    result?: AlertRevokeRpcResult;
    salt?: string | undefined;
    method?: string;
    headers?: Record<string, string>;
    raw?: string;
  } = {},
) {
  const seen: AlertRevokeRpcInput[] = [];
  const env = new Map<string, string>();
  const salt = 'salt' in options ? options.salt : SALT;
  if (salt !== undefined) env.set(ALERT_REVOKE_IP_SALT_ENV, salt);
  const method = options.method ?? 'POST';
  const req = new Request('http://localhost/alert-installation-revoke', {
    method,
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    body: method === 'GET' ? undefined : options.raw ?? JSON.stringify(body),
  });
  return handleAlertInstallationRevoke(req, {
    env: { get: (name) => env.get(name) },
    revoke: (input) => {
      seen.push(input);
      return Promise.resolve(options.result ?? 'ok');
    },
  }).then((outcome) => ({ outcome, seen }));
}

const BODY = { installation_id: INSTALLATION, installation_key: KEY, seq: 9 };

Deno.test('revoke: valid request passes key, seq, salted IP hash and limits to the database', async () => {
  const { outcome, seen } = await run(BODY, { headers: { 'x-real-ip': '192.0.2.10' } });
  assertEquals(outcome, { ok: true, status: 200 });
  assertEquals(seen, [{
    installationId: INSTALLATION,
    installationKey: KEY,
    seq: 9,
    ipHash: await hashRequestIp('192.0.2.10', SALT),
    maxPerIp: 30,
    maxPerInstallation: 10,
    windowSeconds: 3600,
  }]);
  assert(!JSON.stringify(seen).includes('192.0.2.10'));
});

Deno.test('revoke: missing client IP is hashed as unknown, never skipped', async () => {
  const { seen } = await run(BODY);
  assertEquals(seen[0].ipHash, await hashRequestIp('unknown', SALT));
});

Deno.test('S20: unknown installation and wrong key answer exactly like success', async () => {
  // The database answers ok for both and changes nothing.
  const a = await run(BODY, { result: 'ok' });
  const b = await run({ ...BODY, installation_key: 'A'.repeat(43) }, { result: 'ok' });
  assertEquals(a.outcome, b.outcome);
  assertEquals(a.outcome.status, 200);
});

Deno.test('revoke: both rate limits answer 429 so the phone keeps the entry queued', async () => {
  for (const result of ['ip_limited', 'installation_limited'] as const) {
    const { outcome } = await run(BODY, { result });
    assertEquals(outcome, { ok: false, status: 429, code: 'ALERT_REVOKE_RATE_LIMITED', message: 'Too many requests' });
  }
});

Deno.test('revoke: malformed requests are 400 before any database call', async () => {
  for (
    const body of [
      { ...BODY, installation_id: 'x' },
      { ...BODY, installation_key: 'short' },
      { ...BODY, installation_key: KEY.slice(0, 42) + '=' },
      { ...BODY, seq: 0 },
      { ...BODY, seq: '9' },
      { ...BODY, seq: 2 ** 53 },
      [],
      null,
    ]
  ) {
    const { outcome, seen } = await run(body);
    assertEquals(outcome.status, 400, JSON.stringify(body));
    assertEquals(seen.length, 0);
  }
  const notJson = await run(null, { raw: '{not json' });
  assertEquals(notJson.outcome.status, 400);
  const tooBig = await run(null, { raw: JSON.stringify({ ...BODY, pad: 'x'.repeat(5000) }) });
  assertEquals(tooBig.outcome.status, 400);
  assertEquals(tooBig.seen.length, 0);
});

Deno.test('revoke: database invalid answer is a 400', async () => {
  assertEquals((await run(BODY, { result: 'invalid' })).outcome.status, 400);
});

Deno.test('revoke: missing or short salt is 503 before any database call', async () => {
  for (const salt of [undefined, '', 'short-salt']) {
    const { outcome, seen } = await run(BODY, { salt });
    assertEquals(outcome.status, 503);
    assertEquals(seen.length, 0);
  }
});

Deno.test('revoke: only POST is accepted', async () => {
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const { outcome, seen } = await run(BODY, { method });
    assertEquals(outcome.status, 405);
    assertEquals(seen.length, 0);
  }
});

Deno.test('revoke: unexpected database answers throw (500 in index.ts)', () => {
  assertEquals(parseAlertRevokeRpcResult('ok'), 'ok');
  assertThrows(() => parseAlertRevokeRpcResult('maybe'));
  assertThrows(() => parseAlertRevokeRpcResult(null));
});
