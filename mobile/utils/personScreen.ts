/**
 * Person screen view model (redesign slice 5, Decisions 2 and 6).
 *
 * Display-only shaping for one person: their open balances with you, one row
 * per group and currency, and the bills and payments between the two of you
 * across active groups. Nothing here computes a settlement:
 * - row amounts are the settle-plan figures from `peopleBalancesByCurrency`;
 * - history lines use stored rows (bill totals, payer contributions, split shares and
 *   recorded payments) without any running total.
 * Two currencies are never added, converted or compared.
 */
import type { Group, Settlement, Transaction, TransactionSplit } from "../types";
import { getDefaultCurrency } from "./currency";
import { type ExpensePayerShare, resolveExpensePayers, viewerPaidAmount } from "./expensePayers";
import { type LocalDate, parseLedgerDate } from "./ledgerDateSections";
import type { BalanceDirection, PersonBalances, PersonGroupBalance } from "./peopleBalances";
import { formatPeopleAmount } from "./peopleHome";
import { accountUserId } from "./personStatus";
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
    /**
     * Their share or yours for one payer, viewer net for multiple payers.
     */
    shareLabel: string;
    /** Stored split amount, formatted; null when the bill has no stored split rows. */
    share: string | null;
    /** receive: the share is owed to you; pay: the share is yours to pay. */
    tone: "receive" | "pay" | "settled";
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

export type PersonHistoryInput = {
  transactions: Transaction[];
  settlements: Settlement[];
  groupId: string;
  currency?: string;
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
 * A settle line whose other side has no account gets an empty `user_id`, so
 * nothing downstream (the settle form, Remind, history matching) treats the
 * participant ID as an account or looks up a profile or UPI ID for it.
 */
export function withoutPlaceholderAccount(line: GroupSettlementLine): GroupSettlementLine {
  if (!hasText(line.other.user_id) || accountUserId(line.other)) return line;
  return { ...line, other: { ...line.other, user_id: "" } };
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

/**
 * The account whose profile may hold a UPI ID for this tab, or null when no
 * lookup should happen: only an INR payee with an account can be paid by UPI.
 * Name-only and invited payees have no profile, so nothing is looked up.
 */
export function payeeAccountForUpi(
  tab: Pick<PersonBalanceTab, "direction" | "currency" | "line"> | null | undefined,
): string | null {
  if (!tab || tab.direction !== "pay" || tab.currency.toUpperCase() !== "INR") return null;
  return accountUserId(tab.line.other);
}

/** Text under Pay. SharedMoney records only; the UPI app moves the money. */
export function personPayHint(
  option: PersonPayOption,
  tab: Pick<PersonBalanceTab, "amount" | "currency">,
  name: string,
): string {
  const first = settleFirstName(name);
  if (option.upi) {
    return `Pay ${
      formatPeopleAmount(tab.amount, tab.currency)
    } to ${first} with your UPI app on the next screen. When you come back, we ask if it went through.`;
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

/**
 * Tab title: the group name, "Just you two" for a 1:1 ledger, or "Bill with
 * Asha, Dev" for a one-off ledger (its name lists the people, it is not a group).
 */
export function personTabTitle(tab: Pick<PersonBalanceTab, "groupName" | "kind">): string {
  if (tab.kind === "direct") return "Just you two";
  if (tab.kind === "oneoff") {
    const name = tab.groupName?.trim();
    return name ? `Bill with ${name}` : "Shared bill";
  }
  return tab.groupName;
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
 * optional currency, newest first. A bill counts when one of you paid and the other
 * has a share. A payment counts when it went between the two of you.
 */
export function personHistoryLines(input: PersonHistoryInput): PersonHistoryLine[] {
  const fallback = input.fallbackCurrency || getDefaultCurrency();
  const selected = input.currency?.toUpperCase();
  const theirFirst = settleFirstName(input.them.name);
  const entries: Array<{ line: PersonHistoryLine; sort: number; tie: string }> = [];

  for (const transaction of input.transactions) {
    if (transaction.type === "income") continue;
    if (hasText(transaction.group_id) && transaction.group_id !== input.groupId) continue;
    const currency = normalizeCurrency(transaction.currency, fallback);
    if (selected && currency !== selected) continue;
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
    // With multiple payers a gross split is not a signed amount. Use the
    // same viewer impact as the group ledger. Missing legacy splits remain
    // unknown, and the result is display-only (never a settlement input).
    const multiple = payers.length > 1;
    const paid = viewerPaidAmount(payers, input.you);
    const net = multiple
      ? !splits.length || (yours.included && !Number.isFinite(yours.share))
        ? null
        : roundCents(paid - (yours.share ?? 0))
      : youFronted
      ? theirs.share
      : yours.share === null
      ? null
      : -yours.share;
    const tone = net === null
      ? (youFronted ? "receive" : "pay")
      : net > 0
      ? "receive"
      : net < 0
      ? "pay"
      : "settled";
    const share = net !== null && Number.isFinite(net) ? formatPeopleAmount(net, currency) : null;
    const shareLabel = multiple ? "Your net" : youFronted ? "Their share" : "Your share";
    const spokenShareLabel = multiple
      ? (tone === "pay" ? "You owe" : tone === "receive" ? "You're owed" : "Even")
      : youFronted
      ? `${theirFirst}'s share`
      : "Your share";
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
        accessibilityLabel: [title, detail, share ? `${spokenShareLabel} ${share}` : null]
          .filter(Boolean)
          .join(", "),
      },
    });
  }

  for (const settlement of input.settlements) {
    if (hasText(settlement.group_id) && settlement.group_id !== input.groupId) continue;
    const currency = normalizeCurrency(settlement.currency, fallback);
    if (selected && currency !== selected) continue;
    const from = { participant_id: settlement.from_participant_id, user_id: settlement.from_user_id };
    const to = { participant_id: settlement.to_participant_id, user_id: settlement.to_user_id };
    const theyPaidYou = matches(from, input.them) && matches(to, input.you);
    const youPaidThem = matches(from, input.you) && matches(to, input.them);
    if (!theyPaidYou && !youPaidThem) continue;

    const amount = formatPeopleAmount(Number(settlement.amount) || 0, currency);
    const title = theyPaidYou ? `${theirFirst} paid you` : `You paid ${theirFirst}`;
    const detail = hasText(settlement.notes) ? settlement.notes.trim() : "";
    let recordedBy = "Recorded";
    if (hasText(input.you.userId) && settlement.created_by === input.you.userId) {
      recordedBy = "Recorded by you";
    } else if (hasText(input.them.userId) && settlement.created_by === input.them.userId) {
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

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

export function recentDate(date: LocalDate | null, now: Date) {
  if (!date) return "Earlier";
  return date.day + " " + MONTHS[date.month - 1] + (now.getFullYear() === date.year ? "" : " " + date.year);
}

export type HistorySource = {
  transactions: Transaction[];
  settlements: Settlement[];
  loading: boolean;
  retrying?: boolean;
  failed: boolean;
  more: boolean;
};

/** An unfinished feed can still contribute rows on its oldest day. Hold that
 * day until the next page so equal-date ties never insert above visible rows. */
export function mergedPersonHistory(
  tabs: PersonBalanceTab[],
  sources: Map<string, HistorySource>,
  userId: string | null,
  name: string,
) {
  let cutoff = -1;
  const entries: Array<{ groupId: string; line: PersonHistoryLine; time: string }> = [];
  const seen = new Set<string>();
  for (const tab of tabs) {
    if (seen.has(tab.groupId)) continue;
    seen.add(tab.groupId);
    const source = sources.get(tab.groupId);
    if (!source || (source.loading && !source.retrying)) return [];
    const { transactions, settlements } = source;
    if (source.more && transactions.length) {
      const last = transactions[transactions.length - 1];
      cutoff = Math.max(cutoff, dateValue(parseLedgerDate(last?.date || last?.created_at)));
    }
    const timestamps = new Map<string, string>();
    for (const tx of transactions) timestamps.set("bill:" + tx.id, tx.created_at || "");
    for (const payment of settlements) timestamps.set("payment:" + payment.id, payment.created_at || "");
    for (
      const line of personHistoryLines({
        transactions,
        settlements,
        groupId: tab.groupId,
        you: { participantId: tab.line.you.participant_id, userId },
        them: { participantId: tab.line.other.participant_id, userId: accountUserId(tab.line.other), name },
      })
    ) entries.push({ groupId: tab.groupId, line, time: timestamps.get(line.id) ?? "" });
  }
  return entries.filter((entry) => dateValue(entry.line.date) > cutoff)
    .sort((a, b) => dateValue(b.line.date) - dateValue(a.line.date) || b.time.localeCompare(a.time));
}
