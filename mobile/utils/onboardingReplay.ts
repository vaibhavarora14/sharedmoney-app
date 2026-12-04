import {
  POSTHOG_NATIVE_INIT_OPTIONS,
  POSTHOG_NATIVE_REPLAY_CONFIG,
  POSTHOG_WEB_REPLAY_OPTIONS,
} from "./posthogConfig";

export type ReplayOnboardingPhase = "group" | "expense" | "closed" | null;

export type OnboardingReplayInput = {
  screenName: string | null | undefined;
  isAuthenticated: boolean;
  authLoading?: boolean;
  groupsLoaded?: boolean;
  groupCount?: number;
  firstRunPhase?: ReplayOnboardingPhase;
};

const AUTH_AND_SETUP_SCREENS = new Set([
  "auth",
  "auth-screen",
  "signin",
  "sign-in",
  "signup",
  "sign-up",
  "terms",
  "guest-name",
]);

const FIRST_GROUP_SCREENS = new Set([
  "create-group",
  "group-create",
]);

/**
 * Gate recordings to authentication and first-use onboarding. The app passes
 * its existing groups query state; this helper never triggers a request.
 */
export function shouldRecordOnboardingReplay(
  input: OnboardingReplayInput,
): boolean {
  if (input.authLoading) return false;

  const screenName = input.screenName?.trim().toLowerCase() ?? "";
  if (!input.isAuthenticated) return AUTH_AND_SETUP_SCREENS.has(screenName);

  if (AUTH_AND_SETUP_SCREENS.has(screenName)) return true;
  if (input.firstRunPhase === "group" || input.firstRunPhase === "expense") {
    return true;
  }

  const hasNoGroups = input.groupsLoaded === true && input.groupCount === 0;
  return hasNoGroups &&
    (screenName === "groups" || FIRST_GROUP_SCREENS.has(screenName));
}

/** Readonly aliases make privacy settings easy to test without loading SDKs. */
export const ONBOARDING_REPLAY_CONFIG = {
  native: POSTHOG_NATIVE_REPLAY_CONFIG,
  web: POSTHOG_WEB_REPLAY_OPTIONS,
  nativeDisableGeoip: POSTHOG_NATIVE_INIT_OPTIONS.disableGeoip,
  enableSessionReplayAtInit: POSTHOG_NATIVE_INIT_OPTIONS.enableSessionReplay,
  nativeConsoleCapture:
    POSTHOG_NATIVE_INIT_OPTIONS.sessionReplayConfig.captureLog,
  nativeNetworkCapture:
    POSTHOG_NATIVE_INIT_OPTIONS.sessionReplayConfig.captureNetworkTelemetry,
  nativeExceptionConsoleCapture:
    POSTHOG_NATIVE_INIT_OPTIONS.errorTracking.autocapture.console,
  nativeUncaughtExceptionCapture:
    POSTHOG_NATIVE_INIT_OPTIONS.errorTracking.autocapture.uncaughtExceptions,
  nativeUnhandledRejectionCapture:
    POSTHOG_NATIVE_INIT_OPTIONS.errorTracking.autocapture.unhandledRejections,
  nativeExceptionStepsEnabled:
    POSTHOG_NATIVE_INIT_OPTIONS.errorTracking.exceptionSteps.enabled,
  webIpCapture: POSTHOG_WEB_REPLAY_OPTIONS.ip,
  webExceptionAutocapture:
    POSTHOG_WEB_REPLAY_OPTIONS.capture_exceptions.capture_unhandled_errors,
  webUnhandledRejectionCapture:
    POSTHOG_WEB_REPLAY_OPTIONS.capture_exceptions.capture_unhandled_rejections,
  webExceptionConsoleCapture:
    POSTHOG_WEB_REPLAY_OPTIONS.capture_exceptions.capture_console_errors,
  webConsoleCapture: POSTHOG_WEB_REPLAY_OPTIONS.enable_recording_console_log,
} as const;
