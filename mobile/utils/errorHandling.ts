import { Alert } from "react-native";
import {
  getUserFriendlyErrorMessage,
  isSessionExpiredError,
} from "./errorMessages";
import { logError } from "./logger";

export interface ShowErrorAlertOptions {
  /**
   * Skip logError (Sentry) for an expected, user-facing failure the caller
   * already surfaced with specific copy. Keeps Sentry focused on unexpected
   * 5xx and bugs — not routine "no account for this email" 404s (#646).
   */
  skipLog?: boolean;
}

/**
 * Shows an error alert and automatically signs out if the error indicates session expiration
 * @param error - The error to display
 * @param signOut - Function to sign out the user
 * @param title - Optional title for the alert (defaults to "Error")
 * @param options - Behaviour flags; see ShowErrorAlertOptions.
 */
export function showErrorAlert(
  error: unknown,
  signOut: () => void | Promise<void>,
  title: string = "Error",
  options: ShowErrorAlertOptions = {}
): void {
  const message = getUserFriendlyErrorMessage(error);
  const isSessionExpired = isSessionExpiredError(error);

  if (!options.skipLog) {
    logError(error instanceof Error ? error : new Error(String(error)), {
      context: "showErrorAlert",
      title,
    });
  }

  if (isSessionExpired) {
    // Sign out immediately for session expiration - don't wait for user interaction
    Promise.resolve(signOut()).catch((signOutError: unknown) => {
      logError(signOutError, {
        context: "signOut on session expiration",
      });
    });

    // Show alert to inform user (sign out already happened)
    Alert.alert(
      title,
      message,
      [{ text: "OK", style: "default" }]
    );
  } else {
    Alert.alert(title, message, [{ text: "OK", style: "default" }]);
  }
}

