import AsyncStorage from "@react-native-async-storage/async-storage";
import PostHog from "posthog-react-native";
import { Platform } from "react-native";
import {
  authFailedProperties,
  authMethodSelectedProperties,
  authScreenViewedProperties,
  authSucceededProperties,
  type AuthFailureReasonCode,
  type AuthFunnelMethod,
  type AuthFunnelMode,
  type AuthFunnelStep,
} from "./authFunnelEvents";
import {
  POSTHOG_NATIVE_INIT_OPTIONS,
  resolvePostHogEnvConfig,
} from "./posthogConfig";
import { ANALYTICS_EVENTS } from "./posthogEvents";
import {
  analyticsPersonPropertiesKey,
  buildAnalyticsPersonProperties,
  isSeedAuthUserId,
  type AnalyticsPersonProperties,
} from "./posthogIdentity";
import {
  createExceptionBurstLimiter,
  sanitizePostHogEvent,
} from "./posthogPrivacy";
import {
  aliasWebReplayUser,
  setWebReplayActive,
  syncWebReplayIdentity as setWebReplayIdentity,
} from "./posthogWebReplay";

type AnalyticsProperties = Record<
  string,
  string | number | boolean | null | undefined
>;

let client: PostHog | null = null;
let identifiedUserId: string | null = null;
let identifiedPersonKey: string | null = null;
let appOpenCaptured = false;
/** When a local seed/E2E auth user is signed in, drop all product captures. */
let suppressCaptureForSeedUser = false;
let nativeReplayRequested: boolean | null = null;
const exceptionLimiter = createExceptionBurstLimiter({
  dedupWindowMs: 10_000,
  maxExceptionsPerWindow: 10,
  rateWindowMs: 60_000,
});

function syncWebReplayIdentity(): void {
  if (Platform.OS !== "web" || !client) return;
  setWebReplayIdentity(client.getDistinctId(), identifiedUserId !== null);
}

/**
 * Initialize PostHog once at startup when EXPO_PUBLIC_POSTHOG_KEY is set.
 * No-ops safely when the key is missing (mirrors Sentry DSN gating).
 */
export function initializePostHog(): boolean {
  const config = resolvePostHogEnvConfig();

  if (!config.enabled || !config.key) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        "[PostHog] EXPO_PUBLIC_POSTHOG_KEY is not set; PostHog will not be initialized.",
      );
    }
    return false;
  }

  if (client) {
    return true;
  }

  client = new PostHog(config.key, {
    host: config.host,
    ...POSTHOG_NATIVE_INIT_OPTIONS,
    // Web exceptions are handled by posthog-js so the RN client cannot double-capture.
    ...(Platform.OS === "web"
      ? { errorTracking: { autocapture: false, exceptionSteps: { enabled: false } } }
      : {}),
    before_send: (event) =>
      sanitizePostHogEvent(event, {
        suppressAll: suppressCaptureForSeedUser,
        exceptionLimiter,
      }),
    // Avoid expo-file-system legacy write deprecations on Expo SDK 54.
    customStorage: AsyncStorage,
  });

  syncWebReplayIdentity();

  if (!appOpenCaptured) {
    client.capture(ANALYTICS_EVENTS.MOBILE_APP_OPENED, {
      platform: Platform.OS,
    });
    appOpenCaptured = true;
  }

  return true;
}

export function isPostHogInitialized(): boolean {
  return client !== null;
}

export function captureAnalyticsEvent(
  event: string,
  properties?: AnalyticsProperties,
): void {
  if (!client || suppressCaptureForSeedUser) return;
  const sanitized = sanitizePostHogEvent(
    { event, properties: properties as Record<string, unknown> | undefined },
    { suppressAll: suppressCaptureForSeedUser },
  );
  if (!sanitized) return;
  syncWebReplayIdentity();
  client.capture(
    sanitized.event,
    sanitized.properties as Record<string, string | number | boolean | null> | undefined,
  );
}

/** Start or stop the onboarding-only replay recorder for this platform. */
export function setOnboardingSessionRecording(active: boolean): void {
  if (!client) return;
  if (Platform.OS === "web") {
    setWebReplayActive(active);
    return;
  }

  const runtimeClient = client as PostHog & {
    startSessionRecording?: () => Promise<void>;
    stopSessionRecording?: () => Promise<void>;
  };
  const method = active
    ? runtimeClient.startSessionRecording
    : runtimeClient.stopSessionRecording;
  // Older OTA runtimes may not have the optional native replay module linked.
  if (!active && nativeReplayRequested !== true) return;
  if (typeof method !== "function" || nativeReplayRequested === active) return;

  nativeReplayRequested = active;
  try {
    const operation = method.call(runtimeClient);
    void operation?.catch(() => {
      nativeReplayRequested = null;
    });
  } catch {
    // Session replay is optional in binaries built before the native plugin.
    nativeReplayRequested = null;
  }
}

/**
 * Capture a product/activation event only after the signed-in auth user is the
 * PostHog distinct_id. Skips seed/E2E identities and unsigned-in callers so
 * funnels are not polluted by anonymous or placeholder ids.
 */
export function captureIdentifiedAnalyticsEvent(
  userId: string | null | undefined,
  event: string,
  properties?: AnalyticsProperties,
  person?: AnalyticsPersonProperties,
): void {
  if (!client || !userId) return;
  if (isSeedAuthUserId(userId)) return;

  if (identifiedUserId !== userId) {
    identifyAnalyticsUser(userId, person);
  }

  // identifyAnalyticsUser no-ops for seed users; refuse capture if identity
  // still does not match the signed-in auth user.
  if (identifiedUserId !== userId) return;

  captureAnalyticsEvent(event, properties);
}

/**
 * Auth screen impression. No-ops when PostHog is absent or a seed/E2E user
 * is suppressing capture. Props are enums and booleans only.
 */
export function captureAuthScreenViewed(input: {
  step: AuthFunnelStep;
  mode: AuthFunnelMode;
  whatsappEnabled: boolean;
  appleAvailable: boolean;
}): void {
  captureAnalyticsEvent(
    ANALYTICS_EVENTS.AUTH_SCREEN_VIEWED,
    authScreenViewedProperties({
      step: input.step,
      mode: input.mode,
      platform: Platform.OS,
      whatsappEnabled: input.whatsappEnabled,
      appleAvailable: input.appleAvailable,
    }),
  );
}

/** Method tap. No-ops when PostHog is absent or capture is suppressed. */
export function captureAuthMethodSelected(
  method: AuthFunnelMethod,
  mode: AuthFunnelMode,
): void {
  captureAnalyticsEvent(
    ANALYTICS_EVENTS.AUTH_METHOD_SELECTED,
    authMethodSelectedProperties({
      method,
      mode,
      platform: Platform.OS,
    }),
  );
}

/**
 * Provider/API auth failure. User cancels (`reason_code=cancelled`) are not
 * sent. No-ops when PostHog is absent or capture is suppressed.
 */
export function captureAuthFailed(
  method: AuthFunnelMethod,
  reasonCode: AuthFailureReasonCode,
): void {
  if (reasonCode === "cancelled") return;
  captureAnalyticsEvent(
    ANALYTICS_EVENTS.AUTH_FAILED,
    authFailedProperties({
      method,
      reasonCode,
      platform: Platform.OS,
    }),
  );
}

export function captureScreenView(screen: string): void {
  if (!client || !screen) return;
  captureAnalyticsEvent(ANALYTICS_EVENTS.MOBILE_SCREEN_VIEWED, {
    screen,
    platform: Platform.OS,
  });
}

/**
 * Identify with the Supabase auth user UUID and the non-PII `is_guest` flag.
 * Never send names, emails, phone numbers, or other personal details.
 *
 * Local seed UUIDs from supabase/seed.sql are never identified — Maestro and
 * local release builds often share the Production PostHog key.
 */
export function identifyAnalyticsUser(
  userId: string,
  person?: AnalyticsPersonProperties,
): void {
  if (!client || !userId) return;

  if (isSeedAuthUserId(userId)) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        "[PostHog] Skipping identify for local seed auth user id; " +
          "seed identities must not appear in SharedMoney Production.",
      );
    }
    return;
  }

  const personProperties = buildAnalyticsPersonProperties(person);
  const nextPersonKey = analyticsPersonPropertiesKey(personProperties);
  if (
    identifiedUserId === userId &&
    identifiedPersonKey === nextPersonKey
  ) {
    return;
  }

  // RN SDK: second arg is person properties ($set), restricted to `is_guest`.
  if (personProperties) {
    client.identify(userId, personProperties);
  } else {
    client.identify(userId);
  }
  identifiedUserId = userId;
  identifiedPersonKey = nextPersonKey;
  suppressCaptureForSeedUser = false;
  syncWebReplayIdentity();
}

/** Points the guest distinct id at the permanent account after a conflict merge. */
export function aliasAnalyticsUser(previousUserId: string): void {
  if (!client || !previousUserId || isSeedAuthUserId(previousUserId)) return;
  const alias = (client as { alias?: (alias: string) => void }).alias;
  if (typeof alias === "function") alias.call(client, previousUserId);
  if (Platform.OS === "web") aliasWebReplayUser(previousUserId);
}

export function resetAnalyticsUser(): void {
  if (!client) return;
  client.reset();
  identifiedUserId = null;
  identifiedPersonKey = null;
  setWebReplayIdentity(client.getDistinctId(), identifiedUserId !== null);
}

/**
 * Keep PostHog identity aligned with auth. Fires auth_succeeded only when the
 * distinct user id changes (not on token refresh).
 */
export function syncAnalyticsAuth(
  userId: string | null,
  properties?: {
    auth_provider?: string;
    is_new_user?: boolean;
    is_guest?: boolean;
  },
): void {
  if (!client) return;

  if (userId) {
    // Never attach seed/E2E identities to Production analytics — and do not
    // leave product events on the anonymous distinct_id either.
    if (isSeedAuthUserId(userId)) {
      suppressCaptureForSeedUser = true;
      if (identifiedUserId) {
        resetAnalyticsUser();
      }
      return;
    }

    suppressCaptureForSeedUser = false;
    const isNewIdentity = identifiedUserId !== userId;
    identifyAnalyticsUser(userId, {
      is_guest: properties?.is_guest,
    });
    // Anonymous guests are not real sign-ins. guest_started covers them.
    if (isNewIdentity && properties?.is_guest !== true) {
      captureAnalyticsEvent(
        ANALYTICS_EVENTS.AUTH_SUCCEEDED,
        authSucceededProperties({
          authProvider: properties?.auth_provider || "unknown",
          platform: Platform.OS,
          isNewUser: properties?.is_new_user === true,
        }),
      );
    }
    return;
  }

  suppressCaptureForSeedUser = false;
  if (identifiedUserId) {
    resetAnalyticsUser();
  }
}
