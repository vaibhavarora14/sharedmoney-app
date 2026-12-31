import { formatCurrency } from "./currency";
import type { GroupBudgetPeriod, GroupBudgetStatus } from "../../shared/groupBudget";
import { budgetPercentUsed, MAX_GROUP_BUDGET_AMOUNT } from "../../shared/groupBudget";

export * from "../../shared/groupBudget";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** A plain number: digits with an optional decimal part, an optional sign. */
const NUMBER_PATTERN = /^-?(\d+(\.\d*)?|\.\d+)$/;

function cleanAmountText(text: string): string {
  // Grouping commas ("50,000") and stray spaces are accepted.
  return text.replace(/[,\s]/g, "");
}

/**
 * What is wrong with what someone typed into the budget amount field, or null
 * when it is a usable amount. The maximum is written in the chosen currency's
 * format ("₹1,00,00,00,000" for INR).
 */
export function budgetAmountInputError(text: string, currency: string): string | null {
  const cleaned = cleanAmountText(text);
  if (cleaned === "") return "Enter an amount";
  if (!NUMBER_PATTERN.test(cleaned)) return "Enter a number, like 50000";
  const decimals = cleaned.includes(".") ? cleaned.split(".")[1].length : 0;
  if (decimals > 2) return "Use at most 2 decimal places";
  const amount = Number(cleaned);
  if (!Number.isFinite(amount)) return "Enter a number, like 50000";
  if (amount <= 0) return "Enter an amount more than 0";
  if (amount > MAX_GROUP_BUDGET_AMOUNT) {
    return `The limit can be at most ${formatCurrency(MAX_GROUP_BUDGET_AMOUNT, currency)}`;
  }
  return null;
}

/** The amount typed into the budget field, or null when it is not usable. */
export function parseBudgetAmountInput(text: string): number | null {
  if (budgetAmountInputError(text, "USD") !== null) return null;
  return Number(cleanAmountText(text));
}

/** "December 2026" for a monthly budget's YYYY-MM key; "Whole group" for total. */
export function budgetPeriodLabel(period: GroupBudgetPeriod, periodKey: string): string {
  if (period !== "monthly") return "Whole group";
  const match = /^(\d{4})-(\d{2})$/.exec(periodKey);
  if (!match) return "This month";
  const monthIndex = Number(match[2]) - 1;
  return `${MONTH_NAMES[monthIndex] ?? "This month"} ${match[1]}`;
}

/** "Budget", or "Budget · December 2026" for a monthly budget. */
export function budgetHeading(status: Pick<GroupBudgetStatus, "period" | "period_key">): string {
  return status.period === "monthly"
    ? `Budget · ${budgetPeriodLabel(status.period, status.period_key)}`
    : "Budget";
}

/** "42% used" (rounded down) up to "100% used"; "Over budget" only past the limit. */
export function budgetStatusText(status: Pick<GroupBudgetStatus, "level" | "ratio">): string {
  if (status.level === "over") return "Over budget";
  // At exactly the limit the level is "full" even if float noise says 99.99%.
  const percent = status.level === "full" ? 100 : Math.min(100, budgetPercentUsed(status.ratio));
  return `${percent}% used`;
}

export type GroupBudgetTone = "normal" | "warning" | "error";

/** Blue under 80%, amber from 80%, red from 100%. */
export function budgetTone(status: Pick<GroupBudgetStatus, "level">): GroupBudgetTone {
  switch (status.level) {
    case "near":
      return "warning";
    case "full":
    case "over":
      return "error";
    default:
      return "normal";
  }
}

/** "₹12,400 left" / "Budget used up" / "₹2,300 over". */
export function budgetRemainingLine(status: GroupBudgetStatus): string {
  if (status.level === "over") {
    return `${formatCurrency(Math.abs(status.spent - status.amount), status.currency)} over`;
  }
  if (status.level === "full") return "Budget used up";
  return `${formatCurrency(Math.max(0, status.remaining), status.currency)} left`;
}

/** "₹37,600 of ₹50,000". */
export function budgetSpentLine(status: GroupBudgetStatus): string {
  return `${formatCurrency(status.spent, status.currency)} of ${formatCurrency(status.amount, status.currency)}`;
}

/** "CHF, AED expenses aren't counted: no exchange rate to INR.", or null. */
export function budgetMissingRateLine(
  status: Pick<GroupBudgetStatus, "unconverted_currencies" | "currency">,
): string | null {
  if (status.unconverted_currencies.length === 0) return null;
  return `${status.unconverted_currencies.join(", ")} expenses aren't counted: no exchange rate to ${status.currency}.`;
}

/**
 * The card is read as one element:
 * "Budget, December 2026. Over budget. ₹41,250 of ₹40,000. ₹1,250 over."
 * followed by the missing-rate line when there is one.
 */
export function budgetAccessibilityLabel(status: GroupBudgetStatus): string {
  const heading = status.period === "monthly"
    ? `Budget, ${budgetPeriodLabel(status.period, status.period_key)}`
    : "Budget";
  const parts = [
    `${heading}.`,
    `${budgetStatusText(status)}.`,
    `${budgetSpentLine(status)}.`,
    `${budgetRemainingLine(status).replace(/\.$/, "")}.`,
  ];
  const missing = budgetMissingRateLine(status);
  if (missing) parts.push(missing);
  return parts.join(" ");
}

/** Bar fill from 0 to 1; spending over the limit shows a full bar. */
export function budgetBarFill(status: Pick<GroupBudgetStatus, "ratio" | "level">): number {
  if (status.level === "full" || status.level === "over") return 1;
  if (!Number.isFinite(status.ratio) || status.ratio <= 0) return 0;
  return Math.min(1, status.ratio);
}

/** Plain number for the amount field: 50000, 1250.5 → "1250.50". */
export function budgetAmountDraft(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount) || amount <= 0) return "";
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

/** A new budget starts in the group's settlement currency, else the user's own. */
export function defaultBudgetCurrency(
  settlementCurrency: string | null | undefined,
  preferredCurrency: string | null | undefined,
  fallback: string,
): string {
  for (const candidate of [settlementCurrency, preferredCurrency]) {
    const code = typeof candidate === "string" ? candidate.trim().toUpperCase() : "";
    if (/^[A-Z]{3}$/.test(code)) return code;
  }
  return fallback;
}

/** `group_budget_set` property: some expenses were converted into the budget currency. */
export function budgetHasCurrencyConversion(
  status: Pick<GroupBudgetStatus, "converted_currencies"> | null | undefined,
): boolean {
  return (status?.converted_currencies?.length ?? 0) > 0;
}
