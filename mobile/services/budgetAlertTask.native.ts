/**
 * iOS silent budget push handler (#828, contract 1).
 *
 * Defined at module scope and imported from index.js before the app
 * registers, so the task exists when iOS wakes the app in the background.
 * Android verifies and posts natively in BudgetAlertMessagingService.
 */

import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { handleSilentBudgetPush } from "../utils/budgetAlertDisplay";
import { getBudgetAlertNative } from "./budgetAlertNative";

export const BUDGET_ALERT_TASK_NAME = "budget-alert-silent-push";

if (Platform.OS === "ios") {
  try {
    TaskManager.defineTask<unknown>(BUDGET_ALERT_TASK_NAME, async ({ data, error }) => {
      if (error) return Notifications.BackgroundNotificationTaskResult.Failed;
      const outcome = await handleSilentBudgetPush(data, {
        native: getBudgetAlertNative(),
        now: () => Date.now(),
        randomUUID: () => Crypto.randomUUID(),
        post: async (notification) => {
          await Notifications.scheduleNotificationAsync({
            identifier: notification.identifier,
            content: { title: notification.title, body: notification.body, data: notification.data },
            trigger: null,
          });
        },
      });
      return outcome === "posted"
        ? Notifications.BackgroundNotificationTaskResult.NewData
        : Notifications.BackgroundNotificationTaskResult.NoData;
    });
    if (getBudgetAlertNative()) {
      Notifications.registerTaskAsync(BUDGET_ALERT_TASK_NAME).catch(() => undefined);
    }
  } catch {
    // Without the task, budget pushes are simply not shown.
  }
}
