/** Default US Cloud ingest host for SharedMoney Production. */
export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

/** Privacy-first replay settings for the native PostHog client. */
export const POSTHOG_NATIVE_REPLAY_CONFIG = {
  maskAllTextInputs: true,
  maskAllImages: true,
  maskAllSandboxedViews: true,
  captureLog: false,
  captureNetworkTelemetry: false,
  captureTouches: false,
} as const;

/**
 * The RN SDK masks all text and text inputs when maskAllTextInputs is true.
 * Recording remains opt-in at runtime; the onboarding controller starts it
 * only on the auth and first-use flows.
 */
export const POSTHOG_NATIVE_INIT_OPTIONS = {
  captureAppLifecycleEvents: true,
  disableGeoip: true,
  enableSessionReplay: false,
  sessionReplayConfig: POSTHOG_NATIVE_REPLAY_CONFIG,
  errorTracking: {
    autocapture: {
      uncaughtExceptions: true,
      unhandledRejections: true,
      console: false,
      nativeCrashes: false,
    },
    // Avoid retaining arbitrary app-provided breadcrumbs on exception events.
    exceptionSteps: { enabled: false },
  },
} as const;

/** Privacy-first browser replay config. All DOM text and input values are masked. */
export const POSTHOG_WEB_REPLAY_OPTIONS = {
  autocapture: false,
  // posthog-js uses `ip: false` to avoid attaching the visitor IP to events.
  ip: false,
  capture_pageview: false,
  capture_pageleave: false,
  capture_exceptions: {
    capture_unhandled_errors: true,
    capture_unhandled_rejections: true,
    capture_console_errors: false,
  },
  person_profiles: "identified_only",
  persistence: "memory",
  disable_session_recording: true,
  enable_recording_console_log: false,
  session_recording: {
    maskAllInputs: true,
    maskTextSelector: "*",
    blockSelector:
      "img, picture, canvas, video, iframe, .ph-no-capture, [data-ph-no-capture]",
    recordCrossOriginIframes: false,
    recordHeaders: false,
    recordBody: false,
  },
} as const;

export type PostHogEnvInput = {
  EXPO_PUBLIC_POSTHOG_KEY?: string;
  EXPO_PUBLIC_POSTHOG_HOST?: string;
};

export type PostHogEnvConfig = {
  key: string | null;
  host: string;
  enabled: boolean;
};

/**
 * Resolve PostHog env for the mobile client.
 * Analytics stay disabled when EXPO_PUBLIC_POSTHOG_KEY is unset (same pattern as Sentry DSN).
 *
 * When `env` is omitted, read `process.env.EXPO_PUBLIC_…` via direct member
 * access so Expo/Metro can inline the values. Prefer passing an explicit bag
 * only in tests.
 */
export function resolvePostHogEnvConfig(
  env?: PostHogEnvInput,
): PostHogEnvConfig {
  const key = (
    env
      ? env.EXPO_PUBLIC_POSTHOG_KEY
      : process.env.EXPO_PUBLIC_POSTHOG_KEY
  )?.trim() || null;
  const host = (
    env
      ? env.EXPO_PUBLIC_POSTHOG_HOST
      : process.env.EXPO_PUBLIC_POSTHOG_HOST
  )?.trim() || DEFAULT_POSTHOG_HOST;
  return {
    key,
    host,
    enabled: Boolean(key),
  };
}

export function isPostHogConfigured(env?: PostHogEnvInput): boolean {
  return resolvePostHogEnvConfig(env).enabled;
}
