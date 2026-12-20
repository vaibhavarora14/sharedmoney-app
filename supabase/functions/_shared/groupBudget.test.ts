import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import {
  budgetMonthKey,
  budgetMonthRange,
  budgetPeriodKey,
  composeBudgetAlertPush,
  computeGroupBudgetStatus,
  createBudgetConverter,
  parseGroupBudgetUpdate,
  reachedBudgetThresholds,
  readGroupBudget,
  sumBudgetSpending,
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

Deno.test('levels and alert thresholds', () => {
  const convert = createBudgetConverter({}, []);
  const at = (spent: number) =>
    computeGroupBudgetStatus({ amount: 100, currency: 'USD', period: 'total' }, { USD: spent }, convert, DEC_19);
  assertEquals(at(79.99).level, 'under');
  assertEquals(at(80).level, 'near');
  assertEquals(at(100).level, 'over');
  assertEquals(at(130).remaining, -30);
  assertEquals(reachedBudgetThresholds(0.79), []);
  assertEquals(reachedBudgetThresholds(0.8), [80]);
  assertEquals(reachedBudgetThresholds(1.2), [80, 100]);
});

Deno.test('alert push opens the group and names the period', () => {
  const convert = createBudgetConverter({}, []);
  const monthly = computeGroupBudgetStatus(
    { amount: 50000, currency: 'INR', period: 'monthly' },
    { INR: 41000 },
    convert,
    DEC_19,
  );
  const near = composeBudgetAlertPush({ groupId: GROUP_ID, groupName: 'Flat 4B', threshold: 80, status: monthly });
  assertEquals(near.title, 'Flat 4B');
  assertEquals(near.body, "82% of this month's INR 50000.00 budget used (INR 41000.00 spent).");
  assertEquals(near.data, { schema_version: 1, route: 'group', group_id: GROUP_ID });

  const total = computeGroupBudgetStatus(
    { amount: 1000, currency: 'EUR', period: 'total' },
    { EUR: 1100 },
    convert,
    DEC_19,
  );
  const over = composeBudgetAlertPush({ groupId: GROUP_ID, groupName: 'Lisbon', threshold: 100, status: total });
  assertEquals(over.body, 'Over budget: EUR 1100.00 spent of the EUR 1000.00 budget.');
});
