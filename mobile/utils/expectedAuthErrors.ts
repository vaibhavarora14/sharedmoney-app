const INVALID_CREDENTIALS_CODE = "invalid_credentials";
const INVALID_CREDENTIALS_MESSAGE = "invalid login credentials";

export const INVALID_CREDENTIALS_USER_MESSAGE =
  "That email and password don't match. Check them and try again.";

type SentryExceptionEvent = {
  exception?: { values?: Array<{ value?: string }> };
};

function isInvalidCredentialsMessage(message: unknown): boolean {
  return (
    typeof message === "string" &&
    message.trim().toLowerCase() === INVALID_CREDENTIALS_MESSAGE
  );
}

/**
 * True for a wrong email/password, which is a user mistake and not a bug.
 * Matches Supabase's AuthApiError by code, or by message for older responses.
 * See Sentry REACT-NATIVE-2N.
 */
export function isExpectedAuthError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    (typeof code === "string" &&
      code.toLowerCase() === INVALID_CREDENTIALS_CODE) ||
    isInvalidCredentialsMessage(message)
  );
}

/**
 * Safety net for Sentry beforeSend. Matches on the message alone, and only
 * when it is every exception in the event, so other errors still report.
 */
export function isExpectedAuthErrorEvent(event: unknown): boolean {
  const values = (event as SentryExceptionEvent | null)?.exception?.values;
  return (
    Array.isArray(values) &&
    values.length > 0 &&
    values.every((exception) => isInvalidCredentialsMessage(exception?.value))
  );
}
