/**
 * App-wide budget alert installation controller (#828).
 *
 * Wipes are synchronous and safe to call before any await. Everything else is
 * fire-and-forget; failures are recorded as a stage name only.
 */

import * as Sentry from "@sentry/react-native";
import * as Crypto from "expo-crypto";
import { Platform } from "react-native";
import { APP_VERSION } from "../constants/version";
import { createBindRequester, createRevokeRequester } from "../utils/budgetAlertApi";
import {
  decideBudgetPresentation,
  type PresentableNotification,
} from "../utils/budgetAlertDisplay";
import {
  type BudgetAlertInstallationController,
  createBudgetAlertInstallationController,
  type PushRegistrationSource,
} from "../utils/budgetAlertInstallation";
import { getBudgetAlertNative } from "./budgetAlertNative";

let controller: BudgetAlertInstallationController | null = null;

function getController(): BudgetAlertInstallationController {
  if (controller) return controller;
  controller = createBudgetAlertInstallationController({
    native: getBudgetAlertNative(),
    // Loaded lazily: utils/api calls back into this module on a local sign-out.
    bind: createBindRequester(async (endpoint, options, policy) =>
      (await import("../utils/api")).fetchWithAuth(endpoint, options, policy)
    ),
    revoke: createRevokeRequester({ apiUrl: process.env.EXPO_PUBLIC_API_URL, appVersion: APP_VERSION }),
    randomUUID: () => Crypto.randomUUID(),
    randomBytes: (count) => Crypto.getRandomBytes(count),
    now: () => Date.now(),
    platform: Platform.OS === "ios" ? "ios" : "android",
    onError: (stage) => {
      try {
        Sentry.addBreadcrumb({ category: "budget_alerts", message: stage, level: "info" });
      } catch {
        // Telemetry must never break the app.
      }
    },
  });
  return controller;
}

function safely(run: () => void): void {
  try {
    run();
  } catch {
    // Local alert state must never break sign-in, sign-out or push setup.
  }
}

export function budgetAlertsHandleSessionChange(userId: string | null, guest: boolean): void {
  safely(() => getController().handleSessionChange(userId, { guest }));
}

export function budgetAlertsWipeForSignOut(): void {
  safely(() => getController().wipeForSignOut());
}

export function budgetAlertsOnPushRegistered(token: string, source: PushRegistrationSource): void {
  safely(() => {
    void getController().onPushRegistered(token, source).catch(() => undefined);
  });
}

export function budgetAlertsOnPushDisabled(): void {
  safely(() => getController().onPushDisabled());
}

export function budgetAlertsOnForeground(): void {
  safely(() => {
    void getController().onForeground().catch(() => undefined);
  });
}

/**
 * Foreground presentation for one notification: `null` means "not a budget
 * alert, keep the existing behavior"; `true`/`false` shows or hides it.
 */
export function decideNotificationPresentation(notification: PresentableNotification): boolean | null {
  try {
    return decideBudgetPresentation(notification, { native: getBudgetAlertNative(), now: () => Date.now() });
  } catch {
    return null;
  }
}
