import { assertEquals } from "jsr:@std/assert@1";
import type { Group, GroupBalance } from "../types.ts";
import type { RateBook } from "./currencyMerge.ts";
import {
  personSettleActionLabel,
  personSettlementHeadline,
  personSettlePlan,
  type PersonSettlement,
} from "./peopleSettlements.ts";
import {
  buildDirectHomeRows,
  directPeopleForHome,
  groupDebtOffer,
  groupDebtPlaces,
  isFutureLocalDate,
  isGuestAccount,
  quickSettleOfferLabel,
  quickSettleOfferSummary,
  quickSettleParties,
  quickSettlePickerPeople,
  quickSettleSharePayload,
  quickSettleSuccessCopy,
  resolveQuickSettleCurrency,
  viewerBalanceDelta,
} from "./quickSettle.ts";

const NOW = new Date("2026-11-18T04:00:00.000Z");

function person(partial: Partial<PersonSettlement> & Pick<PersonSettlement, "key" | "displayName">): PersonSettlement {
  return {
    email: null,
    avatarUrl: null,
    userId: null,
    lines: [],
    netsByCurrency: {},
    ...partial,
  };
}

Deno.test("currency comes from the profile, then one shared currency, and is never invented", () => {
  assertEquals(
    resolveQuickSettleCurrency({ preferredCurrency: "inr", currenciesWithPerson: ["USD"] }),
    { currency: "INR", prefilled: true },
  );
  assertEquals(
    resolveQuickSettleCurrency({ preferredCurrency: null, currenciesWithPerson: ["eur"] }),
    { currency: "EUR", prefilled: true },
  );
  assertEquals(
    resolveQuickSettleCurrency({ preferredCurrency: null, currenciesWithPerson: ["EUR", "USD"] }),
    { currency: null, prefilled: false },
  );
  assertEquals(
    resolveQuickSettleCurrency({ preferredCurrency: " ", currenciesWithPerson: [] }),
    { currency: null, prefilled: false },
  );
});

Deno.test("a debt the other person owes is an expense you paid", () => {
  assertEquals(viewerBalanceDelta("they_owe", 500), 500);
  assertEquals(viewerBalanceDelta("you_owe", 500), -500);
  assertEquals(viewerBalanceDelta("you_paid", 500), 500);
  assertEquals(
    quickSettleParties({
      direction: "they_owe",
      youParticipantId: "you",
      themParticipantId: "them",
    }),
    { payerParticipantId: "you", debtorParticipantId: "them" },
  );
  assertEquals(
    quickSettleParties({
      direction: "you_owe",
      youParticipantId: "you",
      themParticipantId: "them",
    }),
    { payerParticipantId: "them", debtorParticipantId: "you" },
  );
});

Deno.test("overpaying flips the direction in the success copy", () => {
  assertEquals(
    quickSettleSuccessCopy({
      name: "Kabir",
      direction: "you_paid",
      amount: 500,
      currency: "INR",
      previousDirectBalance: 0,
    }).body,
    "Kabir owes you ₹500",
  );
  assertEquals(
    quickSettleSuccessCopy({
      name: "Asha",
      direction: "you_paid",
      amount: 700,
      currency: "INR",
      previousDirectBalance: -500,
    }).body,
    "Now Asha owes you ₹200",
  );
  assertEquals(
    quickSettleSuccessCopy({
      name: "Asha",
      direction: "they_paid",
      amount: 700,
      currency: "INR",
      previousDirectBalance: 500,
    }).body,
    "Now you owe Asha ₹200",
  );
});

Deno.test("v1 share is plain text and has no link", () => {
  const payload = quickSettleSharePayload({
    counterpartyName: "Kabir Shah",
    theyOweYou: true,
    amount: 500,
    currency: "INR",
    note: "Movie tickets",
  });
  assertEquals(payload.kind, "text");
  if (payload.kind === "text") {
    assertEquals(payload.message.includes("http"), false);
    assertEquals(payload.message.includes("Kabir, you owe ₹500."), true);
    assertEquals(payload.message.includes("Movie tickets"), true);
  }
});

Deno.test("the person picker leads with open balances and hides settled people until search", () => {
  const dev = person({
    key: "dev",
    displayName: "Dev",
    netsByCurrency: { INR: 2860 },
    lines: [],
  });
  const rahul = person({
    key: "rahul",
    displayName: "Rahul",
    netsByCurrency: { INR: 1250 },
  });
  const even = person({
    key: "even",
    displayName: "Neel",
    netsByCurrency: { INR: 0 },
  });
  assertEquals(quickSettlePickerPeople([rahul, even, dev], "").map((item) => item.displayName), ["Dev", "Rahul"]);
  assertEquals(quickSettlePickerPeople([rahul, even, dev], "nee").map((item) => item.displayName), ["Neel"]);
});

Deno.test("open group debts are offered before a direct payment and are not summed across currencies", () => {
  const rahul = person({
    key: "rahul",
    displayName: "Rahul",
    lines: [
      {
        groupId: "goa",
        groupName: "Goa trip",
        kind: "standard",
        amount: 1600,
        currency: "INR",
        direction: "receive",
        signedAmount: 1600,
        you: { user_id: "me", amount: 1600, currency: "INR" },
        other: { user_id: "rahul", amount: -1600, currency: "INR" },
        originalParts: [],
      },
      {
        groupId: "flat",
        groupName: "Flat 4B",
        kind: "standard",
        amount: 350,
        currency: "INR",
        direction: "pay",
        signedAmount: -350,
        you: { user_id: "me", amount: -350, currency: "INR" },
        other: { user_id: "rahul", amount: 350, currency: "INR" },
        originalParts: [],
      },
      {
        groupId: "direct",
        groupName: "Rahul",
        kind: "direct",
        amount: 500,
        currency: "INR",
        direction: "receive",
        signedAmount: 500,
        you: { user_id: "me", amount: 500, currency: "INR" },
        other: { user_id: "rahul", amount: -500, currency: "INR" },
        originalParts: [],
      },
    ],
  });
  const offer = groupDebtOffer(rahul);
  assertEquals(offer?.headline, "Rahul owes you ₹1,250 across 2 groups");
  assertEquals(offer?.lines.length, 2);
  assertEquals(offer?.net, 1250);
});

Deno.test("direct people are one row each up to three, then one grouped row", () => {
  const balances = (id: string, amount: number): GroupBalance => ({
    group_id: id,
    group_name: id,
    group_kind: "direct",
    balances: [{ user_id: "me", amount, currency: "INR" }],
  });
  const group = (id: string, name: string): Group => ({
    id,
    name,
    kind: "direct",
    created_by: "me",
    created_at: "2026-11-18T00:00:00.000Z",
    updated_at: "2026-11-18T00:00:00.000Z",
    user_status: "active",
    last_activity: {
      actor: "You",
      action: "settled",
      subject: name,
      detail: "Movie tickets",
      at: "2026-11-18T03:59:30.000Z",
      viewerPaid: true,
    },
  });
  const one = buildDirectHomeRows({
    groups: [group("k", "Kabir"), { ...group("gone", "Gone"), user_status: "active", kind: "standard" }],
    groupBalances: [balances("k", 500)],
    userId: "me",
    now: NOW,
  });
  assertEquals(one.map((row) => row.title), ["Direct · Kabir"]);
  assertEquals(one[0]?.subtitle, "Movie tickets · now");
  assertEquals(one[0]?.activityShort, { what: "Movie tickets", when: "now" });
  assertEquals(directPeopleForHome(one), { count: 1, name: "Kabir" });

  const four = buildDirectHomeRows({
    groups: [group("a", "A"), group("b", "B"), group("c", "C"), group("d", "D")],
    groupBalances: [balances("a", 10), balances("b", 20), balances("c", 30), balances("d", 40)],
    userId: "me",
    now: NOW,
  });
  assertEquals(four.length, 1);
  assertEquals(four[0]?.title, "Direct · 4 people");
  assertEquals(four[0]?.amount, 100);
  assertEquals(directPeopleForHome(four), { count: 4 });
});

Deno.test("a future date is rejected and guests are detected without guest-mode code", () => {
  assertEquals(isFutureLocalDate("2026-11-19", new Date("2026-11-18T15:00:00")), true);
  assertEquals(isFutureLocalDate("2026-11-18", new Date("2026-11-18T15:00:00")), false);
  assertEquals(isGuestAccount(null), false);
  assertEquals(isGuestAccount({ is_anonymous: true }), true);
  assertEquals(isGuestAccount({ app_metadata: { guest: true } }), true);
  assertEquals(isGuestAccount({ app_metadata: { provider: "email" } }), false);
});

// --- Quick settle button label (single converted amount, as on Settle) ---

function labelLine(
  groupId: string,
  signedAmount: number,
  currency: string,
  kind: "standard" | "direct" = "standard",
): PersonSettlement["lines"][number] {
  return {
    groupId,
    groupName: groupId,
    kind,
    amount: Math.abs(signedAmount),
    currency,
    direction: signedAmount < 0 ? "pay" : "receive",
    signedAmount,
    you: { user_id: "me", participant_id: `me-${groupId}`, amount: signedAmount, currency },
    other: { user_id: "asha", participant_id: `asha-${groupId}`, amount: -signedAmount, currency },
    originalParts: [],
  };
}

function labelPerson(lines: PersonSettlement["lines"]): PersonSettlement {
  const netsByCurrency: Record<string, number> = {};
  for (const item of lines) {
    netsByCurrency[item.currency] = (netsByCurrency[item.currency] || 0) + item.signedAmount;
  }
  return person({ key: "asha", displayName: "Asha", lines, netsByCurrency });
}

// 1 USD = 85 INR.
const LABEL_BOOK: RateBook = { usdRates: { USD: 1, INR: 85 }, overrides: {} };

function settleTabLabel(target: PersonSettlement, book: RateBook): string {
  return personSettleActionLabel(target, personSettlementHeadline(target, "INR", book), { compact: true });
}

Deno.test("quick settle label: two currencies show the Settle tab's converted amount", () => {
  const asha = labelPerson([labelLine("goa", 1000, "INR"), labelLine("nyc", 40, "USD")]);
  const offer = groupDebtOffer(asha)!;
  const label = quickSettleOfferLabel(asha, offer, "INR", LABEL_BOOK);
  assertEquals(label, settleTabLabel(asha, LABEL_BOOK));
  assertEquals(label, "Record ₹4,400");
  assertEquals(label.includes("1,250"), false);

  const owes = labelPerson([labelLine("goa", -1000, "INR"), labelLine("nyc", -40, "USD")]);
  assertEquals(quickSettleOfferLabel(owes, groupDebtOffer(owes)!, "INR", LABEL_BOOK), "Pay ₹4,400");
  assertEquals(
    quickSettleOfferLabel(owes, groupDebtOffer(owes)!, "INR", LABEL_BOOK),
    settleTabLabel(owes, LABEL_BOOK),
  );
});

Deno.test("quick settle label: single currency uses the Settle tab verb, same amount, no breakdown", () => {
  const asha = labelPerson([labelLine("goa", 1600, "INR"), labelLine("flat", -350, "INR")]);
  const summary = quickSettleOfferSummary(asha, groupDebtOffer(asha)!, "USD", LABEL_BOOK);
  assertEquals(summary, {
    label: "Record ₹1,250",
    breakdown: "",
    accessibilityLabel: "Record ₹1,250",
  });

  const owes = labelPerson([labelLine("goa", -1600, "INR"), labelLine("flat", 350, "INR")]);
  assertEquals(quickSettleOfferLabel(owes, groupDebtOffer(owes)!, "INR", LABEL_BOOK), "Pay ₹1,250");
  assertEquals(
    quickSettleOfferLabel(owes, groupDebtOffer(owes)!, "INR", LABEL_BOOK),
    settleTabLabel(owes, LABEL_BOOK),
  );
});

Deno.test("quick settle label: two currencies reuse the Settle tab breakdown text", () => {
  const asha = labelPerson([
    labelLine("goa", 1000, "INR"),
    labelLine("flat", 1000, "INR"),
    labelLine("nyc", 40, "USD"),
  ]);
  const summary = quickSettleOfferSummary(asha, groupDebtOffer(asha)!, "INR", LABEL_BOOK);
  const settleTab = personSettlementHeadline(asha, "INR", LABEL_BOOK);
  assertEquals(summary.label, "Record ₹5,400");
  assertEquals(summary.label, settleTabLabel(asha, LABEL_BOOK));
  assertEquals(summary.breakdown, `from ${settleTab.breakdown}`);
  assertEquals(summary.breakdown.includes("1,250"), false);
  assertEquals(summary.accessibilityLabel, `Record ₹5,400, from ${settleTab.breakdown}`);
});

Deno.test("quick settle label: no rate means no amount", () => {
  const asha = labelPerson([labelLine("goa", 1000, "INR"), labelLine("nyc", 40, "USD")]);
  const noInr: RateBook = { usdRates: { USD: 1 }, overrides: {} };
  const summary = quickSettleOfferSummary(asha, groupDebtOffer(asha)!, "INR", noInr);
  assertEquals(summary, { label: "Settle these", breakdown: "", accessibilityLabel: "Settle these" });
  assertEquals(/\d/.test(summary.label), false);
});

Deno.test("quick settle label: converted total of zero across currencies shows no amount", () => {
  const asha = labelPerson([labelLine("goa", 850, "INR"), labelLine("nyc", -10, "USD")]);
  assertEquals(quickSettleOfferLabel(asha, groupDebtOffer(asha)!, "INR", LABEL_BOOK), "Settle these");
});

Deno.test("quick settle label: a direct balance is not in the amount the button promises", () => {
  const asha = labelPerson([
    labelLine("goa", 1000, "INR"),
    labelLine("nyc", 40, "USD"),
    labelLine("direct", 500, "INR", "direct"),
  ]);
  const summary = quickSettleOfferSummary(asha, groupDebtOffer(asha)!, "INR", LABEL_BOOK);
  assertEquals(summary.label, "Record ₹4,400");
  // The breakdown covers only the recorded lines, not the direct ₹500.
  assertEquals(
    summary.breakdown,
    `from ${personSettlementHeadline(labelPerson([labelLine("goa", 1000, "INR"), labelLine("nyc", 40, "USD")]), "INR", LABEL_BOOK).breakdown}`,
  );
  // The Settle tab headline includes the direct ₹500; Quick settle does not record it.
  assertEquals(settleTabLabel(asha, LABEL_BOOK), "Record ₹4,900");
});

Deno.test("quick settle label: recorded rows are unchanged and inputs are not mutated", () => {
  const asha = labelPerson([labelLine("goa", 1000, "INR"), labelLine("nyc", 40, "USD")]);
  const offer = groupDebtOffer(asha)!;
  const before = JSON.stringify({ asha, offer });
  quickSettleOfferLabel(asha, offer, "INR", LABEL_BOOK);
  assertEquals(JSON.stringify({ asha, offer }), before);
  const plan = personSettlePlan({ ...asha, lines: offer.lines }, "Settled with Asha");
  assertEquals(
    plan.recordable.map((row) => [row.group_id, row.amount, row.currency, row.direction]),
    [["goa", 1000, "INR", "receive"], ["nyc", 40, "USD", "receive"]],
  );
});

// 1 USD = 85 INR, 1 USD = 0.5 EUR (so €1 = ₹170).
const MIXED_BOOK: RateBook = { usdRates: { USD: 1, INR: 85, EUR: 0.5 }, overrides: {} };

Deno.test("settle breakdown: same direction joins with + and drops .00 on whole amounts", () => {
  const asha = labelPerson([labelLine("goa", 2000, "INR"), labelLine("nyc", 40, "USD")]);
  const settleTab = personSettlementHeadline(asha, "INR", MIXED_BOOK);
  assertEquals(settleTab.headline, "₹5,400");
  assertEquals(settleTab.breakdown, "₹2,000 + $40");
  const summary = quickSettleOfferSummary(asha, groupDebtOffer(asha)!, "INR", MIXED_BOOK);
  assertEquals(summary.breakdown, "from ₹2,000 + $40");
  assertEquals(summary.accessibilityLabel, "Record ₹5,400, from ₹2,000 + $40");
});

Deno.test("settle breakdown: opposite directions use a minus; amount and rows unchanged", () => {
  // Asha owes you ₹5,000; you owe Asha $40 (₹3,400).
  const asha = labelPerson([labelLine("goa", 5000, "INR"), labelLine("nyc", -40, "USD")]);
  const settleTab = personSettlementHeadline(asha, "INR", MIXED_BOOK);
  assertEquals(settleTab.verb, "receive");
  assertEquals(settleTab.headline, "₹1,600");
  assertEquals(settleTab.unified?.amount, 1600);
  assertEquals(settleTab.breakdown, "₹5,000 − $40");
  const summary = quickSettleOfferSummary(asha, groupDebtOffer(asha)!, "INR", MIXED_BOOK);
  assertEquals(summary, {
    label: "Record ₹1,600",
    breakdown: "from ₹5,000 − $40",
    accessibilityLabel: "Record ₹1,600, from ₹5,000 − $40",
  });
  const plan = personSettlePlan(asha, "Settled with Asha");
  assertEquals(
    plan.recordable.map((row) => [row.group_id, row.amount, row.currency, row.direction]),
    [["goa", 5000, "INR", "receive"], ["nyc", 40, "USD", "pay"]],
  );

  // You owe overall: the part in the headline direction leads.
  const owes = labelPerson([labelLine("goa", 1000, "INR"), labelLine("nyc", -40, "USD")]);
  const owesTab = personSettlementHeadline(owes, "INR", MIXED_BOOK);
  assertEquals(owesTab.verb, "pay");
  assertEquals(owesTab.headline, "₹2,400");
  assertEquals(owesTab.breakdown, "$40 − ₹1,000");
  assertEquals(
    quickSettleOfferSummary(owes, groupDebtOffer(owes)!, "INR", MIXED_BOOK).breakdown,
    "from $40 − ₹1,000",
  );
});

Deno.test("settle breakdown: three currencies in mixed directions", () => {
  const asha = labelPerson([
    labelLine("goa", 2000, "INR"),
    labelLine("nyc", -10, "USD"),
    labelLine("paris", 10, "EUR"),
  ]);
  const settleTab = personSettlementHeadline(asha, "INR", MIXED_BOOK);
  assertEquals(settleTab.headline, "₹2,850");
  assertEquals(settleTab.breakdown, "₹2,000 + €10 − $10");
  assertEquals(
    quickSettleOfferSummary(asha, groupDebtOffer(asha)!, "INR", MIXED_BOOK).breakdown,
    "from ₹2,000 + €10 − $10",
  );
});

Deno.test("settle breakdown: real decimals are kept", () => {
  const asha = labelPerson([labelLine("goa", 2000, "INR"), labelLine("nyc", 40.5, "USD")]);
  assertEquals(personSettlementHeadline(asha, "INR", MIXED_BOOK).breakdown, "₹2,000 + $40.50");
});

Deno.test("one-off bills are not called groups in the group debt headline (wording only)", () => {
  const line = (groupId: string, kind: "standard" | "oneoff", signedAmount: number) => ({
    groupId,
    groupName: groupId,
    kind,
    amount: Math.abs(signedAmount),
    currency: "INR",
    direction: signedAmount > 0 ? "receive" as const : "pay" as const,
    signedAmount,
    you: { user_id: "me", amount: signedAmount, currency: "INR" },
    other: { user_id: "asha", amount: -signedAmount, currency: "INR" },
    originalParts: [],
  });
  const mixed = person({
    key: "asha",
    displayName: "Asha",
    lines: [line("goa", "standard", 600), line("dinner", "oneoff", 300)],
  });
  const offer = groupDebtOffer(mixed);
  assertEquals(offer?.headline, "Asha owes you ₹900 across 1 group and 1 shared bill");
  assertEquals(offer?.net, 900);
  assertEquals(offer?.lines.length, 2);
  const billsOnly = person({
    key: "asha",
    displayName: "Asha",
    lines: [line("dinner", "oneoff", 300), line("cab", "oneoff", -100)],
  });
  assertEquals(groupDebtOffer(billsOnly)?.headline, "Asha owes you ₹200 across 2 shared bills");
  assertEquals(groupDebtPlaces([{ groupId: "a", kind: "standard" }, { groupId: "b", kind: "standard" }]), "2 groups");
});
