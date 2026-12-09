/**
 * Maps stable server codes returned by `/participants/:id/connect` and the
 * related PATCH to the copy and next-step actions the People overflow flow
 * shows the owner. Keep in sync with
 * `supabase/functions/_shared/connect-identity.ts` `CONNECT_CODES`.
 */

import { errorCode, errorStatus } from "../types/api";
import { isSessionExpiredError } from "./errorMessages";
import { isBenignConnectivityError } from "./networkErrors";

export type ConnectNextStepKind =
  | "dismiss"
  | "edit_contact"
  | "invite_email"
  | "retry_signin";

export type ConnectDialogActionKind =
  | "cancel"
  | "dismiss"
  | "edit_contact"
  | "invite_email";

export interface ConnectDialogAction {
  kind: ConnectDialogActionKind;
  label: string;
}

export interface ConnectNextStep {
  kind: ConnectNextStepKind;
  /** Label shown on the action button. */
  label: string;
}

export interface ConnectResultCopy {
  /** Dialog / alert title. */
  title: string;
  /** Message body, free of PII. */
  message: string;
  /** Primary action for the owner, in addition to a dismiss button. */
  nextStep: ConnectNextStep;
  /**
   * When true the error is expected: the caller may skip Sentry reporting so
   * the "no account for this email" path (#646) no longer floods REACT-NATIVE-22.
   */
  expected: boolean;
}

export interface ConnectAttemptContext {
  /** True when the request body carried `email`. */
  attemptedEmail: boolean;
  /** True when the request body carried `phone`. */
  attemptedPhone: boolean;
  /** Does the member row have an email the owner can Invite with? */
  memberHasEmail: boolean;
  /** Does the member row have any contact at all (email or phone)? */
  memberHasContact: boolean;
}

export const CONNECT_SUCCESS_TITLE = "Connected";
export const CONNECT_SUCCESS_MESSAGE =
  "Their history is now connected to their account.";
export const CONNECT_MERGE_MESSAGE =
  "Their history was merged into their existing account in this group.";
export const CONNECT_ALREADY_MESSAGE =
  "This person is already connected to that account.";

function noAccountMessage(kind: "email" | "phone"): string {
  return kind === "email"
    ? "We didn't find a SharedMoney account for that email yet."
    : "We didn't find a SharedMoney account for that phone number yet.";
}

function inviteOrEditNextStep(
  context: ConnectAttemptContext,
): ConnectNextStep {
  if (context.memberHasEmail) {
    return { kind: "invite_email", label: "Invite by email" };
  }
  return { kind: "edit_contact", label: "Edit contact" };
}

export function resolveConnectErrorCopy(
  error: unknown,
  context: ConnectAttemptContext,
): ConnectResultCopy {
  const code = errorCode(error);
  const status = errorStatus(error);
  const message = error instanceof Error ? error.message : "";

  switch (code) {
    case "MEMBER_MISSING_CONTACT":
      return {
        title: "Add a contact first",
        message:
          "This person has no email or phone yet. Edit their contact so you can connect their account.",
        nextStep: { kind: "edit_contact", label: "Edit contact" },
        expected: true,
      };

    case "INVALID_EMAIL":
      return {
        title: "Invalid email",
        message: message ||
          "Enter a valid email like name@example.com and try again.",
        nextStep: { kind: "edit_contact", label: "Edit contact" },
        expected: true,
      };

    case "INVALID_PHONE":
      return {
        title: "Invalid phone number",
        message: message ||
          "Enter a valid phone number with its country code.",
        nextStep: { kind: "edit_contact", label: "Edit contact" },
        expected: true,
      };

    case "NO_ACCOUNT_FOR_EMAIL":
      return {
        title: "No matching account",
        message: noAccountMessage("email"),
        nextStep: inviteOrEditNextStep(context),
        expected: true,
      };

    case "NO_ACCOUNT_FOR_PHONE":
      return {
        title: "No matching account",
        message: noAccountMessage("phone"),
        nextStep: inviteOrEditNextStep(context),
        expected: true,
      };

    case "ALREADY_CONNECTED":
      return {
        title: "Already connected",
        message: CONNECT_ALREADY_MESSAGE,
        nextStep: { kind: "dismiss", label: "OK" },
        expected: true,
      };

    case "EMAIL_IN_USE":
      return {
        title: "Email in use",
        message: message ||
          "Another person in this group already has that email address.",
        nextStep: { kind: "edit_contact", label: "Edit contact" },
        expected: true,
      };

    case "PHONE_IN_USE":
      return {
        title: "Phone number in use",
        message: message ||
          "Another person in this group already has that phone number.",
        nextStep: { kind: "edit_contact", label: "Edit contact" },
        expected: true,
      };

    case "PERMISSION_DENIED":
      return {
        title: "No permission",
        message: message ||
          "You do not have permission to change this person's account.",
        nextStep: { kind: "dismiss", label: "OK" },
        expected: true,
      };

    case "GUEST_SIGNIN_REQUIRED":
      return {
        title: "Sign in to continue",
        message: message || "Sign in to connect accounts in this group.",
        nextStep: { kind: "retry_signin", label: "Sign in" },
        expected: true,
      };

    case "AUTH_ERROR":
      return {
        title: "Session expired",
        message: "Your session has expired. Please sign in again.",
        nextStep: { kind: "retry_signin", label: "Sign in" },
        expected: true,
      };

    case "UPGRADE_REQUIRED":
      return {
        title: "Update required",
        message: "Please update your app to continue.",
        nextStep: { kind: "dismiss", label: "OK" },
        expected: true,
      };

    case "RATE_LIMIT":
      return {
        title: "Too many requests",
        message:
          "Too many requests. Please wait a moment and try again.",
        nextStep: { kind: "dismiss", label: "OK" },
        expected: true,
      };
  }

  if (isSessionExpiredError(error)) {
    return {
      title: "Session expired",
      message: "Your session has expired. Please sign in again.",
      nextStep: { kind: "retry_signin", label: "Sign in" },
      expected: true,
    };
  }

  // Network / timeout (fetchWithAuth throws prod/dev connectivity Errors without ApiError).
  const lower = message.toLowerCase();
  if (
    isBenignConnectivityError(error) ||
    lower.includes("network") ||
    lower.includes("timeout")
  ) {
    return {
      title: "Connection problem",
      message:
        "Couldn't reach SharedMoney. Check your connection and try again.",
      nextStep: { kind: "dismiss", label: "OK" },
      expected: true,
    };
  }

  if (lower.includes("too many requests") || lower.includes("rate limit")) {
    return {
      title: "Too many requests",
      message: "Too many requests. Please wait a moment and try again.",
      nextStep: { kind: "dismiss", label: "OK" },
      expected: true,
    };
  }

  // Everything else (5xx, unexpected shape) stays reported to Sentry so bugs
  // keep triggering alerts; show generic copy here.
  return {
    title: "Couldn't connect account",
    message: message || "Something went wrong. Please try again.",
    nextStep: { kind: "dismiss", label: "OK" },
    expected: status !== undefined && status < 500,
  };
}

/**
 * Resolves the exact dialog action list for both native `ConnectResultDialog`
 * and web `confirmDialog`. Follow-up dialogs always show exactly two actions:
 * Cancel plus the single next step (`Invite by email` when the member has an
 * email, otherwise `Edit contact`).
 */
export function resolveConnectDialogActions(
  copy: ConnectResultCopy,
  capabilities: {
    canEditContact?: boolean;
    canInviteEmail?: boolean;
  } = { canEditContact: true, canInviteEmail: true },
): ConnectDialogAction[] {
  if (
    copy.nextStep.kind === "edit_contact" &&
    capabilities.canEditContact !== false
  ) {
    return [
      { kind: "cancel", label: "Cancel" },
      { kind: "edit_contact", label: copy.nextStep.label },
    ];
  }
  if (
    copy.nextStep.kind === "invite_email" &&
    capabilities.canInviteEmail !== false
  ) {
    return [
      { kind: "cancel", label: "Cancel" },
      { kind: "invite_email", label: copy.nextStep.label },
    ];
  }
  return [{ kind: "dismiss", label: "OK" }];
}
