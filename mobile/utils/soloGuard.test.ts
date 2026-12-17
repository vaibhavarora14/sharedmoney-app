import { assertEquals } from "jsr:@std/assert@1";
import { isSoloGuardActive, type SoloGuardInput } from "./soloGuard.ts";

const ME = "participant-me";
const ASHA = "participant-asha";

const soloNewBill: SoloGuardInput = {
  flagEnabled: true,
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

Deno.test("flag off means no guard", () => {
  assertEquals(isSoloGuardActive({ ...soloNewBill, flagEnabled: false }), false);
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
