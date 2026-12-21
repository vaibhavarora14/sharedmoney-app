/**
 * People home model (redesign slice 3, Decision 2).
 *
 * A pure selector over the existing `clubPersonSettlements` output. It does
 * not compute any debts: every amount comes from the per-group settle-plan
 * lines (`buildGroupSettlementLines`, the same `simplifyDebts` /
 * `simplifyUnifiedDebts` edges the group page shows).
 *
 * It differs from `clubPersonSettlements` / `personSettlementHeadline` in two
 * ways the redesign requires:
 * - Identity is a linked account (user ID) or a normalised email only. Name-only
 *   people are never merged across groups, so two different "Rahul"s stay apart.
 * - Amounts stay per currency. Nothing here converts or adds two currencies
 *   together (no `unifyTotals`).
 */
import { type GroupKind, normalizeGroupKind } from "../../shared/groupKind";
import type { Group } from "../types";
import { getDefaultCurrency } from "./currency";
import { INVITED_MEMBER_FALLBACK, personDisplayName } from "./memberDisplayName";
import type { GroupSettlementLine, PersonSettlement } from "./peopleSettlements";
import { hasActiveSettlementMembership } from "./settlementMembership";

/** Below this an amount is treated as settled (same threshold as the group page). */
const SETTLED_EPSILON = 0.01;

export type BalanceDirection = "pay" | "receive" | "settled";

/** One currency's balance. Positive: they owe you. Negative: you owe them. */
export type CurrencyBalance = {
  currency: string;
  amount: number;
  direction: BalanceDirection;
};

export type PersonGroupBalance = {
  groupId: string;
  groupName: string;
  kind: GroupKind;
  /** Per-currency figures for this group, sorted by currency code. */
  currencies: CurrencyBalance[];
  /** The underlying settle-plan lines, unchanged. */
  lines: GroupSettlementLine[];
};

export type PersonBalances = {
  /** `user:<id>`, `email:<address>` or `participant:<groupId>:<id>` for name-only people. */
  key: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  userId: string | null;
  /** Across active groups, one entry per currency. Never converted or combined. */
  currencies: CurrencyBalance[];
  /** Per-group breakdown, sorted by group name. */
  groups: PersonGroupBalance[];
};

export type PeopleBalancesOptions = {
  /**
   * The viewer's groups. When given, lines from groups the viewer has left
   * (or that are missing from this list) are dropped. `groupContextsFromBalances`
   * already excludes left groups; this guards any other source.
   */
  groups?: Pick<Group, "id" | "user_status">[];
};

type PersonLike = GroupSettlementLine["other"];

function normalizeEmail(email?: string | null): string | null {
  if (typeof email !== "string") return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function userIdOf(person: PersonLike): string | null {
  return typeof person.user_id === "string" && person.user_id.length > 0
    ? person.user_id
    : null;
}

function currencyOf(line: GroupSettlementLine): string {
  return (line.currency || getDefaultCurrency()).toUpperCase();
}

function directionOf(amount: number): BalanceDirection {
  if (amount >= SETTLED_EPSILON) return "receive";
  if (amount <= -SETTLED_EPSILON) return "pay";
  return "settled";
}

/** Rounds away float noise from adding several lines of the same currency. */
function roundCents(amount: number): number {
  const rounded = Math.round(amount * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Sums signed amounts per currency. Each currency is summed only with itself.
 * A single line keeps its exact amount so per-group figures match the group page.
 */
function sumByCurrency(lines: GroupSettlementLine[]): CurrencyBalance[] {
  const totals = new Map<string, { amount: number; count: number }>();
  for (const line of lines) {
    const currency = currencyOf(line);
    const current = totals.get(currency) ?? { amount: 0, count: 0 };
    current.amount += line.signedAmount;
    current.count += 1;
    totals.set(currency, current);
  }
  return Array.from(totals.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, { amount, count }]) => {
      const value = count > 1 ? roundCents(amount) : amount;
      return { currency, amount: value, direction: directionOf(value) };
    });
}

/**
 * Identity key for the other person on a line.
 * - Linked account: `user:<id>`.
 * - No account, but an email that belongs to exactly one linked account seen
 *   elsewhere: that account's key (an invite that is the same address).
 * - Otherwise, an email: `email:<address>`.
 * - Otherwise (name-only): scoped to its group, so it never merges across groups.
 */
function identityKey(
  line: GroupSettlementLine,
  userIdsByEmail: Map<string, Set<string>>
): string {
  const person = line.other;
  const userId = userIdOf(person);
  if (userId) return `user:${userId}`;
  const email = normalizeEmail(person.email);
  if (email) {
    const owners = userIdsByEmail.get(email);
    if (owners && owners.size === 1) return `user:${Array.from(owners)[0]}`;
    return `email:${email}`;
  }
  const local = person.participant_id
    || `name:${(person.full_name ?? "").trim().toLocaleLowerCase()}`;
  return `participant:${line.groupId}:${local}`;
}

function richness(person: PersonLike): number {
  return (userIdOf(person) ? 4 : 0)
    + (normalizeEmail(person.email) ? 2 : 0)
    + ((person.full_name ?? "").trim() ? 1 : 0)
    + (person.avatar_url ? 1 : 0);
}

function richestPerson(lines: GroupSettlementLine[]): PersonLike {
  return [...lines]
    .map((line) => line.other)
    .sort((left, right) => {
      const order = richness(right) - richness(left);
      if (order !== 0) return order;
      return (right.full_name || "").trim().length - (left.full_name || "").trim().length;
    })[0];
}

function buildGroups(lines: GroupSettlementLine[]): PersonGroupBalance[] {
  const byGroup = new Map<string, GroupSettlementLine[]>();
  for (const line of lines) {
    const list = byGroup.get(line.groupId) ?? [];
    list.push(line);
    byGroup.set(line.groupId, list);
  }
  return Array.from(byGroup.values())
    .map((groupLines) => ({
      groupId: groupLines[0].groupId,
      groupName: groupLines[0].groupName,
      kind: normalizeGroupKind(groupLines[0].kind),
      currencies: sumByCurrency(groupLines),
      lines: groupLines,
    }))
    .sort((left, right) =>
      left.groupName.localeCompare(right.groupName)
      || left.groupId.localeCompare(right.groupId));
}

/**
 * Per-person balances across the viewer's active groups, kept per currency,
 * with a per-group breakdown. Input is `clubPersonSettlements(...)` output.
 *
 * Order: people you owe in any currency first, then by name, then by key.
 * Amounts in different currencies are never compared or added.
 */
export function peopleBalancesByCurrency(
  people: PersonSettlement[],
  options: PeopleBalancesOptions = {}
): PersonBalances[] {
  const activeGroupIds = options.groups
    ? new Set(
      options.groups
        .filter((group) => hasActiveSettlementMembership(group))
        .map((group) => group.id)
    )
    : null;

  // clubPersonSettlements may have merged name-only people; take its lines
  // apart and regroup them with the stricter identity.
  const lines = people
    .flatMap((person) => person.lines)
    .filter((line) => !activeGroupIds || activeGroupIds.has(line.groupId));

  const userIdsByEmail = new Map<string, Set<string>>();
  for (const line of lines) {
    const userId = userIdOf(line.other);
    const email = normalizeEmail(line.other.email);
    if (!userId || !email) continue;
    const owners = userIdsByEmail.get(email) ?? new Set<string>();
    owners.add(userId);
    userIdsByEmail.set(email, owners);
  }

  const byPerson = new Map<string, GroupSettlementLine[]>();
  for (const line of lines) {
    const key = identityKey(line, userIdsByEmail);
    const list = byPerson.get(key) ?? [];
    list.push(line);
    byPerson.set(key, list);
  }

  return Array.from(byPerson.entries())
    .map(([key, personLines]): PersonBalances => {
      const richest = richestPerson(personLines);
      const userId = userIdOf(richest);
      return {
        key,
        displayName: personDisplayName(richest, INVITED_MEMBER_FALLBACK),
        email: normalizeEmail(richest.email),
        avatarUrl: richest.avatar_url || null,
        userId,
        currencies: sumByCurrency(personLines),
        groups: buildGroups(personLines),
      };
    })
    .sort((left, right) => {
      const leftPay = left.currencies.some((entry) => entry.direction === "pay");
      const rightPay = right.currencies.some((entry) => entry.direction === "pay");
      if (leftPay !== rightPay) return leftPay ? -1 : 1;
      return left.displayName.localeCompare(right.displayName)
        || left.key.localeCompare(right.key);
    });
}
