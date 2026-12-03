import { isSessionExpiredError } from "./errorMessages";
import { isBenignConnectivityError } from "./networkErrors";
import { isUnequalSplit } from "./splits";

/**
 * Pure error-parsing and non-PII analytics property builders for
 * `expense_create_failed` and `expense_edit_failed` (PostHog project 563625).
 *
 * Never emit raw error messages, `details`, SQL, emails, names, amounts,
 * group IDs, or participant IDs in these properties.
 */

export type ExpenseFailureClass =
  | "network"
  | "timeout"
  | "auth"
  | "http_4xx"
  | "http_5xx"
  | "api_code"
  | "unknown";

export type ExpenseSplitType = "equal" | "unequal" | "shares";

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

export interface ExpenseFailureInput {
  type?: string;
  split_type?: unknown;
  splits?: Array<{ amount: number }>;
  split_among_participant_ids?: string[];
  analytics?: Record<string, string | number | boolean>;
}

export interface ExpenseFailureEventProperties {
  error_class: ExpenseFailureClass;
  error_code?: string;
  http_status?: number;
  split_type?: ExpenseSplitType;
  app_version?: string;
  platform?: string;
  is_guest?: true;
  [key: string]: string | number | boolean | undefined;
}

const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const VALID_SPLIT_TYPES = new Set<ExpenseSplitType>([
  "equal",
  "unequal",
  "shares",
]);

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Keep structured uppercase server error codes (e.g. `TRANSACTION_PAYER_ERROR`)
 * and drop arbitrary text that could contain PII or noise.
 */
export function resolveSafeErrorCode(rawCode: unknown): string | undefined {
  const trimmed = readNonEmptyString(rawCode);
  if (!trimmed) return undefined;
  return SAFE_ERROR_CODE.test(trimmed) ? trimmed : undefined;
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

function isExpenseSplitType(value: unknown): value is ExpenseSplitType {
  return (
    typeof value === "string" &&
    VALID_SPLIT_TYPES.has(value as ExpenseSplitType)
  );
}

export function resolveTransactionSplitType(
  input?: ExpenseFailureInput | null,
): ExpenseSplitType | undefined {
  if (!input || input.type === "income") {
    return undefined;
  }

  const fromAnalytics = input.analytics?.split_type;
  if (isExpenseSplitType(fromAnalytics)) {
    return fromAnalytics;
  }

  if (isExpenseSplitType(input.split_type)) {
    return input.split_type;
  }

  if (Array.isArray(input.splits) && input.splits.length > 0) {
    const validSplits = input.splits.filter(
      (split) =>
        split &&
        typeof split.amount === "number" &&
        Number.isFinite(split.amount),
    );
    if (validSplits.length > 0) {
      return isUnequalSplit(validSplits) ? "unequal" : "equal";
    }
  }

  if (
    Array.isArray(input.split_among_participant_ids) &&
    input.split_among_participant_ids.length > 0
  ) {
    return "equal";
  }

  return undefined;
}

function isTimeoutSignal(error: unknown, errorCode?: string): boolean {
  if (errorCode === "TIMEOUT_ERROR") return true;
  if (typeof error === "object" && error !== null) {
    const record = error as { name?: unknown; message?: unknown };
    const name = typeof record.name === "string" ? record.name : "";
    const message = typeof record.message === "string" ? record.message : "";
    if (name === "AbortError" || name === "TimeoutError") return true;
    if (/timed out|timeout/i.test(message)) return true;
  }
  return false;
}

export function classifyExpenseFailure(error: unknown): {
  errorClass: ExpenseFailureClass;
  errorCode?: string;
  httpStatus?: number;
} {
  const record =
    error && typeof error === "object"
      ? (error as { status?: unknown; code?: unknown })
      : null;

  const httpStatus = normalizeHttpStatus(record?.status);
  const errorCode = resolveSafeErrorCode(record?.code);

  if (httpStatus !== undefined) {
    if (httpStatus >= 500) {
      return { errorClass: "http_5xx", errorCode, httpStatus };
    }
    if (httpStatus >= 400) {
      return { errorClass: "http_4xx", errorCode, httpStatus };
    }
    return {
      errorClass: errorCode ? "api_code" : "unknown",
      errorCode,
      httpStatus,
    };
  }

  if (isTimeoutSignal(error, errorCode)) {
    return { errorClass: "timeout", errorCode };
  }

  if (errorCode === "NETWORK_ERROR" || isBenignConnectivityError(error)) {
    return { errorClass: "network", errorCode };
  }

  if (errorCode === "AUTH_ERROR" || isSessionExpiredError(error)) {
    return { errorClass: "auth", errorCode };
  }

  if (errorCode) {
    return { errorClass: "api_code", errorCode };
  }

  return { errorClass: "unknown" };
}

export function buildExpenseFailureProperties(args: {
  error: unknown;
  input?: ExpenseFailureInput | null;
  appVersion?: string | null;
  platform?: string | null;
  isGuest?: boolean;
}): ExpenseFailureEventProperties {
  const classified = classifyExpenseFailure(args.error);
  const splitType = resolveTransactionSplitType(args.input);
  const appVersion = readNonEmptyString(args.appVersion);
  const platform = readNonEmptyString(args.platform);

  return {
    error_class: classified.errorClass,
    ...(classified.errorCode ? { error_code: classified.errorCode } : {}),
    ...(classified.httpStatus !== undefined
      ? { http_status: classified.httpStatus }
      : {}),
    ...(splitType ? { split_type: splitType } : {}),
    ...(appVersion ? { app_version: appVersion } : {}),
    ...(platform ? { platform } : {}),
    ...(args.isGuest ? { is_guest: true } : {}),
  };
}
