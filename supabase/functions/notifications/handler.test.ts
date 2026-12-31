import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { SupabaseClient } from '@supabase/supabase-js';

// env.ts reads these at import time.
Deno.env.set('SUPABASE_URL', Deno.env.get('SUPABASE_URL') || 'http://127.0.0.1:54321');
Deno.env.set('SUPABASE_ANON_KEY', Deno.env.get('SUPABASE_ANON_KEY') || 'test-anon-key');

const { createNotificationsHandler } = await import('./handler.ts');
const { resetLastSeenAppWriteCache } = await import('../_shared/last-seen-app.ts');

const USER = { id: 'a8280000-0000-4000-8000-000000000001', email: 'user@example.test' };
const TOKEN = 'ExponentPushToken[synthetic-828]';
const INSTALLATION = 'c8280000-0000-4000-8000-000000000001';
const KEY = 'synthetic-installation-key-xxxxxxxxxxxxxxxx'.slice(0, 43);
const SECRET_HEX = '\\x' + '5a'.repeat(32);
const SECRET_B64 = 'WlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlo=';
const REGISTERED = {
  id: 'b8280000-0000-4000-8000-000000000011',
  platform: 'ios',
  active: true,
  last_seen_at: '2026-12-31T00:00:00.000Z',
};

type Call = [string, ...unknown[]];

interface Options {
  featureEnabled?: boolean;
  isAnonymous?: boolean;
  bindRow?: unknown;
  bindError?: unknown;
  revokeError?: unknown;
  revokeThrows?: boolean;
}

function setup(options: Options = {}) {
  const calls: Call[] = [];
  const userClient = {
    rpc(fn: string, args: unknown) {
      calls.push(['user.rpc', fn, args]);
      return Promise.resolve({ data: null, error: null });
    },
  };
  const admin = {
    rpc(fn: string, args: unknown) {
      calls.push(['admin.rpc', fn, args]);
      if (fn === 'bind_alert_installation') {
        return Promise.resolve({ data: options.bindRow === undefined ? [] : [options.bindRow], error: options.bindError ?? null });
      }
      if (options.revokeThrows) return Promise.reject(new Error('rpc unavailable'));
      return Promise.resolve({ data: 0, error: options.revokeError ?? null });
    },
    from(table: string) {
      return {
        upsert(values: unknown, opts: unknown) {
          calls.push(['admin.upsert', table, values, opts]);
          return {
            select(columns: string) {
              calls.push(['admin.select', columns]);
              return { single: () => Promise.resolve({ data: REGISTERED, error: null }) };
            },
          };
        },
        update(values: unknown) {
          calls.push(['admin.update', table, values]);
          const chain = {
            eq(column: string, value: unknown) {
              calls.push(['admin.eq', column, value]);
              return Object.assign(Promise.resolve({ error: null }), chain);
            },
          };
          return chain;
        },
      };
    },
  };
  const handler = createNotificationsHandler({
    verifyAuth: () =>
      Promise.resolve({ user: USER, supabase: userClient, isAnonymous: options.isAnonymous ?? false }),
    featureEnabled: () => Promise.resolve(options.featureEnabled ?? true),
    createAdmin: () => admin as unknown as SupabaseClient,
  });
  return { handler, calls };
}

function request(method: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request('http://localhost/notifications', {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic', ...headers },
    body: JSON.stringify(body),
  });
}

function bindBody(overrides: Record<string, unknown> = {}) {
  return {
    action: 'alert_installation',
    installation_id: INSTALLATION,
    installation_key: KEY,
    seq: 7,
    push_token: TOKEN,
    platform: 'ios',
    alert_contract: 1,
    ...overrides,
  };
}

const registerBody = { action: 'push_token', token: TOKEN, platform: 'ios', device_id: 'synthetic-device' };

Deno.test('bind: bound and confirmed return the secret as base64 and pass the exact RPC args', async () => {
  for (const outcome of ['bound', 'confirmed']) {
    const { handler, calls } = setup({ bindRow: { outcome, hint_secret: SECRET_HEX } });
    const response = await handler(request('PUT', bindBody()));
    assertEquals(response.status, 200);
    assertEquals(await response.json(), { status: outcome, hint_secret: SECRET_B64 });
    assertEquals(calls, [[
      'admin.rpc',
      'bind_alert_installation',
      {
        p_user_id: USER.id,
        p_installation_id: INSTALLATION,
        p_installation_key: KEY,
        p_seq: 7,
        p_push_token: TOKEN,
        p_platform: 'ios',
        p_alert_contract: 1,
      },
    ]]);
  }
});

Deno.test('S20/S18/S19: bind refusals map to fixed codes and never include a secret', async () => {
  const cases: Array<[string, number, string]> = [
    ['key_mismatch', 409, 'ALERT_INSTALLATION_KEY_MISMATCH'],
    ['stale_seq', 409, 'ALERT_INSTALLATION_STALE'],
    ['refused', 403, 'ALERT_INSTALLATION_REFUSED'],
    ['conflict', 403, 'ALERT_INSTALLATION_REFUSED'],
    ['invalid', 400, 'VALIDATION_ERROR'],
  ];
  for (const [outcome, status, code] of cases) {
    const { handler } = setup({ bindRow: { outcome, hint_secret: null } });
    const response = await handler(request('PUT', bindBody()));
    assertEquals(response.status, status, outcome);
    const body = await response.json();
    assertEquals(body.code, code);
    assert(!('hint_secret' in body));
  }
});

Deno.test('bind: a database error or unknown outcome is an error response, not a bind', async () => {
  for (const options of [{ bindError: { message: 'synthetic failure', code: 'XX000' } }, { bindRow: { outcome: 'surprise' } }, { bindRow: { outcome: 'bound', hint_secret: 'bad' } }]) {
    const { handler } = setup(options);
    const response = await handler(request('PUT', bindBody()));
    assert(response.status >= 400, JSON.stringify(options));
    assert(!('hint_secret' in await response.json()));
  }
});

Deno.test('bind: malformed requests are 400 before any database call', async () => {
  for (
    const overrides of [
      { installation_id: 'not-a-uuid' },
      { installation_key: 'short' },
      { installation_key: KEY.slice(0, 42) + '+' },
      { seq: 0 },
      { seq: 1.5 },
      { seq: '7' },
      { push_token: 'not-a-token' },
      { platform: 'web' },
      { alert_contract: 0 },
      { alert_contract: 3 },
      { alert_contract: '1' },
    ]
  ) {
    const { handler, calls } = setup({ bindRow: { outcome: 'bound', hint_secret: SECRET_HEX } });
    const response = await handler(request('PUT', bindBody(overrides)));
    assertEquals(response.status, 400, JSON.stringify(overrides));
    assertEquals(calls, []);
  }
});

Deno.test('S12/S28: notification gate off refuses bind with the existing 404', async () => {
  const { handler, calls } = setup({ featureEnabled: false, bindRow: { outcome: 'bound', hint_secret: SECRET_HEX } });
  const response = await handler(request('PUT', bindBody()));
  assertEquals(response.status, 404);
  assertEquals((await response.json()).code, 'NOT_FOUND');
  assertEquals(calls, []);
});

Deno.test('S13: guest sessions are refused before any database call', async () => {
  const { handler, calls } = setup({ isAnonymous: true, bindRow: { outcome: 'bound', hint_secret: SECRET_HEX } });
  const response = await handler(request('PUT', bindBody()));
  assertEquals(response.status, 403);
  assertEquals((await response.json()).code, 'GUEST_SIGNIN_REQUIRED');
  assertEquals(calls, []);
});

async function register(options: Options, headers: Record<string, string>) {
  resetLastSeenAppWriteCache();
  const { handler, calls } = setup(options);
  const response = await handler(request('PUT', registerBody, headers));
  return { status: response.status, body: await response.json(), calls };
}

Deno.test('S24/S25: push registration response is identical with or without the budget step', async () => {
  const baseline = await register({}, { 'X-App-Version': '999.0.0' });
  assertEquals(baseline.status, 200);
  assertEquals(baseline.body, REGISTERED);
  assert(!baseline.calls.some((c) => c[1] === 'revoke_alert_installations_for_push_token'));

  const variants: Array<[Options, Record<string, string>]> = [
    [{}, { 'X-App-Version': '2.96.3' }],
    [{}, {}],
    [{}, { 'X-App-Version': 'not-a-version' }],
    [{ revokeError: { message: 'synthetic' } }, { 'X-App-Version': '2.96.3' }],
    [{ revokeThrows: true }, { 'X-App-Version': '2.96.3' }],
  ];
  for (const [options, headers] of variants) {
    const result = await register(options, headers);
    assertEquals(result.status, baseline.status, JSON.stringify(headers));
    assertEquals(result.body, baseline.body);
    assert(result.calls.some((c) =>
      c[0] === 'admin.rpc' && c[1] === 'revoke_alert_installations_for_push_token' &&
      JSON.stringify(c[2]) === JSON.stringify({ p_push_token: TOKEN, p_reason: 'old_app_version' })
    ));
  }
});

Deno.test('S24: push registration upsert and last-seen write are unchanged', async () => {
  const result = await register({}, { 'X-App-Version': '2.96.3' });
  const upsert = result.calls.find((c) => c[0] === 'admin.upsert')!;
  assertEquals(upsert[1], 'push_tokens');
  const values = upsert[2] as Record<string, unknown>;
  assertEquals(Object.keys(values).sort(), ['active', 'device_id', 'expo_push_token', 'last_error', 'last_seen_at', 'platform', 'user_id']);
  assertEquals({ ...values, last_seen_at: 'x' }, {
    user_id: USER.id,
    expo_push_token: TOKEN,
    platform: 'ios',
    device_id: 'synthetic-device',
    active: true,
    last_error: null,
    last_seen_at: 'x',
  });
  assertEquals(upsert[3], { onConflict: 'expo_push_token' });
  assert(result.calls.some((c) => c[0] === 'admin.select' && c[1] === 'id, platform, active, last_seen_at'));
  assert(result.calls.some((c) =>
    c[0] === 'user.rpc' && c[1] === 'record_last_seen_app' &&
    JSON.stringify(c[2]) === JSON.stringify({ p_app_version: '2.96.3', p_platform: 'ios' })
  ));
  // The budget step runs only after the registration and its last-seen write.
  const order = result.calls.map((c) => `${c[0]}:${String(c[1])}`);
  assert(order.indexOf('admin.rpc:revoke_alert_installations_for_push_token') > order.indexOf('user.rpc:record_last_seen_app'));
});

Deno.test('DELETE push token is unchanged and runs no budget step', async () => {
  const { handler, calls } = setup();
  const response = await handler(request('DELETE', { token: TOKEN }));
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { success: true });
  assertEquals(calls.map((c) => c[0]), ['admin.update', 'admin.eq', 'admin.eq']);
  assertEquals(calls.slice(1), [['admin.eq', 'user_id', USER.id], ['admin.eq', 'expo_push_token', TOKEN]]);
});

Deno.test('unknown PUT action is still a 400', async () => {
  const { handler, calls } = setup();
  const response = await handler(request('PUT', { action: 'something_else' }));
  assertEquals(response.status, 400);
  assertEquals(calls, []);
});
