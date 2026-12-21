import type { Balance, Participant, Transaction } from "../types";
import { applyExpenseToNets, buildLedgerCanonicalId, emptyLedgerNets } from "./groupLedgerNets";
import { resolveParticipantNameString } from "./memberDisplayName";
import { formatShareCurrency } from "./settleShareMessage";
import { simplestSettlementPlan } from "./simplestSettlementPlan";
import { calculateEqualSplits } from "./splits";
import { disambiguatedShortNames } from "./disambiguatedShortNames";

export type ExpenseSaveSummary = {
  named?: string;
  aggregate: string;
};

/** Debts for this expense only, in its original currency. Never sent to analytics. */
export function expenseSaveSummary(
  expense: Pick<Transaction, "amount" | "currency" | "type" | "paid_by_participant_id" | "payers" | "splits" | "split_among_participant_ids">,
  participants: Participant[],
  viewerUserId?: string,
): ExpenseSaveSummary | null {
  if (expense.type !== "expense") return null;
  const splits = expense.splits?.length
    ? expense.splits
    : calculateEqualSplits(expense.amount, expense.split_among_participant_ids ?? []);
  if (!splits?.length) return null;

  const canonical = buildLedgerCanonicalId(participants);
  const nets = emptyLedgerNets();
  applyExpenseToNets(nets, { ...expense, splits }, canonical);
  if (nets.size === 0) return null;
  // Keep even one-cent debts; the group balance presentation filters those out.
  const balances: Balance[] = [];
  for (const [id, currencies] of nets) {
    const person = participants.find((participant) => participant.id === id);
    for (const [currency, amount] of currencies) {
      balances.push({
        participant_id: id,
        user_id: person?.user_id ?? "",
        full_name: resolveParticipantNameString({
          participantId: id,
          currentUserId: viewerUserId,
          participants,
        }),
        amount,
        currency,
      });
    }
  }
  const payments = simplestSettlementPlan(balances);
  if (payments.length === 0) return { aggregate: "Saved · no one owes" };

  // Summarize the viewer's actual net direction, even with multiple payers.
  const incoming = payments.filter(({ to }) => !!viewerUserId && to.userId === viewerUserId);
  const outgoing = payments.filter(({ from }) => !!viewerUserId && from.userId === viewerUserId);
  const relevant = incoming.length ? incoming : outgoing.length ? outgoing : payments;
  const total = relevant.reduce((cents, payment) => cents + Math.round(payment.amount * 100), 0) / 100;
  const amount = formatShareCurrency(total, relevant[0].currency);
  const aggregate = incoming.length
    ? `Saved · you’re owed ${amount}`
    : outgoing.length
      ? `Saved · you owe ${amount}`
      : `Saved · members owe ${amount}`;

  const equal = relevant.every((payment) =>
    Math.round(payment.amount * 100) === Math.round(relevant[0].amount * 100));
  if (!equal) return { aggregate };

  const names = disambiguatedShortNames(participants, viewerUserId);
  const name = (person: typeof payments[number]["from"]) =>
    (names.get(person.participantId ?? "") ?? person.name).replace(/\s+/g, " ").trim();
  const join = (values: string[]) => values.length < 2 ? values[0]
    : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
  const each = relevant.length > 1 ? " each" : "";
  const share = formatShareCurrency(relevant[0].amount, relevant[0].currency);
  let named: string | undefined;
  if (incoming.length) {
    named = `${join(relevant.map(({ from }) => name(from)))} ${relevant.length > 1 ? "owe" : "owes"} you ${share}${each}`;
  } else if (outgoing.length) {
    named = `you owe ${join(relevant.map(({ to }) => name(to)))} ${share}${each}`;
  } else if (relevant.every(({ to }) => to.key === relevant[0].to.key)) {
    named = `${join(relevant.map(({ from }) => name(from)))} ${relevant.length > 1 ? "owe" : "owes"} ${name(relevant[0].to)} ${share}${each}`;
  }
  return { aggregate, ...(named ? { named: `Saved · ${named}` } : {}) };
}
