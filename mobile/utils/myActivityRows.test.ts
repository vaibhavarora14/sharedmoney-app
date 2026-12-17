import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import type { MyActivityItem } from "../types.ts";
import {
  buildMyActivityEntries,
  myActivityBadge,
  myActivityDateLabel,
  myActivityGroupLabel,
  myActivityRowModel,
} from "./myActivityRows.ts";

// Local noon on Thu 17 Dec 2026, written as UTC strings the way the API sends them.
const now = new Date(2026, 11, 17, 12, 0, 0);
const utc = (d: Date) => d.toISOString().replace("Z", "");

function item(overrides: Partial<MyActivityItem> = {}): MyActivityItem {
  return {
    id: "a1",
    type: "transaction_created",
    group_id: "g1",
    group_name: "Goa trip",
    group_kind: "standard",
    changed_by: { id: "u2", email: "friend@example.com", full_name: "Sam Lee", avatar_url: null },
    changed_at: utc(new Date(2026, 11, 17, 9, 5)),
    description: "Added Dinner",
    details: { action: "created" },
    ...overrides,
  } as MyActivityItem;
}

Deno.test("date labels: Today, Yesterday, then weekday day month", () => {
  assertEquals(myActivityDateLabel(utc(new Date(2026, 11, 17, 0, 1)), now), "Today");
  assertEquals(myActivityDateLabel(utc(new Date(2026, 11, 16, 23, 59)), now), "Yesterday");
  assertEquals(myActivityDateLabel(utc(new Date(2026, 11, 15, 8, 0)), now), "Tue 15 Dec");
  assertEquals(myActivityDateLabel(utc(new Date(2025, 11, 15, 8, 0)), now), "Mon 15 Dec 2025");
  assertEquals(myActivityDateLabel("not a date", now), "Earlier");
});

Deno.test("date labels accept microsecond and zoned timestamps", () => {
  const d = new Date(2026, 11, 15, 8, 0);
  assertEquals(myActivityDateLabel(`${utc(d)}123`, now), "Tue 15 Dec");
  assertEquals(myActivityDateLabel(d.toISOString(), now), "Tue 15 Dec");
});

Deno.test("badges follow type and action", () => {
  assertEquals(myActivityBadge({ type: "transaction_created" }), "bill");
  assertEquals(myActivityBadge({ type: "settlement_created" }), "payment");
  assertEquals(myActivityBadge({ type: "transaction_updated" }), "edit");
  assertEquals(myActivityBadge({ type: "settlement_deleted" }), "delete");
});

Deno.test("direct groups show Direct, never the ledger name", () => {
  assertEquals(myActivityGroupLabel({ group_kind: "direct", group_name: "direct:u1:u2" }), "Direct");
  assertEquals(myActivityGroupLabel({ group_kind: "standard", group_name: "  " }), "Group");
  assertEquals(myActivityGroupLabel({ group_kind: null, group_name: null }), "Group");
  const model = myActivityRowModel(item({ group_kind: "direct", group_name: "hidden ledger" }), "u1", now);
  assertEquals(model.subtitle.startsWith("Direct · "), true);
  assertEquals(model.accessibilityLabel.includes("hidden ledger"), false);
});

const bill = (description: string, amount: number, currency: string) =>
  ({ action: "created", transaction: { description, amount, currency } }) as unknown as MyActivityItem["details"];

Deno.test("row model: the actor leads the title, the viewer is always You", () => {
  const model = myActivityRowModel(item({ details: bill("Electricity bill", 900, "INR") }), "u1", now);
  assertEquals(model.actorName, "Sam Lee");
  assertEquals(model.title, "Sam Lee added Electricity bill\u00a0·\u00a0₹900");
  assertEquals(model.subtitle, "Goa trip · 9:05 AM");
  assertEquals(model.place, "Goa trip");
  assertEquals(model.time, "9:05 AM");
  assertStringIncludes(model.accessibilityLabel, "Bill: Sam Lee added Electricity bill, ₹900");
  assertStringIncludes(model.accessibilityLabel, "Group Goa trip");
  assertStringIncludes(model.accessibilityLabel, "Today at 9:05 AM");
  const mine = myActivityRowModel(
    item({ changed_by: { id: "u1", email: "me@example.com", full_name: "Me Person" }, details: bill("Cab home", 300, "INR") }),
    "u1",
    now,
  );
  assertEquals(mine.title, "You added Cab home\u00a0·\u00a0₹300");
  assertEquals(mine.actorName, "You");
  assertEquals(mine.avatarName, "Me Person");
});

Deno.test("row model: edited and deleted bills use the action verb", () => {
  const edited = myActivityRowModel(item({ type: "transaction_updated", details: bill("Rent", 15000, "INR") }), "u1", now);
  assertEquals(edited.title, "Sam Lee edited Rent\u00a0·\u00a0₹15,000");
  const deleted = myActivityRowModel(
    item({ type: "transaction_deleted", changed_by: { id: "u1", email: "me@example.com" }, details: bill("Groceries", 800, "INR") }),
    "u1",
    now,
  );
  assertEquals(deleted.title, "You deleted Groceries\u00a0·\u00a0₹800");
  // No snapshot: still says who did what, never the old " - " description.
  assertEquals(myActivityRowModel(item(), "u1", now).title, "Sam Lee added a bill");
});

Deno.test("row model: names never show an email address", () => {
  const model = myActivityRowModel(
    item({ changed_by: { id: "u3", email: "bob.k@example.com", full_name: null }, details: bill("Snacks", 120, "INR") }),
    "u1",
    now,
  );
  assertEquals(model.title, "bob.k added Snacks\u00a0·\u00a0₹120");
});

Deno.test("amounts use the shared formatter: no .00 on whole amounts, en-IN grouping, decimals kept", () => {
  const title = (amount: number, currency: string) =>
    myActivityRowModel(item({ details: bill("X", amount, currency) }), "u1", now).title;
  assertEquals(title(80, "USD"), "Sam Lee added X\u00a0·\u00a0$80");
  assertEquals(title(80.5, "USD"), "Sam Lee added X\u00a0·\u00a0$80.50");
  assertEquals(title(246913.56, "INR"), "Sam Lee added X\u00a0·\u00a0₹2,46,913.56");
  assertEquals(title(25000, "INR"), "Sam Lee added X\u00a0·\u00a0₹25,000");
  assertEquals(title(1500, "JPY"), "Sam Lee added X\u00a0·\u00a0¥1,500");
});

function payment(fromId: string | null, fromName: string, toId: string | null, toName: string, method: string | null = null) {
  return {
    from: { user_id: fromId, name: fromName },
    to: { user_id: toId, name: toName },
    amount: 25000,
    currency: "INR",
    method,
  };
}

Deno.test("payments: the viewer is you / You in every position", () => {
  const row = (p: ReturnType<typeof payment>) =>
    myActivityRowModel(item({ type: "settlement_created", payment: p, description: "Bob paid Alice ₹25,000 - Paid via UPI" }), "u1", now);
  const toMe = row(payment("u2", "Bob", "u1", "Alice"));
  assertEquals(toMe.title, "Bob paid you ₹25,000");
  assertEquals(toMe.paymentDirection, "in");
  assertEquals(toMe.badgeIcon, "arrow-bottom-left");
  const fromMe = row(payment("u1", "Alice", "u2", "Bob"));
  assertEquals(fromMe.title, "You paid Bob ₹25,000");
  assertEquals(fromMe.paymentDirection, "out");
  assertEquals(fromMe.badgeIcon, "arrow-top-right");
  const others = row({ ...payment("u4", "Diana", "u5", "Charlie"), amount: 9375 });
  assertEquals(others.title, "Diana paid Charlie ₹9,375");
  assertEquals(others.paymentDirection, "other");
  assertEquals(others.badgeIcon, "arrow-right");
  for (const model of [toMe, fromMe, others]) {
    assertEquals(model.title.includes("Paid via"), false);
    assertEquals(model.title.includes(" - "), false);
  }
});

Deno.test("payments: the method leads the subtitle; edits and deletes name the actor", () => {
  const model = myActivityRowModel(
    item({ type: "settlement_created", payment: payment("u2", "Bob", "u1", "Alice", "UPI"), group_name: "Summer Vacation 2024" }),
    "u1",
    now,
  );
  assertEquals(model.method, "UPI");
  assertEquals(model.place, "UPI · Summer Vacation 2024");
  assertEquals(model.subtitle, "UPI · Summer Vacation 2024 · 9:05 AM");
  assertStringIncludes(model.accessibilityLabel, "Payment: Bob paid you ₹25,000. UPI. Group Summer Vacation 2024");
  // Free-text notes are shown as typed.
  const note = myActivityRowModel(item({ type: "settlement_created", payment: payment("u2", "Bob", "u1", "Alice", "Paid via UPI") }), "u1", now);
  assertEquals(note.subtitle, "Paid via UPI · Goa trip · 9:05 AM");
  const edited = myActivityRowModel(
    item({ type: "settlement_updated", changed_by: { id: "u1", email: "me@example.com" }, payment: payment("u2", "Bob", "u1", "Alice") }),
    "u1",
    now,
  );
  assertEquals(edited.title, "You edited a payment: Bob paid you ₹25,000");
  const deleted = myActivityRowModel(item({ type: "settlement_deleted", payment: payment("u1", "Alice", "u2", "Bob") }), "u1", now);
  assertEquals(deleted.title, "Sam Lee deleted a payment: you paid Bob ₹25,000");
  // An older server without payment parts still names the actor.
  assertEquals(myActivityRowModel(item({ type: "settlement_created" }), "u1", now).title, "Sam Lee recorded a payment");
});

Deno.test("entries add a header per day, keep order and drop duplicate ids across pages", () => {
  const rows = [
    item({ id: "1", changed_at: utc(new Date(2026, 11, 17, 10)) }),
    item({ id: "2", changed_at: utc(new Date(2026, 11, 17, 9)) }),
    item({ id: "3", changed_at: utc(new Date(2026, 11, 16, 9)) }),
    item({ id: "3", changed_at: utc(new Date(2026, 11, 16, 9)) }),
    item({ id: "4", changed_at: utc(new Date(2026, 11, 15, 9)) }),
  ];
  const entries = buildMyActivityEntries(rows, now);
  assertEquals(
    entries.map((e) => (e.kind === "header" ? `#${e.title}` : e.activity.id)),
    ["#Today", "1", "2", "#Yesterday", "3", "#Tue 15 Dec", "4"],
  );
  assertEquals(new Set(entries.map((e) => e.key)).size, entries.length);
});

Deno.test("a one-off ledger reads as a bill with its people, never a group title", () => {
  assertEquals(myActivityGroupLabel({ group_kind: "oneoff", group_name: "Asha, Dev" }), "Bill with Asha, Dev");
  assertEquals(myActivityGroupLabel({ group_kind: "oneoff", group_name: "  " }), "Shared bill");
  const row = myActivityRowModel(item({ group_kind: "oneoff", group_name: "Asha, Dev" }), "u1", now);
  assertEquals(row.groupLabel, "Bill with Asha, Dev");
  assertStringIncludes(row.subtitle, "Bill with Asha, Dev");
  assertStringIncludes(row.accessibilityLabel, ". Bill with Asha, Dev.");
  assertEquals(row.accessibilityLabel.includes("Group "), false);
});

Deno.test("named groups and direct ledgers keep their labels", () => {
  const named = myActivityRowModel(item(), "u1", now);
  assertEquals(named.groupLabel, "Goa trip");
  assertStringIncludes(named.accessibilityLabel, "Group Goa trip");
  const direct = myActivityRowModel(item({ group_kind: "direct", group_name: "internal" }), "u1", now);
  assertEquals(direct.groupLabel, "Direct");
  assertStringIncludes(direct.accessibilityLabel, "Direct, between the two of you");
});
