/**
 * The People flow's hand-off to the existing settle form (people_home flag,
 * redesign slices 5 and 10). The Person screen's Record / Remind / Pay and the
 * People home balance card's "Pay {first}" both open the form through here,
 * for one group and one currency, so they never drift apart.
 *
 * No payment logic lives here: the existing SettlementFormScreen looks up the
 * payee's UPI ID again, opens the UPI app, and records only after its own
 * "Yes, record it" step (or its Record button).
 */
import React from "react";
import { useCreateSettlement } from "../hooks/useSettlements";
import { useUserProfiles } from "../hooks/useUserProfiles";
import { getDefaultCurrency } from "../utils/currency";
import { emailLocalPart } from "../utils/memberDisplayName";
import { settleRemindLabel } from "../utils/openSettleRemind";
import {
  membersFromSettlementLine,
  settleBalanceFromLine,
  type GroupSettlementLine,
} from "../utils/peopleSettlements";
import { payeeAccountForUpi, personPayHint, type PersonBalanceTab } from "../utils/personScreen";
import { settleFirstName } from "../utils/settleShareMessage";
import { normalizeUpiId } from "../utils/upi";
import { SettlementFormScreen } from "./SettlementFormScreen";

export type SettlementSaveInput = {
  group_id: string;
  from_participant_id: string;
  to_participant_id: string;
  amount: number;
  currency: string;
  notes?: string;
};

/** Saves through the existing create-settlement call; nothing else records. */
export function usePeopleRecordSettlement(): (data: SettlementSaveInput) => Promise<void> {
  const createSettlement = useCreateSettlement();
  return async (data) => {
    await createSettlement.mutate(data);
  };
}

/**
 * The payee's UPI ID for a tab: undefined = not known (no lookup needed yet,
 * loading or failed), null = they have none, otherwise the ID. Only an INR
 * payee with an account is looked up; name-only and invited people never are.
 */
export function usePayeeUpiId(
  tab: Pick<PersonBalanceTab, "direction" | "currency" | "line"> | null | undefined,
): string | null | undefined {
  const payeeUserId = payeeAccountForUpi(tab) ?? "";
  const profiles = useUserProfiles(payeeUserId ? [payeeUserId] : []);
  if (!payeeUserId || profiles.isLoading || profiles.error) return undefined;
  // Same normalising as the form, so the card never promises an ID the form rejects.
  return normalizeUpiId(profiles.data.get(payeeUserId)?.upi_id ?? null);
}

export type PeopleSettleFormProps = {
  line: GroupSettlementLine;
  /** The other person's display name (People row / Person screen). */
  name: string;
  currentUserId: string;
  onRecordSettlement: (data: SettlementSaveInput) => Promise<void>;
  /** Owed-to-you lines only: the form's secondary Remind. */
  onRemind?: (line: GroupSettlementLine) => void;
  onClose: () => void;
};

/** The existing settle form for one group and currency, prefilled from the line. */
export function PeopleSettleForm({
  line,
  name,
  currentUserId,
  onRecordSettlement,
  onRemind,
  onClose,
}: PeopleSettleFormProps) {
  const members = membersFromSettlementLine(line, currentUserId);
  const paying = line.direction === "pay";
  return (
    <SettlementFormScreen
      visible
      balance={settleBalanceFromLine(line)}
      settlement={null}
      groupMembers={members.members}
      participants={members.participants}
      currentUserId={currentUserId}
      groupId={line.groupId}
      groupName={line.groupName}
      defaultCurrency={line.currency || getDefaultCurrency()}
      fromParticipantId={paying ? line.you.participant_id : line.other.participant_id}
      toParticipantId={paying ? line.other.participant_id : line.you.participant_id}
      initialAmount={line.amount}
      initialCurrency={line.currency}
      {...(paying
        ? {
          // Shown by the form only once its own lookup finds no UPI ID.
          noPayeeUpiIdNote: personPayHint(
            { upi: false, reason: "no_upi_id" },
            { amount: line.amount, currency: line.currency },
            name,
          ),
        }
        : onRemind
          ? {
            remindLabel: settleRemindLabel(
              "share",
              settleFirstName(line.other.full_name || emailLocalPart(line.other.email) || "Someone"),
            ),
            remindShareAnotherWay: false,
            onRemindPress: () => onRemind(line),
          }
          : {})}
      onSave={async (data) => {
        await onRecordSettlement(data);
        onClose();
      }}
      onDismiss={onClose}
    />
  );
}
