import type { FastPathDraft, FastPathLedger, KeyValueStorage } from "./splitFastPathDraft";
import { clearFastPathDraft, listFastPathDrafts } from "./splitFastPathDraft";
import type { ReceiptDraft } from "./expenseReceipts";
import type { FastPathPerson } from "./splitFastPath";

type Mode = "equal" | "unequal" | "shares";
export type ExpenseDraft = {
  version: 2;
  userId: string;
  clientRequestId: string;
  updatedAt: string;
  groupId?: string;
  ledger?: FastPathLedger;
  others: FastPathPerson[];
  description: string;
  amount: string;
  currency: string;
  date: string;
  category: string;
  paidBy: string;
  payerMode: "single" | "multiple";
  paidAmong: string[];
  payerSplitMode: Mode;
  payerAmounts: Record<string, string>;
  payerShares: Record<string, number>;
  splitAmong: string[];
  splitMode: Mode;
  splitAmounts: Record<string, string>;
  splitShares: Record<string, number>;
  receipts: ReceiptDraft[];
};

export function fromSplit(d: FastPathDraft): ExpenseDraft {
  return {
    version: 2,
    clientRequestId: d.clientRequestId,
    userId: d.userId,
    updatedAt: d.updatedAt,
    others: d.others,
    ledger: d.ledger,
    description: d.description,
    amount: d.amount,
    currency: d.currency,
    date: d.date,
    category: "",
    paidBy: d.payerKey,
    payerMode: "single",
    paidAmong: [],
    payerSplitMode: "unequal",
    payerAmounts: {},
    payerShares: {},
    splitAmong: ["me", ...d.others.map((person) => person.key)],
    splitMode: "equal",
    splitAmounts: {},
    splitShares: {},
    receipts: [],
  };
}

// One file per attempt. Two forms cannot overwrite each other's saved state.
const prefix = (id: string) => "sharedmoney.expense.v2." + encodeURIComponent(id) + ".";
export type DraftStorage = KeyValueStorage & { getAllKeys(): Promise<readonly string[]> };
export async function listExpenses(storage: DraftStorage, userId: string) {
  if (!userId) return [];
  const items = new Map<string, ExpenseDraft>();
  for (const old of await listFastPathDrafts(storage, userId)) {
    items.set(old.clientRequestId, fromSplit(old));
  }
  for (const key of await storage.getAllKeys()) {
    if (!key.startsWith(prefix(userId))) continue;
    const value = await storage.getItem(key);
    if (!value) continue;
    try {
      const d = JSON.parse(value) as ExpenseDraft;
      if (
        d.version === 2 &&
        d.userId === userId &&
        key === prefix(userId) + d.clientRequestId &&
        Array.isArray(d.others) &&
        Array.isArray(d.receipts) &&
        Array.isArray(d.splitAmong)
      ) {
        items.set(d.clientRequestId, d);
      }
    } catch {
      /* Don't hide other drafts because one entry is unreadable. */
    }
  }
  return [...items.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function keepExpense(storage: KeyValueStorage, d: ExpenseDraft) {
  if (!d.userId || !d.clientRequestId) throw new Error("Sign in to keep this bill.");
  await storage.setItem(prefix(d.userId) + d.clientRequestId, JSON.stringify(d));
}

export async function forgetExpense(storage: KeyValueStorage, d: ExpenseDraft) {
  const old = await listFastPathDrafts(storage, d.userId);
  if (old.some((row) => row.clientRequestId === d.clientRequestId)) {
    await clearFastPathDraft(storage, d.clientRequestId);
  }
  await storage.removeItem(prefix(d.userId) + d.clientRequestId);
}

// Translate every payer and split together, after the server assigns participant IDs.
export function inLedger<
  T extends {
    paid_by_participant_id?: string;
    split_among_participant_ids?: string[];
    payers?: { participant_id: string }[];
    splits?: { participant_id: string }[];
  },
>(input: T, ledger: FastPathLedger) {
  const resolve = (key: string) => {
    const id = key === "me" ? ledger.viewerParticipantId : ledger.byKey[key];
    if (!id || typeof id !== "string") throw new Error("Could not find everyone on this bill");
    return id;
  };
  const row = <R extends { participant_id: string }>(r: R) => ({
    ...r,
    participant_id: resolve(r.participant_id),
  });
  return {
    ...input,
    group_id: ledger.groupId,
    paid_by_participant_id: input.paid_by_participant_id && resolve(input.paid_by_participant_id),
    split_among_participant_ids: input.split_among_participant_ids?.map(resolve),
    payers: input.payers?.map(row),
    splits: input.splits?.map(row),
  };
}
