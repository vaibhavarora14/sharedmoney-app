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
  preferredCurrency?: string | null,
): PeopleHomeSummary {
  const totals = new Map<string, { owedToYou: number; youOwe: number; people: number }>();
  for (const person of people) {
    for (const entry of person.currencies) {
      // Preserve the open sides of an offset without counting the person
      // twice. The headline still uses only the per-person currency net.
      const current = totals.get(entry.currency) ?? { owedToYou: 0, youOwe: 0, people: 0 };
      if (entry.direction === "settled") {
        const open = person.groups.flatMap((group) => group.currencies)
          .filter((c) => c.currency === entry.currency && c.direction !== "settled");
        if (!open.length) continue;
        const offset = roundCents(open.reduce((sum, c) => sum + Math.max(c.amount, 0), 0));
        current.owedToYou += offset;
        current.youOwe += offset;
      } else if (entry.amount > 0) current.owedToYou += entry.amount;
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

export function directionWords(direction: CurrencyBalance["direction"]): string {
  if (direction === "receive") return "owes you";
  if (direction === "pay") return "you owe";
  return "even";
}

/** Every group name, e.g. "Goa trip, NYC weekend" (screen readers). */
export function personGroupsLine(person: PersonBalances): string {
  return person.groups.map((group) => group.groupName).join(", ");
}

/** Count people with a debt in any currency, even while the badge is hidden. */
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
    .map((entry) =>
      entry.direction === "settled"
        ? `even in ${entry.currency}`
        : `${directionWords(entry.direction)} ${formatPeopleAmount(entry.amount, entry.currency)}`
    )
    .join(", ");
  const groups = personGroupsLine(person);
  // The status chip is read as part of the row, right after the name.
  return [person.displayName, personStatus(person).chip, groups, amounts].filter(Boolean).join(", ");
}

/** Use the same currency on the home row and the Person screen, including a net zero. */
export function personTotals(person: PersonBalances, primaryCurrency?: string) {
  const primary = person.currencies.find((c) => c.currency === primaryCurrency) ?? person.currencies[0];
  return { primary, other: person.currencies.filter((c) => c !== primary && c.direction !== "settled") };
}

export function homeHero({ primary, separate }: PeopleHomeSummary) {
  if (!primary) return null;
  const others = separate.filter((c) => c.net !== 0);
  const headline = primary.net > 0
    ? "You're owed"
    : primary.net < 0
    ? "You owe"
    : others.length
    ? "You're even in " + primary.currency
    : "You're even overall";
  const amount = formatPeopleAmount(primary.net, primary.currency);
  let detail = "";
  if (!others.length && !primary.net) {
    if (primary.youOwe) {
      detail = "You owe " + formatPeopleAmount(primary.youOwe, primary.currency) +
        " and are owed " + formatPeopleAmount(primary.owedToYou, primary.currency);
    }
  } else if (others.length > 2) {
    detail = others.length + " more currencies, kept separate";
  } else if (others.length) {
    const [a, b] = others;
    const also = primary.net ? " also" : "";
    detail = (a.net > 0 ? "You're" + also + " owed " : "You" + also + " owe ") +
      formatPeopleAmount(a.net, a.currency);
    if (b) {
      const verb = (a.net > 0) === (b.net > 0) ? "" : b.net > 0 ? "are owed " : "owe ";
      detail += " and " + verb + formatPeopleAmount(b.net, b.currency) + ", kept separate";
    } else detail += ", kept in " + a.currency;
  }
  return { headline, amount, detail };
}

export function personAddition(person: PersonBalances, primaryCurrency?: string) {
  const { primary, other } = personTotals(person, primaryCurrency);
  if (other.length > 1) return other.length + " more currencies";
  const next = other[0];
  if (!next) return personStatus(person).status === "joined" ? "" : "not on SharedMoney";
  const also = next.direction === primary.direction ? "also " : "";
  return (next.direction === "pay" ? "you " + also + "owe " : also + "owes you ") +
    formatPeopleAmount(next.amount, next.currency);
}
