import { ApiError } from "../mobile/types/api.ts";
import {
  CONNECT_ALREADY_MESSAGE,
  CONNECT_MERGE_MESSAGE,
  CONNECT_SUCCESS_MESSAGE,
  resolveConnectDialogActions,
  resolveConnectErrorCopy,
} from "../mobile/utils/connectErrorCopy.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (actual !== expected) {
    throw new Error(
      message ??
        `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

const ctxEmailMember = {
  attemptedEmail: true,
  attemptedPhone: false,
  memberHasEmail: true,
  memberHasContact: true,
};

const ctxPhoneOnlyMember = {
  attemptedEmail: false,
  attemptedPhone: true,
  memberHasEmail: false,
  memberHasContact: true,
};

const ctxNoContact = {
  attemptedEmail: false,
  attemptedPhone: false,
  memberHasEmail: false,
  memberHasContact: false,
};

Deno.test("NO_ACCOUNT_FOR_EMAIL on an email member offers Cancel + Invite by email only (exact 2 buttons)", () => {
  const copy = resolveConnectErrorCopy(
    new ApiError("No SharedMoney account was found for this email yet.", {
      code: "NO_ACCOUNT_FOR_EMAIL",
      status: 404,
    }),
    ctxEmailMember,
  );
  assertEquals(copy.title, "No matching account");
  assertEquals(copy.nextStep.kind, "invite_email");
  assertEquals(copy.expected, true);

  const actions = resolveConnectDialogActions(copy);
  assertEquals(actions.length, 2);
  assertEquals(actions[0].kind, "cancel");
  assertEquals(actions[0].label, "Cancel");
  assertEquals(actions[1].kind, "invite_email");
  assertEquals(actions[1].label, "Invite by email");
});

Deno.test("NO_ACCOUNT_FOR_PHONE on a phone-only member offers Cancel + Edit contact only (exact 2 buttons)", () => {
  const copy = resolveConnectErrorCopy(
    new ApiError("No SharedMoney account was found for this phone number yet.", {
      code: "NO_ACCOUNT_FOR_PHONE",
      status: 404,
    }),
    ctxPhoneOnlyMember,
  );
  assertEquals(copy.nextStep.kind, "edit_contact");
  assertEquals(copy.expected, true);

  const actions = resolveConnectDialogActions(copy);
  assertEquals(actions.length, 2);
  assertEquals(actions[0].kind, "cancel");
  assertEquals(actions[0].label, "Cancel");
  assertEquals(actions[1].kind, "edit_contact");
  assertEquals(actions[1].label, "Edit contact");
});

Deno.test("NO_ACCOUNT_FOR_PHONE on a member with email still offers Invite by email (exact 2 buttons)", () => {
  const copy = resolveConnectErrorCopy(
    new ApiError("No SharedMoney account was found for this phone number yet.", {
      code: "NO_ACCOUNT_FOR_PHONE",
      status: 404,
    }),
    ctxEmailMember,
  );
  const actions = resolveConnectDialogActions(copy);
  assertEquals(actions.length, 2);
  assertEquals(actions[0].kind, "cancel");
  assertEquals(actions[1].kind, "invite_email");
  assertEquals(actions[1].label, "Invite by email");
});

Deno.test("MEMBER_MISSING_CONTACT nudges Edit contact first", () => {
  const copy = resolveConnectErrorCopy(
    new ApiError("Add an email or phone number for this person first.", {
      code: "MEMBER_MISSING_CONTACT",
      status: 400,
    }),
    ctxNoContact,
  );
  assertEquals(copy.nextStep.kind, "edit_contact");
  assertEquals(copy.expected, true);
});

Deno.test("INVALID_EMAIL and INVALID_PHONE route back to Edit contact with the server copy", () => {
  const invalidEmail = resolveConnectErrorCopy(
    new ApiError("Enter a valid email like name@example.com.", {
      code: "INVALID_EMAIL",
      status: 400,
    }),
    ctxEmailMember,
  );
  assertEquals(invalidEmail.nextStep.kind, "edit_contact");
  assertEquals(invalidEmail.message, "Enter a valid email like name@example.com.");

  const invalidPhone = resolveConnectErrorCopy(
    new ApiError("Enter a valid phone number with area code.", {
      code: "INVALID_PHONE",
      status: 400,
    }),
    ctxPhoneOnlyMember,
  );
  assertEquals(invalidPhone.nextStep.kind, "edit_contact");
});

Deno.test("ALREADY_CONNECTED surfaces the idempotent success copy and single OK button", () => {
  const copy = resolveConnectErrorCopy(
    new ApiError("This person is already connected to that account.", {
      code: "ALREADY_CONNECTED",
      status: 200,
    }),
    ctxEmailMember,
  );
  assertEquals(copy.message, CONNECT_ALREADY_MESSAGE);
  assertEquals(copy.nextStep.kind, "dismiss");
  assertEquals(copy.expected, true);
  const actions = resolveConnectDialogActions(copy);
  assertEquals(actions.length, 1);
  assertEquals(actions[0].kind, "dismiss");
  assertEquals(actions[0].label, "OK");
});

Deno.test("PHONE_IN_USE and EMAIL_IN_USE return 409 friendly copy", () => {
  const phoneConflict = resolveConnectErrorCopy(
    new ApiError("Another person in this group already has that phone number.", {
      code: "PHONE_IN_USE",
      status: 409,
    }),
    ctxPhoneOnlyMember,
  );
  assertEquals(phoneConflict.title, "Phone number in use");
  assertEquals(phoneConflict.expected, true);

  const emailConflict = resolveConnectErrorCopy(
    new ApiError("Another person in this group already has that email address.", {
      code: "EMAIL_IN_USE",
      status: 409,
    }),
    ctxEmailMember,
  );
  assertEquals(emailConflict.title, "Email in use");
});

Deno.test("Unknown 5xx stays reportable to Sentry (expected = false)", () => {
  const copy = resolveConnectErrorCopy(
    new ApiError("Internal server error", { code: "INTERNAL_ERROR", status: 500 }),
    ctxEmailMember,
  );
  assertEquals(copy.expected, false);
});

Deno.test("Network / timeout errors without a code are classified as expected", () => {
  const copy = resolveConnectErrorCopy(
    new Error("Network request failed"),
    ctxEmailMember,
  );
  assertEquals(copy.title, "Connection problem");
  assertEquals(copy.expected, true);

  const prodOffline = resolveConnectErrorCopy(
    new Error("Unable to connect. Check your internet connection and try again."),
    ctxEmailMember,
  );
  assertEquals(prodOffline.title, "Connection problem");
  assertEquals(prodOffline.expected, true);

  const prodTimeout = resolveConnectErrorCopy(
    new Error("Request timed out. Check your connection and try again."),
    ctxEmailMember,
  );
  assertEquals(prodTimeout.title, "Connection problem");
  assertEquals(prodTimeout.expected, true);
});

Deno.test("401 Unauthorized / Not authenticated / 429 / 426 map cleanly and do not page Sentry", () => {
  const unauthorized = resolveConnectErrorCopy(
    new Error("Unauthorized"),
    ctxEmailMember,
  );
  assertEquals(unauthorized.title, "Session expired");
  assertEquals(unauthorized.nextStep.kind, "retry_signin");
  assertEquals(unauthorized.expected, true);

  const notAuth = resolveConnectErrorCopy(
    new Error("Not authenticated"),
    ctxEmailMember,
  );
  assertEquals(notAuth.title, "Session expired");
  assertEquals(notAuth.expected, true);

  const rateLimited = resolveConnectErrorCopy(
    new Error("Too many requests. Please wait a moment and try again."),
    ctxEmailMember,
  );
  assertEquals(rateLimited.title, "Too many requests");
  assertEquals(rateLimited.expected, true);

  const upgrade = resolveConnectErrorCopy(
    new ApiError("UPGRADE_REQUIRED", { code: "UPGRADE_REQUIRED" }),
    ctxEmailMember,
  );
  assertEquals(upgrade.expected, true);
});

Deno.test("Permission denied and guest sign-in are expected user-facing failures", () => {
  const denied = resolveConnectErrorCopy(
    new ApiError("You must be an active group member to manage people", {
      code: "PERMISSION_DENIED",
      status: 403,
    }),
    ctxEmailMember,
  );
  assertEquals(denied.title, "No permission");
  assertEquals(denied.expected, true);

  const guest = resolveConnectErrorCopy(
    new ApiError("Sign in to continue", {
      code: "GUEST_SIGNIN_REQUIRED",
      status: 403,
    }),
    ctxEmailMember,
  );
  assertEquals(guest.title, "Sign in to continue");
  assertEquals(guest.nextStep.kind, "retry_signin");
  assertEquals(guest.expected, true);
});

Deno.test("Success copy constants stay stable so GroupDetailsScreen can map them", () => {
  // Guard against accidental copy drift — the screen uses these three strings
  // directly when building the success alert body.
  if (!CONNECT_SUCCESS_MESSAGE.includes("history is now connected")) {
    throw new Error("success copy regressed");
  }
  if (!CONNECT_MERGE_MESSAGE.includes("merged")) {
    throw new Error("merge copy regressed");
  }
});
