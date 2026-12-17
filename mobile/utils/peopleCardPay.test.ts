import { assertEquals } from "jsr:@std/assert@1";
import type { Balance, Group } from "../types.ts";
import { createPreviewRateBook } from "./previewRates.ts";
import { clubPersonSettlements, type GroupSettlementContext } from "./peopleSettlements.ts";
import { peopleBalancesByCurrency, type PersonBalances } from "./peopleBalances.ts";
import { peopleCardPay, peopleCardPayCandidate } from "./peopleCardPay.ts";
import { payeeAccountForUpi } from "./personScreen.ts";

const YOU = "u-you";
const book = createPreviewRateBook();

function balance(amount: number, extras: Partial<Balance> = {}): Balance {
  return { user_id: "", amount, currency: "INR", ...extras };
}

function you(groupId: string, amount: number, currency = "INR"): Balance {
  return balance(amount, { user_id: YOU, participant_id: `p-you-${groupId}`, full_name: "You", currency });
}

function context(id: string, name: string, balances: Balance[]): GroupSettlementContext {
  return {
    groupId: id,
    groupName: name,
    balances,
    unifyEnabled: false,
    settlementCurrency: "INR",
    rateBook: book,
    defaultCurrency: "INR",
  };
}

function people(groups: GroupSettlementContext[]): PersonBalances[] {
  return peopleBalancesByCurrency(clubPersonSettlements(groups, YOU));
}

function active(...ids: string[]): Pick<Group, "id" | "user_status">[] {
  return ids.map((id) => ({ id, user_status: "active" as const }));
}

/** You owe Rohan ₹1,050 in Goa: the one case the card offers Pay. */
function rohanOnly(): PersonBalances[] {
  return people([
    context("goa", "Goa trip", [
      you("goa", -1050),
      balance(1050, { user_id: "u-rohan", participant_id: "p-rohan-goa", full_name: "Rohan Mehta" }),
    ]),
  ]);
}

const RAVI_PID = "e2222222-2222-2222-2222-222222222222";

Deno.test("card Pay shows for exactly one INR payee with an account and a UPI ID", () => {
  const candidate = peopleCardPayCandidate(rohanOnly(), { groups: active("goa") });
  assertEquals(candidate?.tab.id, "goa:INR");
  assertEquals(candidate?.tab.line.amount, 1050);
  assertEquals(candidate?.tab.line.currency, "INR");
  assertEquals(payeeAccountForUpi(candidate?.tab), "u-rohan");

  const pay = peopleCardPay(candidate, "rohan@okbank");
  assertEquals(pay?.label, "Pay Rohan ₹1,050");
  assertEquals(pay?.accessibilityLabel, "Pay Rohan ₹1,050 with a UPI app");
  assertEquals(
    pay?.accessibilityHint,
    "Pay ₹1,050 to Rohan with your UPI app on the next screen. When you come back, we ask if it went through.",
  );
  assertEquals(pay?.tab.line.groupId, "goa");
});

Deno.test("card Pay hides while the UPI ID is unknown, and when the payee has none", () => {
  const candidate = peopleCardPayCandidate(rohanOnly(), { groups: active("goa") });
  assertEquals(peopleCardPay(candidate, undefined), null, "loading or failed lookup: no UPI promise");
  assertEquals(peopleCardPay(candidate), null);
  assertEquals(peopleCardPay(candidate, null), null, "no UPI ID");
  assertEquals(peopleCardPay(candidate, ""), null);
  assertEquals(peopleCardPay(null, "rohan@okbank"), null);
});

Deno.test("card Pay hides for two INR payees", () => {
  const list = people([
    context("goa", "Goa trip", [
      you("goa", -1550),
      balance(1050, { user_id: "u-rohan", participant_id: "p-rohan-goa", full_name: "Rohan Mehta" }),
      balance(500, { user_id: "u-asha", participant_id: "p-asha-goa", full_name: "Asha Rao" }),
    ]),
  ]);
  assertEquals(peopleCardPayCandidate(list, { groups: active("goa") }), null);
});

Deno.test("card Pay hides when the one person is owed in two groups", () => {
  const list = people([
    context("goa", "Goa trip", [
      you("goa", -1050),
      balance(1050, { user_id: "u-rohan", participant_id: "p-rohan-goa", full_name: "Rohan Mehta" }),
    ]),
    context("flat", "Flat", [
      you("flat", -300),
      balance(300, { user_id: "u-rohan", participant_id: "p-rohan-flat", full_name: "Rohan Mehta" }),
    ]),
  ]);
  assertEquals(list.length, 1);
  assertEquals(peopleCardPayCandidate(list, { groups: active("goa", "flat") }), null);
});

Deno.test("card Pay hides for non-INR: USD only, and INR owed to you but USD you owe", () => {
  const usdOnly = people([
    context("nyc", "NYC", [
      you("nyc", -40, "USD"),
      balance(40, { user_id: "u-rohan", participant_id: "p-rohan-nyc", full_name: "Rohan Mehta", currency: "USD" }),
    ]),
  ]);
  const usdCandidate = peopleCardPayCandidate(usdOnly, { groups: active("nyc") });
  assertEquals(usdCandidate?.tab.currency, "USD");
  assertEquals(payeeAccountForUpi(usdCandidate?.tab), null, "no UPI lookup for a USD debt");
  assertEquals(peopleCardPay(usdCandidate, "rohan@okbank"), null);

  const mixed = people([
    context("nyc", "NYC", [
      you("nyc", 1200, "INR"),
      you("nyc", -40, "USD"),
      balance(-1200, { user_id: "u-rohan", participant_id: "p-rohan-nyc", full_name: "Rohan Mehta", currency: "INR" }),
      balance(40, { user_id: "u-rohan", participant_id: "p-rohan-nyc", full_name: "Rohan Mehta", currency: "USD" }),
    ]),
  ]);
  const mixedCandidate = peopleCardPayCandidate(mixed, { groups: active("nyc") });
  // The only debt is the USD one; the INR line runs the other way and is never netted against it.
  assertEquals(mixedCandidate?.tab.id, "nyc:USD");
  assertEquals(mixedCandidate?.tab.amount, -40);
  assertEquals(peopleCardPay(mixedCandidate, "rohan@okbank"), null);
});

Deno.test("card Pay hides when you owe in INR and in USD: currencies are never summed", () => {
  const list = people([
    context("nyc", "NYC", [
      you("nyc", -250, "INR"),
      you("nyc", -40, "USD"),
      balance(250, { user_id: "u-rohan", participant_id: "p-rohan-nyc", full_name: "Rohan Mehta", currency: "INR" }),
      balance(40, { user_id: "u-rohan", participant_id: "p-rohan-nyc", full_name: "Rohan Mehta", currency: "USD" }),
    ]),
  ]);
  assertEquals(peopleCardPayCandidate(list, { groups: active("nyc") }), null);
});

Deno.test("card Pay hides for name-only and invited payees", () => {
  const nameOnly = people([
    context("demo", "Demo", [
      you("demo", -500),
      balance(500, { user_id: RAVI_PID, participant_id: RAVI_PID, full_name: "Ravi", avatar_url: null }),
    ]),
  ]);
  const nameOnlyCandidate = peopleCardPayCandidate(nameOnly, { groups: active("demo") });
  assertEquals(nameOnlyCandidate?.tab.direction, "pay");
  assertEquals(payeeAccountForUpi(nameOnlyCandidate?.tab), null, "no lookup for a name-only payee");
  assertEquals(peopleCardPay(nameOnlyCandidate, "someone@upi"), null);

  const invited = people([
    context("demo", "Demo", [
      you("demo", -500),
      balance(500, { user_id: RAVI_PID, participant_id: RAVI_PID, full_name: "Ravi", email: "ravi@example.test" }),
    ]),
  ]);
  const invitedCandidate = peopleCardPayCandidate(invited, { groups: active("demo") });
  assertEquals(payeeAccountForUpi(invitedCandidate?.tab), null);
  assertEquals(peopleCardPay(invitedCandidate, "someone@upi"), null);
});

Deno.test("left and former groups never count toward the card's Pay", () => {
  const list = people([
    context("goa", "Goa trip", [
      you("goa", -1050),
      balance(1050, { user_id: "u-rohan", participant_id: "p-rohan-goa", full_name: "Rohan Mehta" }),
    ]),
    context("old", "Old flat", [
      you("old", -300),
      balance(300, { user_id: "u-asha", participant_id: "p-asha-old", full_name: "Asha Rao" }),
    ]),
  ]);
  // Old flat is left: only Goa counts, so Rohan is the one payee.
  const left = peopleCardPayCandidate(list, {
    groups: [{ id: "goa", user_status: "active" }, { id: "old", user_status: "left" }],
  });
  assertEquals(left?.person.displayName, "Rohan Mehta");
  assertEquals(peopleCardPay(left, "rohan@okbank")?.label, "Pay Rohan ₹1,050");
  // Missing from the viewer's groups = former: same result.
  assertEquals(peopleCardPayCandidate(list, { groups: active("goa") })?.tab.id, "goa:INR");
  // Only the left group owes: nothing to pay.
  assertEquals(peopleCardPayCandidate(list, { groups: [{ id: "goa", user_status: "left" }] }), null);
  // Both active: two payees, no Pay.
  assertEquals(peopleCardPayCandidate(list, { groups: active("goa", "old") }), null);
});

Deno.test("owed-to-you lines never become a card Pay", () => {
  const list = people([
    context("goa", "Goa trip", [
      you("goa", 1050),
      balance(-1050, { user_id: "u-rohan", participant_id: "p-rohan-goa", full_name: "Rohan Mehta" }),
    ]),
  ]);
  assertEquals(peopleCardPayCandidate(list, { groups: active("goa") }), null);
  assertEquals(peopleCardPayCandidate([], { groups: active("goa") }), null);
});
