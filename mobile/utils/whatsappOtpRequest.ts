/**
 * The signed-out POST to the whatsapp-otp Edge Function.
 *
 * Pure: no React Native or Expo imports, so Deno tests can run it.
 * whatsappOtpApi.ts supplies the API URL, app version and dev flag.
 */
import { formatNetworkErrorMessage } from "./networkErrors";
import { handleUpgradeRequired, type UpgradeTrigger } from "./upgradeRequired";
import {
  parseWhatsAppOtpFailure,
  WhatsAppOtpApiError,
  type WhatsAppOtpErrorBody,
} from "./whatsappOtpApiError";

function isTimeoutNetworkFailure(errorName: string, errorMessage: string): boolean {
  return (
    errorMessage.toLowerCase().includes("timeout") ||
    errorName === "TimeoutError" ||
    errorName === "AbortError"
  );
}

export async function postWhatsAppOtpRequest(input: {
  apiUrl: string | undefined;
  appVersion: string;
  isDevelopment: boolean;
  body: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  /** Defaults to the app-wide update screen. */
  onUpgradeRequired?: UpgradeTrigger;
}): Promise<unknown> {
  const { apiUrl } = input;
  if (!apiUrl) {
    throw new WhatsAppOtpApiError(
      "Unable to connect to the server. Please check your app configuration and try again.",
      "NETWORK_ERROR",
    );
  }
  const fetchImpl = input.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl}/whatsapp-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-App-Version": input.appVersion,
      },
      body: JSON.stringify(input.body),
    });
  } catch (networkError: unknown) {
    const err = networkError as { name?: string; message?: string };
    const errorName = err?.name || "Unknown";
    const errorMessage = err?.message || "Network request failed";
    throw new WhatsAppOtpApiError(
      formatNetworkErrorMessage({
        apiUrl,
        errorName,
        errorMessage,
        isDevelopment: input.isDevelopment,
      }),
      isTimeoutNetworkFailure(errorName, errorMessage)
        ? "TIMEOUT_ERROR"
        : "NETWORK_ERROR",
    );
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    // Too-old app: show the existing update screen. The form's own error
    // handling below is unchanged.
    handleUpgradeRequired(response.status, payload, input.onUpgradeRequired);
    const errBody = (payload && typeof payload === "object"
      ? payload
      : null) as WhatsAppOtpErrorBody | null;
    throw parseWhatsAppOtpFailure(response.status, errBody);
  }

  return payload;
}
