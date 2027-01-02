import { assertEquals } from 'jsr:@std/assert@1';
import {
  captureEmptyGroupPushShown,
  composeEmptyGroupPush,
  emptyGroupNudgeEnabled,
  type EmptyGroupPush,
  type PushOutcome,
  runEmptyGroupNudges,
  sendEmptyGroupPush,
} from './empty-group-nudges.ts';

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const NOW = new Date('2027-01-10T05:30:00Z'); // 11:00 IST
const HOUR = 60 * 60 * 1000;
/** `timestamp` columns come back without a zone. */
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString().replace('Z', '');

/** In-memory tables that apply every filter they are given. */
function fakeSupabase(tables: Tables) {
  const time = (value: unknown) => Date.parse(/Z$/.test(String(value)) ? String(value) : `${value}Z`);
  return {
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let range: [number, number] = [0, Infinity];
      let remove = false;
      const query = {
        select: () => query,
        delete: () => (remove = true, query),
        order: () => query,
        range: (from: number, to: number) => (range = [from, to], query),
        eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
        in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
        not: (column: string, _op: string, value: unknown) => (filters.push((row) => row[column] !== value), query),
        gt: (column: string, value: string) => (filters.push((row) => time(row[column]) > time(value)), query),
        gte: (column: string, value: string) => (filters.push((row) => time(row[column]) >= time(value)), query),
        lte: (column: string, value: string) => (filters.push((row) => time(row[column]) <= time(value)), query),
        insert: (row: Row) => {
          if (tables[table].some((existing) => existing.group_id === row.group_id)) {
            return Promise.resolve({ error: { code: '23505' } });
          }
          tables[table].push(row);
          return Promise.resolve({ error: null });
        },
        then: (resolve: (value: { data: Row[]; error: null }) => void) => {
          const data = tables[table].filter((row) => filters.every((filter) => filter(row)));
          if (remove) tables[table] = tables[table].filter((row) => !data.includes(row));
          resolve({ data: data.slice(range[0], range[1] + 1), error: null });
        },
      };
      return query;
    },
  };
}

function goaTrip(): Tables {
  return {
    groups: [{ id: 'goa', name: 'Goa trip', kind: 'standard', created_by: 'asha', created_at: hoursAgo(26) }],
    group_members: [{ group_id: 'goa', user_id: 'asha', status: 'active', archived_at: null, hidden_at: null }],
    participants: [{ group_id: 'goa', user_id: 'asha', type: 'member' }],
    transactions: [],
    settlements: [],
    notification_preferences: [{ user_id: 'asha', push_enabled: true, permission_status: 'granted' }],
    push_tokens: [
      { user_id: 'asha', expo_push_token: 'asha-phone', active: true },
      { user_id: 'asha', expo_push_token: 'asha-old-phone', active: false },
      { user_id: 'dev', expo_push_token: 'dev-phone', active: true },
    ],
    empty_group_nudge_deliveries: [],
  };
}

async function run(
  tables: Tables,
  options: { now?: Date; dryRun?: boolean; enabled?: boolean; outcome?: PushOutcome } = {},
) {
  const pushes: Array<{ tokens: string[]; push: EmptyGroupPush }> = [];
  const shown: Array<[string, boolean]> = [];
  const result = await runEmptyGroupNudges({
    supabase: fakeSupabase(tables),
    isEnabled: () => Promise.resolve(options.enabled ?? true),
    sendPush: (tokens, push) => {
      pushes.push({ tokens, push });
      return Promise.resolve(options.outcome ?? 'sent');
    },
    captureShown: (userId, alone) => {
      shown.push([userId, alone]);
      return Promise.resolve();
    },
  }, { dryRun: options.dryRun ?? false, now: options.now ?? NOW });
  return { result, pushes, shown };
}

Deno.test('the creator of an empty group gets one push on active devices only', async () => {
  const tables = goaTrip();
  const { result, pushes, shown } = await run(tables);
  assertEquals(pushes, [{
    tokens: ['asha-phone'],
    push: {
      title: 'Goa trip',
      body: 'Add the first expense. It takes a minute.',
      data: { schema_version: 1, route: 'empty_group_nudge', group_id: 'goa' },
    },
  }]);
  assertEquals(shown, [['asha', true]]);
  assertEquals([result.eligible, result.sent, result.skipped, result.failed], [1, 1, 0, 0]);
  assertEquals(tables.empty_group_nudge_deliveries, [{ group_id: 'goa', user_id: 'asha' }]);

  // The next hourly run finds the row and sends nothing.
  assertEquals((await run(tables)).pushes, []);
});

Deno.test('two runs at the same time send one push', async () => {
  const tables = goaTrip();
  const runs = await Promise.all([run(tables), run(tables)]);
  assertEquals(runs.flatMap((each) => each.pushes).length, 1);
  assertEquals(runs.map((each) => each.result.sent + each.result.skipped), [1, 1]);
});

const noPush: Array<[string, (tables: Tables) => void]> = [
  ['an expense in the group', (t) => t.transactions.push({ group_id: 'goa', user_id: 'dev', type: 'expense', created_at: hoursAgo(1) })],
  ['a payment in the group', (t) => t.settlements.push({ group_id: 'goa' })],
  ['an expense by the creator in another group this week', (t) => t.transactions.push({ group_id: 'flat', user_id: 'asha', type: 'expense', created_at: hoursAgo(100) })],
  ['a creator who left', (t) => t.group_members[0].status = 'left'],
  ['no membership row', (t) => t.group_members = []],
  ['an archived group', (t) => t.group_members[0].archived_at = hoursAgo(1)],
  ['a hidden group', (t) => t.group_members[0].hidden_at = hoursAgo(1)],
  ['a deleted group', (t) => t.groups = []],
  ['a direct ledger', (t) => t.groups[0].kind = 'direct'],
  ['a one-off ledger', (t) => t.groups[0].kind = 'oneoff'],
  ['a group under 24 hours old', (t) => t.groups[0].created_at = hoursAgo(23)],
  ['a group 48 hours old', (t) => t.groups[0].created_at = hoursAgo(48)],
  ['push turned off', (t) => t.notification_preferences[0].push_enabled = false],
  ['permission denied', (t) => t.notification_preferences[0].permission_status = 'denied'],
  ['no push preference', (t) => t.notification_preferences = []],
  ['no active device', (t) => t.push_tokens[0].active = false],
];
for (const [name, change] of noPush) {
  Deno.test(`no push and no record for ${name}`, async () => {
    const tables = goaTrip();
    change(tables);
    assertEquals((await run(tables)).pushes, []);
    assertEquals(tables.empty_group_nudge_deliveries, []);
  });
}

Deno.test('expenses that do not count leave the reminder on', async () => {
  const tables = goaTrip();
  tables.transactions.push(
    { group_id: 'flat', user_id: 'asha', type: 'expense', created_at: hoursAgo(8 * 24) },
    { group_id: 'flat', user_id: 'dev', type: 'expense', created_at: hoursAgo(1) },
    { group_id: null, user_id: 'asha', type: 'expense', created_at: hoursAgo(1) },
  );
  assertEquals((await run(tables)).pushes.length, 1);
});

Deno.test('no push outside 10:00 to 20:00 India time', async () => {
  assertEquals((await run(goaTrip(), { now: new Date('2027-01-10T04:29:00Z') })).pushes, []);
  assertEquals((await run(goaTrip(), { now: new Date('2027-01-10T14:30:00Z') })).pushes, []);
});

Deno.test('the flag off and a dry run send and record nothing', async () => {
  for (const options of [{ enabled: false }, { dryRun: true }]) {
    const tables = goaTrip();
    const { result, pushes } = await run(tables, options);
    assertEquals(result.eligible, 1);
    assertEquals(pushes, []);
    assertEquals(tables.empty_group_nudge_deliveries, []);
  }
});

Deno.test('a refused push may be tried again, an uncertain one never is', async () => {
  const refused = goaTrip();
  const first = await run(refused, { outcome: 'rejected' });
  assertEquals([first.result.failed, first.shown], [1, []]);
  assertEquals((await run(refused)).pushes.length, 1);

  const uncertain = goaTrip();
  assertEquals((await run(uncertain, { outcome: 'unknown' })).result.failed, 1);
  assertEquals((await run(uncertain)).pushes, []);
});

Deno.test('analytics say whether anyone else is in the group', async () => {
  const withInvite = goaTrip();
  withInvite.participants.push({ group_id: 'goa', user_id: null, type: 'invited' });
  assertEquals((await run(withInvite)).shown, [['asha', false]]);

  const onlyFormer = goaTrip();
  onlyFormer.participants.push({ group_id: 'goa', user_id: 'dev', type: 'former' });
  assertEquals((await run(onlyFormer)).shown, [['asha', true]]);
});

Deno.test('a group without a name uses the app name as the title', () => {
  assertEquals(composeEmptyGroupPush('goa', '  ').title, 'SharedMoney');
  assertEquals(composeEmptyGroupPush('goa', null).title, 'SharedMoney');
});

Deno.test('the push result is read from the status and the tickets', async () => {
  const push = composeEmptyGroupPush('goa', 'Goa trip');
  const send = (status: number, body: unknown) =>
    sendEmptyGroupPush(['a', 'b'], push, () => Promise.resolve(Response.json(body, { status })));
  const ok = { status: 'ok' };
  const error = { status: 'error' };
  assertEquals(await send(200, { data: [ok, ok] }), 'sent');
  assertEquals(await send(200, { data: [error, ok] }), 'sent');
  assertEquals(await send(200, { data: [error, error] }), 'rejected');
  assertEquals(await send(200, {}), 'unknown');
  assertEquals(await send(400, {}), 'rejected');
  assertEquals(await send(503, {}), 'unknown');
  assertEquals(await sendEmptyGroupPush(['a'], push, () => Promise.reject(new Error('timeout'))), 'unknown');
});

Deno.test('the flag is off when neither PostHog nor local flags are set up', async () => {
  const names = ['FEATURE_FLAGS_PROVIDER', 'POSTHOG_PROJECT_TOKEN', 'LOCAL_FEATURE_FLAGS'];
  const before = names.map((name) => Deno.env.get(name));
  try {
    names.forEach((name) => Deno.env.delete(name));
    assertEquals(await emptyGroupNudgeEnabled('asha'), false);
    Deno.env.set('FEATURE_FLAGS_PROVIDER', 'local');
    Deno.env.set('LOCAL_FEATURE_FLAGS', 'empty_group_nudge');
    assertEquals(await emptyGroupNudgeEnabled('asha'), true);
  } finally {
    names.forEach((name, i) => before[i] === undefined ? Deno.env.delete(name) : Deno.env.set(name, before[i]));
  }
});

Deno.test('analytics send the channel and whether the person is alone, nothing else', async () => {
  const before = Deno.env.get('POSTHOG_PROJECT_TOKEN');
  let body: Row = {};
  try {
    Deno.env.set('POSTHOG_PROJECT_TOKEN', 'test-token');
    await captureEmptyGroupPushShown('asha', true, (_url, init) => {
      body = JSON.parse(String(init?.body));
      return Promise.resolve(new Response('{}'));
    });
    // A failed capture is ignored.
    await captureEmptyGroupPushShown('asha', true, () => Promise.reject(new Error('offline')));
  } finally {
    if (before === undefined) Deno.env.delete('POSTHOG_PROJECT_TOKEN');
    else Deno.env.set('POSTHOG_PROJECT_TOKEN', before);
  }
  assertEquals(body.event, 'empty_group_nudge_shown');
  assertEquals(body.properties, { channel: 'push', alone: true, $lib: 'sharedmoney-edge' });
});
