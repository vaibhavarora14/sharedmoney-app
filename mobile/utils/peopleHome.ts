/**
 * People home view model (redesign slice 4, Decision 1 shell).
 *
 * Display-only shaping of `peopleBalancesByCurrency` output. Nothing here
 * computes a debt: amounts come straight from the per-person, per-currency
 * figures. Totals on the balance card add amounts of one currency only; two
 * currencies are never converted, compared or added together.
 */
import type { CurrencyBalance, PersonBalances } from "./peopleBalances";
import { personStatus } from "./personStatus";
import { formatShareCurrency } from "./settleShareMessage";

/** Below this a figure counts as settled (same threshold as the selector). */
const SETTLED_EPSILON = 0.01;

export type PeopleHomeCurrencyTotal = {
  currency: string;
  /** Sum of what people owe you in this currency (positive). */
  owedToYou: number;
  /** Sum of what you owe people in this currency (positive). */
  youOwe: number;
  /** owedToYou - youOwe, in this currency only. */
  net: number;
};

export type PeopleHomeSummary = {
  /** The headline currency, or null when nobody has an open balance. */
  primary: PeopleHomeCurrencyTotal | null;
  /** Every other currency, shown apart ("Kept separate"). */
  separate: PeopleHomeCurrencyTotal[];
};

export type PeopleHomeSections = {
  /** People you owe in at least one currency. */
  needsYou: PersonBalances[];
  everyoneElse: PersonBalances[];
};

export type PersonAmountLine = {
  currency: string;
  direction: CurrencyBalance["direction"];
  text: string;
};

function roundCents(amount: number): number {
  const rounded = Math.round(amount * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Indian digit grouping, no .00 on whole amounts, paise kept. */
export function formatPeopleAmount(amount: number, currency: string): string {
  return formatShareCurrency(Math.abs(amount), currency);
}

/**
 * Per-currency totals for the balance card. The primary currency is the
 * viewer's preferred currency when anyone has a balance in it, otherwise the
 * currency shared by the most people (ties by code).
 */
export function peopleHomeSummary(
  people: PersonBalances[],
  preferredCurrency?: string | null
): PeopleHomeSummary {
  const totals = new Map<string, { owedToYou: number; youOwe: number; people: number }>();
  for (const person of people) {
    for (const entry of person.currencies) {
      if (entry.direction === "settled") continue;
      const current = totals.get(entry.currency) ?? { owedToYou: 0, youOwe: 0, people: 0 };
      if (entry.amount > 0) current.owedToYou += entry.amount;
      else current.youOwe += Math.abs(entry.amount);
      current.people += 1;
      totals.set(entry.currency, current);
    }
  }
  if (totals.size === 0) return { primary: null, separate: [] };

  const preferred = preferredCurrency?.toUpperCase() ?? null;
  const ordered = Array.from(totals.entries()).sort(([leftCode, left], [rightCode, right]) => {
    if (preferred) {
      if (leftCode === preferred) return -1;
      if (rightCode === preferred) return 1;
    }
    return right.people - left.people || leftCode.localeCompare(rightCode);
  });

  const rows = ordered.map(([currency, value]): PeopleHomeCurrencyTotal => {
    const owedToYou = roundCents(value.owedToYou);
    const youOwe = roundCents(value.youOwe);
    return { currency, owedToYou, youOwe, net: roundCents(owedToYou - youOwe) };
  });
  return { primary: rows[0], separate: rows.slice(1) };
}

/** "Overall, you're owed" / "Overall, you owe" / "You're even" for one currency. */
export function peopleHomeHeadline(total: PeopleHomeCurrencyTotal): string {
  if (total.net >= SETTLED_EPSILON) return "Overall, you're owed";
  if (total.net <= -SETTLED_EPSILON) return "Overall, you owe";
  return "You're even";
}

/** "US$40 owed" / "US$40 you owe" / "Even in USD" for the Kept separate column. */
export function keptSeparateText(total: PeopleHomeCurrencyTotal): string {
  if (total.net >= SETTLED_EPSILON) return `${formatPeopleAmount(total.net, total.currency)} owed`;
  if (total.net <= -SETTLED_EPSILON) return `${formatPeopleAmount(total.net, total.currency)} you owe`;
  return `Even in ${total.currency}`;
}

/** People you owe come first ("Needs you"); the selector's order is kept within each. */
export function peopleHomeSections(people: PersonBalances[]): PeopleHomeSections {
  const needsYou: PersonBalances[] = [];
  const everyoneElse: PersonBalances[] = [];
  for (const person of people) {
    if (person.currencies.some((entry) => entry.direction === "pay")) needsYou.push(person);
    else everyoneElse.push(person);
  }
  return { needsYou, everyoneElse };
}

/** One formatted line per currency, never combined. */
export function personAmountLines(person: PersonBalances): PersonAmountLine[] {
  return person.currencies.map((entry) => ({
    currency: entry.currency,
    direction: entry.direction,
    text: formatPeopleAmount(entry.amount, entry.currency),
  }));
}

/**
 * The words above the amounts. One shared label when every currency points the
 * same way; null when they differ (each line then carries its own words).
 */
export function personDirectionLabel(person: PersonBalances): string | null {
  const directions = new Set(person.currencies.map((entry) => entry.direction));
  if (directions.size !== 1) return null;
  const [only] = Array.from(directions);
  if (only === "receive") return "owes you";
  if (only === "pay") return "you owe";
  return "even";
}

export function directionWords(direction: CurrencyBalance["direction"]): string {
  if (direction === "receive") return "owes you";
  if (direction === "pay") return "you owe";
  return "even";
}

/** Every group name, e.g. "Goa trip, NYC weekend" (screen readers). */
export function personGroupsLine(person: PersonBalances): string {
  return person.groups.map((group) => group.groupName).join(", ");
}

/**
 * The row subtitle: the first group, then "+N" for the rest, e.g.
 * "Mixed Roomies +2". One short line, so it never wraps or cuts mid-list.
 */
export function personGroupsSummary(person: PersonBalances): string {
  const [first, ...rest] = person.groups;
  if (!first) return "";
  return rest.length > 0 ? `${first.groupName} +${rest.length}` : first.groupName;
}

/**
 * The "+N" part after the first group name, led by a no-break space (U+00A0)
 * so the gap always shows (a plain leading space collapses at the start of a
 * flex item on web) and "+N" never wraps away from the name. "" for one group.
 */
export function personGroupsMoreText(person: PersonBalances): string {
  const rest = person.groups.length - 1;
  return rest > 0 ? ` +${rest}` : "";
}

/**
 * The People tab badge equals the "Needs you · N" header on People home: both
 * read `peopleHomeSections(...).needsYou`, so the badge always matches what
 * the user finds when they open the tab. 0 means no badge.
 */
export function peopleTabBadgeCount(people: PersonBalances[]): number {
  return peopleHomeSections(people).needsYou.length;
}

const ZERO_WIDTH_SPACE = "\u200B";

/**
 * How to lay out a name with no spaces (e.g. "meera.invite"). Text engines
 * would otherwise break mid-word ("meera.invit / e"). A break opportunity is
 * added after ".", "_" or "@" only; a name with none of those (or spaces)
 * stays on one line and ends with "…". Callers keep the full name in the
 * accessible label, since the visible text may be cut or carry break marks.
 */
export function personNameLayout(name: string): { text: string; singleLine: boolean } {
  if (/\s/.test(name.trim())) return { text: name, singleLine: false };
  if (/[._@]./.test(name)) {
    return { text: name.replace(/([._@])(?=.)/g, `$1${ZERO_WIDTH_SPACE}`), singleLine: false };
  }
  return { text: name, singleLine: true };
}

/** Screen-reader sentence for a person row. */
export function personRowAccessibilityLabel(person: PersonBalances): string {
  const amounts = person.currencies
    .map((entry) => entry.direction === "settled"
      ? `even in ${entry.currency}`
      : `${directionWords(entry.direction)} ${formatPeopleAmount(entry.amount, entry.currency)}`)
    .join(", ");
  const groups = personGroupsLine(person);
  // The status chip is read as part of the row, right after the name.
  return [person.displayName, personStatus(person).chip, groups, amounts].filter(Boolean).join(", ");
}
