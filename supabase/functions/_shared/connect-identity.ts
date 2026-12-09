import {
  EMAIL_FORMAT_ERROR,
  isValidEmail,
  normalizePhoneToE164,
  PHONE_FORMAT_ERROR,
} from "./validation.ts";

/** Stable machine codes the mobile and web clients map to copy + next steps. */
export const CONNECT_CODES = {
  MEMBER_MISSING_CONTACT: "MEMBER_MISSING_CONTACT",
  INVALID_EMAIL: "INVALID_EMAIL",
  INVALID_PHONE: "INVALID_PHONE",
  NO_ACCOUNT_FOR_EMAIL: "NO_ACCOUNT_FOR_EMAIL",
  NO_ACCOUNT_FOR_PHONE: "NO_ACCOUNT_FOR_PHONE",
  ALREADY_CONNECTED: "ALREADY_CONNECTED",
  EMAIL_IN_USE: "EMAIL_IN_USE",
  PHONE_IN_USE: "PHONE_IN_USE",
} as const;

export type ConnectIdentityKind = "email" | "phone";

export interface ConnectIdentity {
  kind: ConnectIdentityKind;
  value: string;
}

export interface ConnectIdentityInput {
  /** The email the caller typed in the Connect/Edit sheet. Trimmed; may be empty. */
  bodyEmail?: string | null;
  /** The phone the caller typed. May be national; we normalise below. */
  bodyPhone?: string | null;
  bodyCountryCode?: string | null;
  storedEmail?: string | null;
  storedPhone?: string | null;
}

export interface ConnectIdentityResult {
  identity: ConnectIdentity | null;
  /** Non-null when the caller sent something we could not use. */
  error: null | {
    code: string;
    status: number;
    message: string;
  };
}

/**
 * Picks the identifier the connect action should resolve. Caller-supplied
 * value wins so the owner can retry with a corrected email/phone without
 * saving it first. Phone is preferred when only phone was sent.
 */
export function resolveConnectIdentity(
  input: ConnectIdentityInput,
): ConnectIdentityResult {
  const bodyEmail = (input.bodyEmail ?? "").trim().toLowerCase();
  const bodyPhone = (input.bodyPhone ?? "").trim();

  if (bodyEmail) {
    if (!isValidEmail(bodyEmail)) {
      return {
        identity: null,
        error: {
          code: CONNECT_CODES.INVALID_EMAIL,
          status: 400,
          message: EMAIL_FORMAT_ERROR,
        },
      };
    }
    return { identity: { kind: "email", value: bodyEmail }, error: null };
  }

  if (bodyPhone) {
    const normalized = normalizePhoneToE164(bodyPhone, input.bodyCountryCode);
    if (!normalized) {
      return {
        identity: null,
        error: {
          code: CONNECT_CODES.INVALID_PHONE,
          status: 400,
          message: PHONE_FORMAT_ERROR,
        },
      };
    }
    return { identity: { kind: "phone", value: normalized }, error: null };
  }

  const storedEmail = (input.storedEmail ?? "").trim().toLowerCase();
  if (storedEmail) {
    if (!isValidEmail(storedEmail)) {
      return {
        identity: null,
        error: {
          code: CONNECT_CODES.INVALID_EMAIL,
          status: 400,
          message: EMAIL_FORMAT_ERROR,
        },
      };
    }
    return { identity: { kind: "email", value: storedEmail }, error: null };
  }

  const storedPhone = (input.storedPhone ?? "").trim();
  if (storedPhone) {
    const normalized = normalizePhoneToE164(storedPhone, null);
    if (!normalized) {
      return {
        identity: null,
        error: {
          code: CONNECT_CODES.INVALID_PHONE,
          status: 400,
          message: PHONE_FORMAT_ERROR,
        },
      };
    }
    return { identity: { kind: "phone", value: normalized }, error: null };
  }

  return {
    identity: null,
    error: {
      code: CONNECT_CODES.MEMBER_MISSING_CONTACT,
      status: 400,
      message: "Add an email or phone number for this person first.",
    },
  };
}

/**
 * Error code for a successful lookup that returned no auth user.
 * Same code is returned when a user_block hides the account — the client
 * shows the same neutral copy so the block is not revealed.
 */
export function noAccountCodeFor(kind: ConnectIdentityKind): string {
  return kind === "email"
    ? CONNECT_CODES.NO_ACCOUNT_FOR_EMAIL
    : CONNECT_CODES.NO_ACCOUNT_FOR_PHONE;
}
