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

export interface ConnectCandidatesResult {
  candidates: ConnectIdentity[];
  error: null | {
    code: string;
    status: number;
    message: string;
  };
}

function validateEmailCandidate(email: string): ConnectIdentityResult {
  if (!isValidEmail(email)) {
    return {
      identity: null,
      error: {
        code: CONNECT_CODES.INVALID_EMAIL,
        status: 400,
        message: EMAIL_FORMAT_ERROR,
      },
    };
  }
  return { identity: { kind: "email", value: email }, error: null };
}

function validatePhoneCandidate(
  phone: string,
  countryCode?: string | null,
): ConnectIdentityResult {
  const normalized = normalizePhoneToE164(phone, countryCode);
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

/**
 * Picks the identifier(s) the connect action should resolve in priority order.
 * Caller-supplied values win over stored ones; when both email and phone are
 * present (for example after adding a phone to a dummy-email member via Edit
 * contact), email is tried first and phone acts as a fallback.
 */
export function resolveConnectCandidates(
  input: ConnectIdentityInput,
): ConnectCandidatesResult {
  const bodyEmail = (input.bodyEmail ?? "").trim().toLowerCase();
  const bodyPhone = (input.bodyPhone ?? "").trim();

  if (bodyEmail || bodyPhone) {
    const candidates: ConnectIdentity[] = [];
    if (bodyEmail) {
      const emailResult = validateEmailCandidate(bodyEmail);
      if (emailResult.error) return { candidates: [], error: emailResult.error };
      candidates.push(emailResult.identity!);
    }
    if (bodyPhone) {
      const phoneResult = validatePhoneCandidate(
        bodyPhone,
        input.bodyCountryCode,
      );
      if (phoneResult.error) return { candidates: [], error: phoneResult.error };
      candidates.push(phoneResult.identity!);
    }
    return { candidates, error: null };
  }

  const storedEmail = (input.storedEmail ?? "").trim().toLowerCase();
  const storedPhone = (input.storedPhone ?? "").trim();

  if (storedEmail || storedPhone) {
    const candidates: ConnectIdentity[] = [];
    if (storedEmail) {
      const emailResult = validateEmailCandidate(storedEmail);
      if (emailResult.error) return { candidates: [], error: emailResult.error };
      candidates.push(emailResult.identity!);
    }
    if (storedPhone) {
      const phoneResult = validatePhoneCandidate(storedPhone, null);
      if (phoneResult.error) return { candidates: [], error: phoneResult.error };
      candidates.push(phoneResult.identity!);
    }
    return { candidates, error: null };
  }

  return {
    candidates: [],
    error: {
      code: CONNECT_CODES.MEMBER_MISSING_CONTACT,
      status: 400,
      message: "Add an email or phone number for this person first.",
    },
  };
}

/**
 * Picks the primary identifier the connect action should resolve. Caller-supplied
 * value wins so the owner can retry with a corrected email/phone without
 * saving it first. Phone is preferred when only phone was sent.
 */
export function resolveConnectIdentity(
  input: ConnectIdentityInput,
): ConnectIdentityResult {
  const result = resolveConnectCandidates(input);
  if (result.error) {
    return { identity: null, error: result.error };
  }
  return { identity: result.candidates[0] ?? null, error: null };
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

export type PhoneInputNormalization =
  | { kind: "empty" }
  | { kind: "value"; value: string }
  | { kind: "invalid" };

/**
 * Normalizes an optional phone input from PATCH /participants/:id.
 * Missing (`undefined`) leaves stored phone untouched; `null` or blank clears it;
 * non-empty strings normalize to E.164 or return `"invalid"`.
 */
export function normalizeOptionalPhoneInput(
  phone: unknown,
  countryCode?: unknown,
): PhoneInputNormalization {
  if (phone === undefined) return { kind: "empty" };
  if (phone === null) return { kind: "value", value: "" };
  if (typeof phone !== "string") return { kind: "invalid" };
  const trimmed = phone.trim();
  if (trimmed.length === 0) return { kind: "value", value: "" };
  const country = typeof countryCode === "string" ? countryCode : null;
  const normalized = normalizePhoneToE164(trimmed, country);
  if (!normalized) return { kind: "invalid" };
  return { kind: "value", value: normalized };
}

/** Returns true for Postgres unique constraint violation (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { code?: string }).code === "23505";
}

/** Identifies which contact column conflicted on a Postgres 23505 error. */
export function uniqueViolationField(error: unknown): "email" | "phone" | null {
  if (!error || typeof error !== "object") return null;
  const message = String(
    (error as { message?: string }).message ?? "",
  ).toLowerCase();
  const details = String(
    (error as { details?: string }).details ?? "",
  ).toLowerCase();
  if (message.includes("phone") || details.includes("phone")) return "phone";
  if (message.includes("email") || details.includes("email")) return "email";
  return null;
}
