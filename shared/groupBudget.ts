/**
 * Group budgets: one spending limit per group, for the group's whole life
 * ("total", e.g. a trip) or per calendar month ("monthly", e.g. a flat).
 *
 * Shared by the app and the edge functions. Self-contained on purpose: the
 * edge runtime imports this file with a `.ts` suffix and the app without one,
 * so it must not import anything else.
 *
 * Spending counts expense rows only (settlements are payments, not spending).
 * Months are UTC calendar months of the expense date (a plain YYYY-MM-DD).
 */

export const GROUP_BUDGET_PERIODS = ["total", "monthly"] as const;
export type GroupBudgetPeriod = (typeof GROUP_BUDGET_PERIODS)[number];

/** Percent of the budget at which members are alerted, once per period each. */
export const GROUP_BUDGET_ALERT_THRESHOLDS = [80, 100] as const;
export type GroupBudgetAlertThreshold = (typeof GROUP_BUDGET_ALERT_THRESHOLDS)[number];

export const MAX_GROUP_BUDGET_AMOUNT = 1_000_000_000;

export interface GroupBudget {
  amount: number;
  currency: string;
  period: GroupBudgetPeriod;
}

export type GroupBudgetLevel = "under" | "near" | "full" | "over";

export interface GroupBudgetStatus extends GroupBudget {
  /** "total", or the UTC month the numbers cover, as YYYY-MM. */
  period_key: string;
  /** Spending in the budget currency, rounded to cents. */
  spent: number;
  /** amount - spent; negative when over. */
  remaining: number;
  /** spent / amount, unrounded. */
  ratio: number;
  level: GroupBudgetLevel;
  /** Currencies with no rate to the budget currency; left out of `spent`. */
  unconverted_currencies: string[];
}

export function budgetMonthKey(now: Date): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** Key of the period that is current at `now`: "total" or YYYY-MM. */
export function budgetPeriodKey(period: GroupBudgetPeriod, now: Date): string {
  return period === "monthly" ? budgetMonthKey(now) : "total";
}
