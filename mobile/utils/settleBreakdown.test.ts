import { assertEquals } from "jsr:@std/assert@1";
import { BREAKDOWN_MINUS, formatSettleBreakdown } from "./settleBreakdown.ts";

const M = BREAKDOWN_MINUS;
const part = (currency: string, original: number) => ({ currency, original });

Deno.test("formatSettleBreakdown: minus sign is U+2212", () => {
  assertEquals(M, "−");
});

Deno.test("formatSettleBreakdown: same direction joins with +", () => {
  assertEquals(formatSettleBreakdown([part("INR", 2000), part("USD", 40)], 5400), "₹2,000 + $40");
  // You owe them in both: still "+", amounts unsigned.
  assertEquals(formatSettleBreakdown([part("INR", -2000), part("USD", -40)], -5400), "₹2,000 + $40");
});

Deno.test("formatSettleBreakdown: opposite directions sign each part against the headline", () => {
  // They owe you ₹5,000, you owe them $40; headline: they owe you.
  assertEquals(formatSettleBreakdown([part("INR", 5000), part("USD", -40)], 1600), `₹5,000 ${M} $40`);
  // You owe them ₹2,000, they owe you $40; headline: you owe them.
  assertEquals(formatSettleBreakdown([part("INR", -5000), part("USD", 40)], -1600), `₹5,000 ${M} $40`);
});

Deno.test("formatSettleBreakdown: a part against the headline never leads the line", () => {
  // They owe you ₹1,000, you owe them $40 (₹3,400); headline: you owe them ₹2,400.
  assertEquals(formatSettleBreakdown([part("INR", 1000), part("USD", -40)], -2400), `$40 ${M} ₹1,000`);
});

Deno.test("formatSettleBreakdown: three currencies, mixed", () => {
  assertEquals(
    formatSettleBreakdown([part("INR", 2000), part("USD", -10), part("EUR", 10)], 2850),
    `₹2,000 + €10 ${M} $10`,
  );
  assertEquals(
    formatSettleBreakdown([part("INR", -2000), part("USD", 10), part("EUR", -10)], -2850),
    `₹2,000 + €10 ${M} $10`,
  );
});

Deno.test("formatSettleBreakdown: no .00 on whole amounts, real decimals kept", () => {
  assertEquals(formatSettleBreakdown([part("INR", 2000), part("USD", 40)], 1), "₹2,000 + $40");
  assertEquals(formatSettleBreakdown([part("INR", 2000.5), part("USD", 40.5)], 1), "₹2,000.50 + $40.50");
  assertEquals(formatSettleBreakdown([part("INR", 431.2), part("USD", -0.75)], 1), `₹431.20 ${M} $0.75`);
});

Deno.test("formatSettleBreakdown: immaterial parts are skipped; nothing left is empty", () => {
  assertEquals(formatSettleBreakdown([part("INR", 2000), part("USD", 0.004)], 1), "₹2,000");
  assertEquals(formatSettleBreakdown([part("INR", 0.001)], 1), "");
  assertEquals(formatSettleBreakdown([], 0), "");
});
