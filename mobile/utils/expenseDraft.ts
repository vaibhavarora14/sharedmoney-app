import type { FastPathDraft, FastPathLedger, KeyValueStorage } from "./splitFastPathDraft";
import { clearFastPathDraft, listFastPathDrafts } from "./splitFastPathDraft";
import type { ReceiptDraft } from "./expenseReceipts";
import type { FastPathPerson } from "./splitFastPath";

type Mode = "equal" | "unequal" | "shares";
export type ExpenseDraft = {
  version: 2;
  confirmedBill?: {id:number;group_id:string};
  photosOnly?: boolean;
  missingPhotos?: boolean;
  unreadPhotos?: ReceiptDraft[];
  pendingCreation?: {group:{id:string;name:string};ids:[string,string][]};
  pendingMapping?: {ids:[string,string][];previous:string[]};
  awaitingPeople?: boolean;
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
// Only the same account's draft list waits for an interrupted local write.
// No auth event, network request or sign-out waits for this work.
const pendingWrites = new Map<string, Set<Promise<unknown>>>();
export function trackExpenseWrite<T>(owner: string, write: Promise<T>): Promise<T> {
  const writes = pendingWrites.get(owner) ?? new Set<Promise<unknown>>();
  pendingWrites.set(owner, writes);
  writes.add(write);
  return write.finally(() => {
    writes.delete(write);
    if (!writes.size) pendingWrites.delete(owner);
  });
}

export async function listExpenses(storage: DraftStorage, userId: string) {
  if (!userId) return [];
  await Promise.all(pendingWrites.get(userId) ?? []);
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

import type {Transaction,TransactionSplit} from "../types";
import {calculateEqualSplits} from "./splits";
type NewBill = Omit<Transaction,"id"|"created_at"|"user_id">;

// A replay may return the row from an earlier request even after the user
// changed group or split. Only acknowledge values the server actually kept.
export function matchesExpense(input:NewBill, stored:Transaction) {
  const cents=(n:number)=>Math.round(Number(n)*100);
  const allocations=(rows:TransactionSplit[])=>rows.map(row=>row.participant_id+"="+cents(row.amount)).sort().join(",");
  const payers=(bill:NewBill)=>bill.payers?.length ? bill.payers : bill.paid_by_participant_id ?
    [{participant_id:bill.paid_by_participant_id,amount:bill.amount}] : [];
  const splits=input.splits?.length ? input.splits : calculateEqualSplits(input.amount,input.split_among_participant_ids ?? []);
  return input.group_id===stored.group_id && cents(input.amount)===cents(stored.amount) &&
    input.type===stored.type && input.currency===stored.currency && input.description===stored.description &&
    input.date===stored.date && (input.category||"")===(stored.category||"") &&
    allocations(payers(input))===allocations(payers(stored)) && allocations(splits)===allocations(stored.splits ?? []);
}

export function moveToGroup(ids:Map<string,string>, viewer:string, previous:string[], selected:string[]) {
  const map=new Map(ids);
  map.set("me",viewer);
  const translate=(keys:string[])=>keys.flatMap(k=>map.has(k)?[map.get(k)!]:[]);
  const added=[...ids.keys()].filter(k=>!previous.includes(k));
  const split=translate([...new Set([...selected,...added,...(!previous.includes("me")?["me"]:[])])]);
  function fields<T>(values:Record<string,T>):Record<string,T>{
    return Object.fromEntries(Object.entries(values).filter(([key])=>map.has(key)).map(([key,value])=>[map.get(key)!,value]));
  }
  return {split,translate,fields,payer:(id:string)=>map.get(id)??viewer};
}

// Equal splits award the remainder in selection order. Both Done and
// session recovery must keep that order when the picker lists people differently.
export function pickerSplitOrder(chosen:string[], previous:string[], roster:string[]) {
  const selected=new Set(chosen);
  const known=new Set(previous);
  return [...chosen.filter(id=>roster.includes(id)),
    ...roster.filter(id=>!known.has(id) && !selected.has(id))];
}
