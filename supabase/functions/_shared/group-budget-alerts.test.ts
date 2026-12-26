import { assertEquals } from 'jsr:@std/assert@1';
import {
  type BudgetAlertDeps,
  type BudgetAlertGroupRow,
  type BudgetAlertPreferenceRow,
  type BudgetAlertTokenRow,
  budgetAlertDeliveryTokens,
  checkGroupBudgetAlerts,
  safelyCheckGroupBudgetAlerts,
} from './group-budget-alerts.ts';
import type { ExpoPushMessage } from './expo-push.ts';
import {
  type BudgetSpendingRow,
  computeGroupBudgetStatus,
  createBudgetConverter,
  type GroupBudgetAlertThreshold,
  sumBudgetSpending,
} from './groupBudget.ts';

// All ids and names are made up.
const GROUP_ID = '79610000-0000-4000-8000-0000000000aa';
const SAVER = 'user-saver';
const ANNA = 'user-anna';
const BEN = 'user-ben';
const CARA = 'user-cara';
const DEC_19 = new Date('2026-12-19T10:00:00Z');

interface World {
  group: BudgetAlertGroupRow | null;
  expenses: BudgetSpendingRow[];
  members: string[];
  sent: Array<{ periodKey: string; threshold: GroupBudgetAlertThreshold }>;
  preferences: BudgetAlertPreferenceRow[];
  tokens: BudgetAlertTokenRow[];
  flagOff: Set<string>;
}

function world(overrides: Partial<World> = {}): World {
  return {
    group: {
      id: GROUP_ID,
      name: 'Goa trip',
      kind: 'standard',
      budget_amount: '1000.00',
      budget_currency: 'INR',
      budget_period: 'total',
    },
    expenses: [],
    members: [SAVER, ANNA, BEN],
    sent: [],
    preferences: [SAVER, ANNA, BEN, CARA].map((user_id) => ({
      user_id,
      push_enabled: true,
      permission_status: 'granted',
    })),
    tokens: [SAVER, ANNA, BEN, CARA].map((user_id) => ({ user_id, expo_push_token: `token-${user_id}` })),
    flagOff: new Set(),
    ...overrides,
  };
}

function harness(w: World) {
  const pushes: Array<{ tokens: string[]; push: ExpoPushMessage }> = [];
  const events: Array<{ event: string; properties: Record<string, unknown> }> = [];
  const flagCalls: string[] = [];
  const deps: BudgetAlertDeps = {
    now: () => DEC_19,
    store: {
      loadGroup: () => Promise.resolve(w.group),
      loadStatus: (_groupId, budget, now) =>
        Promise.resolve(computeGroupBudgetStatus(
          budget,
          sumBudgetSpending(w.expenses, budget.period, now),
          createBudgetConverter({}, []),
          now,
        )),
      loadActiveMemberIds: () => Promise.resolve([...w.members]),
      claimThresholds: (_groupId, periodKey, thresholds) => {
        const fresh = thresholds.filter((threshold) =>
          !w.sent.some((row) => row.periodKey === periodKey && row.threshold === threshold)
        );
        for (const threshold of fresh) w.sent.push({ periodKey, threshold });
        return Promise.resolve(fresh);
      },
      loadPreferences: (ids) => Promise.resolve(w.preferences.filter((row) => ids.includes(row.user_id))),
      loadActiveTokens: (ids) => Promise.resolve(w.tokens.filter((row) => ids.includes(row.user_id))),
    },
    isFlagEnabled: (userId) => {
      flagCalls.push(userId);
      return Promise.resolve(!w.flagOff.has(userId));
    },
    sendPush: (tokens, push) => {
      pushes.push({ tokens: [...tokens].sort(), push });
      return Promise.resolve(true);
    },
    capture: (event, _distinctId, properties) => {
      events.push({ event, properties });
      return Promise.resolve();
    },
  };
  return { deps, pushes, events, flagCalls };
}

const expense = (amount: number, date = '2026-12-10'): BudgetSpendingRow => ({
  amount,
  currency: 'INR',
  date,
  type: 'expense',
});

Deno.test('80% alert goes to the other members, never the saver', async () => {
  const w = world({ expenses: [expense(810)] });
  const h = harness(w);
  const result = await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(result, { sent: 80, devices: 2 });
  assertEquals(h.pushes.length, 1);
  assertEquals(h.pushes[0].tokens, ['token-user-anna', 'token-user-ben']);
  assertEquals(h.pushes[0].push.title, 'Goa trip');
  assertEquals(h.pushes[0].push.body, '81% of the ₹1,000 budget used (₹810 spent).');
  assertEquals(h.events, [{ event: 'group_budget_alert_sent', properties: { threshold: 80 } }]);
});

Deno.test('members with notifications off or no device get nothing', async () => {
  const w = world({
    expenses: [expense(900)],
    members: [SAVER, ANNA, BEN, CARA],
    preferences: [
      { user_id: ANNA, push_enabled: false, permission_status: 'granted' },
      { user_id: BEN, push_enabled: true, permission_status: 'denied' },
      { user_id: CARA, push_enabled: true, permission_status: 'granted' },
    ],
  });
  const h = harness(w);
  await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(h.pushes[0].tokens, ['token-user-cara']);
});

Deno.test('delivery tokens: allowed recipients with a device only', () => {
  assertEquals(
    budgetAlertDeliveryTokens(
      [ANNA, BEN],
      [
        { user_id: ANNA, push_enabled: true, permission_status: 'granted' },
        { user_id: BEN, push_enabled: null, permission_status: 'granted' },
        { user_id: CARA, push_enabled: true, permission_status: 'granted' },
      ],
      [
        { user_id: ANNA, expo_push_token: 'a1' },
        { user_id: ANNA, expo_push_token: null },
        { user_id: BEN, expo_push_token: 'b1' },
        { user_id: CARA, expo_push_token: 'c1' },
      ],
    ),
    ['a1'],
  );
});

Deno.test('one-to-one and one-off ledgers are skipped', async () => {
  for (const kind of ['direct', 'oneoff']) {
    const w = world({ expenses: [expense(2000)] });
    w.group = { ...w.group!, kind };
    const h = harness(w);
    const result = await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
    assertEquals(result.sent, null, kind);
    assertEquals(h.pushes.length, 0);
    assertEquals(h.flagCalls.length, 0);
    assertEquals(w.sent.length, 0);
  }
});

Deno.test('no budget: no flag calls and no sends', async () => {
  const w = world({ expenses: [expense(5000)] });
  w.group = { ...w.group!, budget_amount: null, budget_currency: null, budget_period: null };
  const h = harness(w);
  await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(h.flagCalls, []);
  assertEquals(h.pushes.length, 0);
});

Deno.test('crossing 80% and 100% in one save sends only the 100% push', async () => {
  const w = world({ expenses: [expense(1035)] });
  const h = harness(w);
  const result = await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(result.sent, 100);
  assertEquals(h.pushes.length, 1);
  assertEquals(h.pushes[0].push.body, 'Over budget: ₹1,035 spent of the ₹1,000 budget.');
  assertEquals(w.sent.map((row) => row.threshold).sort(), [100, 80]);
});

Deno.test('landing exactly on the limit says "Budget used up"', async () => {
  const w = world({ expenses: [expense(1000)] });
  const h = harness(w);
  await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(h.pushes[0].push.body, 'Budget used up: ₹1,000 spent of the ₹1,000 budget.');
});

Deno.test('a second save over the same threshold sends nothing', async () => {
  const w = world({ expenses: [expense(850)] });
  const h = harness(w);
  await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  w.expenses.push(expense(20));
  const second = await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: ANNA });
  assertEquals(second.sent, null);
  assertEquals(h.pushes.length, 1);
});

Deno.test('an edit moving an expense into the current month triggers the check', async () => {
  const w = world({ expenses: [expense(500, '2026-12-02'), expense(400, '2026-11-28')] });
  w.group = { ...w.group!, budget_period: 'monthly' };
  const h = harness(w);
  const before = await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(before.sent, null);
  // The November expense is edited to a December date.
  w.expenses[1] = expense(400, '2026-12-18');
  const after = await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(after.sent, 80);
  assertEquals(w.sent, [{ periodKey: '2026-12', threshold: 80 }]);
  assertEquals(h.pushes[0].push.body, "90% of this month's ₹1,000 budget used (₹900 spent).");
});

Deno.test('a recipient with the flag off gets no push', async () => {
  const w = world({ expenses: [expense(850)], flagOff: new Set([BEN]) });
  const h = harness(w);
  await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(h.pushes[0].tokens, ['token-user-anna']);
  assertEquals(h.flagCalls.sort(), [ANNA, BEN]);
});

Deno.test('flag off for everyone: no sends, thresholds left unclaimed', async () => {
  const w = world({ expenses: [expense(850)], flagOff: new Set([SAVER, ANNA, BEN]) });
  const h = harness(w);
  const result = await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(result.sent, null);
  assertEquals(h.pushes.length, 0);
  assertEquals(w.sent.length, 0);
  assertEquals(h.events.length, 0);
});

Deno.test('former members are not recipients (active members only)', async () => {
  // The store returns active members only; a member who left is absent.
  const w = world({ expenses: [expense(850)], members: [SAVER, ANNA] });
  const h = harness(w);
  await checkGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(h.pushes[0].tokens, ['token-user-anna']);
  assertEquals(h.flagCalls, [ANNA]);
});

Deno.test('a failing check never throws and a failed push is not retried', async () => {
  const w = world({ expenses: [expense(850)] });
  const h = harness(w);
  h.deps.store.loadActiveMemberIds = () => Promise.reject(new Error('db down'));
  await safelyCheckGroupBudgetAlerts(h.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(h.pushes.length, 0);

  const w2 = world({ expenses: [expense(850)] });
  const h2 = harness(w2);
  let attempts = 0;
  h2.deps.sendPush = () => {
    attempts += 1;
    return Promise.resolve(false);
  };
  const result = await checkGroupBudgetAlerts(h2.deps, { groupId: GROUP_ID, actorUserId: SAVER });
  assertEquals(attempts, 1);
  assertEquals(result.sent, 80);
  assertEquals(w2.sent, [{ periodKey: 'total', threshold: 80 }]);
  assertEquals(h2.events.length, 0);
});
