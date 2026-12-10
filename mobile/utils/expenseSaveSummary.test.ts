import { assertEquals } from "jsr:@std/assert@1";
import type { Participant, Transaction } from "../types.ts";
import { expenseSaveSummary } from "./expenseSaveSummary.ts";

const participants: Participant[] = [
  { id: "you", user_id: "viewer", full_name: "Me", group_id: "group", type: "member" },
  { id: "asha", full_name: "Asha", group_id: "group", type: "member" },
  { id: "rohan", full_name: "Rohan", group_id: "group", type: "member" },
];
const expense: Transaction = {
  id: 1, user_id: "viewer", created_at: "2026-12-01", date: "2026-12-01",
  type: "expense", description: "Lunch", amount: 500, currency: "INR",
  paid_by_participant_id: "you", split_among_participant_ids: ["you", "asha"],
};
const summary = (changes: Partial<Transaction> = {}) =>
  expenseSaveSummary({ ...expense, ...changes }, participants, "viewer");

Deno.test("saved equal expense says who owes the viewer in its original currency", () => {
  assertEquals(summary(), ["Asha owes you ₹250"]);
  assertEquals(summary({ currency: "USD" }), ["Asha owes you $250"]);
});

Deno.test("summary uses the actual payer and does not assume the viewer paid", () => {
  assertEquals(summary({ paid_by_participant_id: "asha" }), ["You owe Asha ₹250"]);
  assertEquals(summary({ paid_by_participant_id: "rohan", split_among_participant_ids: ["asha"] }),
    ["Asha owes Rohan ₹500"]);
});

Deno.test("saved unequal or weighted split amounts take precedence over equal fallback", () => {
  assertEquals(summary({ splits: [
    { participant_id: "you", amount: 200 }, { participant_id: "asha", amount: 300 },
  ] }), ["Asha owes you ₹300"]);
});

Deno.test("multiple payers are netted against their shares", () => {
  assertEquals(summary({
    amount: 900,
    payers: [{ participant_id: "you", amount: 600 }, { participant_id: "asha", amount: 300 }],
    splits: ["you", "asha", "rohan"].map((participant_id) => ({ participant_id, amount: 300 })),
  }), ["Rohan owes you ₹300"]);
});

Deno.test("self-only and balanced payments create no debt", () => {
  assertEquals(summary({ split_among_participant_ids: ["you"] }), ["No one owes anything for this expense."]);
  assertEquals(summary({ payers: [
    { participant_id: "you", amount: 250 }, { participant_id: "asha", amount: 250 },
  ] }), ["No one owes anything for this expense."]);
});

Deno.test("rounding preserves a one-cent debt", () => {
  assertEquals(summary({ amount: 0.02 }), ["Asha owes you ₹0.01"]);
  assertEquals(summary({ amount: 10.01 }), ["Asha owes you ₹5"]);
});

Deno.test("missing split data and income never produce a misleading debt summary", () => {
  assertEquals(summary({ splits: [], split_among_participant_ids: [] }), []);
  assertEquals(summary({ type: "income" }), []);
});
