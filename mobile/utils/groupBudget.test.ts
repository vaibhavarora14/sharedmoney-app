import { assertEquals } from "jsr:@std/assert@1";
import {
  budgetAmountDraft,
  budgetAmountInputError,
  budgetBarFill,
  budgetPeriodLabel,
  budgetRemainingLine,
  type GroupBudgetStatus,
  parseBudgetAmountInput,
} from "./groupBudget.ts";

function status(overrides: Partial<GroupBudgetStatus>): GroupBudgetStatus {
  return {
    amount: 1000,
    currency: "USD",
    period: "total",
    period_key: "total",
    spent: 0,
    remaining: 1000,
    ratio: 0,
    level: "under",
    unconverted_currencies: [],
    ...overrides,
  };
}

Deno.test("budget amount input accepts grouping commas and up to 2 decimals", () => {
  assertEquals(parseBudgetAmountInput("50,000"), 50000);
  assertEquals(parseBudgetAmountInput(" 1250.5 "), 1250.5);
  assertEquals(parseBudgetAmountInput("0"), null);
  assertEquals(parseBudgetAmountInput("12.345"), null);
  assertEquals(parseBudgetAmountInput("abc"), null);
  assertEquals(parseBudgetAmountInput("-5"), null);
});

Deno.test("budget amount input explains what is wrong", () => {
  assertEquals(budgetAmountInputError(""), "Enter an amount");
  assertEquals(budgetAmountInputError("12.345"), "Use at most 2 decimal places");
  assertEquals(budgetAmountInputError("0"), "Enter an amount more than 0");
  assertEquals(budgetAmountInputError("2000000000"), "The limit can be at most ₹1,00,00,00,000");
  assertEquals(budgetAmountInputError("500"), null);
});

Deno.test("budget period label names the month for monthly budgets", () => {
  assertEquals(budgetPeriodLabel("monthly", "2026-12"), "December 2026");
  assertEquals(budgetPeriodLabel("total", "total"), "Whole group");
});

Deno.test("remaining line covers left, over and exactly used up", () => {
  assertEquals(budgetRemainingLine(status({ remaining: 0 })), "Budget used up");
  assertEquals(budgetRemainingLine(status({ remaining: -25 })).endsWith(" over"), true);
  assertEquals(budgetRemainingLine(status({ remaining: 400 })).endsWith(" left"), true);
});

Deno.test("bar fill is clamped between 0 and 1", () => {
  assertEquals(budgetBarFill(status({ ratio: 0.4 })), 0.4);
  assertEquals(budgetBarFill(status({ ratio: 1.6 })), 1);
  assertEquals(budgetBarFill(status({ ratio: -1 })), 0);
});

Deno.test("amount draft shows whole numbers plainly and keeps cents", () => {
  assertEquals(budgetAmountDraft(50000), "50000");
  assertEquals(budgetAmountDraft(1250.5), "1250.50");
  assertEquals(budgetAmountDraft(null), "");
});

Deno.test("S24b malformed grouping must not silently change a limit", () => {
  for (const raw of ["abc", "12.5.0", "1,2", "1 2", "50,00", "1e4", "0.1,2"]) {
    assertEquals(budgetAmountInputError(raw), "Enter a number, like 50000");
    assertEquals(parseBudgetAmountInput(raw), null);
  }
  assertEquals(parseBudgetAmountInput("1,00,00,00,000"), 1000000000);
  assertEquals(parseBudgetAmountInput("1,000,000.01"), 1000000.01);
});
