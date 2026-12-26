import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { planGroupBudgetSave, saveGroupBudget, type GroupBudgetSaveStore } from './group-budget-save.ts';
import {
  computeGroupBudgetStatus,
  createBudgetConverter,
  type GroupBudget,
  type GroupBudgetAlertThreshold,
} from './groupBudget.ts';

const DEC_19 = new Date('2026-12-19T10:00:00Z');
const MONTHLY: GroupBudget = { amount: 50000, currency: 'INR', period: 'monthly' };

function harness(spentInr: number) {
  const writes: Array<{ budget: GroupBudget | null; reachedThresholds: GroupBudgetAlertThreshold[] }> = [];
  const store: GroupBudgetSaveStore = {
    loadStatus: (budget, now) =>
      Promise.resolve(computeGroupBudgetStatus(budget, { INR: spentInr }, createBudgetConverter({}, []), now)),
    writeBudget: (input) => {
      writes.push(input);
      return Promise.resolve();
    },
  };
  return { store, writes };
}

Deno.test('plan: unchanged, set or clear', () => {
  assertEquals(planGroupBudgetSave(MONTHLY, { ...MONTHLY }), 'unchanged');
  assertEquals(planGroupBudgetSave(null, null), 'unchanged');
  assertEquals(planGroupBudgetSave(MONTHLY, { ...MONTHLY, amount: 60000 }), 'set');
  assertEquals(planGroupBudgetSave(null, MONTHLY), 'set');
  assertEquals(planGroupBudgetSave(MONTHLY, null), 'clear');
});

Deno.test('unchanged save writes nothing but still returns the status', async () => {
  const h = harness(10000);
  const result = await saveGroupBudget(h.store, { current: MONTHLY, next: { ...MONTHLY }, now: DEC_19 });
  assertEquals(result.plan, 'unchanged');
  assertEquals(h.writes, []);
  assertEquals(result.status?.spent, 10000);
});

Deno.test('removing an already removed budget writes nothing', async () => {
  const h = harness(0);
  const result = await saveGroupBudget(h.store, { current: null, next: null, now: DEC_19 });
  assertEquals(result, { plan: 'unchanged', status: null });
  assertEquals(h.writes, []);
});

Deno.test('changed save re-arms, except thresholds already reached', async () => {
  // Spending 45,000: a new 50,000 limit is at 90% (80 reached), a 40,000
  // limit is over (both reached), a 1,00,000 limit reaches neither.
  const h = harness(45000);
  await saveGroupBudget(h.store, { current: null, next: MONTHLY, now: DEC_19 });
  await saveGroupBudget(h.store, { current: MONTHLY, next: { ...MONTHLY, amount: 40000 }, now: DEC_19 });
  await saveGroupBudget(h.store, { current: MONTHLY, next: { ...MONTHLY, amount: 100000 }, now: DEC_19 });
  assertEquals(h.writes.map((write) => write.reachedThresholds), [[80], [80, 100], []]);
});

Deno.test('remove clears both alerts', async () => {
  const h = harness(45000);
  const result = await saveGroupBudget(h.store, { current: MONTHLY, next: null, now: DEC_19 });
  assertEquals(result, { plan: 'clear', status: null });
  assertEquals(h.writes, [{ budget: null, reachedThresholds: [] }]);
});

Deno.test('a refused write surfaces to the caller', async () => {
  const h = harness(0);
  h.store.writeBudget = () => Promise.reject(new Error('Not an active group member'));
  await assertRejects(
    () => saveGroupBudget(h.store, { current: null, next: MONTHLY, now: DEC_19 }),
    Error,
    'Not an active group member',
  );
});
