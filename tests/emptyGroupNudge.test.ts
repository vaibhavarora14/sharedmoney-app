import { assertEquals } from "jsr:@std/assert@1";
import {
  type EmptyGroupNudgeGroup,
  isEmptyGroupNudgeEligible,
  isEmptyGroupPushWindow,
  parseDatabaseTime,
  pickEmptyGroupForCard,
} from "../shared/emptyGroupNudge.ts";

const NOW = new Date("2027-01-10T06:00:00Z"); // 11:30 IST
const HOUR = 60 * 60 * 1000;
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString();
const me = { id: "me", last_expense_at: null };

function group(overrides: Partial<EmptyGroupNudgeGroup> = {}): EmptyGroupNudgeGroup {
  return {
    id: "goa",
    kind: "standard",
    created_by: "me",
    created_at: hoursAgo(30),
    membership_status: "active",
    archived_at: null,
    hidden_at: null,
    expense_count: 0,
    payment_count: 0,
    ...overrides,
  };
}

Deno.test("an empty group its creator made 30 hours ago is eligible", () => {
  assertEquals(isEmptyGroupNudgeEligible(group(), me, NOW), true);
});

const notEligible: Array<[string, Partial<EmptyGroupNudgeGroup>]> = [
  ["a direct ledger", { kind: "direct" }],
  ["a one-off ledger", { kind: "oneoff" }],
  ["a group someone else made", { created_by: "other" }],
  ["a group the person left", { membership_status: "left" }],
  ["a group without a membership", { membership_status: undefined }],
  ["an archived group", { archived_at: hoursAgo(1) }],
  ["a hidden group", { hidden_at: hoursAgo(1) }],
  ["a group with an expense", { expense_count: 1 }],
  ["a group with a payment", { payment_count: 1 }],
  ["a group made 10 hours ago", { created_at: hoursAgo(10) }],
  ["a group made 8 days ago", { created_at: hoursAgo(8 * 24) }],
  ["a group with an unreadable time", { created_at: "soon" }],
];
for (const [name, overrides] of notEligible) {
  Deno.test(`${name} is not eligible`, () => {
    assertEquals(isEmptyGroupNudgeEligible(group(overrides), me, NOW), false);
  });
}

Deno.test("the age limits are 24 hours and 7 days, both included", () => {
  const eligible = (hours: number) =>
    isEmptyGroupNudgeEligible(group({ created_at: hoursAgo(hours) }), me, NOW);
  assertEquals(
    [23.99, 24, 7 * 24, 7 * 24 + 0.01].map(eligible),
    [false, true, true, false],
  );
});

Deno.test("an expense added anywhere in the last 7 days stops the reminder", () => {
  const eligible = (hours: number) =>
    isEmptyGroupNudgeEligible(group(), { id: "me", last_expense_at: hoursAgo(hours) }, NOW);
  assertEquals([24, 7 * 24, 7 * 24 + 0.01].map(eligible), [false, false, true]);
});

Deno.test("the card shows the newest eligible group that was not dismissed", () => {
  const groups = [
    group({ id: "older", created_at: hoursAgo(60) }),
    group({ id: "newer", created_at: hoursAgo(30) }),
    group({ id: "too-new", created_at: hoursAgo(2) }),
  ];
  const pick = (dismissed: string[]) =>
    pickEmptyGroupForCard(groups, me, new Set(dismissed), NOW)?.id ?? null;
  assertEquals(pick([]), "newer");
  assertEquals(pick(["newer"]), "older");
  assertEquals(pick(["newer", "older"]), null);
});

Deno.test("the push window is 24 to 48 hours after creation", () => {
  const due = (hours: number) => isEmptyGroupPushWindow(hoursAgo(hours), NOW);
  assertEquals([23.99, 24, 47.99, 48].map(due), [false, true, true, false]);
});

Deno.test("the push window is 10:00 to 20:00 India time", () => {
  const due = (now: string) =>
    isEmptyGroupPushWindow(
      new Date(Date.parse(now) - 30 * HOUR).toISOString(),
      new Date(now),
    );
  assertEquals(due("2027-01-10T04:29:59Z"), false); // 09:59 IST
  assertEquals(due("2027-01-10T04:30:00Z"), true); // 10:00 IST
  assertEquals(due("2027-01-10T14:29:59Z"), true); // 19:59 IST
  assertEquals(due("2027-01-10T14:30:00Z"), false); // 20:00 IST
});

Deno.test("a group that reaches 24 hours at 23:00 IST waits for 10:00 IST", () => {
  const created = "2027-01-08T17:30:00"; // 23:00 IST, as the database returns it
  assertEquals(isEmptyGroupPushWindow(created, new Date("2027-01-09T17:30:00Z")), false);
  assertEquals(isEmptyGroupPushWindow(created, new Date("2027-01-10T04:30:00Z")), true);
});

Deno.test("database times without a zone are read as UTC", () => {
  const utc = Date.parse("2027-01-08T17:30:00Z");
  assertEquals(parseDatabaseTime("2027-01-08T17:30:00"), utc);
  assertEquals(parseDatabaseTime("2027-01-08T17:30:00Z"), utc);
  assertEquals(parseDatabaseTime("2027-01-08T17:30:00+00:00"), utc);
  assertEquals(parseDatabaseTime("2027-01-08T23:00:00+05:30"), utc);
});
