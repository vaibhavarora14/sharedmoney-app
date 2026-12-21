import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import {
  directSublineMaxChars,
  fitDirectRowSubline,
  MIN_ACTIVITY_CHARS,
  splitDirectActivity,
} from "./directRowSubline.ts";

const at = (rowWidth: number, amountText: string, fontScale = 1, stacked = false) =>
  directSublineMaxChars({ rowWidth, amountText, fontScale, stacked });

Deno.test("direct subline (#744): short activity in full when it fits", () => {
  const maxChars = at(393, "₹1,234.50");
  assertEquals(
    fitDirectRowSubline({ direction: "You're owed", what: "You edited", when: "now", maxChars }),
    "You're owed · You edited · now",
  );
});

Deno.test("direct subline: at 320 px the activity drops rather than showing a few letters", () => {
  const maxChars = at(320, "₹1,234.50");
  const line = fitDirectRowSubline({ direction: "You're owed", what: "You edited", when: "now", maxChars });
  assertEquals(line, "You're owed · now");
  assert(!line.includes("…"));
});

Deno.test("direct subline: a long note is shortened only while enough of it shows", () => {
  const what = "Dinner at the Saturday market";
  // Plenty of room for 12+ characters of the note.
  const roomy = fitDirectRowSubline({ direction: "You owe", what, when: "2d", maxChars: 30 });
  assertEquals(roomy, "You owe · Dinner at the… · 2d");
  assert(roomy.length <= 30);
  // Exactly the minimum.
  const minimum = "You owe".length + 3 + MIN_ACTIVITY_CHARS + 1 + " · 2d".length;
  const tight = fitDirectRowSubline({ direction: "You owe", what, when: "2d", maxChars: minimum });
  assertEquals(tight, `You owe · ${what.slice(0, MIN_ACTIVITY_CHARS).trimEnd()}… · 2d`);
  // One less: the note goes, the time stays.
  assertEquals(
    fitDirectRowSubline({ direction: "You owe", what, when: "2d", maxChars: minimum - 1 }),
    "You owe · 2d",
  );
});

Deno.test("direct subline: the direction always leads and survives the smallest width", () => {
  for (const maxChars of [0, 5, 12, 20, 40, 80]) {
    for (const direction of ["You owe", "You're owed"]) {
      const line = fitDirectRowSubline({ direction, what: "Rohan settled", when: "3h", maxChars });
      assert(line === direction || line.startsWith(`${direction} · `), `${maxChars}: ${line}`);
    }
  }
  assertEquals(fitDirectRowSubline({ direction: "You owe", what: null, when: "3h", maxChars: 3 }), "You owe");
  assertEquals(fitDirectRowSubline({ direction: "You owe", what: "Taxi", when: null, maxChars: 40 }), "You owe · Taxi");
});

Deno.test("direct subline: width estimate grows with the row and shrinks with the amount and text size", () => {
  assert(at(393, "₹500") > at(320, "₹500"));
  assert(at(320, "₹500") > at(320, "₹1,234.50"));
  assert(at(320, "₹500", 2) < at(320, "₹500"));
  // Large text stacks the amount under the name: it no longer takes width.
  assertEquals(at(320, "₹1,234.50", 1.5, true), at(320, "", 1.5, true));
  assertEquals(at(10, "₹500"), 0);
});

Deno.test("splitDirectActivity: the time is after the last separator", () => {
  assertEquals(splitDirectActivity("Dinner · 2d ago"), { what: "Dinner", when: "2d ago" });
  assertEquals(splitDirectActivity("Cab · Goa · today"), { what: "Cab · Goa", when: "today" });
  assertEquals(splitDirectActivity("Last bill 3 days ago"), { what: "Last bill 3 days ago", when: null });
  assertEquals(splitDirectActivity(""), null);
  assertEquals(splitDirectActivity(null), null);
});
