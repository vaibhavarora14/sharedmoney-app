/**
 * Supabase wiring for group budgets: loading spending, the save RPC and the
 * service-role store behind the alert check. Rules live in groupBudget.ts,
 * group-budget-save.ts and group-budget-alerts.ts.
 */
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from './env.ts';
import { sendExpoPush } from './expo-push.ts';
import {
  type BudgetAlertDeps,
  type BudgetAlertStore,
  safelyCheckGroupBudgetAlerts,
} from './group-budget-alerts.ts';
import type { GroupBudgetSaveStore } from './group-budget-save.ts';
import {
  type BudgetConvert,
  budgetMonthRange,
  budgetPeriodKey,
  type BudgetSpendingRow,
  computeGroupBudgetStatus,
  createBudgetConverter,
  GROUP_BUDGET_COLUMNS,
  type GroupBudget,
  type GroupBudgetAlertThreshold,
  type GroupBudgetStatus,
  sumBudgetSpending,
} from './groupBudget.ts';
import { log } from './logger.ts';
import { capturePostHogEvent } from './posthog-capture.ts';
import { GROUP_BUDGETS_FLAG_KEY, getFeatureFlagProvider } from './posthog-feature-flags.ts';
import { rowsToUsdRates } from './rates.ts';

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

export class GroupBudgetRpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GroupBudgetRpcError';
  }
}

/** Save store for PATCH, using the caller's own (RLS) client. */
export function createGroupBudgetSaveStore(client: AnyClient, groupId: string): GroupBudgetSaveStore {
  return {
    loadStatus: (budget, now) => loadGroupBudgetStatus(client, groupId, budget, now),
    async writeBudget({ budget, reachedThresholds }) {
      const { error } = await client.rpc('update_group_budget', {
        p_group_id: groupId,
        p_amount: budget?.amount ?? null,
        p_currency: budget?.currency ?? null,
        p_period: budget?.period ?? null,
        p_reached_thresholds: reachedThresholds,
      });
      if (error) throw new GroupBudgetRpcError(error.message || 'Unable to save budget');
    },
  };
}

function createAdminClient(): AnyClient | null {
  if (!SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function createAdminAlertStore(admin: AnyClient): BudgetAlertStore {
  return {
    async loadGroup(groupId) {
      const { data, error } = await admin
        .from('groups')
        .select(`id, name, kind, ${GROUP_BUDGET_COLUMNS}`)
        .eq('id', groupId)
        .maybeSingle();
      if (error) throw new Error(`Unable to load group budget: ${error.message}`);
      return data;
    },
    loadStatus: (groupId, budget, now) => loadGroupBudgetStatus(admin, groupId, budget, now),
    async loadActiveMemberIds(groupId) {
      const { data, error } = await admin
        .from('group_members')
        .select('user_id')
        .eq('group_id', groupId)
        .eq('status', 'active');
      if (error) throw new Error(`Unable to load budget alert recipients: ${error.message}`);
      return ((data ?? []) as Array<{ user_id: string | null }>)
        .map((row) => row.user_id)
        .filter((id): id is string => !!id);
    },
    async claimThresholds(groupId, periodKey, thresholds) {
      const { data, error } = await admin
        .from('group_budget_alerts')
        .upsert(
          thresholds.map((threshold) => ({ group_id: groupId, period_key: periodKey, threshold })),
          { onConflict: 'group_id,period_key,threshold', ignoreDuplicates: true },
        )
        .select('threshold');
      if (error) throw new Error(`Unable to record budget alert: ${error.message}`);
      return ((data ?? []) as Array<{ threshold: number }>)
        .map((row) => row.threshold as GroupBudgetAlertThreshold);
    },
    async loadPreferences(userIds) {
      const { data, error } = await admin
        .from('notification_preferences')
        .select('user_id, push_enabled, permission_status')
        .in('user_id', userIds);
      if (error) throw new Error(`Unable to load push preferences: ${error.message}`);
      return data ?? [];
    },
    async loadActiveTokens(userIds) {
      const { data, error } = await admin
        .from('push_tokens')
        .select('user_id, expo_push_token')
        .in('user_id', userIds)
        .eq('active', true);
      if (error) throw new Error(`Unable to load push tokens: ${error.message}`);
      return data ?? [];
    },
  };
}

/**
 * Entry point for the transactions function. Runs in the background after
 * an expense is saved and never throws.
 */
export async function runGroupBudgetAlertCheck(input: { groupId: string; actorUserId: string }): Promise<void> {
  const admin = createAdminClient();
  if (!admin) return;
  const flags = getFeatureFlagProvider();
  const deps: BudgetAlertDeps = {
    store: createAdminAlertStore(admin),
    isFlagEnabled: (userId) => flags.isEnabled(GROUP_BUDGETS_FLAG_KEY, userId),
    sendPush: (tokens, push) => sendExpoPush(tokens, push, 'group-budget'),
    capture: (event, distinctId, properties) => capturePostHogEvent({ event, distinctId, properties }),
  };
  await safelyCheckGroupBudgetAlerts(deps, input);
}
