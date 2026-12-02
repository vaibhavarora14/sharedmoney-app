/**
 * First-expense moment: detect the viewer's first expense in a group during
 * this screen session, and format the balance count-up frames.
 *
 * Pure (no react-native imports) so it can be unit tested under Deno.
 */

export type FirstExpenseTracker = {
  /** Expense count at the first settled observation; null until known. */
  baseline: number | null;
  /** True once the moment has fired (or can never fire) for this mount. */
  done: boolean;
};

export type FirstExpenseLedgerRow = {
  type?: string;
  user_id?: string | null;
  paid_by?: string | null;
  paid_by_participant_id?: string | null;
};

export type FirstExpenseObservation = {
  /** Transactions fetched with no error and no initial load in flight. */
  ledgerReady: boolean;
  /** Balances have data and no refetch is in flight. */
  balancesReady: boolean;
  rows: readonly FirstExpenseLedgerRow[];
  viewerUserId: string | null | undefined;
  viewerParticipantId?: string | null;
};

export const INITIAL_FIRST_EXPENSE_TRACKER: FirstExpenseTracker = { baseline: null, done: false };

function isExpense(row: FirstExpenseLedgerRow): boolean {
  return (row.type ?? "expense") === "expense";
}

function isViewers(row: FirstExpenseLedgerRow, obs: FirstExpenseObservation): boolean {
  const uid = obs.viewerUserId;
  const pid = obs.viewerParticipantId;
  return (!!uid && (row.user_id === uid || row.paid_by === uid))
    || (!!pid && row.paid_by_participant_id === pid);
}

/**
 * Feed every render's ledger snapshot through this. It fires exactly once per
 * mount, and only when the group was observed with zero expenses and then
 * gains its first expense created or paid by the viewer. Opening a group that
 * already has expenses, refetches, and re-mounts never fire.
 */
export function observeFirstExpense(
  tracker: FirstExpenseTracker,
  obs: FirstExpenseObservation,
): { tracker: FirstExpenseTracker; fire: boolean } {
  if (tracker.done || !obs.ledgerReady || !obs.viewerUserId) {
    return { tracker, fire: false };
  }
  const expenses = obs.rows.filter(isExpense);
  const count = expenses.length;
  if (tracker.baseline === null) {
    // A group that already has expenses can never have a "first" one here.
    return { tracker: { baseline: count, done: count > 0 }, fire: false };
  }
  if (count === 0) return { tracker, fire: false };
  if (!expenses.some((row) => isViewers(row, obs))) {
    // Someone else added the first expense: no moment for the viewer.
    return { tracker: { baseline: count, done: true }, fire: false };
  }
  // Wait for balances to include the new expense so the count-up lands on the
  // real number instead of re-jumping after a refetch.
  if (!obs.balancesReady) return { tracker, fire: false };
  return { tracker: { baseline: count, done: true }, fire: true };
}

export type FirstExpenseCardVariant = "owed" | "owe" | "square";

export function firstExpenseCardVariant(
  label: "You're owed" | "You owe" | "You're even" | null | undefined,
  rowCount: number,
): FirstExpenseCardVariant {
  if (rowCount === 0 || label === "You're even") return "square";
  return label === "You owe" ? "owe" : "owed";
}

export function firstExpenseCardTitle(variant: FirstExpenseCardVariant): string {
  if (variant === "square") return "You're square";
  return variant === "owe" ? "Who you owe" : "Who owes you";
}

export const FIRST_EXPENSE_SQUARE_BODY = "Everyone paid their own share.";

type NumberShape = {
  prefix: string;
  suffix: string;
  value: number;
  decimals: number;
  grouping: "none" | "western" | "indian";
};

function parseNumberText(text: string): NumberShape | null {
  const match = /^(.*?)(\d[\d,]*)(?:\.(\d+))?(\D*)$/.exec(text);
  if (!match) return null;
  const [, prefix, intPart, frac = "", suffix] = match;
  const groups = intPart.split(",");
  let grouping: NumberShape["grouping"] = "none";
  if (groups.length > 1) {
    // en-IN: last group 3 digits, earlier groups 2 (1,20,000).
    grouping = groups.length > 2 && groups.slice(1, -1).every((g) => g.length === 2)
      ? "indian"
      : "western";
  }
  const value = Number(`${groups.join("")}${frac ? `.${frac}` : ""}`);
  if (!Number.isFinite(value)) return null;
  return { prefix, suffix, value, decimals: frac.length, grouping };
}

function groupDigits(digits: string, grouping: NumberShape["grouping"]): string {
  if (grouping === "none" || digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const size = grouping === "indian" ? 2 : 3;
  const parts: string[] = [];
  for (let end = rest.length; end > 0; end -= size) {
    parts.unshift(rest.slice(Math.max(0, end - size), end));
  }
  return `${parts.join(",")},${last3}`;
}

/**
 * Text for one count-up frame. Keeps the final string's symbol, sign, decimal
 * places and digit grouping, so the last frame equals `finalText` exactly.
 * Non-numeric text (or progress >= 1) is returned unchanged.
 */
export function countUpFrameText(finalText: string, progress: number): string {
  if (progress >= 1) return finalText;
  const shape = parseNumberText(finalText);
  if (!shape) return finalText;
  const p = Math.max(0, progress);
  const scale = 10 ** shape.decimals;
  const current = Math.round(shape.value * p * scale) / scale;
  const [intDigits, fracDigits = ""] = current.toFixed(shape.decimals).split(".");
  const grouped = groupDigits(intDigits, shape.grouping);
  return `${shape.prefix}${grouped}${shape.decimals ? `.${fracDigits}` : ""}${shape.suffix}`;
}
