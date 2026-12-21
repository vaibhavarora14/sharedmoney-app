import { assertEquals } from "jsr:@std/assert@1";
import { formatCurrency } from "./currency.ts";

Deno.test("formats INR with Indian grouping and only non-zero paise", () => {
  for (const [amount, expected] of [
    [420, "₹420"],
    [420.5, "₹420.50"],
    [420.05, "₹420.05"],
    [0.01, "₹0.01"],
    [100000, "₹1,00,000"],
    [120000, "₹1,20,000"],
    [10000000, "₹1,00,00,000"],
    [12345678.5, "₹1,23,45,678.50"],
    [-120000, "₹1,20,000"],
    [-420.5, "₹420.50"],
    [0, "₹0"],
    [-0, "₹0"],
    [420.004, "₹420"],
    [419.999, "₹420"],
    [420.506, "₹420.51"],
  ] as const) {
    assertEquals(formatCurrency(amount, "INR"), expected);
  }
});

Deno.test("INR formatting preserves string parsing and case-insensitive codes", () => {
  assertEquals(formatCurrency("120000.00", "inr"), "₹1,20,000");
  assertEquals(formatCurrency("-420.50", "INR"), "₹420.50");
});

Deno.test("preserves non-INR grouping, decimals and default currency", () => {
  assertEquals(formatCurrency(120000), "$120,000.00");
  assertEquals(formatCurrency(-420.5, "usd"), "$420.50");
  assertEquals(formatCurrency(0, "USD"), "$0.00");
  assertEquals(formatCurrency(12345678.5, "EUR"), "€12,345,678.50");
  assertEquals(formatCurrency(420, "GBP"), "£420.00");
  assertEquals(formatCurrency("invalid", "USD"), "$0.00");
});

Deno.test("formats Thai Baht with the baht symbol", () => {
  assertEquals(formatCurrency(1250.5, "THB"), "฿1,250.50");
});

Deno.test("formats zero-decimal currencies without cents", () => {
  assertEquals(formatCurrency(15000, "VND"), "₫15,000");
  assertEquals(formatCurrency(1200, "JPY"), "¥1,200");
});

Deno.test("falls back to the currency code for unknown symbols", () => {
  assertEquals(formatCurrency(20, "XYZ"), "XYZ20.00");
});
