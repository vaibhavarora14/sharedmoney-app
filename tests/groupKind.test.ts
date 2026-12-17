import { assertEquals } from "jsr:@std/assert@1";
import {
  HIDDEN_LEDGER_KINDS,
  isHiddenLedger,
  normalizeGroupKind,
} from "../shared/groupKind.ts";

Deno.test("isHiddenLedger is true for direct and one-off ledgers only", () => {
  assertEquals(isHiddenLedger("direct"), true);
  assertEquals(isHiddenLedger("oneoff"), true);
  assertEquals(isHiddenLedger("standard"), false);
  assertEquals(isHiddenLedger(undefined), false);
  assertEquals(isHiddenLedger(null), false);
  assertEquals(isHiddenLedger("something-new"), false);
  assertEquals([...HIDDEN_LEDGER_KINDS].sort(), ["direct", "oneoff"]);
});

Deno.test("normalizeGroupKind keeps known kinds and treats others as standard", () => {
  assertEquals(normalizeGroupKind("direct"), "direct");
  assertEquals(normalizeGroupKind("oneoff"), "oneoff");
  assertEquals(normalizeGroupKind("standard"), "standard");
  assertEquals(normalizeGroupKind(undefined), "standard");
  assertEquals(normalizeGroupKind(null), "standard");
  assertEquals(normalizeGroupKind("other"), "standard");
});
