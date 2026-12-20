import { getCurrencySymbol } from "./currency";
import type { GroupBudgetPeriod, GroupBudgetStatus } from "../../shared/groupBudget";
import { MAX_GROUP_BUDGET_AMOUNT } from "../../shared/groupBudget";

export * from "../../shared/groupBudget";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Budget limits always allow hundredths, even in zero-decimal settlement currencies.
function formatCurrency(amount: number, currency: string): string {
  const digits = amount.toLocaleString(currency === "INR" ? "en-IN" : "en-US", {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return getCurrencySymbol(currency) + digits;
}

const groupedAmount = /^-?(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d+)?$/;

export function budgetAmountInputError(text: string, currency = "INR"): string | null {
  const raw = text.trim();
  if (!raw) return "Enter an amount";
  if (!groupedAmount.test(raw)) return "Enter a number, like 50000";
  if (/\.\d{3,}$/.test(raw)) return "Use at most 2 decimal places";
  const amount = Number(raw.replace(/,/g, ""));
  if (amount <= 0) return "Enter an amount more than 0";
  if (amount > MAX_GROUP_BUDGET_AMOUNT) {
    return "The limit can be at most " + formatCurrency(MAX_GROUP_BUDGET_AMOUNT, currency);
  }
  return null;
}

export function parseBudgetAmountInput(text: string): number | null {
  return budgetAmountInputError(text) ? null : Number(text.trim().replace(/,/g, ""));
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
