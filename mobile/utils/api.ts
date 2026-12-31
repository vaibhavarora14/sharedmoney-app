import { APP_VERSION } from "../constants/version";
import { sessionCoordinator, supabase } from "../supabase";
import { isFatalRefreshFailure } from "./authSessionRecovery";
import {
  getCoordinatedAccessToken,
  StaleSessionWriteError,
  type CapturedIdentity,
  type StoredSession,
} from "./sessionCoordinator";
import { ApiError } from "../types/api";
import {
  handleUnauthorizedResponse,
  type UnauthorizedPolicy,
} from "./authenticatedFetchPolicy";
import { authenticatedRequestHeaders } from "./authenticatedRequestHeaders";
import {
  attachApiErrorMetadata,
  parseApiErrorBody,
  type ParsedApiErrorBody,
} from "./expenseFailureAnalytics";
import { formatNetworkErrorMessage } from "./networkErrors";
import { handleUpgradeRequired } from "./upgradeRequired";
import { requestGuestSignIn } from "./guestGate";
import { guestSignInCopy, type GuestSignInAction } from "./guestMode";

const TOKEN_REFRESH_BUFFER_SECONDS = 60;
const DEFAULT_FETCH_TIMEOUT_MS = 15000;
const API_URL = process.env.EXPO_PUBLIC_API_URL;

/**
 * Sanitizes error messages to remove sensitive information before showing to users
 */
function sanitizeErrorMessage(message: string): string {
  // Remove stack traces (lines starting with "at" or file paths)
  let sanitized = message
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      return (
        !trimmed.startsWith("at ") &&
        !trimmed.includes("/node_modules/") &&
        !trimmed.includes("\\node_modules\\") &&
        !trimmed.match(/^[A-Z]:\\/) && // Windows absolute paths
        !trimmed.startsWith("/") && // Unix absolute paths (but allow relative)
        !trimmed.match(/^\w+:\/\//) // URLs
      );
    })
    .join("\n")
    .trim();

  // If we filtered everything out, return a generic message
  if (!sanitized) {
    return "An error occurred. Please try again.";
  }

  // Limit message length to prevent UI issues
  if (sanitized.length > 200) {
    sanitized = sanitized.substring(0, 197) + "...";
  }

  return sanitized;
}

type SessionResult = { data: { session: StoredSession | null }; error: unknown | null };

/**
 * #818 §2.9: the access token for the confirmed identity. A near-expiry
 * token is refreshed through the coordinator; a refresh is never held by a
 * pending sign-in choice, and a superseded refresh result is dropped without
 * signing anyone out.
 */
export async function getAuthToken(): Promise<string | null> {
  return getCoordinatedAccessToken({
    coordinator: sessionCoordinator,
    getSession: () => supabase.auth.getSession() as unknown as Promise<SessionResult>,
    refreshSession: () => supabase.auth.refreshSession() as unknown as Promise<SessionResult>,
    isFatalRefreshFailure,
    signOutLocal: () => supabase.auth.signOut({ scope: "local" }),
    refreshBufferSeconds: TOKEN_REFRESH_BUFFER_SECONDS,
  });
}

/**
 * Wraps fetch in a timeout so we don't hang forever on bad connections.
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(id);
  }
}

async function readParsedErrorBody(
  response: Response,
): Promise<ParsedApiErrorBody | null> {
  try {
    const responseText = await response.text();
    return parseApiErrorBody(responseText);
  } catch {
    return null;
  }
}

export async function fetchWithAuth(
  endpoint: string,
  options: RequestInit = {},
  unauthorizedPolicy: UnauthorizedPolicy = "sign-out-local",
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  /**
   * #818: a token captured before sign-out (push cleanup). Requests sent with
   * it never sign anyone out on a 401.
   */
  explicitToken?: string,
): Promise<Response> {
  if (!API_URL) {
    throw new Error(
      "Unable to connect to the server. Please check your app configuration and try again."
    );
  }

  // Captured before the token so a late 401 can only sign out this identity.
  const identity: CapturedIdentity | null = explicitToken
    ? null
    : await sessionCoordinator.captureIdentity();
  const token = explicitToken ?? await getAuthToken();
  if (!token) {
    throw new Error("Not authenticated");
  }

  const fullUrl = `${API_URL}${endpoint}`;

  let response: Response;
  try {
    response = await fetchWithTimeout(fullUrl, {
      ...options,
      headers: authenticatedRequestHeaders(token, APP_VERSION, options.headers),
    }, timeoutMs);
  } catch (networkError: any) {
    // Handle network-level errors (connection refused, timeout, DNS failure, etc.)
    const errorName = networkError?.name || "Unknown";
    const errorMessage = networkError?.message || "Network request failed";
    
    if (__DEV__) {
      console.error("[API Network Error]", {
        errorName,
        errorMessage,
        endpoint,
      });
    }

    throw new Error(
      formatNetworkErrorMessage({
        apiUrl: API_URL,
        errorName,
        errorMessage,
        isDevelopment: __DEV__,
      }),
    );
  }

  // #818 D3/H: a read (or any 401) answered after a newer sign-in choice
  // replaced this identity is superseded. It rejects once with a typed error
  // that query retry and error UI treat as "not for this screen".
  const method = (options.method ?? "GET").toUpperCase();
  if (
    identity &&
    (response.status === 401 || method === "GET" || method === "HEAD") &&
    !(await sessionCoordinator.isIdentityCurrent(identity).catch(() => true))
  ) {
    throw new StaleSessionWriteError("A newer sign-in choice replaced this request.");
  }

  if (response.status === 401) {
    try {
      return await handleUnauthorizedResponse(
        explicitToken ? "throw" : unauthorizedPolicy,
        (options) => supabase.auth.signOut(options),
        // §2.9: only if this identity is still confirmed, the app-owned refresh
        // settled, and the token sent is still the stored one.
        async () => {
          if (!identity) return false;
          const result = await sessionCoordinator.commitSignOutIfCurrent({
            identity,
            sentAccessToken: token,
          });
          return result.ok;
        },
      );
    } catch (error) {
      if (error instanceof Error) {
        attachApiErrorMetadata(error, { status: 401 });
      }
      throw error;
    }
  }

  // Handle 426 Upgrade Required - app version is too old
  if (response.status === 426) {
    const errorData = await readParsedErrorBody(response);

    // Trigger the global upgrade modal (shared with signed-out requests)
    handleUpgradeRequired(response.status, errorData);

    // Throw a special error that hooks can recognize
    throw attachApiErrorMetadata(new Error("UPGRADE_REQUIRED"), {
      status: 426,
      code: errorData?.code || "UPGRADE_REQUIRED",
    });
  }

  if (response.status === 429) {
    const errorData = await readParsedErrorBody(response);

    throw attachApiErrorMetadata(
      new Error("Too many requests. Please wait a moment and try again."),
      { status: 429, code: errorData?.code },
    );
  }

  if (!response.ok) {
    const errorData = await readParsedErrorBody(response);

    if (
      errorData?.code === "GUEST_SIGNIN_REQUIRED"
      || errorData?.code === "GUEST_GROUP_CAP"
      || errorData?.code === "GUEST_EXPENSE_CAP"
    ) {
      const action: GuestSignInAction = errorData.code === "GUEST_GROUP_CAP"
        ? "cap_groups"
        : errorData.code === "GUEST_EXPENSE_CAP"
          ? "cap_expenses"
          : "share_link";
      requestGuestSignIn(guestSignInCopy(action));
      throw attachApiErrorMetadata(
        new Error(errorData.error || "Sign in to continue"),
        { status: response.status, code: errorData.code },
      );
    }

    const rawErrorMessage =
      errorData?.error ||
      errorData?.message ||
      errorData?.details ||
      `HTTP error! status: ${response.status}`;

    // Sanitize error messages for user-facing display
    // Remove potentially sensitive information like stack traces, file paths, etc.
    const sanitizedMessage = sanitizeErrorMessage(rawErrorMessage);

    throw attachApiErrorMetadata(
      new ApiError(sanitizedMessage, {
        code: errorData?.code,
        status: response.status,
      }),
      {
        status: response.status,
        code: errorData?.code,
      },
    );
  }

  return response;
}
