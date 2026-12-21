import { assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import { formatDayMonthYear, formatShortDate } from "./date.ts";

// Local-time dates at midday, so the test does not depend on the time zone.
const NOW = new Date(2026, 11, 18, 12);

Deno.test("formatShortDate: day first, no year in the current year (#741, #749)", () => {
  assertEquals(formatShortDate(new Date(2026, 11, 18, 12).toISOString(), NOW), "18 Dec");
  assertEquals(formatShortDate(new Date(2026, 0, 2, 12).toISOString(), NOW), "2 Jan");
});

Deno.test("formatShortDate: single-digit days have no leading zero", () => {
  assertEquals(formatShortDate(new Date(2026, 4, 5, 12).toISOString(), NOW), "5 May");
  assertEquals(formatShortDate(new Date(2025, 8, 9, 12).toISOString(), NOW), "9 Sep 2025");
});

Deno.test("formatShortDate: another year adds the year after the month", () => {
  assertEquals(formatShortDate(new Date(2025, 11, 18, 12).toISOString(), NOW), "18 Dec 2025");
  assertEquals(formatShortDate(new Date(2027, 0, 1, 12).toISOString(), NOW), "1 Jan 2027");
});

Deno.test("formatShortDate: missing or invalid dates give null", () => {
  assertEquals(formatShortDate(undefined, NOW), null);
  assertEquals(formatShortDate(null, NOW), null);
  assertEquals(formatShortDate("", NOW), null);
  assertEquals(formatShortDate("not a date", NOW), null);
});

Deno.test("formatDayMonthYear: day-first full date, always with the year", () => {
  assertEquals(formatDayMonthYear(new Date(2026, 11, 18, 12).toISOString()), "18 Dec 2026");
  assertEquals(formatDayMonthYear(new Date(2025, 5, 3, 12).toISOString()), "3 Jun 2025");
  assertEquals(formatDayMonthYear(undefined), null);
  assertEquals(formatDayMonthYear(null), null);
  assertEquals(formatDayMonthYear(""), null);
  assertEquals(formatDayMonthYear("not a date"), null);
});
