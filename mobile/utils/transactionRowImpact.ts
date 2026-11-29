/**
 * What a ledger row did to the viewer.
 * Impact uses the existing words rule (You're owed / You owe / Even), never a
 * bare sign. Payments are an unsigned amount with no "Payment" subtitle.
 */
import { groupListBalanceWords } from "./balanceRowLabels";
import { formatPayerLine, viewerPaidAmount } from "./expensePayers";
import { formatShareCurrency } from "./settleShareMessage";

export const NOT_IN_SPLIT_LABEL = "Not in split";
export const SAVING_PAYER_LINE = "Saving…";

export interface ViewerRef {
  userId?: string | null;
  participantId?: string | null;
}

export interface SplitRef {
  participant_id: string;
  user_id?: string | null;
  amount: number;
}

export interface ExpenseRowModel {
  payerLine: string;
  impactText: string;
  /** Coloured amount only (`₹1,400`). Empty for muted copy. */
  impactAmountText: string;
  /** Direction or muted label (`You're owed` / `Not in split`). */
  impactDirectionText: string;
  /** Muted figure: not in the split, even, or not yet known. */
  impactMuted: boolean;
  /**
   * Signed impact. Positive: the viewer is owed. Negative: the viewer owes.
   * Null when the viewer is not in the split or splits have not loaded.
   */
  net: number | null;
  involvesViewer: boolean;
}

function samePerson(
  candidate: { participantId?: string | null; userId?: string | null },
  viewer: ViewerRef,
): boolean {
  if (
    viewer.participantId
    && candidate.participantId
    && candidate.participantId === viewer.participantId
  ) {
    return true;
  }
  if (viewer.userId && candidate.userId && candidate.userId === viewer.userId) {
    return true;
  }
  return false;
}

export function buildExpenseRowModel(input: {
  amount: number;
  currency: string;
  payerName: string;
  payerNames?: string[];
  paidByParticipantId?: string | null;
  paidByUserId?: string | null;
  payers?: SplitRef[] | null;
  splits?: SplitRef[] | null;
  viewer: ViewerRef;
  saving?: boolean;
}): ExpenseRowModel {
  const resolvedPayers: SplitRef[] = input.payers && input.payers.length > 0
    ? input.payers
    : (input.paidByParticipantId || input.paidByUserId)
      ? [{
        participant_id: input.paidByParticipantId ?? "",
        user_id: input.paidByUserId,
        amount: input.amount,
      }]
      : [];
  const paidAmount = viewerPaidAmount(resolvedPayers, input.viewer);
  const viewerPaid = paidAmount > 0.005;
  const payerLine = input.saving
    ? SAVING_PAYER_LINE
    : formatPayerLine({
      payerNames: input.payerNames && input.payerNames.length > 0
        ? input.payerNames
        : [input.payerName],
      amount: input.amount,
      currency: input.currency,
    });

  if (!input.splits) {
    return {
      payerLine,
      impactText: "",
      impactAmountText: "",
      impactDirectionText: "",
      impactMuted: true,
      net: null,
      involvesViewer: viewerPaid,
    };
  }

  const share = input.splits.find((split) => samePerson(
    { participantId: split.participant_id, userId: split.user_id },
    input.viewer,
  ));
  const inSplit = share != null;
  if (!viewerPaid && !inSplit) {
    return {
      payerLine,
      impactText: NOT_IN_SPLIT_LABEL,
      impactAmountText: "",
      impactDirectionText: NOT_IN_SPLIT_LABEL,
      impactMuted: true,
      net: null,
      involvesViewer: false,
    };
  }

  const net = paidAmount - (share?.amount ?? 0);
  const amountText = formatShareCurrency(Math.abs(net), input.currency);
  const impactText = groupListBalanceWords(net, amountText);
  const material = Math.abs(net) > 0.01;
  const directionText = net > 0.01 ? "You're owed" : net < -0.01 ? "You owe" : "";
  return {
    payerLine,
    impactText,
    impactAmountText: material ? amountText : "",
    impactDirectionText: material ? directionText : impactText,
    impactMuted: !material,
    net,
    involvesViewer: true,
  };
}

/** First name on settlement rows so the title fits one line at 390. */
export function paymentTitleName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return trimmed;
  if (trimmed.toLowerCase() === "you") return "You";
  const withoutFormer = trimmed.replace(/\s*\(Former\)\s*$/i, "").trim();
  return withoutFormer.split(/\s+/)[0] || trimmed;
}

/** Title already says who paid whom. There is no Payment subtitle. */
export function paymentRowTitle(fromName: string, toName: string): string {
  const fromYou = fromName === "You" || fromName.trim().toLowerCase() === "you";
  const toYou = toName === "You" || toName.trim().toLowerCase() === "you";
  const from = fromYou ? "You" : paymentTitleName(fromName);
  const to = toYou ? "you" : paymentTitleName(toName);
  if (toYou && !fromYou) return `${from} paid you`;
  if (fromYou && !toYou) return `You paid ${to}`;
  return `${from} paid ${to}`;
}

export function paymentAmountText(amount: number, currency: string): string {
  return formatShareCurrency(Math.abs(amount), currency);
}

export function paymentInvolvesViewer(input: {
  fromParticipantId?: string | null;
  fromUserId?: string | null;
  toParticipantId?: string | null;
  toUserId?: string | null;
  viewer: ViewerRef;
}): boolean {
  return samePerson(
    { participantId: input.fromParticipantId, userId: input.fromUserId },
    input.viewer,
  ) || samePerson(
    { participantId: input.toParticipantId, userId: input.toUserId },
    input.viewer,
  );
}
