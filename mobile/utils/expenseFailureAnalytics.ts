/**
 * Pure error-parsing, step mapping, and non-PII property builders for
 * `expense_save_failed` (PostHog project 563625). No RN / SDK imports so Deno
 * unit tests can cover them.
 *
 * Never emit raw error messages, `details`, SQL, emails, names, amounts,
 * descriptions, group IDs, or participant IDs in these properties.
 */

/**
 * Where a failed expense or settlement mutation stopped. Small and stable on
 * purpose; every value is decided from what the client can actually observe:
 *
 * - `validate`       Save was pressed but the form blocked it and showed an
 *                    inline error (TransactionFormScreen `validateForm`). No
 *                    request was sent. `error_code` names the first invalid
 *                    field (see `ExpenseValidationErrorCode`).
 * - `request`        No HTTP response came back: fetch threw (offline, DNS,
 *                    connection reset), the 15 s timeout aborted it, or there
 *                    was no session / API URL so the request was never sent.
 *                    The error carries no `status`.
 * - `edge_fn`        The transactions or settlements Edge Function (or the
 *                    Supabase gateway in front of it) answered with a
 *                    non-2xx status and the code is not a known database-write
 *                    code. Covers 4xx
 *                    (`VALIDATION_ERROR`, `PERMISSION_DENIED`, `NOT_FOUND`,
 *                    guest caps, 401, 426, 429) and 5xx without a DB code
 *                    (`INTERNAL_ERROR`, gateway 502/503/504 with no JSON body).
 * - `db`             Non-2xx with a known split/payer write or SQL constraint
 *                    code. Generic server codes cannot identify a DB failure.
 * - `response_parse` The function answered 2xx but the body could not be
 *                    read as JSON. The save may have landed server-side.
 */
type ExpenseSaveStep = "validate" | "request" | "edge_fn" | "db" | "response_parse";

/** Expense create/edit/delete and settlement mutations share one event. */
export type ExpenseSaveOperation =
  | "create"
  | "edit"
  | "delete"
  | "settle_create"
  | "settle_edit"
  | "settle_delete";

/**
 * Client validation codes for `step=validate`, one per form field that can
 * block Save. Field names only, never the entered values.
 */
export type ExpenseValidationErrorCode =
  | "DESCRIPTION_INVALID"
  | "AMOUNT_INVALID"
  | "DATE_INVALID"
  | "PAYERS_INVALID"
  | "SPLITS_INVALID";

export interface ParsedApiErrorBody {
  error?: string;
  message?: string;
  details?: string;
  code?: string;
}

export type ApiErrorWithMetadata = Error & {
  status?: number;
  code?: string;
};

export interface ExpenseSaveRuntime {
  appVersion: string;
  platform: string;
  /** expo-updates update id (UUID of the JS bundle), native only. */
  updateId?: string | null;
  /** expo-updates: true when running the bundle embedded in the binary. */
  isEmbeddedLaunch?: boolean | null;
  /** expo-updates runtime version of the native binary, native only. */
  runtimeVersion?: string | null;
}

export interface ExpenseSaveFailedProperties {
  step: ExpenseSaveStep;
  operation: ExpenseSaveOperation;
  error_code?: string;
  http_status?: number;
  app_version: string;
  platform: string;
  update_id?: string;
  is_embedded_launch?: boolean;
  runtime_version?: string;
  [key: string]: string | number | boolean | undefined;
}

const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Postgres SQLSTATE: five digits / uppercase letters with at least one digit. */
const SQLSTATE_CODE = /^(?=.*\d)[0-9A-Z]{5}$/;

/**
 * Codes the transactions Edge Function returns only after a Postgres write
 * failed. Keep in sync with supabase/functions/transactions/index.ts.
 */
const DB_WRITE_ERROR_CODES = new Set([
  "TRANSACTION_SPLIT_ERROR",
  "TRANSACTION_PAYER_ERROR",
  "23502", // NOT NULL violation
  "23503", // Foreign key violation
  "23505", // Unique violation
  "23514", // Check violation
  "23P01", // Exclusion violation
]);

// The API parser serves UI and control flow too. Analytics only sends known
// codes because a server value shaped like an uppercase code could be user data.
const REPORTABLE_API_ERROR_CODES = new Set([
  ...DB_WRITE_ERROR_CODES,
  "AUTH_ERROR",
  "GUEST_EXPENSE_CAP",
  "GUEST_GROUP_CAP",
  "GUEST_SIGNIN_REQUIRED",
  "INTERNAL_ERROR",
  "METHOD_NOT_ALLOWED",
  "NOT_FOUND",
  "PERMISSION_DENIED",
  "RATE_LIMIT",
  "UNKNOWN_ERROR",
  "UPGRADE_REQUIRED",
  "VALIDATION_ERROR",
]);

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isObjectLike(value: unknown): value is object {
  return (
    value !== null && (typeof value === "object" || typeof value === "function")
  );
}

/**
 * Keep structured uppercase server error codes (e.g. `TRANSACTION_PAYER_ERROR`)
 * and Postgres SQLSTATE codes (e.g. `23505`); drop arbitrary text that could
 * contain PII or noise.
 */
export function resolveSafeErrorCode(rawCode: unknown): string | undefined {
  const trimmed = readNonEmptyString(rawCode);
  if (!trimmed) return undefined;
  return SAFE_ERROR_CODE.test(trimmed) || SQLSTATE_CODE.test(trimmed)
    ? trimmed
    : undefined;
}

export function normalizeHttpStatus(rawStatus: unknown): number | undefined {
  if (typeof rawStatus !== "number" || !Number.isInteger(rawStatus)) {
    return undefined;
  }
  return rawStatus >= 100 && rawStatus <= 599 ? rawStatus : undefined;
}

export function parseApiErrorBody(
  rawText: string | null | undefined,
): ParsedApiErrorBody | null {
  if (typeof rawText !== "string") return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  const error = readNonEmptyString(record.error);
  const message = readNonEmptyString(record.message);
  const details = readNonEmptyString(record.details);
  const code = resolveSafeErrorCode(record.code);

  if (!error && !message && !details && !code) {
    return null;
  }

  return {
    ...(error ? { error } : {}),
    ...(message ? { message } : {}),
    ...(details ? { details } : {}),
    ...(code ? { code } : {}),
  };
}

export function attachApiErrorMetadata<T extends Error>(
  error: T,
  metadata: { status?: unknown; code?: unknown },
): T & ApiErrorWithMetadata {
  const target = error as T & ApiErrorWithMetadata;
  const status = normalizeHttpStatus(metadata.status);
  const code = resolveSafeErrorCode(metadata.code);
  if (status !== undefined) {
    target.status = status;
  }
  if (code !== undefined) {
    target.code = code;
  }
  return target;
}

export interface ErrorResponseLike {
  status: number;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}

export async function createTransactionResponseError(
  response: ErrorResponseLike,
  fallbackMessage: string,
): Promise<ApiErrorWithMetadata> {
  let body: ParsedApiErrorBody | null = null;

  if (typeof response.text === "function") {
    try {
      const rawText = await response.text();
      body = parseApiErrorBody(rawText);
    } catch {
      body = null;
    }
  } else if (typeof response.json === "function") {
    try {
      const rawJson = await response.json();
      body = rawJson && typeof rawJson === "object"
        ? parseApiErrorBody(JSON.stringify(rawJson))
        : null;
    } catch {
      body = null;
    }
  }

  const message = body?.error || body?.message || fallbackMessage;
  return attachApiErrorMetadata(new Error(message), {
    status: response.status,
    code: body?.code,
  });
}

class TransactionResponseParseError extends Error {
  constructor(readonly status: number, error: unknown) {
    super(error instanceof Error
      ? error.message
      : "An unexpected error occurred. Please try again.");
  }
}

/**
 * Keep the decoder's message for the caller and mark the error for analytics.
 */
export async function readTransactionResponseJson<T>(
  response: { status: number; json: () => Promise<T> },
): Promise<T> {
  try {
    return await response.json();
  } catch (error) {
    throw new TransactionResponseParseError(response.status, error);
  }
}

function resolveExpenseSaveStep(
  errorCode: string | undefined,
  httpStatus: number | undefined,
  responseParseFailed: boolean,
): Exclude<ExpenseSaveStep, "validate"> {
  if (responseParseFailed) return "response_parse";
  if (httpStatus === undefined) return "request";
  return errorCode && DB_WRITE_ERROR_CODES.has(errorCode) ? "db" : "edge_fn";
}

export function buildExpenseSaveFailedProperties(args: {
  operation: ExpenseSaveOperation;
  runtime: ExpenseSaveRuntime;
} & ({ errorCode: ExpenseValidationErrorCode } | { error: unknown })): ExpenseSaveFailedProperties {
  const isValidationFailure = "errorCode" in args;
  const error = isValidationFailure ? undefined : args.error;
  const record = isObjectLike(error)
    ? (error as { status?: unknown; code?: unknown })
    : undefined;
  const code = resolveSafeErrorCode(record?.code);
  const httpStatus = normalizeHttpStatus(record?.status);
  const apiErrorCode = code && REPORTABLE_API_ERROR_CODES.has(code) ? code : undefined;
  const errorCode = isValidationFailure ? args.errorCode : apiErrorCode;
  const step = isValidationFailure
    ? "validate"
    : resolveExpenseSaveStep(errorCode, httpStatus, error instanceof TransactionResponseParseError);

  const { runtime } = args;
  const updateId = readNonEmptyString(runtime.updateId);
  const runtimeVersion = readNonEmptyString(runtime.runtimeVersion);

  return {
    step,
    operation: args.operation,
    ...(errorCode || httpStatus === undefined
      ? { error_code: errorCode ?? "REQUEST_FAILED" }
      : {}),
    ...(httpStatus !== undefined ? { http_status: httpStatus } : {}),
    app_version: runtime.appVersion,
    platform: runtime.platform,
    ...(updateId ? { update_id: updateId } : {}),
    ...(typeof runtime.isEmbeddedLaunch === "boolean"
      ? { is_embedded_launch: runtime.isEmbeddedLaunch }
      : {}),
    ...(runtimeVersion ? { runtime_version: runtimeVersion } : {}),
  };
}

/**
 * Shared mutation onError path: restore optimistic state first, then report
 * once. Reporting is isolated so a telemetry failure cannot mask the original
 * mutation error or prevent the caller's normal error handling.
 */
export function runMutationFailureEffects(args: {
  operation: ExpenseSaveOperation;
  error: unknown;
  rollback: () => void;
  report: (operation: ExpenseSaveOperation, error: unknown) => void;
}): void {
  args.rollback();
  try {
    args.report(args.operation, args.error);
  } catch {
    // Failure telemetry must never alter mutation behavior.
  }
}
