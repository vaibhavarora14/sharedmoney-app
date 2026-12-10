import * as Updates from "expo-updates";
import { Platform } from "react-native";
import { APP_VERSION } from "../constants/version";
import {
  buildExpenseSaveFailedProperties,
  type ExpenseSaveOperation,
  type ExpenseSaveRuntime,
  type ExpenseValidationErrorCode,
} from "./expenseFailureAnalytics";
import { captureIdentifiedAnalyticsEvent } from "./posthogAnalytics";
import { ANALYTICS_EVENTS } from "./posthogEvents";

type AnalyticsUser = { id: string } | null;

/**
 * Include the JS bundle and binary versions when expo-updates provides them.
 */
export function readExpenseRuntime() {
  const runtime: ExpenseSaveRuntime & { channel?: string | null } = {
    appVersion: APP_VERSION,
    platform: Platform.OS,
  };
  if (Platform.OS === "web") return runtime;
  try {
    runtime.updateId = Updates.updateId;
    runtime.isEmbeddedLaunch = Updates.isEmbeddedLaunch;
    runtime.runtimeVersion = Updates.runtimeVersion;
    runtime.channel = Updates.channel;
  } catch {
    // Runtime info is optional.
  }
  return runtime;
}

/**
 * Report from the transaction mutation's onError, once per failed mutation.
 */
export function reportExpenseSaveFailure(args: {
  user: AnalyticsUser;
  operation: ExpenseSaveOperation;
  error: unknown;
}): void {
  if (!args.user) return;
  try {
    captureIdentifiedAnalyticsEvent(
      args.user.id,
      ANALYTICS_EVENTS.EXPENSE_SAVE_FAILED,
      buildExpenseSaveFailedProperties({
        operation: args.operation,
        error: args.error,
        runtime: readExpenseRuntime(),
      }),
    );
  } catch {
    // Telemetry must never mask the save error, rollback, or the alert.
  }
}

/** Save was pressed and the form blocked it with an inline error. */
export function reportExpenseSaveValidationFailure(args: {
  user: AnalyticsUser;
  operation: ExpenseSaveOperation;
  errorCode: ExpenseValidationErrorCode;
}): void {
  if (!args.user) return;
  try {
    captureIdentifiedAnalyticsEvent(
      args.user.id,
      ANALYTICS_EVENTS.EXPENSE_SAVE_FAILED,
      buildExpenseSaveFailedProperties({
        operation: args.operation,
        errorCode: args.errorCode,
        runtime: readExpenseRuntime(),
      }),
    );
  } catch {
    // Telemetry must never block the form.
  }
}
