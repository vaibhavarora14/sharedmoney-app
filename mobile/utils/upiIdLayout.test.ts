import { assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import { formatPayeeUpiLine } from "./upi.ts";
import {
  payeeUpiLineParts,
  payeeUpiLinePieces,
  shouldStackUpiQr,
  splitUpiIdAtHandle,
  UPI_QR_STACK_BELOW_WIDTH,
} from "./upiIdLayout.ts";

Deno.test("splitUpiIdAtHandle breaks only before @", () => {
  assertEquals(splitUpiIdAtHandle("rohan.v@okaxis"), ["rohan.v", "@okaxis"]);
  assertEquals(splitUpiIdAtHandle("maya@okhdfc"), ["maya", "@okhdfc"]);
});

Deno.test("splitUpiIdAtHandle keeps an ID without a usable @ whole", () => {
  assertEquals(splitUpiIdAtHandle("9876543210"), ["9876543210"]);
  assertEquals(splitUpiIdAtHandle("@okaxis"), ["@okaxis"], "leading @: nothing before it");
  assertEquals(splitUpiIdAtHandle("rohan@"), ["rohan@"], "trailing @: no lone @ line");
  assertEquals(splitUpiIdAtHandle("@"), ["@"]);
});

Deno.test("splitUpiIdAtHandle with several @ breaks before the last (the handle)", () => {
  assertEquals(splitUpiIdAtHandle("a@b@okaxis"), ["a@b", "@okaxis"]);
});

Deno.test("splitUpiIdAtHandle: empty gives no pieces; pieces always join back", () => {
  assertEquals(splitUpiIdAtHandle(""), []);
  for (const id of ["rohan.v@okaxis", "a@b@c", "@x", "x@", "plain", "a.b-c_d@ybl"]) {
    assertEquals(splitUpiIdAtHandle(id).join(""), id);
  }
});

Deno.test("QR stacks below 360 px and at large text; 360 and 393 stay side by side", () => {
  assertEquals(UPI_QR_STACK_BELOW_WIDTH, 360);
  assertEquals(shouldStackUpiQr(320), true);
  assertEquals(shouldStackUpiQr(359), true);
  assertEquals(shouldStackUpiQr(360), false);
  assertEquals(shouldStackUpiQr(393), false);
  assertEquals(shouldStackUpiQr(1280), false);
  assertEquals(shouldStackUpiQr(393, 1), false);
  assertEquals(shouldStackUpiQr(393, 1.3), true);
});

Deno.test("payee line pieces keep formatPayeeUpiLine wording", () => {
  for (const [name, id] of [["Maya", "maya@okhdfc"], ["", "x@ybl"], ["Rohan Verma", "plainid"]]) {
    const parts = payeeUpiLineParts(name, id);
    assertEquals(parts.prefix.endsWith(" "), true, "no-break space survives at the end of a flex item");
    assertEquals(
      payeeUpiLinePieces(parts).join("").replace(/ /g, " "),
      formatPayeeUpiLine(name, id),
    );
  }
  assertEquals(
    payeeUpiLinePieces(payeeUpiLineParts("Maya", "maya@okhdfc")),
    ["To Maya \u00B7\u00A0", "maya", "@okhdfc"],
  );
});
