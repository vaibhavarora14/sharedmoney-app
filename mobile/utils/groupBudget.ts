import { formatCurrency } from "./currency";
import type { GroupBudgetPeriod, GroupBudgetStatus } from "../../shared/groupBudget";
import { MAX_GROUP_BUDGET_AMOUNT } from "../../shared/groupBudget";

export * from "../../shared/groupBudget";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Parses what someone typed into the budget amount field. Accepts grouping
 * commas ("50,000") and at most 2 decimals. Returns null when it is not a
 * usable amount.
 */
export function parseBudgetAmountInput(text: string): number | null {
  const cleaned = text.replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const amount = Number(cleaned);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_GROUP_BUDGET_AMOUNT) return null;
  return amount;
}

export function budgetAmountInputError(text: string): string | null {
  if (!text.trim()) return "Enter an amount";
  const cleaned = text.replace(/[,\s]/g, "");
  if (/^\d+\.\d{3,}$/.test(cleaned)) return "Use at most 2 decimal places";
  const amount = parseBudgetAmountInput(text);
  if (amount === null) {
    const numeric = Number(cleaned);
    if (Number.isFinite(numeric) && numeric > MAX_GROUP_BUDGET_AMOUNT) return "That amount is too large";
    return "Enter an amount more than 0";
  }
  return null;
}

/** "December 2026" for a monthly budget's YYYY-MM key; "Whole group" for total. */
export function budgetPeriodLabel(period: GroupBudgetPeriod, periodKey: string): string {
  if (period !== "monthly") return "Whole group";
  const match = /^(\d{4})-(\d{2})$/.exec(periodKey);
  if (!match) return "This month";
  const monthIndex = Number(match[2]) - 1;
  return `${MONTH_NAMES[monthIndex] ?? "This month"} ${match[1]}`;
}

/** "₹12,400 left" / "₹2,300 over" / "Budget used up". */
export function budgetRemainingLine(status: GroupBudgetStatus): string {
  if (status.remaining > 0) return `${formatCurrency(status.remaining, status.currency)} left`;
  if (status.remaining < 0) return `${formatCurrency(-status.remaining, status.currency)} over`;
  return "Budget used up";
}

/** "₹37,600 of ₹50,000". */
export function budgetSpentLine(status: GroupBudgetStatus): string {
  return `${formatCurrency(status.spent, status.currency)} of ${formatCurrency(status.amount, status.currency)}`;
}

/** Bar fill from 0 to 1; spending over the limit shows a full bar. */
export function budgetBarFill(status: GroupBudgetStatus): number {
  if (!Number.isFinite(status.ratio) || status.ratio <= 0) return 0;
  return Math.min(1, status.ratio);
}

/** Plain number for the amount field: 50000, 1250.5 → "1250.50". */
export function budgetAmountDraft(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount) || amount <= 0) return "";
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}
