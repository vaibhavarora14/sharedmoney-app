import type { Transaction } from "../types";

type ExpensePayers = Pick<Transaction, "payers" | "paid_by_participant_id" | "paid_by">;

interface UpdateContext {
  updateId?: string | null;
  channel?: string | null;
  runtimeVersion?: string | null;
}

/**
 * Describe the allocation without sending identities or monetary amounts.
 *
 * `intentionalSolo` is set only while the `solo_guard` flag is on: true when
 * the user chose "It's just mine", false for any other save. Anything that is
 * not a boolean is left out, so the event is unchanged with the flag off.
 */
export function buildExpenseCreatedDetails(
  expense: ExpensePayers,
  splitMode: unknown,
  runtime: UpdateContext,
  intentionalSolo?: unknown,
) {
  const payers = new Set(
    expense.payers?.map(({ participant_id }) => participant_id).filter(Boolean),
  );
  const payerCount =
    payers.size || (expense.paid_by_participant_id || expense.paid_by ? 1 : 0);
  const splitType = splitMode === "equal" || splitMode === "unequal" || splitMode === "shares"
    ? splitMode
    : "unknown";

  return {
    ...(payerCount > 0 ? { payer_count: payerCount } : {}),
    split_type: splitType,
    ...(typeof intentionalSolo === "boolean" ? { intentional_solo: intentionalSolo } : {}),
    ...(runtime.updateId ? { update_id: runtime.updateId } : {}),
    ...(runtime.channel ? { channel: runtime.channel } : {}),
    ...(runtime.runtimeVersion ? { runtime_version: runtime.runtimeVersion } : {}),
  };
}
