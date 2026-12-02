import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { Balance } from "../types.ts";
import { calculateGroupNetsFromLedger } from "./groupLedgerNets.ts";
import {
  partitionSettlePlan,
  paymentInvolvement,
  settlePayMethodSubline,
  settlePlanPersonLabel,
  simplestSettlementPlan,
  viewerPlanLine,
} from "./simplestSettlementPlan.ts";

function person(
  id: string,
  amount: number,
  name: string,
  currency = "INR",
): Balance {
  return {
    user_id: `u-${id}`,
    participant_id: `p-${id}`,
    full_name: name,
    amount,
    currency,
  };
}

function apply(payments: ReturnType<typeof simplestSettlementPlan>, balances: Balance[]) {
  const nets = new Map<string, number>();
  for (const row of balances) {
    const key = row.participant_id || row.user_id;
    nets.set(key, (nets.get(key) ?? 0) + Math.round(row.amount * 100));
  }
  const leftover = [...nets.values()].reduce((sum, value) => sum + value, 0);
  if (leftover !== 0) {
    const largest = [...nets.entries()].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    nets.set(largest[0], largest[1] - leftover);
  }
  for (const payment of payments) {
    const paise = Math.round(payment.amount * 100);
    const from = payment.from.participantId || payment.from.userId || "";
    const to = payment.to.participantId || payment.to.userId || "";
    nets.set(from, (nets.get(from) ?? 0) + paise);
    nets.set(to, (nets.get(to) ?? 0) - paise);
  }
  return [...nets.values()];
}

Deno.test("simplest plan pairs Asha to You and Meera to Rohan", () => {
  const balances = [
    person("you", 2250, "You"),
    person("asha", -2250, "Asha Rao"),
    person("rohan", 800, "Rohan Iyer"),
    person("meera", -800, "Meera Shah"),
  ];
  const payments = simplestSettlementPlan(balances);
  assertEquals(payments.length, 2);
  assertEquals(payments.map((row) => `${row.from.name}→${row.to.name}:${row.amount}`).sort(), [
    "Asha Rao→You:2250",
    "Meera Shah→Rohan Iyer:800",
  ]);
  assertEquals(apply(payments, balances).every((net) => net === 0), true);
});

Deno.test("simplest plan uses at most n-1 payments and nets to zero", () => {
  const balances = [
    person("a", 100, "A"),
    person("b", -40, "B"),
    person("c", -35, "C"),
    person("d", -25, "D"),
  ];
  const payments = simplestSettlementPlan(balances);
  const nonzero = balances.filter((row) => row.amount !== 0).length;
  assertEquals(payments.length <= nonzero - 1, true);
  assertEquals(payments.length, 3);
  assertEquals(apply(payments, balances).every((net) => net === 0), true);
  const paid = payments.reduce((sum, row) => sum + row.amount, 0);
  assertEquals(paid, 100);
});

Deno.test("simplest plan rounds to paise and keeps the set summing to zero", () => {
  const balances = [
    person("a", 10.005, "A"),
    person("b", -3.333, "B"),
    person("c", -6.672, "C"),
  ];
  const payments = simplestSettlementPlan(balances);
  assertEquals(apply(payments, balances).every((net) => net === 0), true);
  for (const payment of payments) {
    assertEquals(Number.isInteger(Math.round(payment.amount * 100)), true);
    assertEquals(Math.round(payment.amount * 100) / 100, payment.amount);
  }
});

Deno.test("own payments pin on top of other people's payments", () => {
  const balances = [
    person("you", 2250, "You"),
    person("asha", -2250, "Asha Rao"),
    person("rohan", 800, "Rohan Iyer"),
    person("meera", -800, "Meera Shah"),
  ];
  const payments = simplestSettlementPlan(balances);
  const { yours, others } = partitionSettlePlan(payments, "u-you", "p-you");
  assertEquals(yours.length, 1);
  assertEquals(paymentInvolvement(yours[0], "u-you", "p-you"), "receive");
  assertEquals(others.length, 1);
  assertEquals(others[0].from.name, "Meera Shah");
  const line = viewerPlanLine(payments, "u-you", "p-you");
  assertEquals(line?.from.name, "Asha Rao");
  assertEquals(line?.to.name, "You");
});

Deno.test("already paid option subline is paid outside the app", () => {
  assertEquals(settlePayMethodSubline("upi"), "Open your UPI app");
  assertEquals(settlePayMethodSubline("cash"), "Record a cash payment");
  assertEquals(settlePayMethodSubline("already_paid"), "Paid outside the app");
});

Deno.test("simplest plan credits each payer's share on a multi-payer expense", () => {
  const participants = [
    { id: "p-you", user_id: "u-you", full_name: "You", type: "member" },
    { id: "p-asha", user_id: "u-asha", full_name: "Asha Rao", type: "member" },
    { id: "p-rohan", user_id: "u-rohan", full_name: "Rohan Iyer", type: "member" },
    { id: "p-meera", user_id: "u-meera", full_name: "Meera Shah", type: "member" },
  ];
  const nets = calculateGroupNetsFromLedger({
    expenses: [{
      amount: 4800,
      currency: "INR",
      paid_by_participant_id: "p-asha",
      payers: [
        { participant_id: "p-asha", amount: 3000 },
        { participant_id: "p-rohan", amount: 1800 },
      ],
      splits: [
        { participant_id: "p-you", amount: 1200 },
        { participant_id: "p-asha", amount: 1200 },
        { participant_id: "p-rohan", amount: 1200 },
        { participant_id: "p-meera", amount: 1200 },
      ],
    }],
    settlements: [],
    participants,
  });
  const balances: Balance[] = nets.map((row) => ({
    user_id: row.user_id,
    participant_id: row.participant_id,
    full_name: row.full_name,
    amount: row.amount,
    currency: row.currency,
  }));
  assertEquals(
    Object.fromEntries(balances.map((row) => [row.participant_id, row.amount])),
    { "p-you": -1200, "p-asha": 1800, "p-rohan": 600, "p-meera": -1200 },
  );

  const payments = simplestSettlementPlan(balances);
  const received = (id: string) =>
    payments
      .filter((row) => row.to.participantId === id)
      .reduce((sum, row) => sum + row.amount, 0);
  // A single paid_by would credit Asha 3,600. Each payer gets only what they fronted.
  assertEquals(received("p-asha"), 1800);
  assertEquals(received("p-rohan"), 600);
  assertEquals(apply(payments, balances).every((net) => net === 0), true);
});

Deno.test("settle-up rows name an email-only member by the part before the @", () => {
  const nameless: Balance = {
    user_id: "u-test",
    participant_id: "p-test",
    full_name: null,
    email: "paisewisetest@gmail.com",
    amount: 100,
    currency: "INR",
  };
  const [payment] = simplestSettlementPlan([person("you", -100, "Vaibhav Arora"), nameless]);
  assertEquals(payment.to.name, "paisewisetest");
  assertEquals(settlePlanPersonLabel(payment.to, "u-you"), "paisewisetest");
});

Deno.test("settle plan labels the viewer as You", () => {
  assertEquals(
    settlePlanPersonLabel(
      { key: "p-you", name: "Vaibhav Arora", avatarUrl: null, userId: "u-you", participantId: "p-you" },
      "u-you",
    ),
    "You",
  );
  assertEquals(
    settlePlanPersonLabel(
      { key: "p-asha", name: "Asha Rao", avatarUrl: null, userId: "u-asha", participantId: "p-asha" },
      "u-you",
    ),
    "Asha",
  );
});
