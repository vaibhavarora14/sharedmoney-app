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
  assertEquals(summary(), { named: "Saved · Asha owes you ₹250", aggregate: "Saved · you’re owed ₹250" });
  assertEquals(summary({ currency: "USD" }), { named: "Saved · Asha owes you $250", aggregate: "Saved · you’re owed $250" });
});

Deno.test("summary uses the actual payer and does not assume the viewer paid", () => {
  assertEquals(summary({ paid_by_participant_id: "asha" }), { named: "Saved · you owe Asha ₹250", aggregate: "Saved · you owe ₹250" });
  assertEquals(summary({ paid_by_participant_id: "rohan", split_among_participant_ids: ["asha"] }),
    { named: "Saved · Asha owes Rohan ₹500", aggregate: "Saved · members owe ₹500" });
});

Deno.test("saved unequal or weighted split amounts take precedence over equal fallback", () => {
  assertEquals(summary({ splits: [
    { participant_id: "you", amount: 200 }, { participant_id: "asha", amount: 300 },
  ] }), { named: "Saved · Asha owes you ₹300", aggregate: "Saved · you’re owed ₹300" });
});

Deno.test("multiple payers are netted against their shares", () => {
  assertEquals(summary({
    amount: 900,
    payers: [{ participant_id: "you", amount: 600 }, { participant_id: "asha", amount: 300 }],
    splits: ["you", "asha", "rohan"].map((participant_id) => ({ participant_id, amount: 300 })),
  }), { named: "Saved · Rohan owes you ₹300", aggregate: "Saved · you’re owed ₹300" });
});

Deno.test("self-only and balanced payments create no debt", () => {
  assertEquals(summary({ split_among_participant_ids: ["you"] }), { aggregate: "Saved · no one owes" });
  assertEquals(summary({ payers: [
    { participant_id: "you", amount: 250 }, { participant_id: "asha", amount: 250 },
  ] }), { aggregate: "Saved · no one owes" });
});

Deno.test("rounding preserves a one-cent debt", () => {
  assertEquals(summary({ amount: 0.02 }), { named: "Saved · Asha owes you ₹0.01", aggregate: "Saved · you’re owed ₹0.01" });
  assertEquals(summary({ amount: 10.01 }), { named: "Saved · Asha owes you ₹5", aggregate: "Saved · you’re owed ₹5" });
});

Deno.test("missing split data and income never produce a misleading debt summary", () => {
  assertEquals(summary({ splits: [], split_among_participant_ids: [] }), null);
  assertEquals(summary({ type: "income" }), null);
});

Deno.test("equal debts combine short names and an exact aggregate", () => {
  assertEquals(summary({ amount: 900, split_among_participant_ids: ["you", "asha", "rohan"] }), {
    named: "Saved · Asha and Rohan owe you ₹300 each", aggregate: "Saved · you’re owed ₹600",
  });
  assertEquals(summary({ amount: 900, splits: [
    { participant_id: "you", amount: 200 }, { participant_id: "asha", amount: 300 },
    { participant_id: "rohan", amount: 400 },
  ] }), { aggregate: "Saved · you’re owed ₹700" });
});

Deno.test("one-cent differences do not claim equal shares", () => {
  assertEquals(summary({ amount: 10.01, split_among_participant_ids: ["you", "asha", "rohan"] }), {
    aggregate: "Saved · you’re owed ₹6.67",
  });
});

Deno.test("viewer paying multiple creditors retains the owe direction", () => {
  assertEquals(summary({ amount: 600, split_among_participant_ids: ["you"], payers: [
    { participant_id: "asha", amount: 300 }, { participant_id: "rohan", amount: 300 },
  ] }), { named: "Saved · you owe Asha and Rohan ₹300 each", aggregate: "Saved · you owe ₹600" });
});

Deno.test("mixed payer summary aggregates only the viewer's own debts", () => {
  assertEquals(summary({ amount: 900, payers: [
    { participant_id: "you", amount: 400 }, { participant_id: "asha", amount: 500 },
  ], split_among_participant_ids: ["rohan"] }), {
    named: "Saved · Rohan owes you ₹400", aggregate: "Saved · you’re owed ₹400",
  });
});

Deno.test("compact names preserve disambiguation and remove embedded line breaks", () => {
  assertEquals(expenseSaveSummary({ ...expense, amount: 900,
    split_among_participant_ids: ["you", "asha", "rohan"],
  }, [participants[0], { ...participants[1], full_name: "Asha Sharma" },
    { ...participants[2], full_name: "Asha\nSingh" }], "viewer"), {
    named: "Saved · Asha Sharma and Asha Singh owe you ₹300 each", aggregate: "Saved · you’re owed ₹600",
  });
});
