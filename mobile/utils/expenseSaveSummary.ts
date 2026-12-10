import type { Balance, Participant, Transaction } from "../types";
import { applyExpenseToNets, buildLedgerCanonicalId, emptyLedgerNets } from "./groupLedgerNets";
import { resolveParticipantNameString } from "./memberDisplayName";
import { formatShareCurrency } from "./settleShareMessage";
import { simplestSettlementPlan } from "./simplestSettlementPlan";
import { calculateEqualSplits } from "./splits";

/** Debts for this expense only, in its original currency. Never sent to analytics. */
export function expenseSaveSummary(
  expense: Pick<Transaction, "amount" | "currency" | "type" | "paid_by_participant_id" | "payers" | "splits" | "split_among_participant_ids">,
  participants: Participant[],
  viewerUserId?: string,
): string[] {
  if (expense.type !== "expense") return [];
  const splits = expense.splits?.length
    ? expense.splits
    : calculateEqualSplits(expense.amount, expense.split_among_participant_ids ?? []);
  if (!splits?.length) return [];

  const canonical = buildLedgerCanonicalId(participants);
  const nets = emptyLedgerNets();
  applyExpenseToNets(nets, { ...expense, splits }, canonical);
  if (nets.size === 0) return [];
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
  if (payments.length === 0) return ["No one owes anything for this expense."];
  return payments.map(({ from, to, amount, currency }) => {
    const fromViewer = !!viewerUserId && from.userId === viewerUserId;
    const toViewer = !!viewerUserId && to.userId === viewerUserId;
    return `${fromViewer ? "You owe" : `${from.name} owes`} ${toViewer ? "you" : to.name} ${formatShareCurrency(amount, currency)}`;
  });
}
