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

Deno.test("row model: title, subtitle and a full accessibility label", () => {
  const model = myActivityRowModel(item(), "u1", now);
  assertEquals(model.actorName, "Sam Lee");
  assertEquals(model.title, "Added Dinner");
  assertEquals(model.subtitle, "Goa trip · 9:05 AM");
  assertStringIncludes(model.accessibilityLabel, "Sam Lee");
  assertStringIncludes(model.accessibilityLabel, "Bill: Added Dinner");
  assertStringIncludes(model.accessibilityLabel, "Group Goa trip");
  assertStringIncludes(model.accessibilityLabel, "Today at 9:05 AM");
  const mine = myActivityRowModel(item({ changed_by: { id: "u1", email: "me@example.com", full_name: "Me Person" } }), "u1", now);
  assertEquals(mine.actorName, "You");
  assertEquals(mine.avatarName, "Me Person");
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
