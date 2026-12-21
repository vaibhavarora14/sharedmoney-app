import { assertEquals } from "jsr:@std/assert@1";
import {
  isSoloGuardActive,
  mergeLoadedSoloAdds,
  type SoloGuardInput,
  soloNoticeColors,
  tintSurface,
} from "./soloGuard.ts";

const ME = "participant-me";
const ASHA = "participant-asha";

const soloNewBill: SoloGuardInput = {
  isEditing: false,
  splitParticipantIds: [ME],
  payerParticipantIds: [ME],
  currentParticipantId: ME,
};

Deno.test("guard is active when only I am on a new bill and I paid", () => {
  assertEquals(isSoloGuardActive(soloNewBill), true);
});

Deno.test("duplicate IDs for me still count as one person", () => {
  assertEquals(
    isSoloGuardActive({ ...soloNewBill, splitParticipantIds: [ME, ME], payerParticipantIds: [ME, ""] }),
    true,
  );
});

Deno.test("always on: no flag decides the guard, only the bill does", () => {
  // The former solo_guard gate is gone; the input has no flag to turn it off.
  assertEquals("flagEnabled" in soloNewBill, false);
  assertEquals(isSoloGuardActive(soloNewBill), true);
});

Deno.test("edit mode means no guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, isEditing: true }), false);
});

Deno.test("another payer means no guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, payerParticipantIds: [ASHA] }), false);
  assertEquals(isSoloGuardActive({ ...soloNewBill, payerParticipantIds: [ME, ASHA] }), false);
});

Deno.test("no payer yet means no guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, payerParticipantIds: [] }), false);
});

Deno.test("two or more people on the split means no guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, splitParticipantIds: [ME, ASHA] }), false);
});

Deno.test("the one person on the split is someone else: no guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, splitParticipantIds: [ASHA] }), false);
});

Deno.test("nobody on the split keeps today's validation instead of the guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, splitParticipantIds: [] }), false);
});

Deno.test("unknown current participant means no guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, currentParticipantId: undefined }), false);
  assertEquals(isSoloGuardActive({ ...soloNewBill, currentParticipantId: null }), false);
});

Deno.test("an added person joins the split once they load, and the guard turns off", () => {
  const next = mergeLoadedSoloAdds([ME], [ASHA], [ME, ASHA]);
  assertEquals(next, { splitParticipantIds: [ME, ASHA], pendingIds: [], changed: true });
  assertEquals(isSoloGuardActive({ ...soloNewBill, splitParticipantIds: next.splitParticipantIds }), false);
});

Deno.test("an added person who has not loaded yet stays pending", () => {
  assertEquals(mergeLoadedSoloAdds([ME], [ASHA], [ME]), {
    splitParticipantIds: [ME],
    pendingIds: [ASHA],
    changed: false,
  });
});

Deno.test("dark notice is a low accent tint on the surface, not the saturated container", () => {
  assertEquals(tintSurface("#4C8DFF", "#17202A", 0.18), "#213450");
  const colors = {
    primary: "#4C8DFF",
    primaryContainer: "#183D98",
    onPrimaryContainer: "#E8EEFF",
    surface: "#17202A",
    onSurface: "#E6ECF3",
  };
  assertEquals(soloNoticeColors(colors, true), { background: "#213450", text: "#E6ECF3", icon: "#4C8DFF" });
  assertEquals(soloNoticeColors(colors, false), { background: "#183D98", text: "#E8EEFF", icon: "#4C8DFF" });
});
