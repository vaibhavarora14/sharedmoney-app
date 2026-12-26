/**
 * Group budgets on the edge: access rules and the alert push text.
 * No Supabase client imports, so it can be tested with plain stubs.
 * Loading spending lives in group-budget-store.ts, sending alerts in
 * group-budget-alerts.ts, and the pure rules in shared/groupBudget.ts.
 */
import {
  budgetPercentUsed,
  type GroupBudgetAlertThreshold,
  type GroupBudgetStatus,
} from '../../../shared/groupBudget.ts';
import { formatCurrency } from './currency.ts';

export * from '../../../shared/groupBudget.ts';

export const GROUP_BUDGET_COLUMNS = 'budget_amount, budget_currency, budget_period';

/** Push data marker so the app can tell a budget push from other group pushes. */
export const GROUP_BUDGET_PUSH_KIND = 'group_budget';

/** Server analytics event for a sent alert. Properties: threshold only. */
export const GROUP_BUDGET_ALERT_SENT_EVENT = 'group_budget_alert_sent';

export type GroupBudgetAccess = 'ok' | 'not-member' | 'flag-off';

/**
 * Who may read or change a budget (owner decision D2): any active member,
 * and only while the `group-budgets` flag is on for them. Membership is
 * checked first, so a former member never costs a flag call.
 */
export async function groupBudgetAccess(
  membership: { status?: string | null } | null | undefined,
  flagEnabled: () => Promise<boolean>,
): Promise<GroupBudgetAccess> {
  if (membership?.status !== 'active') return 'not-member';
  let enabled = false;
  try {
    enabled = await flagEnabled();
  } catch {
    enabled = false;
  }
  return enabled === true ? 'ok' : 'flag-off';
}

export interface GroupBudgetRefusal {
  status: 403;
  code: 'PERMISSION_DENIED';
  message: string;
}

const NOT_A_MEMBER: GroupBudgetRefusal = {
  status: 403,
  code: 'PERMISSION_DENIED',
  message: 'Not an active group member',
};

/**
 * GET /groups/:id/budget: a refusal for non-members and former members; with
 * the flag off, an answer that carries no budget data; otherwise go on.
 */
export function groupBudgetReadGate(
  access: GroupBudgetAccess,
): { refuse: GroupBudgetRefusal } | { respond: { feature_enabled: false; budget: null } } | { load: true } {
  if (access === 'not-member') return { refuse: NOT_A_MEMBER };
  if (access === 'flag-off') return { respond: { feature_enabled: false, budget: null } };
  return { load: true };
}

/** PATCH with budget fields: refused for non-members and with the flag off. */
export function groupBudgetWriteRefusal(access: GroupBudgetAccess): GroupBudgetRefusal | null {
  if (access === 'not-member') return NOT_A_MEMBER;
  if (access === 'flag-off') {
    return { status: 403, code: 'PERMISSION_DENIED', message: 'This setting is not available' };
  }
  return null;
}

/** Alert checks run after expense writes only; settlements never count. */
export function transactionAffectsBudget(type: string | null | undefined): boolean {
  return type === 'expense';
}

export function composeBudgetAlertPush(input: {
  groupId: string;
  groupName: string;
  threshold: GroupBudgetAlertThreshold;
  status: GroupBudgetStatus;
}): { title: string; body: string; data: Record<string, string | number> } {
  const { status } = input;
  // Same money format as the app's card (en-IN grouping for INR, no .00).
  const limit = formatCurrency(status.amount, status.currency);
  const spent = formatCurrency(status.spent, status.currency);
  const budgetLabel = status.period === 'monthly' ? `this month's ${limit} budget` : `the ${limit} budget`;
  let body: string;
  if (input.threshold >= 100) {
    body = status.level === 'over'
      ? `Over budget: ${spent} spent of ${budgetLabel}.`
      : `Budget used up: ${spent} spent of ${budgetLabel}.`;
  } else {
    body = `${budgetPercentUsed(status.ratio)}% of ${budgetLabel} used (${spent} spent).`;
  }
  return {
    title: input.groupName,
    body,
    data: {
      schema_version: 1,
      route: 'group',
      group_id: input.groupId,
      kind: GROUP_BUDGET_PUSH_KIND,
    },
  };
}
