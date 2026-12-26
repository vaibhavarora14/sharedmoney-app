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
 * Owner decision D3 (#796): "this month" is the UTC month for v1, so from
 * 00:00 to 05:30 IST on the 1st the previous month is still current.
 */

export const GROUP_BUDGET_PERIODS = ["total", "monthly"] as const;
export type GroupBudgetPeriod = (typeof GROUP_BUDGET_PERIODS)[number];

/** Percent of the budget at which members are alerted, once per period each. */
export const GROUP_BUDGET_ALERT_THRESHOLDS = [80, 100] as const;
export type GroupBudgetAlertThreshold = (typeof GROUP_BUDGET_ALERT_THRESHOLDS)[number];

/** Spending at or above this share of the budget shows as "near". */
export const GROUP_BUDGET_NEAR_RATIO = 0.8;
/** Absorbs float noise such as 0.29 * 100 = 28.999999999999996. */
const RATIO_EPSILON = 1e-9;
export const MAX_GROUP_BUDGET_AMOUNT = 1_000_000_000;

export interface GroupBudget {
  amount: number;
  currency: string;
  period: GroupBudgetPeriod;
}

/**
 * under: below 80%. near: 80% up to just under the limit. full: exactly the
 * limit ("Budget used up"). over: more than the limit ("Over budget").
 */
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
  /** Other currencies that were converted into the budget currency. */
  converted_currencies: string[];
}

export type GroupBudgetUpdateResult =
  | { ok: true; value: GroupBudget | null }
  | { ok: false; error: string };

/** Converts `amount` of `from` into `to`, or null when no rate is known. */
export type BudgetConvert = (amount: number, from: string, to: string) => number | null;

export interface BudgetSpendingRow {
  amount: number | string;
  currency?: string | null;
  /** YYYY-MM-DD. */
  date?: string | null;
  type?: string | null;
}

const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const MONTH_KEY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isGroupBudgetPeriod(value: unknown): value is GroupBudgetPeriod {
  return value === "total" || value === "monthly";
}

function normalizeCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CURRENCY_PATTERN.test(code) ? code : null;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Reads the budget stored on a groups row; null when none is set or it is malformed. */
export function readGroupBudget(row: {
  budget_amount?: unknown;
  budget_currency?: unknown;
  budget_period?: unknown;
} | null | undefined): GroupBudget | null {
  if (!row) return null;
  const amount = toNumber(row.budget_amount);
  const currency = normalizeCurrency(row.budget_currency);
  if (!Number.isFinite(amount) || amount <= 0 || !currency || !isGroupBudgetPeriod(row.budget_period)) {
    return null;
  }
  return { amount, currency, period: row.budget_period };
}

/**
 * Strict write-path parser for PATCH /groups/:id `{ budget }`.
 * `null` clears the budget.
 */
export function parseGroupBudgetUpdate(input: unknown): GroupBudgetUpdateResult {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "budget must be an object or null" };
  }
  const record = input as Record<string, unknown>;

  const amount = record.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: "Budget amount must be more than 0" };
  }
  if (amount > MAX_GROUP_BUDGET_AMOUNT) {
    return { ok: false, error: "Budget amount is too large" };
  }
  if (Math.abs(roundCents(amount) - amount) > 1e-9) {
    return { ok: false, error: "Budget amount can have at most 2 decimal places" };
  }

  const currency = normalizeCurrency(record.currency);
  if (!currency) {
    return { ok: false, error: "Budget currency must be a 3-letter currency code" };
  }

  if (!isGroupBudgetPeriod(record.period)) {
    return { ok: false, error: "Budget period must be total or monthly" };
  }

  return { ok: true, value: { amount, currency, period: record.period } };
}

/** UTC calendar month of `now`, as YYYY-MM. */
export function budgetMonthKey(now: Date): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** Key of the period that is current at `now`: "total" or YYYY-MM. */
export function budgetPeriodKey(period: GroupBudgetPeriod, now: Date): string {
  return period === "monthly" ? budgetMonthKey(now) : "total";
}

/** First day of the month and first day of the next month, both YYYY-MM-DD. */
export function budgetMonthRange(monthKey: string): { start: string; end: string } {
  if (!MONTH_KEY_PATTERN.test(monthKey)) {
    throw new Error(`Invalid budget month: ${monthKey}`);
  }
  const [year, month] = monthKey.split("-").map(Number);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    start: `${monthKey}-01`,
    end: `${nextYear}-${String(nextMonth).padStart(2, "0")}-01`,
  };
}

/** Expense totals per currency for the period that is current at `now`. */
export function sumBudgetSpending(
  rows: BudgetSpendingRow[],
  period: GroupBudgetPeriod,
  now: Date,
): Record<string, number> {
  const monthPrefix = period === "monthly" ? `${budgetMonthKey(now)}-` : null;
  const totals: Record<string, number> = {};
  for (const row of rows) {
    if (row.type && row.type !== "expense") continue;
    if (monthPrefix && !(row.date ?? "").startsWith(monthPrefix)) continue;
    const amount = toNumber(row.amount);
    const currency = normalizeCurrency(row.currency) ?? "USD";
    if (!Number.isFinite(amount)) continue;
    totals[currency] = (totals[currency] ?? 0) + amount;
  }
  return totals;
}

/** Level from amounts in cents, so "exactly the limit" is exact. */
export function budgetLevel(spent: number, amount: number): GroupBudgetLevel {
  const spentCents = Math.round(spent * 100);
  const amountCents = Math.round(amount * 100);
  if (amountCents <= 0) return "under";
  if (spentCents > amountCents) return "over";
  if (spentCents === amountCents) return "full";
  if (spentCents * 100 >= amountCents * GROUP_BUDGET_NEAR_RATIO * 100) return "near";
  return "under";
}

/** Percent used, rounded down ("0% used" for 400 of 1,00,000). */
export function budgetPercentUsed(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.floor(ratio * 100 + RATIO_EPSILON);
}

export function computeGroupBudgetStatus(
  budget: GroupBudget,
  totals: Record<string, number>,
  convert: BudgetConvert,
  now: Date,
): GroupBudgetStatus {
  let spent = 0;
  const unconverted: string[] = [];
  const converted: string[] = [];
  for (const [currency, original] of Object.entries(totals)) {
    if (!Number.isFinite(original) || original === 0) continue;
    const inBudgetCurrency = currency === budget.currency
      ? original
      : convert(original, currency, budget.currency);
    if (inBudgetCurrency === null || !Number.isFinite(inBudgetCurrency)) {
      unconverted.push(currency);
      continue;
    }
    if (currency !== budget.currency) converted.push(currency);
    spent += inBudgetCurrency;
  }
  spent = roundCents(spent);
  const ratio = budget.amount > 0 ? spent / budget.amount : 0;
  return {
    ...budget,
    period_key: budgetPeriodKey(budget.period, now),
    spent,
    remaining: roundCents(budget.amount - spent),
    ratio,
    level: budgetLevel(spent, budget.amount),
    unconverted_currencies: unconverted.sort(),
    converted_currencies: converted.sort(),
  };
}

/** Alert thresholds that `ratio` has reached, lowest first. */
export function reachedBudgetThresholds(ratio: number): GroupBudgetAlertThreshold[] {
  if (!Number.isFinite(ratio)) return [];
  return GROUP_BUDGET_ALERT_THRESHOLDS.filter((threshold) => ratio * 100 + RATIO_EPSILON >= threshold);
}

/** One expense that crosses both 80% and 100% sends only the 100% alert. */
export function alertThresholdToSend(
  newlyReached: readonly GroupBudgetAlertThreshold[],
): GroupBudgetAlertThreshold | null {
  if (newlyReached.length === 0) return null;
  return newlyReached.includes(100) ? 100 : 80;
}

/** True when two budgets are the same limit, currency and period. */
export function sameGroupBudget(a: GroupBudget | null, b: GroupBudget | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.round(a.amount * 100) === Math.round(b.amount * 100)
    && a.currency === b.currency
    && a.period === b.period;
}

/**
 * Converter with the same rules as the app's rate book: a group override for
 * the pair (either direction) wins, otherwise cross through USD market rates.
 */
export function createBudgetConverter(
  usdRates: Record<string, number>,
  overrides: Array<{ from: string; to: string; rate: number }>,
): BudgetConvert {
  const pairs = new Map<string, number>();
  for (const override of overrides) {
    const rate = Number(override.rate);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    pairs.set(`${override.from.toUpperCase()}:${override.to.toUpperCase()}`, rate);
  }
  const book: Record<string, number> = { USD: 1, ...usdRates };

  return (amount, from, to) => {
    const source = from.toUpperCase();
    const target = to.toUpperCase();
    if (source === target) return amount;
    const direct = pairs.get(`${source}:${target}`);
    if (direct) return amount * direct;
    const inverse = pairs.get(`${target}:${source}`);
    if (inverse) return amount / inverse;
    const fromUsd = book[source];
    const toUsd = book[target];
    if (!fromUsd || !toUsd) return null;
    return amount * (toUsd / fromUsd);
  };
}
