import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import {
  alertThresholdToSend,
  budgetLevel,
  budgetMonthKey,
  budgetMonthRange,
  budgetPercentUsed,
  budgetPeriodKey,
  composeBudgetAlertPush,
  computeGroupBudgetStatus,
  createBudgetConverter,
  groupBudgetAccess,
  groupBudgetReadGate,
  groupBudgetWriteRefusal,
  parseGroupBudgetUpdate,
  reachedBudgetThresholds,
  readGroupBudget,
  sameGroupBudget,
  sumBudgetSpending,
  transactionAffectsBudget,
} from './groupBudget.ts';

const GROUP_ID = '12345678-1234-4123-8123-123456789abc';
const DEC_19 = new Date('2026-12-19T10:00:00Z');

Deno.test('parseGroupBudgetUpdate accepts a budget and null to clear', () => {
  assertEquals(parseGroupBudgetUpdate({ amount: 50000, currency: 'inr', period: 'monthly' }), {
    ok: true,
    value: { amount: 50000, currency: 'INR', period: 'monthly' },
  });
  assertEquals(parseGroupBudgetUpdate(null), { ok: true, value: null });
});

Deno.test('parseGroupBudgetUpdate rejects bad amounts, currencies and periods', () => {
  for (const input of [
    { amount: 0, currency: 'INR', period: 'total' },
    { amount: -5, currency: 'INR', period: 'total' },
    { amount: '500', currency: 'INR', period: 'total' },
    { amount: 10.555, currency: 'INR', period: 'total' },
    { amount: 2_000_000_000, currency: 'INR', period: 'total' },
    { amount: 100, currency: 'RUPEES', period: 'total' },
    { amount: 100, currency: 'INR', period: 'weekly' },
    [],
    'budget',
  ]) {
    assertEquals(parseGroupBudgetUpdate(input).ok, false, JSON.stringify(input));
  }
});

Deno.test('readGroupBudget reads stored rows and ignores partial ones', () => {
  assertEquals(
    readGroupBudget({ budget_amount: '1250.50', budget_currency: 'EUR', budget_period: 'total' }),
    { amount: 1250.5, currency: 'EUR', period: 'total' },
  );
  assertEquals(readGroupBudget({ budget_amount: null, budget_currency: null, budget_period: null }), null);
  assertEquals(readGroupBudget({ budget_amount: 100, budget_currency: 'EUR', budget_period: null }), null);
});

Deno.test('month keys and ranges use UTC and roll over the year', () => {
  assertEquals(budgetMonthKey(new Date('2026-12-31T23:59:59Z')), '2026-12');
  assertEquals(budgetMonthKey(new Date('2027-01-01T00:00:00Z')), '2027-01');
  assertEquals(budgetPeriodKey('total', DEC_19), 'total');
  assertEquals(budgetMonthRange('2026-12'), { start: '2026-12-01', end: '2027-01-01' });
  assertEquals(budgetMonthRange('2026-02'), { start: '2026-02-01', end: '2026-03-01' });
});

Deno.test('monthly spending counts only expenses dated this month', () => {
  const rows = [
    { amount: '100.10', currency: 'INR', date: '2026-12-01', type: 'expense' },
    { amount: 200, currency: 'inr', date: '2026-12-31', type: 'expense' },
    { amount: 999, currency: 'INR', date: '2026-11-30', type: 'expense' },
    { amount: 50, currency: 'INR', date: '2026-12-05', type: 'income' },
    { amount: 10, currency: 'USD', date: '2026-12-10', type: 'expense' },
  ];
  const monthly = sumBudgetSpending(rows, 'monthly', DEC_19);
  assertAlmostEquals(monthly.INR, 300.1);
  assertEquals(monthly.USD, 10);
  const total = sumBudgetSpending(rows, 'total', DEC_19);
  assertAlmostEquals(total.INR, 1299.1);
});

Deno.test('converter prefers group rates in either direction, then USD cross rates', () => {
  const convert = createBudgetConverter(
    { INR: 80, EUR: 0.9 },
    [{ from: 'EUR', to: 'INR', rate: 100 }],
  );
  assertEquals(convert(10, 'EUR', 'INR'), 1000);
  assertEquals(convert(1000, 'INR', 'EUR'), 10);
  assertEquals(convert(10, 'USD', 'INR'), 800);
  assertEquals(convert(5, 'GBP', 'INR'), null);
  assertEquals(convert(7, 'INR', 'INR'), 7);
});

Deno.test('status converts, rounds and reports currencies it could not convert', () => {
  const convert = createBudgetConverter({ INR: 80 }, []);
  const status = computeGroupBudgetStatus(
    { amount: 10000, currency: 'INR', period: 'monthly' },
    { INR: 7000, USD: 15, GBP: 20 },
    convert,
    DEC_19,
  );
  assertEquals(status.spent, 8200);
  assertEquals(status.remaining, 1800);
  assertEquals(status.level, 'near');
  assertEquals(status.period_key, '2026-12');
  assertEquals(status.unconverted_currencies, ['GBP']);
});

Deno.test('levels: exactly the limit is full, only more than it is over', () => {
  const convert = createBudgetConverter({}, []);
  const at = (spent: number) =>
    computeGroupBudgetStatus({ amount: 100, currency: 'USD', period: 'total' }, { USD: spent }, convert, DEC_19);
  assertEquals(at(79.99).level, 'under');
  assertEquals(at(80).level, 'near');
  assertEquals(at(99.99).level, 'near');
  assertEquals(at(100).level, 'full');
  assertEquals(at(100.01).level, 'over');
  assertEquals(at(130).remaining, -30);
  assertEquals(budgetLevel(0.1 + 0.2, 0.3), 'full');
});

Deno.test('percent used rounds down with float noise absorbed', () => {
  assertEquals(budgetPercentUsed(400 / 100000), 0);
  assertEquals(budgetPercentUsed(0.29), 29);
  assertEquals(budgetPercentUsed(0.999), 99);
  assertEquals(budgetPercentUsed(1), 100);
  assertEquals(budgetPercentUsed(1.0175), 101);
  assertEquals(budgetPercentUsed(0), 0);
  assertEquals(budgetPercentUsed(Number.NaN), 0);
});

Deno.test('alert thresholds: crossing both sends only 100', () => {
  assertEquals(reachedBudgetThresholds(0.79), []);
  assertEquals(reachedBudgetThresholds(0.8), [80]);
  assertEquals(reachedBudgetThresholds(0.7 + 0.1), [80]);
  assertEquals(reachedBudgetThresholds(1), [80, 100]);
  assertEquals(reachedBudgetThresholds(1.2), [80, 100]);
  assertEquals(alertThresholdToSend([]), null);
  assertEquals(alertThresholdToSend([80]), 80);
  assertEquals(alertThresholdToSend([100]), 100);
  assertEquals(alertThresholdToSend([80, 100]), 100);
});

Deno.test('status lists converted currencies for analytics', () => {
  const convert = createBudgetConverter({ INR: 80 }, []);
  const status = computeGroupBudgetStatus(
    { amount: 10000, currency: 'INR', period: 'total' },
    { INR: 100, USD: 1, GBP: 2 },
    convert,
    DEC_19,
  );
  assertEquals(status.converted_currencies, ['USD']);
  assertEquals(status.unconverted_currencies, ['GBP']);
});

Deno.test('sameGroupBudget compares limit in cents, currency and period', () => {
  const a = { amount: 50000, currency: 'INR', period: 'monthly' as const };
  assertEquals(sameGroupBudget(a, { ...a }), true);
  assertEquals(sameGroupBudget(a, { ...a, amount: 50000.004 }), true);
  assertEquals(sameGroupBudget(a, { ...a, amount: 50000.01 }), false);
  assertEquals(sameGroupBudget(a, { ...a, currency: 'USD' }), false);
  assertEquals(sameGroupBudget(a, { ...a, period: 'total' }), false);
  assertEquals(sameGroupBudget(a, null), false);
  assertEquals(sameGroupBudget(null, null), true);
});

function pushFor(
  budget: { amount: number; currency: string; period: 'total' | 'monthly' },
  spent: number,
  threshold: 80 | 100,
) {
  const status = computeGroupBudgetStatus(budget, { [budget.currency]: spent }, createBudgetConverter({}, []), DEC_19);
  return composeBudgetAlertPush({ groupId: GROUP_ID, groupName: 'Goa trip', threshold, status });
}

Deno.test('push copy: app money format with Indian grouping', () => {
  const total = { amount: 200000, currency: 'INR', period: 'total' as const };
  assertEquals(pushFor(total, 162500, 80).body, '81% of the ₹2,00,000 budget used (₹1,62,500 spent).');
  assertEquals(pushFor(total, 203500, 100).body, 'Over budget: ₹2,03,500 spent of the ₹2,00,000 budget.');
  assertEquals(pushFor(total, 200000, 100).body, 'Budget used up: ₹2,00,000 spent of the ₹2,00,000 budget.');
});

Deno.test('push copy: monthly variants', () => {
  const monthly = { amount: 40000, currency: 'INR', period: 'monthly' as const };
  assertEquals(pushFor(monthly, 32800, 80).body, "82% of this month's ₹40,000 budget used (₹32,800 spent).");
  assertEquals(pushFor(monthly, 41250, 100).body, "Over budget: ₹41,250 spent of this month's ₹40,000 budget.");
  assertEquals(pushFor(monthly, 40000, 100).body, "Budget used up: ₹40,000 spent of this month's ₹40,000 budget.");
});

Deno.test('push copy: other currencies keep their own format', () => {
  const eur = { amount: 1000, currency: 'EUR', period: 'total' as const };
  assertEquals(pushFor(eur, 1100.5, 100).body, 'Over budget: €1,100.50 spent of the €1,000.00 budget.');
});

Deno.test('push: title is the group name and the route opens the group', () => {
  const push = pushFor({ amount: 200000, currency: 'INR', period: 'total' }, 162500, 80);
  assertEquals(push.title, 'Goa trip');
  assertEquals(push.data, { schema_version: 1, route: 'group', group_id: GROUP_ID, kind: 'group_budget' });
});

Deno.test('access: former members are refused before any flag call', async () => {
  let flagCalls = 0;
  const flag = (value: boolean) => () => {
    flagCalls += 1;
    return Promise.resolve(value);
  };
  assertEquals(await groupBudgetAccess({ status: 'left' }, flag(true)), 'not-member');
  assertEquals(await groupBudgetAccess(null, flag(true)), 'not-member');
  assertEquals(flagCalls, 0);
  assertEquals(await groupBudgetAccess({ status: 'active' }, flag(true)), 'ok');
  assertEquals(await groupBudgetAccess({ status: 'active' }, flag(false)), 'flag-off');
  assertEquals(await groupBudgetAccess({ status: 'active' }, () => Promise.reject(new Error('down'))), 'flag-off');
});

Deno.test('only expense writes run the alert check', () => {
  assertEquals(transactionAffectsBudget('expense'), true);
  assertEquals(transactionAffectsBudget('settlement'), false);
  assertEquals(transactionAffectsBudget('income'), false);
  assertEquals(transactionAffectsBudget(null), false);
});

Deno.test('former member: reading and changing are refused', async () => {
  const access = await groupBudgetAccess({ status: 'left' }, () => Promise.resolve(true));
  assertEquals(groupBudgetReadGate(access), {
    refuse: { status: 403, code: 'PERMISSION_DENIED', message: 'Not an active group member' },
  });
  assertEquals(groupBudgetWriteRefusal(access)?.status, 403);
});

Deno.test('flag off: no budget data on read, PATCH refused with a generic message', async () => {
  const access = await groupBudgetAccess({ status: 'active' }, () => Promise.resolve(false));
  assertEquals(groupBudgetReadGate(access), { respond: { feature_enabled: false, budget: null } });
  assertEquals(groupBudgetWriteRefusal(access), {
    status: 403,
    code: 'PERMISSION_DENIED',
    message: 'This setting is not available',
  });
});

Deno.test('flag on, active member: read loads and PATCH goes on', async () => {
  const access = await groupBudgetAccess({ status: 'active' }, () => Promise.resolve(true));
  assertEquals(groupBudgetReadGate(access), { load: true });
  assertEquals(groupBudgetWriteRefusal(access), null);
});
