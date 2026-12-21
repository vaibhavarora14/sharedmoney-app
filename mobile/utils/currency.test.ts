import { assertEquals } from "jsr:@std/assert@1";
import { formatCurrency, formatTotals } from "./currency.ts";

Deno.test("formatCurrency uses Indian grouping and omits zero paise for INR", () => {
  for (const [amount, expected] of [
    [420, "₹420"],
    [420.5, "₹420.50"],
    [420.05, "₹420.05"],
    [0.01, "₹0.01"],
    [1000, "₹1,000"],
    [100000, "₹1,00,000"],
    [120000, "₹1,20,000"],
    [10000000, "₹1,00,00,000"],
    [12345678.5, "₹1,23,45,678.50"],
    [-120000, "₹1,20,000"],
    [-420.5, "₹420.50"],
    [0, "₹0"],
    [-0, "₹0"],
  ] as const) {
    // The helper displays magnitudes; callers supply direction separately.
    assertEquals(formatCurrency(amount, "INR"), expected);
  }
});

Deno.test("formatCurrency retains two-decimal rounding before dropping INR .00", () => {
  assertEquals(formatCurrency(420.004, "INR"), "₹420");
  assertEquals(formatCurrency(419.999, "INR"), "₹420");
  assertEquals(formatCurrency(420.506, "INR"), "₹420.51");
});

Deno.test("formatCurrency accepts lowercase INR", () => {
  assertEquals(formatCurrency(120000, "inr"), "₹1,20,000");
});

Deno.test("formatCurrency preserves non-INR grouping, decimals and magnitudes", () => {
  for (const [currency, amount, expected] of [
    ["USD", 120000, "$120,000.00"],
    ["usd", -420.5, "$420.50"],
    ["USD", 0, "$0.00"],
    ["EUR", 12345678.5, "€12,345,678.50"],
    ["GBP", 420, "£420.00"],
    ["THB", 1250.5, "฿1,250.50"],
    ["JPY", 120000, "¥120,000"],
    ["KRW", 120000, "₩120,000"],
    ["VND", 15000, "₫15,000"],
    ["XYZ", 20, "XYZ20.00"],
  ] as const) {
    assertEquals(formatCurrency(amount, currency), expected);
  }
});

Deno.test("formatTotals uses the INR display rules alongside unchanged currencies", () => {
  assertEquals(formatTotals(new Map(), "INR"), "₹0");
  assertEquals(
    formatTotals(new Map([["INR", 120000], ["USD", 420]])),
    "₹1,20,000 + $420.00",
  );
});
