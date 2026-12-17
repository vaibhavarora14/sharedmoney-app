/**
 * People home balance card "Pay {first}" (redesign slice 10, Decision 6).
 *
 * The card offers the existing UPI hand-off only when what you owe is one
 * settle-plan line: one person, one active group, one currency, and that
 * currency is INR. Everything else (several payees, a second debt in any
 * currency, non-INR, name-only or invited payees, no UPI ID, UPI ID not known
 * yet) shows no Pay button and Settle up stays the way in.
 *
 * Display only: the tab and its amount come from `personBalanceTabs`, and the
 * UPI gate is the Person screen's own `personPayOption`. Nothing is summed
 * or converted here.
 */
import type { Group } from "../types";
import type { PersonBalances } from "./peopleBalances";
import { formatPeopleAmount } from "./peopleHome";
import {
  personBalanceTabs,
  personPayHint,
  personPayOption,
  type PersonBalanceTab,
} from "./personScreen";
import { settleFirstName } from "./settleShareMessage";

export type PeopleCardPayCandidate = {
  person: PersonBalances;
  /** The only open "you owe" tab across everyone (one group, one currency). */
  tab: PersonBalanceTab;
};

export type PeopleCardPay = PeopleCardPayCandidate & {
  /** "Pay Rohan ₹1,050": the amount stays visible (wraps, never dropped) */
  label: string;
  /** "Pay Rohan ₹1,050 with a UPI app" */
  accessibilityLabel: string;
  /** The Person screen's Pay hint: what happens on the next screen. */
  accessibilityHint: string;
};

/**
 * The single debt the card could offer to pay, before the UPI ID is known.
 * Null unless you owe exactly one settle-plan line across all people,
 * active groups and currencies. Left or former groups never count, so the
 * caller's group list is required.
 */
export function peopleCardPayCandidate(
  people: PersonBalances[],
  options: { groups: Pick<Group, "id" | "user_status">[] },
): PeopleCardPayCandidate | null {
  const debts: PeopleCardPayCandidate[] = [];
  for (const person of people) {
    for (const tab of personBalanceTabs(person, { groups: options.groups })) {
      if (tab.direction !== "pay") continue;
      debts.push({ person, tab });
      if (debts.length > 1) return null;
    }
  }
  return debts[0] ?? null;
}

/**
 * The card's Pay button, or null when it must not show. Uses the Person
 * screen's `personPayOption` gate: paying, payee with an account, INR, and a
 * known UPI ID. `payeeUpiId` undefined means not known yet (loading or
 * failed), which never shows a UPI promise.
 */
export function peopleCardPay(
  candidate: PeopleCardPayCandidate | null | undefined,
  payeeUpiId?: string | null,
): PeopleCardPay | null {
  if (!candidate) return null;
  const option = personPayOption(candidate.tab, payeeUpiId);
  if (!option.upi) return null;
  const name = candidate.person.displayName;
  const first = settleFirstName(name);
  const amount = formatPeopleAmount(candidate.tab.amount, candidate.tab.currency);
  return {
    ...candidate,
    label: `Pay ${first} ${amount}`,
    accessibilityLabel: `Pay ${first} ${amount} with a UPI app`,
    accessibilityHint: personPayHint(option, candidate.tab, name),
  };
}
