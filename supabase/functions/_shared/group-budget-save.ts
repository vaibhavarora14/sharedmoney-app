/**
 * Saving a group budget (PATCH /groups/:id `{ budget }`).
 *
 * Re-arm rules (#796):
 * - Saving a changed budget re-arms both alerts, except thresholds the
 *   current spending already reached under the new budget: those count as
 *   sent for the current period, so a limit set below spending sends nothing
 *   on the next small expense.
 * - Saving with nothing changed writes nothing and re-arms nothing.
 * - Removing the budget clears both. Removing an already removed budget is
 *   a no-op (another member got there first).
 * - Spending that drops never re-arms (nothing here runs on expense writes).
 * - Two editors: the last save wins.
 *
 * The database function `update_group_budget` writes the budget, clears the
 * sent alerts and records the already-reached thresholds in one transaction.
 */
import {
  type GroupBudget,
  type GroupBudgetAlertThreshold,
  type GroupBudgetStatus,
  reachedBudgetThresholds,
  sameGroupBudget,
} from './groupBudget.ts';

export type GroupBudgetSavePlan = 'unchanged' | 'set' | 'clear';

export function planGroupBudgetSave(current: GroupBudget | null, next: GroupBudget | null): GroupBudgetSavePlan {
  if (sameGroupBudget(current, next)) return 'unchanged';
  return next === null ? 'clear' : 'set';
}

export interface GroupBudgetSaveStore {
  /** Spending against `budget` for its current period. */
  loadStatus(budget: GroupBudget, now: Date): Promise<GroupBudgetStatus>;
  /** Calls update_group_budget. */
  writeBudget(input: {
    budget: GroupBudget | null;
    reachedThresholds: GroupBudgetAlertThreshold[];
  }): Promise<void>;
}

export interface GroupBudgetSaveResult {
  plan: GroupBudgetSavePlan;
  /** Status under the saved budget, or null when there is none. */
  status: GroupBudgetStatus | null;
}

export async function saveGroupBudget(
  store: GroupBudgetSaveStore,
  input: { current: GroupBudget | null; next: GroupBudget | null; now?: Date },
): Promise<GroupBudgetSaveResult> {
  const now = input.now ?? new Date();
  const plan = planGroupBudgetSave(input.current, input.next);

  if (plan === 'clear') {
    await store.writeBudget({ budget: null, reachedThresholds: [] });
    return { plan, status: null };
  }

  const effective = plan === 'unchanged' ? input.current : input.next;
  if (!effective) return { plan, status: null };

  const status = await store.loadStatus(effective, now);
  if (plan === 'set') {
    await store.writeBudget({ budget: effective, reachedThresholds: reachedBudgetThresholds(status.ratio) });
  }
  return { plan, status };
}
