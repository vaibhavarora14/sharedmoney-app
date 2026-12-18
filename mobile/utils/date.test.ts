import { assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import { formatDate, formatShortDate } from "./date.ts";

// Local-time dates at midday, so the test does not depend on the time zone.
const NOW = new Date(2026, 11, 18, 12);

Deno.test("formatShortDate: no year in the current year (#741)", () => {
  assertEquals(formatShortDate(new Date(2026, 11, 18, 12).toISOString(), NOW), "Dec 18");
  assertEquals(formatShortDate(new Date(2026, 0, 2, 12).toISOString(), NOW), "Jan 2");
});

Deno.test("formatShortDate: another year keeps the full date", () => {
  const iso = new Date(2025, 11, 18, 12).toISOString();
  assertEquals(formatShortDate(iso, NOW), "Dec 18, 2025");
  assertEquals(formatShortDate(iso, NOW), formatDate(iso));
  assertEquals(formatShortDate(new Date(2027, 0, 1, 12).toISOString(), NOW), "Jan 1, 2027");
});

Deno.test("formatShortDate: missing or invalid dates give null", () => {
  assertEquals(formatShortDate(undefined, NOW), null);
  assertEquals(formatShortDate(null, NOW), null);
  assertEquals(formatShortDate("", NOW), null);
  assertEquals(formatShortDate("not a date", NOW), null);
});
