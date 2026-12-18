import { assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import { GROUP_LIST_EVEN_LABEL, groupListBalanceWords } from "./balanceRowLabels.ts";
import { BALANCE_ROW_LAYOUT, splitBalanceWords } from "./balanceRowLayout.ts";

Deno.test("splitBalanceWords keeps the label whole and the amount on its own", () => {
  assertEquals(splitBalanceWords("You're owed ₹12,345"), { label: "You're owed", amount: "₹12,345" });
  assertEquals(splitBalanceWords("You owe $1,234.50"), { label: "You owe", amount: "$1,234.50" });
});

Deno.test("splitBalanceWords leaves words without an amount whole", () => {
  for (const words of ["Mixed", "Settled", GROUP_LIST_EVEN_LABEL, "You owe", "You're owed", ""]) {
    assertEquals(splitBalanceWords(words), { label: words, amount: null });
  }
});

Deno.test("splitBalanceWords round-trips groupListBalanceWords", () => {
  for (const amount of [500, -500, 0]) {
    const words = groupListBalanceWords(amount, "₹500");
    const { label, amount: shown } = splitBalanceWords(words);
    assertEquals(shown ? `${label} ${shown}` : label, words);
    assertEquals(["You're owed", "You owe", GROUP_LIST_EVEN_LABEL].includes(label), true);
  }
});

Deno.test("balance row layout: name column keeps width, amounts capped at half, stack at large text", () => {
  assertEquals(BALANCE_ROW_LAYOUT.rowText.flex, 1);
  assertEquals(BALANCE_ROW_LAYOUT.rowText.minWidth, 0);
  assertEquals(BALANCE_ROW_LAYOUT.rowAmounts.flexShrink, 0);
  assertEquals(BALANCE_ROW_LAYOUT.rowAmounts.maxWidth, "50%");
  assertEquals(BALANCE_ROW_LAYOUT.rowBodyStacked.flexDirection, "column");
  assertEquals(BALANCE_ROW_LAYOUT.rowAmountsStacked.maxWidth, undefined);
});
