import { assertEquals } from "jsr:@std/assert@1";
import {
  budgetAccessibilityLabel,
  budgetAmountDraft,
  budgetAmountInputError,
  budgetBarFill,
  budgetHasCurrencyConversion,
  budgetHeading,
  budgetMissingRateLine,
  budgetPeriodLabel,
  budgetRemainingLine,
  budgetSpentLine,
  budgetStatusText,
  budgetTone,
  computeGroupBudgetStatus,
  defaultBudgetCurrency,
  type GroupBudgetStatus,
  parseBudgetAmountInput,
} from "./groupBudget.ts";

function status(overrides: Partial<GroupBudgetStatus>): GroupBudgetStatus {
  return {
    amount: 200000,
    currency: "INR",
    period: "total",
    period_key: "total",
    spent: 0,
    remaining: 200000,
    ratio: 0,
    level: "under",
    unconverted_currencies: [],
    converted_currencies: [],
    ...overrides,
  };
}

const sameCurrencyOnly = (amount: number, from: string, to: string) => (from === to ? amount : null);
const NOW = new Date("2026-12-15T10:00:00Z");

function statusFor(spent: number, amount: number, period: "total" | "monthly" = "total") {
  return computeGroupBudgetStatus({ amount, currency: "INR", period }, { INR: spent }, sameCurrencyOnly, NOW);
}

Deno.test("amount input accepts grouping commas and up to 2 decimals", () => {
  assertEquals(parseBudgetAmountInput("50,000"), 50000);
  assertEquals(parseBudgetAmountInput("1,00,000"), 100000);
  assertEquals(parseBudgetAmountInput(" 1250.5 "), 1250.5);
  assertEquals(parseBudgetAmountInput("0"), null);
  assertEquals(parseBudgetAmountInput("12.345"), null);
  assertEquals(parseBudgetAmountInput("12.5.0"), null);
  assertEquals(parseBudgetAmountInput("abc"), null);
  assertEquals(parseBudgetAmountInput("-5"), null);
  assertEquals(parseBudgetAmountInput("1000000000"), 1000000000);
  assertEquals(parseBudgetAmountInput("1000000000.01"), null);
});

Deno.test("amount input errors use the spec copy", () => {
  assertEquals(budgetAmountInputError("", "INR"), "Enter an amount");
  assertEquals(budgetAmountInputError("   ", "INR"), "Enter an amount");
  assertEquals(budgetAmountInputError("0", "INR"), "Enter an amount more than 0");
  assertEquals(budgetAmountInputError("0.00", "INR"), "Enter an amount more than 0");
  assertEquals(budgetAmountInputError("abc", "INR"), "Enter a number, like 50000");
  assertEquals(budgetAmountInputError("12.5.0", "INR"), "Enter a number, like 50000");
  assertEquals(budgetAmountInputError("100.555", "INR"), "Use at most 2 decimal places");
  assertEquals(budgetAmountInputError("50,000", "INR"), null);
  assertEquals(budgetAmountInputError("500", "INR"), null);
});

Deno.test("the maximum is written in the chosen currency's format", () => {
  assertEquals(budgetAmountInputError("2000000000", "INR"), "The limit can be at most ₹1,00,00,00,000");
  assertEquals(budgetAmountInputError("2000000000", "USD"), "The limit can be at most $1,000,000,000.00");
});

Deno.test("heading names the month for monthly budgets", () => {
  assertEquals(budgetPeriodLabel("monthly", "2026-12"), "December 2026");
  assertEquals(budgetPeriodLabel("total", "total"), "Whole group");
  assertEquals(budgetHeading({ period: "monthly", period_key: "2026-12" }), "Budget · December 2026");
  assertEquals(budgetHeading({ period: "total", period_key: "total" }), "Budget");
});

Deno.test("status reads percent used rounded down, then Over budget only past the limit", () => {
  assertEquals(budgetStatusText(statusFor(400, 100000)), "0% used");
  assertEquals(budgetStatusText(statusFor(84300, 200000)), "42% used");
  assertEquals(budgetStatusText(statusFor(29, 100)), "29% used");
  assertEquals(budgetStatusText(statusFor(162500, 200000)), "81% used");
  assertEquals(budgetStatusText(statusFor(199999.99, 200000)), "99% used");
  assertEquals(budgetStatusText(statusFor(200000, 200000)), "100% used");
  assertEquals(budgetStatusText(statusFor(203500, 200000)), "Over budget");
});

Deno.test("tone is blue under 80%, amber from 80%, red from 100%", () => {
  assertEquals(budgetTone(statusFor(159999.99, 200000)), "normal");
  assertEquals(budgetTone(statusFor(160000, 200000)), "warning");
  assertEquals(budgetTone(statusFor(199999.99, 200000)), "warning");
  assertEquals(budgetTone(statusFor(200000, 200000)), "error");
  assertEquals(budgetTone(statusFor(203500, 200000)), "error");
});

Deno.test("amount lines cover left, exactly used up and over", () => {
  assertEquals(budgetSpentLine(statusFor(37600, 50000)), "₹37,600 of ₹50,000");
  assertEquals(budgetRemainingLine(statusFor(37600, 50000)), "₹12,400 left");
  assertEquals(budgetRemainingLine(statusFor(50000, 50000)), "Budget used up");
  assertEquals(budgetRemainingLine(statusFor(52300, 50000)), "₹2,300 over");
});

Deno.test("missing-rate line lists the currencies left out", () => {
  assertEquals(budgetMissingRateLine(status({})), null);
  assertEquals(
    budgetMissingRateLine(status({ unconverted_currencies: ["AED", "CHF"] })),
    "AED, CHF expenses aren't counted: no exchange rate to INR.",
  );
});

Deno.test("the card reads as one sentence, with the missing-rate line", () => {
  const over = statusFor(41250, 40000, "monthly");
  assertEquals(
    budgetAccessibilityLabel(over),
    "Budget, December 2026. Over budget. ₹41,250 of ₹40,000. ₹1,250 over.",
  );
  const missing = { ...statusFor(84300, 200000), unconverted_currencies: ["CHF"] };
  assertEquals(
    budgetAccessibilityLabel(missing),
    "Budget. 42% used. ₹84,300 of ₹2,00,000. ₹1,15,700 left. CHF expenses aren't counted: no exchange rate to INR.",
  );
});

Deno.test("bar fill is clamped and stays full past the limit", () => {
  assertEquals(budgetBarFill(status({ ratio: 0.4 })), 0.4);
  assertEquals(budgetBarFill(status({ ratio: 1.6, level: "over" })), 1);
  assertEquals(budgetBarFill(status({ ratio: 0.9999999, level: "full" })), 1);
  assertEquals(budgetBarFill(status({ ratio: -1 })), 0);
});

Deno.test("amount draft shows whole numbers plainly and keeps cents", () => {
  assertEquals(budgetAmountDraft(50000), "50000");
  assertEquals(budgetAmountDraft(1250.5), "1250.50");
  assertEquals(budgetAmountDraft(null), "");
});

Deno.test("new budgets start in the settlement currency, else the user's own", () => {
  assertEquals(defaultBudgetCurrency("eur", "INR", "USD"), "EUR");
  assertEquals(defaultBudgetCurrency(null, "inr", "USD"), "INR");
  assertEquals(defaultBudgetCurrency("", undefined, "USD"), "USD");
});

Deno.test("currency conversion flag follows the converted currencies", () => {
  assertEquals(budgetHasCurrencyConversion(status({ converted_currencies: ["USD"] })), true);
  assertEquals(budgetHasCurrencyConversion(status({})), false);
  assertEquals(budgetHasCurrencyConversion(null), false);
});
