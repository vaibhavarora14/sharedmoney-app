import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { verifyBudgetAlertHint } from '../../../shared/budgetAlertHint.ts';
import {
  buildBudgetAlertPushMessage,
  type BudgetAlertAdminClient,
  type BudgetAlertDeliveryDeps,
  type BudgetAlertDestination,
  type BudgetAlertPushMessage,
  type BudgetAlertRuntimeConfig,
  createBudgetAlertHint,
  createBudgetAlertStore,
  deliverBudgetAlert,
  hintSecretToBase64,
  parseHintSecretBytea,
  signBudgetAlertHint,
} from './budget-alert-delivery.ts';

const USER = 'a8280000-0000-4000-8000-000000000001';
const NOW = 1798696400;
const SECRET_1 = new Uint8Array(32).map((_, i) => i);
const SECRET_2 = new Uint8Array(32).fill(0x5a);

function dest(n: number, overrides: Partial<BudgetAlertDestination> = {}): BudgetAlertDestination {
  return {
    binding_id: `c8280000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    binding_ref: `e8280000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    hint_secret: SECRET_1,
    push_token: `ExponentPushToken[synthetic-${n}]`,
    platform: 'android',
    alert_contract: 1,
    ...overrides,
  };
}

interface Harness {
  deps: BudgetAlertDeliveryDeps;
  sent: BudgetAlertPushMessage[];
  calls: string[];
}

function harness(
  destinations: BudgetAlertDestination[],
  overrides: Partial<BudgetAlertDeliveryDeps> = {},
): Harness {
  const sent: BudgetAlertPushMessage[] = [];
  const calls: string[] = [];
  const byId = new Map(destinations.map((d) => [d.binding_id, d]));
  let counter = 0;
  const deps: BudgetAlertDeliveryDeps = {
    budgetAlertsEnabled: () => Promise.resolve(true),
    expenseNotificationsEnabled: () => Promise.resolve(true),
    readRuntimeConfig: () => Promise.resolve({ delivery_enabled: true, ios_delivery_mode: 'silent' }),
    listDestinations: () => {
      calls.push('list');
      return Promise.resolve(destinations);
    },
    currentDestination: (id, ref) => {
      calls.push(`current:${id}`);
      const d = byId.get(id);
      return Promise.resolve(d && d.binding_ref === ref ? d : null);
    },
    reserve: (id) => {
      calls.push(`reserve:${id}`);
      return Promise.resolve(true);
    },
    send: (message) => {
      calls.push(`send:${message.to}`);
      sent.push(message);
      return Promise.resolve({ status: 'ok', ticketId: null });
    },
    handleDeviceNotRegistered: (token) => {
      calls.push(`dnr:${token}`);
      return Promise.resolve();
    },
    nowSeconds: () => NOW,
    randomBytes: (length) => new Uint8Array(length).map((_, i) => (i + counter++) & 0xff),
    ...overrides,
  };
  return { deps, sent, calls };
}

Deno.test('signer output verifies with the shared verifier (fixed vector)', async () => {
  assertEquals(await signBudgetAlertHint(SECRET_1, 'oKGio6SlpqeoqaqrrK2urw', 1798700000), 'QpTKgcX7O6Zqt2TKZIRgrQ');
  assertEquals(await signBudgetAlertHint(SECRET_2, 'AAAAAAAAAAAAAAAAAAAAAA', 0), 'GWKJXKfBCR6Uum0SUB-LCw');
  const hint = await createBudgetAlertHint(SECRET_1, NOW, (n) => crypto.getRandomValues(new Uint8Array(n)));
  assertEquals(hint.exp, String(NOW + 3600));
  assertEquals(hint.nonce.length, 22);
  assertEquals(hint.sig.length, 22);
  const result = verifyBudgetAlertHint(hint, { hintSecret: SECRET_1, seenNonces: {} }, NOW);
  assert(result.accept);
  assertEquals(verifyBudgetAlertHint(hint, { hintSecret: SECRET_2, seenNonces: {} }, NOW).accept, false);
  await assertRejects(() => signBudgetAlertHint(new Uint8Array(31), 'AAAAAAAAAAAAAAAAAAAAAA', 0));
});

Deno.test('S29: payload data is exactly event_type, nonce, exp and sig', async () => {
  const h = harness([dest(1)]);
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent.length, 1);
  assertEquals(Object.keys(h.sent[0].data).sort(), ['event_type', 'exp', 'nonce', 'sig']);
  assertEquals(h.sent[0].data.event_type, 'budget_update');
  const serialized = JSON.stringify(h.sent[0]);
  for (const forbidden of [USER, dest(1).binding_id, dest(1).binding_ref, 'title', 'body', 'sound', 'channelId']) {
    assert(!serialized.includes(forbidden), forbidden);
  }
});

Deno.test('payload builder copies only the four fields even if given more', () => {
  const extra = { event_type: 'budget_update', nonce: 'n', exp: '1', sig: 's', group_id: 'x' } as never;
  const message = buildBudgetAlertPushMessage(dest(1), extra, 'silent');
  assertEquals(Object.keys(message!.data).sort(), ['event_type', 'exp', 'nonce', 'sig']);
});

Deno.test('Android payload is data-only with high priority', async () => {
  const h = harness([dest(1)]);
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(Object.keys(h.sent[0]).sort(), ['data', 'priority', 'to', 'ttl']);
  assertEquals(h.sent[0].priority, 'high');
  assertEquals(h.sent[0].ttl, 3600);
  assertEquals(h.sent[0].to, dest(1).push_token);
});

Deno.test('S32: iOS payload is silent only, with no title, body or sound', async () => {
  const h = harness([dest(1, { platform: 'ios' })]);
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(Object.keys(h.sent[0]).sort(), ['_contentAvailable', 'data', 'priority', 'to', 'ttl']);
  assertEquals((h.sent[0] as { _contentAvailable: boolean })._contentAvailable, true);
  assertEquals(h.sent[0].priority, 'normal');
});

Deno.test('S23: iOS mode off skips iOS but still sends Android', async () => {
  const h = harness([dest(1, { platform: 'ios' }), dest(2)], {
    readRuntimeConfig: () => Promise.resolve({ delivery_enabled: true, ios_delivery_mode: 'off' }),
  });
  const result = await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent.map((m) => m.to), [dest(2).push_token]);
  assertEquals(result, { sent: 1, skipped: 1, skipReason: null });
});

Deno.test('extension-filtered mode: contract-2 iOS skipped in this release, contract-1 iOS gets silent', async () => {
  const h = harness([dest(1, { platform: 'ios', alert_contract: 2 }), dest(2, { platform: 'ios' })], {
    readRuntimeConfig: () => Promise.resolve({ delivery_enabled: true, ios_delivery_mode: 'nse_filtered' }),
  });
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent.length, 1);
  assertEquals(h.sent[0].to, dest(2).push_token);
  assert('_contentAvailable' in h.sent[0]);
});

Deno.test('S38: contract-2 phone in silent mode still receives silent push', async () => {
  const h = harness([dest(1, { platform: 'ios', alert_contract: 2 })]);
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent.length, 1);
  assert('_contentAvailable' in h.sent[0]);
});

Deno.test('S23: delivery_enabled false skips before any lookup', async () => {
  const h = harness([dest(1)], {
    readRuntimeConfig: () => Promise.resolve({ delivery_enabled: false, ios_delivery_mode: 'silent' }),
  });
  assertEquals(await deliverBudgetAlert(USER, h.deps), { sent: 0, skipped: 0, skipReason: 'delivery_off' });
  assertEquals(h.calls, []);
});

Deno.test('config read failure, null or unknown mode skips', async () => {
  for (
    const readRuntimeConfig of [
      () => Promise.reject(new Error('read failed')),
      () => Promise.resolve(null),
      () => Promise.resolve({ delivery_enabled: true, ios_delivery_mode: 'loud' } as unknown as BudgetAlertRuntimeConfig),
    ]
  ) {
    const h = harness([dest(1)], { readRuntimeConfig });
    assertEquals(await deliverBudgetAlert(USER, h.deps), { sent: 0, skipped: 0, skipReason: 'config_unavailable' });
    assertEquals(h.sent.length, 0);
  }
});

Deno.test('budget alert flag off or failing skips', async () => {
  for (const budgetAlertsEnabled of [() => Promise.resolve(false), () => Promise.reject(new Error('x'))]) {
    const h = harness([dest(1)], { budgetAlertsEnabled });
    assertEquals((await deliverBudgetAlert(USER, h.deps)).skipReason, 'flag_off');
    assertEquals(h.calls, []);
  }
});

Deno.test('S28: expense notification gate off or failing skips', async () => {
  for (const expenseNotificationsEnabled of [() => Promise.resolve(false), () => Promise.reject(new Error('x'))]) {
    const h = harness([dest(1)], { expenseNotificationsEnabled });
    assertEquals((await deliverBudgetAlert(USER, h.deps)).skipReason, 'expense_gate_off');
    assertEquals(h.calls, []);
  }
});

Deno.test('gates are re-read for each installation; config turned off mid-run stops later sends', async () => {
  let reads = 0;
  const h = harness([dest(1), dest(2), dest(3)], {
    readRuntimeConfig: () => {
      reads += 1;
      return Promise.resolve({ delivery_enabled: reads <= 2, ios_delivery_mode: 'silent' });
    },
  });
  const result = await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent.length, 1);
  assertEquals(result, { sent: 1, skipped: 2, skipReason: null });
  assertEquals(reads, 4);
});

Deno.test('order per installation: reserve, final check, send (final check closest to handoff)', async () => {
  const h = harness([dest(1)]);
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.calls, ['list', `reserve:${dest(1).binding_id}`, `current:${dest(1).binding_id}`, `send:${dest(1).push_token}`]);
});

Deno.test('S36/S8: final check empty skips that installation only', async () => {
  const stale = dest(1);
  const h = harness([dest(2)]);
  h.deps.listDestinations = () => Promise.resolve([stale, dest(2)]);
  h.deps.currentDestination = (id) => Promise.resolve(id === dest(2).binding_id ? dest(2) : null);
  const result = await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent.map((m) => m.to), [dest(2).push_token]);
  assertEquals(result, { sent: 1, skipped: 1, skipReason: null });
});

Deno.test('S27: the secret and address from the final check are used, not the lookup', async () => {
  const listed = dest(1, { hint_secret: SECRET_1 });
  const current = dest(1, { hint_secret: SECRET_2, push_token: 'ExponentPushToken[synthetic-rotated]' });
  const h = harness([listed], { currentDestination: () => Promise.resolve(current) });
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent[0].to, current.push_token);
  assert(verifyBudgetAlertHint(h.sent[0].data, { hintSecret: SECRET_2, seenNonces: {} }, NOW).accept);
  assert(!verifyBudgetAlertHint(h.sent[0].data, { hintSecret: SECRET_1, seenNonces: {} }, NOW).accept);
});

Deno.test('reservation refused skips without a final check or send', async () => {
  const h = harness([dest(1)], { reserve: () => Promise.resolve(false) });
  assertEquals((await deliverBudgetAlert(USER, h.deps)).sent, 0);
  assertEquals(h.calls, ['list']);
});

Deno.test('S10: two phones get distinct fresh nonces and their own secrets', async () => {
  const h = harness([dest(1, { hint_secret: SECRET_1 }), dest(2, { hint_secret: SECRET_2 })]);
  await deliverBudgetAlert(USER, h.deps);
  assertEquals(h.sent.length, 2);
  assert(h.sent[0].data.nonce !== h.sent[1].data.nonce);
  assert(verifyBudgetAlertHint(h.sent[0].data, { hintSecret: SECRET_1, seenNonces: {} }, NOW).accept);
  assert(verifyBudgetAlertHint(h.sent[1].data, { hintSecret: SECRET_2, seenNonces: {} }, NOW).accept);
  assert(!verifyBudgetAlertHint(h.sent[1].data, { hintSecret: SECRET_1, seenNonces: {} }, NOW).accept);
});

Deno.test('cap: never more than 20 sends even if the lookup returns more', async () => {
  const many = Array.from({ length: 25 }, (_, i) => dest(i + 1));
  const h = harness(many);
  assertEquals((await deliverBudgetAlert(USER, h.deps)).sent, 20);
});

Deno.test('DeviceNotRegistered ends that binding only; other phones still send', async () => {
  const h = harness([dest(1), dest(2)]);
  h.deps.send = (message) => {
    h.sent.push(message);
    return Promise.resolve(message.to === dest(1).push_token ? { status: 'device_not_registered' } : { status: 'ok', ticketId: 't' });
  };
  const result = await deliverBudgetAlert(USER, h.deps);
  assert(h.calls.includes(`dnr:${dest(1).push_token}`));
  assert(!h.calls.includes(`dnr:${dest(2).push_token}`));
  assertEquals(result, { sent: 1, skipped: 1, skipReason: null });
});

Deno.test('one phone throwing never affects another', async () => {
  const h = harness([dest(1), dest(2)]);
  h.deps.send = (message) => {
    if (message.to === dest(1).push_token) return Promise.reject(new Error('network'));
    h.sent.push(message);
    return Promise.resolve({ status: 'ok', ticketId: null });
  };
  h.deps.handleDeviceNotRegistered = () => Promise.reject(new Error('x'));
  assertEquals(await deliverBudgetAlert(USER, h.deps), { sent: 1, skipped: 1, skipReason: null });
});

Deno.test('lookup failure skips with lookup_failed', async () => {
  const h = harness([], { listDestinations: () => Promise.reject(new Error('x')) });
  assertEquals(await deliverBudgetAlert(USER, h.deps), { sent: 0, skipped: 0, skipReason: 'lookup_failed' });
});

Deno.test('parseHintSecretBytea accepts only \\x + 64 hex chars', () => {
  const parsed = parseHintSecretBytea('\\x' + '00'.repeat(31) + 'ff');
  assertEquals(parsed?.length, 32);
  assertEquals(parsed?.[31], 255);
  for (const bad of ['\\x' + '00'.repeat(31), '00'.repeat(32), '\\x' + 'zz'.repeat(32), null, 5]) {
    assertEquals(parseHintSecretBytea(bad), null);
  }
  assertEquals(hintSecretToBase64(SECRET_2), 'WlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlo=');
});

// --- database adapters with a stubbed client (no network) -------------------

function fakeAdmin(rpcData: Record<string, unknown>, configRow: unknown) {
  const log: unknown[] = [];
  const admin: BudgetAlertAdminClient = {
    rpc(fn, args) {
      log.push(['rpc', fn, args]);
      return Promise.resolve({ data: rpcData[fn] ?? null, error: null });
    },
    from(table) {
      return {
        select: (columns) => ({
          eq: (column, value) => ({
            maybeSingle: () => {
              log.push(['select', table, columns, column, value]);
              return Promise.resolve({ data: configRow, error: null });
            },
          }),
        }),
        update: (values) => ({
          eq: (column, value) => {
            log.push(['update', table, values, column, value]);
            return Promise.resolve({ error: null });
          },
        }),
      };
    },
  };
  return { admin, log };
}

const ROW = {
  binding_id: dest(1).binding_id,
  binding_ref: dest(1).binding_ref,
  hint_secret: '\\x' + '5a'.repeat(32),
  push_token: dest(1).push_token,
  platform: 'android',
  alert_contract: 1,
};

Deno.test('store: reads config strictly and maps destinations', async () => {
  const { admin } = fakeAdmin(
    { budget_alert_destinations: [ROW, { ...ROW, hint_secret: 'bad' }] },
    { delivery_enabled: true, ios_delivery_mode: 'silent' },
  );
  const store = createBudgetAlertStore(admin);
  assertEquals(await store.readRuntimeConfig(), { delivery_enabled: true, ios_delivery_mode: 'silent' });
  const list = await store.listDestinations(USER);
  assertEquals(list.length, 1);
  assertEquals(list[0].hint_secret, SECRET_2);
  assertEquals(await createBudgetAlertStore(fakeAdmin({}, { delivery_enabled: 'yes' }).admin).readRuntimeConfig(), null);
  assertEquals(await createBudgetAlertStore(fakeAdmin({}, null).admin).readRuntimeConfig(), null);
});

Deno.test('store: final check returns exactly one row or nothing', async () => {
  assertEquals(
    (await createBudgetAlertStore(fakeAdmin({ budget_alert_destination_current: [ROW] }, null).admin)
      .currentDestination(ROW.binding_id, ROW.binding_ref))?.binding_id,
    ROW.binding_id,
  );
  assertEquals(
    await createBudgetAlertStore(fakeAdmin({ budget_alert_destination_current: [] }, null).admin)
      .currentDestination(ROW.binding_id, ROW.binding_ref),
    null,
  );
});

Deno.test('store: DeviceNotRegistered revokes first, then deactivates the address', async () => {
  const { admin, log } = fakeAdmin({}, null);
  await createBudgetAlertStore(admin).handleDeviceNotRegistered(ROW.push_token);
  assertEquals(log, [
    ['rpc', 'revoke_alert_installations_for_push_token', { p_push_token: ROW.push_token, p_reason: 'device_not_registered' }],
    ['update', 'push_tokens', { active: false, last_error: 'DeviceNotRegistered' }, 'expo_push_token', ROW.push_token],
  ]);
});
