/**
 * The 80% / 100% group budget push alerts, sent after an expense is saved.
 *
 * Everything that touches the database, PostHog or Expo comes in through
 * `BudgetAlertDeps`, so the rules here are tested with stubs. The real
 * wiring (service role client) is in group-budget-store.ts.
 */
import type { ExpoPushMessage } from './expo-push.ts';
import {
  alertThresholdToSend,
  composeBudgetAlertPush,
  GROUP_BUDGET_ALERT_SENT_EVENT,
  type GroupBudget,
  type GroupBudgetAlertThreshold,
  type GroupBudgetStatus,
  reachedBudgetThresholds,
  readGroupBudget,
} from './groupBudget.ts';
import { isHiddenLedger } from './groupKind.ts';
import { log } from './logger.ts';
import type { PostHogPropertyValue } from './posthog-capture.ts';

export interface BudgetAlertGroupRow {
  id: string;
  name: string;
  kind?: string | null;
  budget_amount?: unknown;
  budget_currency?: unknown;
  budget_period?: unknown;
}

export interface BudgetAlertPreferenceRow {
  user_id: string;
  push_enabled: boolean | null;
  permission_status: string | null;
}

export interface BudgetAlertTokenRow {
  user_id: string;
  expo_push_token: string | null;
}

export interface BudgetAlertStore {
  loadGroup(groupId: string): Promise<BudgetAlertGroupRow | null>;
  loadStatus(groupId: string, budget: GroupBudget, now: Date): Promise<GroupBudgetStatus>;
  /** Active members' user ids. */
  loadActiveMemberIds(groupId: string): Promise<string[]>;
  /**
   * Records the thresholds as sent for the period and returns only the ones
   * that were not recorded before (insert, ignoring duplicates).
   */
  claimThresholds(
    groupId: string,
    periodKey: string,
    thresholds: GroupBudgetAlertThreshold[],
  ): Promise<GroupBudgetAlertThreshold[]>;
  loadPreferences(userIds: string[]): Promise<BudgetAlertPreferenceRow[]>;
  loadActiveTokens(userIds: string[]): Promise<BudgetAlertTokenRow[]>;
}

export interface BudgetAlertDeps {
  store: BudgetAlertStore;
  /** `group-budgets` flag for one user; must resolve false on any failure. */
  isFlagEnabled(userId: string): Promise<boolean>;
  sendPush(tokens: string[], push: ExpoPushMessage): Promise<boolean>;
  capture(event: string, distinctId: string, properties: Record<string, PostHogPropertyValue>): Promise<void>;
  now?: () => Date;
}

export interface BudgetAlertResult {
  sent: GroupBudgetAlertThreshold | null;
  devices: number;
}

const NOTHING: BudgetAlertResult = { sent: null, devices: 0 };

/**
 * Push tokens for the members who should get the alert: notifications on
 * (push enabled and permission granted) and an active device.
 */
export function budgetAlertDeliveryTokens(
  recipientIds: readonly string[],
  preferences: readonly BudgetAlertPreferenceRow[],
  tokens: readonly BudgetAlertTokenRow[],
): string[] {
  const recipients = new Set(recipientIds);
  const allowed = new Set(
    preferences
      .filter((row) => recipients.has(row.user_id) && row.push_enabled === true && row.permission_status === 'granted')
      .map((row) => row.user_id),
  );
  return [...new Set(
    tokens
      .filter((row) => allowed.has(row.user_id) && !!row.expo_push_token)
      .map((row) => row.expo_push_token as string),
  )];
}

async function safeFlag(deps: BudgetAlertDeps, userId: string): Promise<boolean> {
  try {
    return (await deps.isFlagEnabled(userId)) === true;
  } catch {
    return false;
  }
}

/**
 * After an expense is saved: if spending has reached 80% or 100% of the
 * group's budget for the first time this period, push the other active
 * members once. The alert row is claimed before sending, so concurrent saves
 * send at most one alert per threshold and period. A failed push is not
 * retried; the threshold stays marked as sent.
 */
export async function checkGroupBudgetAlerts(
  deps: BudgetAlertDeps,
  input: { groupId: string; actorUserId: string },
): Promise<BudgetAlertResult> {
  const now = deps.now?.() ?? new Date();
  const { store } = deps;

  const group = await store.loadGroup(input.groupId);
  // One-to-one and one-off ledgers have no budgets.
  if (!group || isHiddenLedger(group.kind)) return NOTHING;
  const budget = readGroupBudget(group);
  // No budget: stop before any flag call.
  if (!budget) return NOTHING;

  const status = await store.loadStatus(input.groupId, budget, now);
  const reached = reachedBudgetThresholds(status.ratio);
  if (reached.length === 0) return NOTHING;

  // The person who saved the expense sees the card change already.
  const memberIds = await store.loadActiveMemberIds(input.groupId);
  const recipientIds = [...new Set(memberIds.filter((id) => !!id && id !== input.actorUserId))];
  if (recipientIds.length === 0) return NOTHING;

  // Flag per recipient. If nobody would see budgets, leave the thresholds
  // unclaimed so they still alert once the flag is on.
  const flags = await Promise.all(recipientIds.map((id) => safeFlag(deps, id)));
  const flaggedIds = recipientIds.filter((_, index) => flags[index]);
  if (flaggedIds.length === 0) return NOTHING;

  const newlyReached = await store.claimThresholds(input.groupId, status.period_key, reached);
  const threshold = alertThresholdToSend(newlyReached);
  if (threshold === null) return NOTHING;

  const [preferences, tokens] = await Promise.all([
    store.loadPreferences(flaggedIds),
    store.loadActiveTokens(flaggedIds),
  ]);
  const deliverTo = budgetAlertDeliveryTokens(flaggedIds, preferences, tokens);
  if (deliverTo.length === 0) {
    log.info('Group budget alert: no devices', 'group-budget', {
      groupId: input.groupId,
      threshold,
      periodKey: status.period_key,
    });
    return { sent: threshold, devices: 0 };
  }

  const push = composeBudgetAlertPush({ groupId: input.groupId, groupName: group.name, threshold, status });
  const ok = await deps.sendPush(deliverTo, push);
  log.info('Group budget alert', 'group-budget', {
    groupId: input.groupId,
    threshold,
    periodKey: status.period_key,
    devices: deliverTo.length,
    ok,
  });
  if (ok) {
    await deps.capture(GROUP_BUDGET_ALERT_SENT_EVENT, input.actorUserId, { threshold });
  }
  return { sent: threshold, devices: deliverTo.length };
}

/** Never throws: a failed alert must not fail the expense save. */
export async function safelyCheckGroupBudgetAlerts(
  deps: BudgetAlertDeps,
  input: { groupId: string; actorUserId: string },
): Promise<void> {
  try {
    await checkGroupBudgetAlerts(deps, input);
  } catch (error) {
    log.error('Group budget alert check failed', 'group-budget', {
      groupId: input.groupId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
