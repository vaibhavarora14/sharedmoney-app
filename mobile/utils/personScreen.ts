/**
 * Person screen view model (redesign slice 5, Decisions 2 and 6).
 *
 * Display-only shaping for one person: their open balances with you, one tab
 * per group and currency, and the bills and payments between the two of you
 * in the selected group and currency. Nothing here computes a debt:
 * - tab amounts are the settle-plan figures from `peopleBalancesByCurrency`;
 * - history lines show stored rows (bill totals, stored split shares and
 *   recorded payments) without any running total.
 * Two currencies are never added, converted or compared.
 */
import type { Group, Settlement, Transaction, TransactionSplit } from "../types";
import { getDefaultCurrency } from "./currency";
import { resolveExpensePayers, type ExpensePayerShare } from "./expensePayers";
import { parseLedgerDate, type LocalDate } from "./ledgerDateSections";
import type { BalanceDirection, PersonBalances, PersonGroupBalance } from "./peopleBalances";
import { formatPeopleAmount } from "./peopleHome";
import type { GroupSettlementLine } from "./peopleSettlements";
import { buildSettleRemindMessage, settleFirstName, settleModalPersonName } from "./settleShareMessage";
import { hasActiveSettlementMembership } from "./settlementMembership";

/** Below this a figure counts as settled (same threshold as the selector). */
const SETTLED_EPSILON = 0.01;

/** One open balance with this person: a single group and a single currency. */
export type PersonBalanceTab = {
  /** `<groupId>:<currency>` */
  id: string;
  groupId: string;
  groupName: string;
  kind: PersonGroupBalance["kind"];
  currency: string;
  /** Positive: they owe you. Negative: you owe them. */
  amount: number;
  direction: Exclude<BalanceDirection, "settled">;
  /** The settle-plan line the existing settle form records against. */
  line: GroupSettlementLine;
};

export type PersonAccountStatus = "joined" | "invited" | "name_only";

export type PersonPayOption =
  | { upi: true }
  | { upi: false; reason: "not_paying" | "name_only" | "not_inr" | "no_upi_id" | "unknown" };

export type PersonHistoryLine =
  | {
    kind: "bill";
    id: string;
    date: LocalDate | null;
    title: string;
    /** "You paid ₹3,600 · 3 ways" */
    detail: string;
    /** "Asha's share" when you paid, "Your share" when they did. */
    shareLabel: string;
    /** Stored split amount, formatted; null when the bill has no stored split rows. */
    share: string | null;
    /** receive: the share is owed to you; pay: the share is yours to pay. */
    tone: "receive" | "pay";
    accessibilityLabel: string;
  }
  | {
    kind: "payment";
    id: string;
    date: LocalDate | null;
    /** "Asha paid you" / "You paid Asha" */
    title: string;
    detail: string;
    amountLabel: "received" | "paid";
    amount: string;
    /** "Recorded by you" / "Recorded by Asha" / "Recorded" */
    recordedBy: string;
    tone: "receive" | "pay";
    accessibilityLabel: string;
  };

export type PersonHistoryDay = {
  /** "Today", "Yesterday", "Sat 12 Dec", "Mon 14 Dec 2025" or "Earlier" */
  label: string;
  lines: PersonHistoryLine[];
};

export type PersonHistoryInput = {
  transactions: Transaction[];
  settlements: Settlement[];
  groupId: string;
  currency: string;
  you: { participantId?: string | null; userId?: string | null };
  them: { participantId?: string | null; userId?: string | null; name: string };
  /** Currency for old rows stored without one (the app default otherwise). */
  fallbackCurrency?: string;
};

function hasText(value?: string | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeCurrency(currency: string | null | undefined, fallback: string): string {
  return (hasText(currency) ? currency : fallback).trim().toUpperCase();
}

function roundCents(amount: number): number {
  const rounded = Math.round(amount * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** The tab id for one group and currency. */
export function personBalanceTabId(groupId: string, currency: string): string {
  return `${groupId}:${currency.toUpperCase()}`;
}

/**
 * One tab per group and currency with an open balance. Settled currencies and
 * groups the viewer has left are dropped (Former groups stay out of Settle up).
 * Order: the selector's group order (by name), then currency code.
 */
export function personBalanceTabs(
  person: PersonBalances | null | undefined,
  options: { groups?: Pick<Group, "id" | "user_status">[] } = {},
): PersonBalanceTab[] {
  if (!person) return [];
  const activeGroupIds = options.groups
    ? new Set(options.groups.filter((group) => hasActiveSettlementMembership(group)).map((group) => group.id))
    : null;
  const tabs: PersonBalanceTab[] = [];
  for (const group of person.groups) {
    if (activeGroupIds && !activeGroupIds.has(group.groupId)) continue;
    for (const entry of group.currencies) {
      if (entry.direction === "settled") continue;
      const lines = group.lines.filter(
        (line) => normalizeCurrency(line.currency, getDefaultCurrency()) === entry.currency,
      );
      if (lines.length === 0) continue;
      tabs.push({
        id: personBalanceTabId(group.groupId, entry.currency),
        groupId: group.groupId,
        groupName: group.groupName,
        kind: group.kind,
        currency: entry.currency,
        amount: entry.amount,
        direction: entry.direction,
        line: withoutPlaceholderAccount(settleLineForTab(lines, entry.amount)),
      });
    }
  }
  return tabs;
}

/**
 * The line the settle form records against. A group has one settle-plan line
 * per person and currency; if there were ever several, the form gets one line
 * carrying their same-currency total (the figure the tab already shows).
 */
function settleLineForTab(lines: GroupSettlementLine[], amount: number): GroupSettlementLine {
  if (lines.length === 1) return lines[0];
  const direction = amount < 0 ? "pay" : "receive";
  return {
    ...lines[0],
    amount: roundCents(Math.abs(amount)),
    signedAmount: amount,
    direction,
    originalParts: lines.flatMap((line) => line.originalParts),
  };
}

/**
 * The person's account (user) ID, or null when they have none.
 *
 * A balances row for someone without an account carries their participant ID
 * in `user_id` as well (the row needs a key). That value is not an account:
 * there is no profile and no UPI ID behind it. Participant IDs are generated
 * separately from account IDs, so equal values only come from that fallback.
 */
export function accountUserId(
  person: { user_id?: string | null; participant_id?: string | null } | null | undefined,
): string | null {
  if (!person || !hasText(person.user_id)) return null;
  if (hasText(person.participant_id) && person.user_id === person.participant_id) return null;
  return person.user_id;
}

/**
 * A settle line whose other side has no account gets an empty `user_id`, so
 * nothing downstream (the settle form, Remind, history matching) treats the
 * participant ID as an account or looks up a profile or UPI ID for it.
 */
export function withoutPlaceholderAccount(line: GroupSettlementLine): GroupSettlementLine {
  if (!hasText(line.other.user_id) || accountUserId(line.other)) return line;
  return { ...line, other: { ...line.other, user_id: "" } };
}

/**
 * Linked account, an email invite without an account yet, or a name only.
 * `userId` alone is not trusted: for people without an account it can be
 * their participant ID (see `accountUserId`), so it is checked against the
 * participant IDs in their settle lines.
 */
export function personAccountStatus(
  person: Pick<PersonBalances, "userId" | "email"> & { groups?: Pick<PersonGroupBalance, "lines">[] },
): PersonAccountStatus {
  const others = (person.groups ?? []).flatMap((group) => group.lines.map((line) => line.other));
  const participantIds = new Set(others.map((other) => other.participant_id).filter(hasText));
  const linked = others.some((other) => accountUserId(other) !== null)
    || (hasText(person.userId) && !participantIds.has(person.userId));
  if (linked) return "joined";
  if (hasText(person.email)) return "invited";
  return "name_only";
}

export function personAccountStatusText(status: PersonAccountStatus): { chip: string; detail: string } {
  if (status === "joined") return { chip: "Joined", detail: "On SharedMoney" };
  if (status === "invited") return { chip: "Invited", detail: "Hasn't joined yet" };
  return { chip: "Name only", detail: "Not on SharedMoney" };
}

/**
 * Whether Pay can offer the existing UPI option for this tab. Mirrors the
 * settle form's own gate (paying, INR only, a payee account with a UPI ID):
 * name-only payees have no profile, so never a UPI ID, and UPI is rupees only.
 * `payeeUpiId` undefined means "not known" (loading or failed): no UPI promise
 * until it is known. The form still runs its own check either way.
 */
export function personPayOption(
  tab: Pick<PersonBalanceTab, "direction" | "currency" | "line">,
  payeeUpiId?: string | null,
): PersonPayOption {
  if (tab.direction !== "pay") return { upi: false, reason: "not_paying" };
  if (!accountUserId(tab.line.other)) return { upi: false, reason: "name_only" };
  if (tab.currency.toUpperCase() !== "INR") return { upi: false, reason: "not_inr" };
  if (payeeUpiId === undefined) return { upi: false, reason: "unknown" };
  if (!hasText(payeeUpiId)) return { upi: false, reason: "no_upi_id" };
  return { upi: true };
}

/** Text under Pay. SharedMoney records only; the UPI app moves the money. */
export function personPayHint(
  option: PersonPayOption,
  tab: Pick<PersonBalanceTab, "amount" | "currency">,
  name: string,
): string {
  const first = settleFirstName(name);
  if (option.upi) {
    return `Pay ${formatPeopleAmount(tab.amount, tab.currency)} to ${first} with your UPI app on the next screen. When you come back, we ask if it went through.`;
  }
  if (option.reason === "name_only") {
    return `${first} isn't on SharedMoney, so there's no UPI ID to pay. Record cash or another way.`;
  }
  if (option.reason === "not_inr") {
    return `UPI works in rupees only. Record how you paid in ${tab.currency.toUpperCase()}.`;
  }
  if (option.reason === "no_upi_id") {
    return `${first} hasn't added a UPI ID. Record cash or another way.`;
  }
  if (option.reason === "unknown") return "Choose how you paid on the next screen.";
  return "";
}

/** "Asha owes you in Goa trip" / "You owe Rohan in Flat 4B" (no group for 1:1 ledgers). */
export function personTabHeadline(
  tab: Pick<PersonBalanceTab, "direction" | "groupName" | "kind">,
  name: string,
): string {
  const first = settleFirstName(name);
  const where = tab.kind === "direct" ? "" : ` in ${tab.groupName}`;
  return tab.direction === "receive" ? `${first} owes you${where}` : `You owe ${first}${where}`;
}

/** Tab title: the group name, or "Just you two" for a 1:1 ledger. */
export function personTabTitle(tab: Pick<PersonBalanceTab, "groupName" | "kind">): string {
  return tab.kind === "direct" ? "Just you two" : tab.groupName;
}

export function personTabAccessibilityLabel(tab: PersonBalanceTab, name: string): string {
  const amount = formatPeopleAmount(tab.amount, tab.currency);
  const words = tab.direction === "receive" ? `${settleFirstName(name)} owes you` : "you owe";
  return `${personTabTitle(tab)}, ${tab.currency}, ${words} ${amount}`;
}

type Who = { participantId?: string | null; userId?: string | null };

function matches(
  row: { participant_id?: string | null; user_id?: string | null } | null | undefined,
  who: Who,
): boolean {
  if (!row) return false;
  if (hasText(who.participantId) && row.participant_id === who.participantId) return true;
  return hasText(who.userId) && hasText(row.user_id) && row.user_id === who.userId;
}

function inSplit(
  transaction: Transaction,
  splits: TransactionSplit[],
  who: Who,
): { included: boolean; share: number | null } {
  const split = splits.find((row) => matches(row, who));
  if (split) return { included: true, share: Number(split.amount) };
  if (splits.length > 0) return { included: false, share: null };
  const ids = transaction.split_among_participant_ids ?? [];
  return {
    included: hasText(who.participantId) && ids.includes(who.participantId),
    share: null,
  };
}

function dateValue(date: LocalDate | null): number {
  return date ? date.year * 10000 + date.month * 100 + date.day : 0;
}

function payerName(payer: ExpensePayerShare, you: Who, them: Who, theirFirst: string): string {
  if (matches(payer, you)) return "You";
  if (matches(payer, them)) return theirFirst;
  return settleFirstName(payer.full_name) === "there" ? "Someone" : settleFirstName(payer.full_name);
}

function billDetail(
  transaction: Transaction,
  payers: ExpensePayerShare[],
  ways: number,
  currency: string,
  you: Who,
  them: Who,
  theirFirst: string,
): string {
  const total = formatPeopleAmount(Number(transaction.amount) || 0, currency);
  const names = payers.map((payer) => payerName(payer, you, them, theirFirst));
  let paid: string;
  if (names.length <= 1) paid = `${names[0] ?? "Someone"} paid ${total}`;
  else if (names.length === 2) paid = `${names[0]} and ${names[1]} paid ${total}`;
  else paid = `${names.length} people paid ${total}`;
  return ways > 1 ? `${paid} · ${ways} ways` : paid;
}

/**
 * Bills and payments between you and this person, in one group and one
 * currency, newest first. A bill counts when one of you paid and the other
 * has a share. A payment counts when it went between the two of you.
 */
export function personHistoryLines(input: PersonHistoryInput): PersonHistoryLine[] {
  const fallback = input.fallbackCurrency || getDefaultCurrency();
  const currency = input.currency.toUpperCase();
  const theirFirst = settleFirstName(input.them.name);
  const entries: Array<{ line: PersonHistoryLine; sort: number; tie: string }> = [];

  for (const transaction of input.transactions) {
    if (transaction.type === "income") continue;
    if (hasText(transaction.group_id) && transaction.group_id !== input.groupId) continue;
    if (normalizeCurrency(transaction.currency, fallback) !== currency) continue;
    const payers = resolveExpensePayers(transaction);
    const youPaid = payers.some((payer) => matches(payer, input.you));
    const theyPaid = payers.some((payer) => matches(payer, input.them));
    const splits = Array.isArray(transaction.splits) ? transaction.splits : [];
    const yours = inSplit(transaction, splits, input.you);
    const theirs = inSplit(transaction, splits, input.them);
    const youFronted = youPaid && theirs.included;
    const theyFronted = theyPaid && yours.included;
    if (!youFronted && !theyFronted) continue;

    const ways = splits.length || (transaction.split_among_participant_ids ?? []).length;
    const tone = youFronted ? "receive" : "pay";
    const shareValue = youFronted ? theirs.share : yours.share;
    const share = shareValue !== null && Number.isFinite(shareValue)
      ? formatPeopleAmount(shareValue, currency)
      : null;
    const shareLabel = youFronted ? `${theirFirst}'s share` : "Your share";
    const title = hasText(transaction.description) ? transaction.description.trim() : "Bill";
    const detail = billDetail(transaction, payers, ways, currency, input.you, input.them, theirFirst);
    const date = parseLedgerDate(transaction.date || transaction.created_at);
    entries.push({
      sort: dateValue(date),
      tie: transaction.created_at || "",
      line: {
        kind: "bill",
        id: `bill:${transaction.id}`,
        date,
        title,
        detail,
        shareLabel,
        share,
        tone,
        accessibilityLabel: [title, detail, share ? `${shareLabel} ${share}` : null]
          .filter(Boolean)
          .join(", "),
      },
    });
  }

  for (const settlement of input.settlements) {
    if (hasText(settlement.group_id) && settlement.group_id !== input.groupId) continue;
    if (normalizeCurrency(settlement.currency, fallback) !== currency) continue;
    const from = { participant_id: settlement.from_participant_id, user_id: settlement.from_user_id };
    const to = { participant_id: settlement.to_participant_id, user_id: settlement.to_user_id };
    const theyPaidYou = matches(from, input.them) && matches(to, input.you);
    const youPaidThem = matches(from, input.you) && matches(to, input.them);
    if (!theyPaidYou && !youPaidThem) continue;

    const amount = formatPeopleAmount(Number(settlement.amount) || 0, currency);
    const title = theyPaidYou ? `${theirFirst} paid you` : `You paid ${theirFirst}`;
    const detail = hasText(settlement.notes) ? settlement.notes.trim() : "";
    let recordedBy = "Recorded";
    if (hasText(input.you.userId) && settlement.created_by === input.you.userId) recordedBy = "Recorded by you";
    else if (hasText(input.them.userId) && settlement.created_by === input.them.userId) {
      recordedBy = `Recorded by ${theirFirst}`;
    }
    const amountLabel = theyPaidYou ? "received" : "paid";
    const date = parseLedgerDate(settlement.created_at);
    entries.push({
      sort: dateValue(date),
      tie: settlement.created_at || "",
      line: {
        kind: "payment",
        id: `payment:${settlement.id}`,
        date,
        title,
        detail,
        amountLabel,
        amount,
        recordedBy,
        tone: theyPaidYou ? "receive" : "pay",
        accessibilityLabel: [title, `${amountLabel} ${amount}`, detail || null, recordedBy]
          .filter(Boolean)
          .join(", "),
      },
    });
  }

  return entries
    .sort((left, right) => right.sort - left.sort || right.tie.localeCompare(left.tie))
    .map((entry) => entry.line);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "Today", "Yesterday", "Sat 12 Dec" (this year) or "Sat 12 Dec 2025". */
export function personHistoryDayLabel(date: LocalDate | null, now: Date): string {
  if (!date) return "Earlier";
  const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const yesterdayClock = new Date(today.year, today.month - 1, today.day - 1);
  if (dateValue(date) === dateValue(today)) return "Today";
  if (
    date.year === yesterdayClock.getFullYear()
    && date.month === yesterdayClock.getMonth() + 1
    && date.day === yesterdayClock.getDate()
  ) {
    return "Yesterday";
  }
  const weekday = WEEKDAYS[new Date(date.year, date.month - 1, date.day).getDay()];
  const base = `${weekday} ${date.day} ${MONTHS[date.month - 1]}`;
  return date.year === today.year ? base : `${base} ${date.year}`;
}

/** Consecutive lines on the same day share one header. Input order is kept. */
export function personHistoryDays(lines: PersonHistoryLine[], now: Date): PersonHistoryDay[] {
  const days: PersonHistoryDay[] = [];
  for (const line of lines) {
    const label = personHistoryDayLabel(line.date, now);
    const last = days[days.length - 1];
    if (last && last.label === label) last.lines.push(line);
    else days.push({ label, lines: [line] });
  }
  return days;
}

/**
 * The same reminder text Settle up sends for a line (AllSettlementsScreen):
 * account holders get the group link, everyone else the soft copy.
 */
export function personRemindMessage(line: GroupSettlementLine, groupLink: string): string {
  if (line.direction !== "receive") return "";
  const counterpartyName = settleModalPersonName(line.other);
  const hasAccount = accountUserId(line.other) !== null;
  return buildSettleRemindMessage({
    counterpartyName,
    amount: Math.abs(line.amount),
    currency: line.currency,
    groupName: line.groupName,
    audience: hasAccount ? "app_member" : "off_app",
    ...(hasAccount ? { settleLink: groupLink } : {}),
  });
}

/** True while a figure is still open (not settled). */
export function isOpenAmount(amount: number): boolean {
  return Math.abs(amount) >= SETTLED_EPSILON;
}
