/**
 * Group budgets on the edge: spending for the current period and the alert
 * text. Sending alerts lives in group-budget-alerts.ts (it needs the service
 * role). Pure rules live in shared/groupBudget.ts.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import {
  type BudgetConvert,
  budgetMonthRange,
  budgetPeriodKey,
  type BudgetSpendingRow,
  computeGroupBudgetStatus,
  createBudgetConverter,
  type GroupBudget,
  type GroupBudgetAlertThreshold,
  type GroupBudgetStatus,
  sumBudgetSpending,
} from '../../../shared/groupBudget.ts';
import { log } from './logger.ts';
import { formatReminderMoney } from './monthly-reminders.ts';
import { rowsToUsdRates } from './rates.ts';

export * from '../../../shared/groupBudget.ts';

export const GROUP_BUDGET_COLUMNS = 'budget_amount, budget_currency, budget_period';

const PAGE_SIZE = 1000;

// deno-lint-ignore no-explicit-any
export type AnyClient = SupabaseClient<any, any, any>;

async function loadPeriodExpenses(
  client: AnyClient,
  groupId: string,
  budget: GroupBudget,
  now: Date,
): Promise<BudgetSpendingRow[]> {
  const rows: BudgetSpendingRow[] = [];
  const range = budget.period === 'monthly'
    ? budgetMonthRange(budgetPeriodKey('monthly', now))
    : null;
  let from = 0;
  while (true) {
    let query = client
      .from('transactions')
      .select('id, amount, currency, date, type')
      .eq('group_id', groupId)
      .eq('type', 'expense');
    if (range) query = query.gte('date', range.start).lt('date', range.end);
    const { data, error } = await query
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Unable to load budget spending: ${error.message}`);
    const page = (data ?? []) as BudgetSpendingRow[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

/**
 * Same rates the app shows: cached market rates, with this group's own
 * rates winning for a pair. Never calls the rate providers.
 */
async function loadBudgetConverter(client: AnyClient, groupId: string): Promise<BudgetConvert> {
  const [market, group] = await Promise.all([
    client.from('exchange_rates').select('quote_currency, rate'),
    client.from('group_exchange_rates').select('from_currency, to_currency, rate').eq('group_id', groupId),
  ]);
  if (market.error) {
    log.warn('Budget: cached market rates unavailable', 'group-budget', { error: market.error.message });
  }
  if (group.error) {
    log.warn('Budget: group rates unavailable', 'group-budget', { error: group.error.message });
  }
  const overrides = ((group.data ?? []) as Array<{ from_currency: string; to_currency: string; rate: number | string }>)
    .map((row) => ({ from: row.from_currency, to: row.to_currency, rate: Number(row.rate) }));
  return createBudgetConverter(rowsToUsdRates(market.data ?? []), overrides);
}

/** Spending against `budget` for the period that is current at `now`. */
export async function loadGroupBudgetStatus(
  client: AnyClient,
  groupId: string,
  budget: GroupBudget,
  now = new Date(),
): Promise<GroupBudgetStatus> {
  const [rows, convert] = await Promise.all([
    loadPeriodExpenses(client, groupId, budget, now),
    loadBudgetConverter(client, groupId),
  ]);
  return computeGroupBudgetStatus(budget, sumBudgetSpending(rows, budget.period, now), convert, now);
}

export function composeBudgetAlertPush(input: {
  groupId: string;
  groupName: string;
  threshold: GroupBudgetAlertThreshold;
  status: GroupBudgetStatus;
}): { title: string; body: string; data: Record<string, string | number> } {
  const { status } = input;
  const limit = formatReminderMoney(status.amount, status.currency);
  const spent = formatReminderMoney(status.spent, status.currency);
  const budgetLabel = status.period === 'monthly' ? `this month's ${limit} budget` : `the ${limit} budget`;
  const body = input.threshold >= 100
    ? `Over budget: ${spent} spent of ${budgetLabel}.`
    : `${Math.floor(status.ratio * 100)}% of ${budgetLabel} used (${spent} spent).`;
  return {
    title: input.groupName,
    body,
    data: {
      schema_version: 1,
      route: 'group',
      group_id: input.groupId,
    },
  };
}
