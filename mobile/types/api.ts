/**
 * API error response types
 */
export interface ApiErrorResponse {
  error?: string;
  message?: string;
  details?: string;
  code?: string;
}

/**
 * Error thrown by `fetchWithAuth` for non-2xx responses the client can act on.
 * Preserves the stable server `code` and HTTP `status` so hook callers can map
 * expected failures (no account, invalid format, already connected) to specific
 * copy without re-parsing the message string.
 */
export class ApiError extends Error {
  readonly code?: string;
  readonly status?: number;
  constructor(message: string, init?: { code?: string; status?: number }) {
    super(message);
    this.name = "ApiError";
    this.code = init?.code;
    this.status = init?.status;
  }
}

/** Reads the `code` off an ApiError-shaped object without instanceof traps (test fakes, etc.). */
export function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/** Reads the HTTP `status` off an ApiError-shaped object without instanceof traps. */
export function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}
