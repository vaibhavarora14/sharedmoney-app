import { assertEquals } from "jsr:@std/assert@1";
import type { Balance } from "../types.ts";
import { createPreviewRateBook } from "./previewRates.ts";
import { clubPersonSettlements, type GroupSettlementContext } from "./peopleSettlements.ts";
import { peopleBalancesByCurrency, type PersonBalances } from "./peopleBalances.ts";
import { personRowAccessibilityLabel } from "./peopleHome.ts";
import {
  accountUserId,
  personAccountStatus,
  personAccountStatusText,
  personStatus,
} from "./personStatus.ts";

// The People home rows and the Person screen both read this helper. Fixtures
// use the balances response shape: a person with no account comes back with
// `user_id` equal to `participant_id`, no email and no profile fields.

const YOU = "u-you";
const RAVI_PID = "e2222222-2222-2222-2222-222222222222";
const book = createPreviewRateBook();

function balance(amount: number, extras: Partial<Balance> = {}): Balance {
  return { user_id: "", amount, currency: "INR", ...extras };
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

function onePerson(other: Partial<Balance>, amount = 500): PersonBalances {
  const people = peopleBalancesByCurrency(clubPersonSettlements([
    context("demo", "You Owe Demo", [
      balance(-amount, { user_id: YOU, participant_id: "p-you-demo", full_name: "You" }),
      balance(amount, other),
    ]),
  ], YOU));
  assertEquals(people.length, 1);
  return people[0];
}

const nameOnly = () => onePerson({ user_id: RAVI_PID, participant_id: RAVI_PID, full_name: "Ravi", avatar_url: null });
const emailOnly = () =>
  onePerson({ user_id: RAVI_PID, participant_id: RAVI_PID, full_name: "Ravi", email: "ravi@example.test" });
const joined = () => onePerson({ user_id: "u-asha", participant_id: "p-asha-demo", full_name: "Asha Rao" });

Deno.test("accountUserId never treats an echoed participant ID as an account", () => {
  assertEquals(accountUserId({ user_id: RAVI_PID, participant_id: RAVI_PID }), null);
  assertEquals(accountUserId({ user_id: "", participant_id: RAVI_PID }), null);
  assertEquals(accountUserId({ user_id: "u-asha", participant_id: "p-asha" }), "u-asha");
});

Deno.test("name only: user_id equal to participant_id and no profile is Name only, not Joined", () => {
  const person = nameOnly();
  assertEquals(person.userId, RAVI_PID, "the selector passes the echoed ID through");
  assertEquals(personAccountStatus(person), "name_only");
  assertEquals(personStatus(person), {
    status: "name_only",
    chip: "Name only",
    detail: "Not on SharedMoney",
    icon: "account-outline",
    tone: "outlined",
  });
});

Deno.test("email only: a pending invite with no account is Invited", () => {
  const person = emailOnly();
  assertEquals(person.email, "ravi@example.test");
  assertEquals(personStatus(person).status, "invited");
  assertEquals(personStatus(person).chip, "Invited");
  assertEquals(personStatus(person).tone, "outlined");
});

Deno.test("real account: a linked user is Joined", () => {
  const person = joined();
  assertEquals(personStatus(person).status, "joined");
  assertEquals(personStatus(person).chip, "Joined");
  assertEquals(personStatus(person).tone, "filled");
});

Deno.test("summary-only input still works (no settle lines)", () => {
  assertEquals(personAccountStatus({ userId: "u-1", email: null }), "joined");
  assertEquals(personAccountStatus({ userId: null, email: "a@b.co" }), "invited");
  assertEquals(personAccountStatus({ userId: null, email: null }), "name_only");
});

Deno.test("every state has an icon and a text label, never colour alone", () => {
  for (const status of ["joined", "invited", "name_only"] as const) {
    const text = personAccountStatusText(status);
    assertEquals(text.icon.length > 0 && text.chip.length > 0, true, status);
  }
});

Deno.test("the People row reads the status right after the name", () => {
  assertEquals(personRowAccessibilityLabel(nameOnly()).startsWith("Ravi, Name only, You Owe Demo, "), true);
  assertEquals(personRowAccessibilityLabel(emailOnly()).startsWith("Ravi, Invited, "), true);
  assertEquals(personRowAccessibilityLabel(joined()).startsWith("Asha Rao, Joined, "), true);
});
