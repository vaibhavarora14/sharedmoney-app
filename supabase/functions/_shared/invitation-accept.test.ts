import {
  acceptInvitationRefusal,
  INVITATION_NOT_ACCEPTABLE_MESSAGE,
} from "./invitation-accept.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "values differ"}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`,
    );
  }
}

Deno.test("accept: 42501 becomes a 403 with fixed copy", () => {
  const refusal = acceptInvitationRefusal({
    message: "Permission denied: this invitation cannot be accepted for this account",
    code: "42501",
  });
  assertEquals(refusal, {
    status: 403,
    code: "PERMISSION_DENIED",
    message: INVITATION_NOT_ACCEPTABLE_MESSAGE,
  });
});

Deno.test("accept: the database message is not passed on", () => {
  const refusal = acceptInvitationRefusal({ message: "any detail", code: "42501" });
  assertEquals(refusal?.message, INVITATION_NOT_ACCEPTABLE_MESSAGE);
});

Deno.test("accept: other errors keep the existing handling", () => {
  assertEquals(acceptInvitationRefusal(null), null);
  assertEquals(
    acceptInvitationRefusal({ message: "Invitation not found or expired", code: "P0001" }),
    null,
  );
  assertEquals(acceptInvitationRefusal({ message: "Invitation email mismatch" }), null);
});
