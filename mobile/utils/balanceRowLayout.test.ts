import { assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import { BALANCE_ROW_LAYOUT } from "./balanceRowLayout.ts";

Deno.test("balance row layout: name column keeps width, amounts capped at half, stack at large text", () => {
  assertEquals(BALANCE_ROW_LAYOUT.rowText.flex, 1);
  assertEquals(BALANCE_ROW_LAYOUT.rowText.minWidth, 0);
  assertEquals(BALANCE_ROW_LAYOUT.rowAmounts.flexShrink, 0);
  assertEquals(BALANCE_ROW_LAYOUT.rowAmounts.maxWidth, "50%");
  assertEquals(BALANCE_ROW_LAYOUT.rowBodyStacked.flexDirection, "column");
  assertEquals(BALANCE_ROW_LAYOUT.rowAmountsStacked.maxWidth, undefined);
});
