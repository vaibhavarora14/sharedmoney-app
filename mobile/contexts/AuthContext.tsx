import * as Sentry from "@sentry/react-native";
import { Session, User } from "@supabase/supabase-js";
import * as AppleAuthentication from "expo-apple-authentication";
import * as AuthSession from "expo-auth-session";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, Platform } from "react-native";
import { AUTH_TIMEOUTS } from "../constants/auth";
import { unregisterCurrentPushToken } from "../services/pushNotifications";
import {
  createIsolatedAuthClient,
  sessionCoordinator,
  supabase,
} from "../supabase";
import {
  completeOAuthRedirect,
  createRefreshTicker,
  createSessionGate,
  decideAuthEvent,
  type SessionGate,
  OAUTH_LEASE_MS,
  refreshCurrentIdentity,
  runFencedSignIn,
  SESSION_JOURNAL_KEY,
  startGuestChoice,
  type StoredSession,
} from "../utils/sessionCoordinator";
import { getConfiguredWebAppPath } from "../utils/inviteLinks";
import { log, logError } from "../utils/logger";
import {
  recordSentryAuthSessionTransition,
} from "../utils/sentryTelemetry";
import { resolveAuthSessionTransition } from "../utils/sentryTriagePolicy";
import { performLocalLogout } from "../utils/logoutFlow";
import {
  appleSignInRequestFromNonce,
  prefetchPreparedAppleNonce,
  prepareAppleNonce,
  takePreparedAppleNonce,
  type PreparedAppleNonce,
} from "../utils/appleAuth";
import {
  authFailureReasonFromSocialFailure,
  isNewAuthUser,
  resolveAuthProvider,
  shouldCaptureSocialAuthFailure,
  type AuthFunnelMethod,
} from "../utils/authFunnelEvents";
import { captureAnalyticsEvent, captureAuthFailed, syncAnalyticsAuth } from "../utils/posthogAnalytics";
import { setRemoteFlagUserId } from "../utils/remoteFlags";
import { anonymousCaptchaToken } from "../utils/guestCaptcha";
import {
  GUEST_START_FAILED_MESSAGE,
  GuestStartError,
  requestGuestStart,
  type GuestStartFlowResult,
  type GuestStartTokens,
  type SavedGuest,
} from "../utils/guestStart";
import {
  recoverableGuestStart,
  toSavedGuest,
  type RecoverableGuestStart,
} from "../utils/guestStartFlow";
import { createGuestStartRecovery } from "../utils/guestStartRecovery";
import { tagGuestStartStage } from "../utils/guestStartMessage";
import { signInBackoff } from "../utils/signInBackoff";
import { APP_VERSION } from "../constants/version";
import {
  INVALID_CREDENTIALS_USER_MESSAGE,
  isExpectedAuthError,
} from "../utils/expectedAuthErrors";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import { isWebAuthShellActive } from "../utils/webAuthShell";
import { forgetWebProfileLabel } from "../utils/webProfileShell";
import { resolveAuthDisplayName } from "../utils/posthogIdentity";
import {
  canUseNativeGoogleSignIn,
  signInWithNativeGoogle,
} from "../utils/nativeGoogleAuth";
import {
  classifyGoogleAuthSessionResult,
  openGoogleAuthSession,
  reportAndroidGoogleDismissal,
} from "../utils/googleBrowserAuth";
import { parseOAuthCallbackUrl } from "../utils/oauthCallback";
import {
  classifySocialAuthFailure,
  createSocialAuthError,
  readUnknownErrorMessage,
  type SocialAuthFailure,
  type SocialAuthProvider,
  type SocialAuthStage,
} from "../utils/socialAuth";
import { recordSocialAuthFailure } from "../utils/socialAuthTelemetry";
import { verifyWhatsAppOtp } from "../utils/whatsappOtpApi";
import { recordWhatsAppOtpFailure } from "../utils/whatsappOtpTelemetry";
import {
  createSessionRefreshController,
  isFatalRefreshFailure,
} from "../utils/authSessionRecovery";
// Complete the auth session when browser closes. Guarded so blocked web
// localStorage cannot abort module load before the app mounts.
try {
  WebBrowser.maybeCompleteAuthSession();
} catch {
  // Blocked storage on web: OAuth redirects are handled by AuthContext.
}

function appleNonceDependencies() {
  return {
    randomBytes: () => Crypto.getRandomBytes(32),
    digestSha256Hex: (value: string) =>
      Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value),
  };
}

export function prefetchAppleAuthNonce(): Promise<PreparedAppleNonce> {
  return prefetchPreparedAppleNonce(() =>
    prepareAppleNonce(appleNonceDependencies()),
  );
}

function nativeAppleSignInOptions(hashedNonce: string) {
  const request = appleSignInRequestFromNonce(hashedNonce);
  return {
    nonce: request.nonce,
    requestedScopes: [
      AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
      AppleAuthentication.AppleAuthenticationScope.EMAIL,
    ],
  };
}

/**
 * Maps Supabase auth errors to user-friendly error messages
 * @param error - The error from Supabase auth
 * @param operation - The operation being performed ('signIn' | 'signUp')
 * @returns A user-friendly error message, or the original error if no mapping exists
 */
function mapAuthError(
  error: Error & { status?: number; code?: string },
  operation: "signIn" | "signUp"
): Error {
  // Sign in specific errors
  if (operation === "signIn") {
    // Invalid credentials
    if (isExpectedAuthError(error)) {
      // Keep the code so analytics still classifies the failure.
      return Object.assign(new Error(INVALID_CREDENTIALS_USER_MESSAGE), {
        code: "invalid_credentials",
      });
    }

    // Rate limit
    if (
      error.status === 429 ||
      error.message.includes("rate limit") ||
      error.message.includes("429")
    ) {
      return new Error(
        "Too many sign-in attempts. Please wait a moment and try again."
      );
    }

    // Email confirmation required
    if (error.message.includes("email") && error.message.includes("confirm")) {
      return new Error(
        "Please check your email and confirm your account before signing in."
      );
    }
  }

  // Sign up specific errors
  if (operation === "signUp") {
    // User already exists
    if (
      error.status === 400 &&
      (error.message.includes("User already registered") ||
        error.message.includes("already registered") ||
        error.message.includes("email address is already registered") ||
        error.code === "user_already_registered")
    ) {
      return new Error(
        "An account with this email already exists. Please sign in instead."
      );
    }

    // Invalid email format
    if (
      error.status === 400 &&
      (error.message.includes("Invalid email") ||
        error.message.includes("email format") ||
        error.code === "invalid_email")
    ) {
      return new Error("Please enter a valid email address.");
    }

    // Weak password
    if (
      error.status === 400 &&
      ((error.message.includes("Password") && error.message.includes("weak")) ||
        error.message.includes("password is too weak") ||
        error.code === "weak_password")
    ) {
      return new Error(
        "Password is too weak. Please choose a stronger password."
      );
    }
  }

  // Return original error if no mapping found
  return error;
}

function classifyCaughtSocialAuthFailure(
  provider: SocialAuthProvider,
  stage: SocialAuthStage,
  error: unknown,
  cancelled = false,
): SocialAuthFailure {
  const candidate =
    error && typeof error === "object"
      ? (error as { code?: unknown; message?: unknown })
      : null;
  const message = readUnknownErrorMessage(error);
  return classifySocialAuthFailure({
    provider,
    stage,
    code: typeof candidate?.code === "string" ? candidate.code : undefined,
    message: message || "Unknown social authentication error",
    cancelled,
  });
}

export function handleSocialAuthFailure(
  provider: SocialAuthProvider,
  stage: SocialAuthStage,
  error: unknown,
  attemptId: string,
  cancelled = false,
  retryCount = 0,
): { error: Error | null } {
  const failure = classifyCaughtSocialAuthFailure(
    provider,
    stage,
    error,
    cancelled,
  );

  if (failure.kind === "cancelled") return { error: null };

  recordSocialAuthFailure(failure, attemptId, { retryCount });
  // Cancels already returned. Profile-name updates are non-blocking, so they
  // are not sign-in funnel failures (auth_succeeded still fires).
  if (shouldCaptureSocialAuthFailure(failure.kind, failure.stage)) {
    captureAuthFailed(
      failure.provider,
      authFailureReasonFromSocialFailure(failure),
    );
  }
  return { error: createSocialAuthError(failure) };
}
function formatAppleFullName(
  fullName: AppleAuthentication.AppleAuthenticationFullName | null
): string | null {
  if (!fullName) return null;

  const name = [
    fullName.givenName,
    fullName.middleName,
    fullName.familyName,
  ]
    .filter(Boolean)
    .join(" ")
    .trim();

  return name || null;
}

function getWebOAuthCallback() {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return null;
  }

  return parseOAuthCallbackUrl(window.location.href);
}

function clearWebOAuthCallbackParams() {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return;
  }

  const url = new URL(window.location.href);
  const hadHash = Boolean(url.hash);
  url.hash = "";
  url.searchParams.delete("code");
  url.searchParams.delete("access_token");
  url.searchParams.delete("refresh_token");
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  if (!hadHash && url.search === window.location.search) return;

  window.history.replaceState(
    {},
    document.title,
    `${url.pathname}${url.search}`,
  );
}

/** One guest start at a time in this tab. */
const GUEST_RECOVERY_SCOPE = {};

/** Recovery needs the browser's own storage and WebCrypto (#817). */
function createWebGuestRecovery(input: {
  readSession: () => Promise<SavedGuest | null>;
  setSession: (tokens: GuestStartTokens) => Promise<{ error: Error | null }>;
}) {
  if (Platform.OS !== "web" || !globalThis.crypto?.subtle) return null;
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return null;
  }
  return createGuestStartRecovery({
    ...input,
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    storage,
    appVersion: APP_VERSION,
    scope: GUEST_RECOVERY_SCOPE,
  });
}

type IsolatedAuthClient = ReturnType<typeof createIsolatedAuthClient>;
type FencedRun = (
  client: IsolatedAuthClient,
) => Promise<{ session: StoredSession | null; error: unknown | null }>;

/**
 * #818: every new identity choice runs on an isolated client and commits
 * through the coordinator only if it is still the newest choice.
 */
function fencedSignIn(
  intent: "signed-in" | "guest-start",
  run: FencedRun,
  options: { leaseMs?: number; allowNoSession?: boolean } = {},
) {
  return runFencedSignIn<IsolatedAuthClient>({
    coordinator: sessionCoordinator,
    intent,
    state: intent,
    leaseMs: options.leaseMs,
    allowNoSession: options.allowNoSession,
    createClient: (attemptId) => createIsolatedAuthClient(attemptId),
    run,
  });
}

function sessionOf(
  data: { session?: unknown } | null | undefined,
  error: unknown,
): { session: StoredSession | null; error: unknown | null } {
  return { session: (data?.session ?? null) as StoredSession | null, error: error ?? null };
}

/**
 * Authentication context type
 * Provides session state, user information, and authentication methods
 */
interface AuthContextType {
  /** Current Supabase session, null if not authenticated */
  session: Session | null;
  /** Current user object, null if not authenticated */
  user: User | null;
  /** Whether the auth state is still loading */
  loading: boolean;
  /** Signs in a user with email and password */
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  /** Signs up a new user with email and password */
  signUp: (email: string, password: string) => Promise<{ error: Error | null }>;
  /** Signs in a user with Google OAuth */
  signInWithGoogle: () => Promise<{ error: Error | null }>;
  /** Signs in a user with native Sign in with Apple */
  signInWithApple: () => Promise<{ error: Error | null }>;
  /**
   * Exchanges an Apple credential obtained from a user-gesture `signInAsync`
   * for a Supabase session. AuthScreen calls this after the native sheet.
   */
  completeAppleSignIn: (
    credential: AppleAuthentication.AppleAuthenticationCredential,
    rawNonce: string,
  ) => Promise<{ error: Error | null }>;
  /**
   * Feature-flagged WhatsApp OTP login. Sends a code to `phoneE164`.
   * Prefer requesting the code via sendWhatsAppOtp; this verifies and sets the session.
   */
  signInWithWhatsAppOtp: (
    phoneE164: string,
    code: string,
  ) => Promise<{ error: Error | null }>;
  /**
   * Starts a guest (anonymous) session via the guest-start Edge Function
   * (Turnstile, web only). The guest_mode flag and platform gate the button.
   */
  signInAnonymously: () => Promise<{ error: Error | null }>;
  /** Signs out the current user */
  signOut: () => void | Promise<void>;
}

/** Read it through useAuth. Exported so a __DEV__ preview can stand in a fake viewer. */
export const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * AuthProvider component
 * Provides authentication context to the application
 * Manages user session, authentication state, and provides auth methods
 *
 * @param children - React children components
 */
export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  // Logged-out /app already painted its title in the static shell. Waiting on
// getSession here would hide that title behind the groups skeleton.
const [loading, setLoading] = useState<boolean>(() => !isWebAuthShellActive());
  const previousAuthUserIdRef = useRef<string | null | undefined>(undefined);
  const pendingAuthMethodRef = useRef<AuthFunnelMethod | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const refreshControllerRef = useRef<ReturnType<
    typeof createSessionRefreshController
  > | null>(null);

  // Helper to update auth state and sync with Sentry
  // Wrapped in useCallback to maintain stable reference for useEffect dependency
  const updateAuthState = useCallback((
    nextSession: Session | null,
    options: { withheld?: boolean } = {},
  ) => {
    sessionRef.current = nextSession;
    const previousUserId = previousAuthUserIdRef.current;
    const nextUserId = nextSession?.user?.id ?? null;
    // Skip the very first undefined→value bootstrap crumb flood; still tag later transitions.
    if (previousUserId !== undefined) {
      const transition = resolveAuthSessionTransition(previousUserId, nextUserId);
      if (transition) {
        recordSentryAuthSessionTransition(transition);
      }
    }
    // A withheld session is kept on disk untouched, so its label stays too.
    if (
      Platform.OS === "web" &&
      !options.withheld &&
      previousUserId &&
      previousUserId !== nextUserId
    ) {
      forgetWebProfileLabel(previousUserId);
    }
    previousAuthUserIdRef.current = nextUserId;

    setSession(nextSession);
    setUser(nextSession?.user ?? null);
    setLoading(false);

    // Sync with Sentry
    const user = nextSession?.user;
    Sentry.setUser(
      user
        ? {
            id: user.id,
            email: user.email ?? undefined,
          }
        : null
    );

    // Sync with PostHog: auth user id as distinct_id. Email and name may
    // still be passed here, but identify() drops them (keeps is_guest only).
    const appProvider = user?.app_metadata?.provider;
    const pendingMethod = pendingAuthMethodRef.current;
    if (user) {
      pendingAuthMethodRef.current = null;
    }
    // Feature flags follow the same account, so account cohorts can target them.
    setRemoteFlagUserId(user?.id ?? null);
    syncAnalyticsAuth(user?.id ?? null, {
      auth_provider: resolveAuthProvider({
        appProvider: typeof appProvider === "string" ? appProvider : undefined,
        pendingMethod,
      }),
      email: user?.email ?? undefined,
      name: resolveAuthDisplayName(
        user?.user_metadata as Record<string, unknown> | undefined,
      ),
      is_new_user: isNewAuthUser({
        createdAt: user?.created_at,
        lastSignInAt: user?.last_sign_in_at,
        now: Date.now(),
      }),
      is_guest: user?.is_anonymous === true,
    });
  }, []);

  // #818: every auth signal funnels through one serialized gate that applies
  // only the journal's confirmed session.
  const gateRef = useRef<SessionGate | null>(null);
  // The ticker effect runs before the gate applies the first session, so the
  // gate re-ticks it on every applied session (an expiring token refreshes
  // at once instead of waiting a full interval).
  const tickerRef = useRef<{ tick(): Promise<void> } | null>(null);
  const runGate = useCallback(
    () => gateRef.current?.run() ?? Promise.resolve(),
    [],
  );

  useEffect(() => {
    // App-owned refresh: counted and fenced by the coordinator, never held
    // by a pending choice, and only a server-confirmed fatal for the still
    // confirmed identity signs out.
    const refreshNow = async () => {
      const result = await refreshCurrentIdentity({
        coordinator: sessionCoordinator,
        refreshSession: () =>
          supabase.auth.refreshSession() as unknown as Promise<{
            data: { session: StoredSession | null };
            error: unknown | null;
          }>,
        isFatalRefreshFailure,
        signOutLocal: () => supabase.auth.signOut({ scope: "local" }),
      });
      if (result.signedOut || result.session) void runGate();
      return result;
    };
    const ticker = createRefreshTicker({
      getExpiresAt: () => sessionRef.current?.expires_at ?? null,
      refresh: refreshNow,
    });
    tickerRef.current = ticker;
    const controller = createSessionRefreshController({
      refreshSession: async () => {
        if (!sessionRef.current?.refresh_token) {
          return { error: null };
        }
        const { error } = await refreshNow();
        return { error };
      },
      startAutoRefresh: () => ticker.start(),
      stopAutoRefresh: () => ticker.stop(),
      // The scoped sign-out already ran inside refreshCurrentIdentity.
      onFatalFailure: () => {
        void runGate();
      },
      getAccessTokenExpiresAt: () => sessionRef.current?.expires_at ?? null,
    });
    refreshControllerRef.current = controller;

    const subscription = AppState.addEventListener("change", (nextState) => {
      controller.handleAppStateChange(nextState);
      // Another process may have changed the choice while we were away.
      if (nextState === "active") void sessionCoordinator.notifyExternalChange();
    });
    controller.handleAppStateChange(AppState.currentState);

    return () => {
      subscription.remove();
      controller.stop();
      ticker.stop();
      if (tickerRef.current === ticker) tickerRef.current = null;
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null;
      }
    };
  }, [runGate]);

  useEffect(() => {
    let mounted = true;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const oauthCallback = getWebOAuthCallback();

    const gate = createSessionGate({
      coordinator: sessionCoordinator,
      isActive: () => mounted,
      afterApply: (stored) => {
        if (stored) void tickerRef.current?.tick();
      },
      apply: (stored, view) => {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        const nextSession = stored as unknown as Session | null;
        const current = sessionRef.current;
        const initialised = previousAuthUserIdRef.current !== undefined;
        if (
          nextSession &&
          current &&
          current.user?.id === nextSession.user?.id &&
          current.access_token === nextSession.access_token &&
          current.user?.updated_at === nextSession.user?.updated_at &&
          current.user?.is_anonymous === nextSession.user?.is_anonymous
        ) {
          setLoading(false);
          return;
        }
        if (!nextSession && !current && initialised) {
          setLoading(false);
          return;
        }
        if (nextSession) {
          if (initialised && previousAuthUserIdRef.current !== nextSession.user.id) {
            // A sign-in worked: forget earlier sign-in button waits (#804).
            signInBackoff.reset();
          }
          // Commits made outside the SDK emit no SDK event, so realtime
          // follows the confirmed token here.
          void Promise.resolve(
            supabase.realtime.setAuth(nextSession.access_token),
          ).catch(() => undefined);
          updateAuthState(nextSession);
          return;
        }
        updateAuthState(null, { withheld: view.state === "withhold" });
      },
    });
    gateRef.current = gate;

    const unsubscribeCoordinator = sessionCoordinator.subscribe(() => {
      void gate.run();
    });

    // Other tabs: a journal or session write there re-runs the gate here.
    let removeStorageListener = () => undefined as void;
    if (
      Platform.OS === "web" &&
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      const onStorage = (event: StorageEvent) => {
        if (
          event.key === null ||
          event.key === SESSION_JOURNAL_KEY ||
          event.key === sessionCoordinator.storageKey
        ) {
          void sessionCoordinator.notifyExternalChange();
        }
      };
      window.addEventListener("storage", onStorage);
      removeStorageListener = () => window.removeEventListener("storage", onStorage);
    }

    const bootstrap = async () => {
      if (oauthCallback?.status === "tokens" || oauthCallback?.status === "code") {
        // Web OAuth return: complete on an isolated client, commit only if no
        // newer choice began since the redirect left.
        try {
          const outcome = await completeOAuthRedirect({
            coordinator: sessionCoordinator,
            callback: oauthCallback,
            attemptId: Crypto.randomUUID(),
            createClient: (attemptId, seed) => createIsolatedAuthClient(attemptId, seed),
          });
          if (outcome.status === "error") {
            logError(outcome.error, {
              context: "setSessionFromOAuthUrl",
              errorType: "exception",
            });
          }
        } finally {
          clearWebOAuthCallbackParams();
        }
      } else {
        await sessionCoordinator.adoptIfMissing();
        await sessionCoordinator.clearInactivePending();
      }
      await gate.run();
    };

    void bootstrap().catch((err) => {
      if (!mounted) return;
      logError(err, { context: "getSession", errorType: "exception" });
      void gate.run();
    });

    timeoutId = setTimeout(() => {
      if (!mounted) return;
      timeoutId = null;
      log(
        "getSession timeout - keeping existing session",
        { context: "getSession" },
        "warn",
      );
      setLoading(false);
    }, AUTH_TIMEOUTS.SESSION_FETCH_TIMEOUT);

    // SDK events are hints only: the gate re-reads the journal and applies
    // the confirmed session, so a stale event changes nothing.
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted || event === "INITIAL_SESSION") return;
      void sessionCoordinator.readView().then((view) => {
        if (!mounted) return;
        if (decideAuthEvent(view, nextSession?.user?.id ?? null, event) === "ignore") {
          return;
        }
        void gate.run();
      });
    });

    return () => {
      mounted = false;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      subscription.unsubscribe();
      unsubscribeCoordinator();
      removeStorageListener();
      if (gateRef.current === gate) gateRef.current = null;
    };
  }, [updateAuthState]);

  useEffect(() => {
    if (Platform.OS !== "ios") return;
    void prefetchAppleAuthNonce();
  }, []);

  /**
   * Signs in a user with email and password
   * @param email - User's email address
   * @param password - User's password
   * @returns Promise resolving to an object with error property (null if successful)
   */
  const signIn = useCallback(async (email: string, password: string) => {
    try {
      pendingAuthMethodRef.current = "email";
      const returned: { error: Error | null } = { error: null };
      const outcome = await fencedSignIn("signed-in", async (client) => {
        const { data, error } = await client.signInWithPassword({
          email,
          password,
        });
        returned.error = error;
        return sessionOf(data, error);
      });

      if (outcome.status === "committed") {
        await runGate();
        return { error: null };
      }
      pendingAuthMethodRef.current = null;
      // A newer choice won meanwhile: no error on the winner's screen.
      if (outcome.status !== "error") return { error: null };
      if (returned.error) {
        return { error: mapAuthError(returned.error, "signIn") };
      }
      throw outcome.error;
    } catch (err) {
      pendingAuthMethodRef.current = null;
      if (err instanceof Error && isExpectedAuthError(err)) {
        return { error: mapAuthError(err, "signIn") };
      }
      logError(err, { context: "signIn" });
      return {
        error:
          err instanceof Error ? err : new Error("Unknown error in signIn"),
      };
    }
  }, [runGate]);

  /**
   * Signs up a new user with email and password
   * @param email - User's email address
   * @param password - User's password
   * @returns Promise resolving to an object with error property (null if successful)
   */
  const signInAnonymously = useCallback(async () => {
    try {
      // #818 local pre-check (inside startGuestChoice), only while the
      // session is withheld or no journal exists (never under a signed-out
      // choice): reuse a complete guest session already on this device
      // instead of minting another. Otherwise the server-side start behind
      // Turnstile (#524, web only; see guestStart.ts) runs as a fenced choice.
      const flow: { result: GuestStartFlowResult | null; thrown: unknown } = {
        result: null,
        thrown: null,
      };
      let start: RecoverableGuestStart | null = null;
      const outcome = await startGuestChoice<IsolatedAuthClient>({
        coordinator: sessionCoordinator,
        createClient: (attemptId) => createIsolatedAuthClient(attemptId),
        run: async (client) => {
          const started: { session: StoredSession | null } = { session: null };
          try {
            const readIsolated = async () => toSavedGuest((await client.getSession()).data?.session);
            start = recoverableGuestStart({
              platform: Platform.OS,
              siteKey: process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY,
              // Tag browser check failures so the screen shows the existing
              // captcha message, never raw Turnstile text (#804).
              getCaptchaToken: () =>
                anonymousCaptchaToken().catch((error: unknown) => {
                  throw tagGuestStartStage(error, "captcha");
                }),
              postGuestStart: (captchaToken) =>
                requestGuestStart({
                  apiUrl: process.env.EXPO_PUBLIC_API_URL,
                  captchaToken,
                  appVersion: APP_VERSION,
                }),
              // Isolated client: the guest session commits only if it is
              // still the newest choice when it arrives.
              setSession: async (tokens) => {
                const { data, error } = await client.setSession(tokens);
                started.session = sessionOf(data, error).session;
                return { error };
              },
              createRecovery: (readSession) =>
                createWebGuestRecovery({
                  readSession,
                  setSession: async (tokens) => {
                    const { data, error } = await client.setSession(tokens);
                    started.session = sessionOf(data, error).session;
                    return { error };
                  },
                }),
              readIsolated,
              readCommitted: async () => toSavedGuest(await sessionCoordinator.readActiveSession()),
            });
            flow.result = await start.start();
          } catch (error) {
            flow.thrown = error;
            throw error;
          }
          const result = flow.result;
          return result.ok
            ? { session: started.session, error: null }
            : { session: null, error: result.error };
        },
      });
      if (outcome.status === "adopted") {
        updateAuthState(outcome.session as unknown as Session);
        return { error: null };
      }
      if (outcome.status === "registered") {
        // A withheld registered account is left untouched; fail closed.
        return {
          error: new GuestStartError(GUEST_START_FAILED_MESSAGE, "GUEST_START_FAILED"),
        };
      }
      // A newer choice won meanwhile: no error on the winner's screen.
      if (outcome.status === "stale") return { error: null };
      if (outcome.status === "committed") {
        // The saved session no longer depends on this, so it must not hold
        // the person on the sign-in screen.
        void (start as RecoverableGuestStart | null)?.settle();
        await runGate();
        captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_STARTED, { platform: Platform.OS });
        return { error: null };
      }
      if (flow.thrown) throw flow.thrown;
      const result = flow.result;
      if (!result || result.ok) {
        throw outcome.status === "error" ? outcome.error : new Error("Could not start a guest session");
      }
      // Tag the original setSession error (keeps status/name) so the
      // screen can pick an existing guest message from it (#804).
      return {
        error: result.stage === "session"
          ? tagGuestStartStage(result.error, "session")
          : result.error,
      };
    } catch (err) {
      logError(err, { context: "signInAnonymously" });
      return {
        error: err instanceof Error ? err : new Error("Could not start a guest session"),
      };
    }
  }, [runGate, updateAuthState]);

  const signUp = useCallback(async (email: string, password: string) => {
    try {
      pendingAuthMethodRef.current = "email";
      const returned: { error: Error | null } = { error: null };
      const outcome = await fencedSignIn(
        "signed-in",
        async (client) => {
          const { data, error } = await client.signUp({
            email,
            password,
          });
          returned.error = error;
          return sessionOf(data, error);
        },
        // Email confirmation: no session yet, nothing to commit.
        { allowNoSession: true },
      );

      if (outcome.status === "committed") {
        await runGate();
        return { error: null };
      }
      if (outcome.status === "no-session") return { error: null };
      pendingAuthMethodRef.current = null;
      // A newer choice won meanwhile: no error on the winner's screen.
      if (outcome.status === "stale") return { error: null };
      if (returned.error) {
        return { error: mapAuthError(returned.error, "signUp") };
      }
      throw outcome.error;
    } catch (err) {
      pendingAuthMethodRef.current = null;
      logError(err, { context: "signUp" });
      return {
        error:
          err instanceof Error ? err : new Error("Unknown error in signUp"),
      };
    }
  }, [runGate]);

  /**
   * Signs in a user with Google.
   * Android development/production builds use native Credential Manager
   * (account drawer) + Supabase signInWithIdToken. Web, iOS, and Expo Go keep
   * the existing browser OAuth path so Apple/email flows stay unchanged.
   * @returns Promise resolving to an object with error property (null if successful)
   */
  const signInWithGoogle = useCallback(async () => {
    const attemptId = Crypto.randomUUID();
    let stage: SocialAuthStage = "provider_request";

    try {
      if (canUseNativeGoogleSignIn()) {
        stage = "native_request";
        const nativeResult = await signInWithNativeGoogle();

        if (nativeResult.status === "cancelled") {
          return handleSocialAuthFailure(
            "google",
            stage,
            new Error("Authentication was cancelled"),
            attemptId,
            true,
          );
        }

        if (nativeResult.status === "unavailable") {
          return handleSocialAuthFailure(
            "google",
            stage,
            Object.assign(new Error(nativeResult.reason), {
              code: "GOOGLE_NATIVE_UNAVAILABLE",
            }),
            attemptId,
          );
        }

        stage = "token_exchange";
        pendingAuthMethodRef.current = "google";
        const outcome = await fencedSignIn("signed-in", async (client) => {
          const { data, error } = await client.signInWithIdToken({
            provider: "google",
            token: nativeResult.idToken,
            nonce: nativeResult.rawNonce,
          });
          return sessionOf(data, error);
        });

        if (outcome.status === "committed") {
          await runGate();
          return { error: null };
        }
        pendingAuthMethodRef.current = null;
        // A newer choice won meanwhile: no error on the winner's screen.
        if (outcome.status !== "error") return { error: null };
        return handleSocialAuthFailure(
          "google",
          stage,
          outcome.error,
          attemptId,
        );
      }

      // Browser OAuth fallback (web, iOS, Expo Go, or misconfigured Android).
      const isExpoGo = Constants.appOwnership === "expo";
      const isWeb = Platform.OS === "web";

      let redirectTo: string;
      if (isWeb) {
        const appPath = getConfiguredWebAppPath();
        redirectTo =
          typeof window !== "undefined"
            ? `${window.location.origin}${appPath || ""}`
            : AuthSession.makeRedirectUri();
      } else if (isExpoGo) {
        // Use Expo's proxy service for Expo Go - this prevents email app from opening
        // useProxy is valid at runtime but not in types, so we use type assertion
        redirectTo = AuthSession.makeRedirectUri({
          useProxy: true,
        } as Parameters<typeof AuthSession.makeRedirectUri>[0]);
      } else {
        // Use SharedMoney's custom scheme for development/production builds.
        redirectTo = "sharedmoney://auth/callback";
      }

      if (isWeb) {
        // The page leaves for the provider. Record this choice and its epoch
        // so the callback commits only if nothing newer began meanwhile.
        const ticket = await sessionCoordinator.beginIntent({
          intent: "signed-in",
          leaseMs: OAUTH_LEASE_MS,
        });
        sessionCoordinator.rememberRedirectBase(ticket);
        let urlError: Error | null = null;
        let url: string | undefined;
        try {
          const { data, error } = await supabase.auth.signInWithOAuth({
            provider: "google",
            options: {
              redirectTo,
              skipBrowserRedirect: false,
            },
          });
          urlError = error;
          url = data?.url ?? undefined;
        } catch (error) {
          await sessionCoordinator.cancelIntent(ticket);
          throw error;
        }
        if (urlError || !url) {
          await sessionCoordinator.cancelIntent(ticket);
          return handleSocialAuthFailure(
            "google",
            stage,
            urlError ?? new Error("Failed to get OAuth URL"),
            attemptId,
          );
        }
        // On web, Supabase handles the redirect automatically if skipBrowserRedirect is false
        return { error: null };
      }

      // Native browser session on an isolated client: the result commits
      // only if no newer choice began while the browser was open.
      const early: { result: { error: Error | null } | null } = { result: null };
      const fail = (
        failStage: SocialAuthStage,
        error: unknown,
        cancelled = false,
      ) => {
        stage = failStage;
        early.result = handleSocialAuthFailure(
          "google",
          failStage,
          error,
          attemptId,
          cancelled,
        );
        return { session: null, error: early.result.error ?? new Error("cancelled") };
      };
      const outcome = await fencedSignIn(
        "signed-in",
        async (client) => {
          // Get the OAuth URL from Supabase
          const { data, error: urlError } = await client.signInWithOAuth({
            provider: "google",
            options: {
              redirectTo,
              skipBrowserRedirect: true,
            },
          });

          if (urlError) return fail(stage, urlError);
          if (!data?.url) return fail(stage, new Error("Failed to get OAuth URL"));

          // Open browser for authentication (native platforms only).
          // Android retries once with an explicit Custom Tabs package when the
          // default resolver finds no browser activity.
          stage = "browser_session";
          const result = await openGoogleAuthSession(
            data.url,
            redirectTo,
            {
              openAuthSession: (url, redirectUrl, options) =>
                WebBrowser.openAuthSessionAsync(url, redirectUrl, options),
              listCustomTabsBrowsers: () =>
                WebBrowser.getCustomTabsSupportingBrowsersAsync(),
            },
            Platform.OS,
          );

          if (result.type !== "success") {
            const dismissal = reportAndroidGoogleDismissal(
              Platform.OS,
              result.type,
              captureAnalyticsEvent,
            );
            if (dismissal) {
              early.result = { error: dismissal };
              return { session: null, error: dismissal };
            }

            const sessionKind = classifyGoogleAuthSessionResult(result.type);
            if (sessionKind === "cancelled") {
              pendingAuthMethodRef.current = null;
              return fail(stage, new Error("Authentication was cancelled"), true);
            }

            return fail(
              stage,
              Object.assign(
                new Error("Google sign-in did not complete. Please try again."),
                { code: `WEB_BROWSER_${result.type.toUpperCase()}` },
              ),
            );
          }

          stage = "callback_parse";
          const url = (result as { type: "success"; url: string }).url;
          const callback = parseOAuthCallbackUrl(url);

          switch (callback.status) {
            case "tokens": {
              stage = "token_exchange";
              pendingAuthMethodRef.current = "google";
              const { data: tokenData, error: sessionError } = await client.setSession({
                access_token: callback.accessToken,
                refresh_token: callback.refreshToken,
              });
              if (sessionError) {
                pendingAuthMethodRef.current = null;
                return fail(stage, sessionError);
              }
              return sessionOf(tokenData, null);
            }
            case "code": {
              stage = "token_exchange";
              pendingAuthMethodRef.current = "google";
              const { data: codeData, error: sessionError } =
                await client.exchangeCodeForSession(callback.code);
              if (sessionError) {
                pendingAuthMethodRef.current = null;
                return fail(stage, sessionError);
              }
              return sessionOf(codeData, null);
            }
            case "error": {
              const cancelled = callback.error === "access_denied";
              return fail(
                stage,
                Object.assign(new Error(callback.error), {
                  code: callback.error,
                }),
                cancelled,
              );
            }
            case "missing":
              return fail(stage, new Error("OAuth callback tokens were missing"));
            default: {
              const _exhaustive: never = callback;
              return fail(stage, _exhaustive);
            }
          }
        },
        { leaseMs: OAUTH_LEASE_MS },
      );

      if (outcome.status === "committed") {
        await runGate();
        return { error: null };
      }
      pendingAuthMethodRef.current = null;
      // A newer choice won meanwhile: no error on the winner's screen.
      if (outcome.status !== "error") return { error: null };
      if (early.result) return early.result;
      return handleSocialAuthFailure(
        "google",
        stage,
        outcome.error,
        attemptId,
      );
    } catch (error) {
      return handleSocialAuthFailure(
        "google",
        stage,
        error,
        attemptId,
      );
    }
  }, [runGate]);

  /**
   * Exchanges a native Apple credential for a Supabase session. The credential
   * must come from `signInAsync` invoked in a user-gesture context.
   */
  const completeAppleSignIn = useCallback(
    async (
      credential: AppleAuthentication.AppleAuthenticationCredential,
      rawNonce: string,
    ) => {
      const attemptId = Crypto.randomUUID();
      let stage: SocialAuthStage = "native_request";

      try {
        if (!credential.identityToken) {
          return handleSocialAuthFailure(
            "apple",
            stage,
            new Error("Apple did not return an identity token"),
            attemptId,
          );
        }

        stage = "token_exchange";
        pendingAuthMethodRef.current = "apple";
        const identityToken = credential.identityToken;
        const fullName = formatAppleFullName(credential.fullName);
        const metadata: { error: unknown | null } = { error: null };
        const outcome = await fencedSignIn("signed-in", async (client) => {
          const { data, error } = await client.signInWithIdToken({
            provider: "apple",
            token: identityToken,
            nonce: rawNonce,
          });
          if (error || !data?.session || !fullName) {
            return sessionOf(data, error);
          }
          // The name update runs on the same isolated client, so it is part of
          // this choice and commits (or is discarded) together with it.
          const { data: updated, error: metadataError } =
            await client.updateUser({
              data: {
                full_name: fullName,
                given_name: credential.fullName?.givenName ?? undefined,
                family_name: credential.fullName?.familyName ?? undefined,
              },
            });
          if (metadataError || !updated?.user) {
            metadata.error = metadataError;
            return sessionOf(data, null);
          }
          return {
            session: {
              ...(data.session as unknown as StoredSession),
              user: updated.user,
            } as unknown as StoredSession,
            error: null,
          };
        });

        if (outcome.status === "committed") {
          if (metadata.error) {
            handleSocialAuthFailure(
              "apple",
              "profile_update",
              metadata.error,
              attemptId,
            );
          }
          await runGate();
          return { error: null };
        }
        pendingAuthMethodRef.current = null;
        if (outcome.status !== "error") return { error: null };
        return handleSocialAuthFailure(
          "apple",
          stage,
          outcome.error,
          attemptId,
        );
      } catch (error) {
        pendingAuthMethodRef.current = null;
        return handleSocialAuthFailure("apple", stage, error, attemptId);
      } finally {
        void prefetchAppleAuthNonce();
      }
    },
    [runGate],
  );

  /**
   * Signs in a user with native Sign in with Apple and exchanges the ID token
   * for a Supabase session. Prefetches the nonce so `signInAsync` is the first
   * native call when a nonce is already ready.
   */
  const signInWithApple = useCallback(async () => {
    const attemptId = Crypto.randomUUID();
    let stage: SocialAuthStage = "native_request";

    try {
      if (Platform.OS !== "ios") {
        return { error: new Error("Apple sign-in is only available on iOS") };
      }

      let prepared = takePreparedAppleNonce();
      if (!prepared) {
        prepared = await prepareAppleNonce(appleNonceDependencies());
      }

      stage = "native_request";
      const credential = await AppleAuthentication.signInAsync(
        nativeAppleSignInOptions(prepared.hashedNonce),
      );
      return await completeAppleSignIn(credential, prepared.rawNonce);
    } catch (error) {
      void prefetchAppleAuthNonce();
      return handleSocialAuthFailure("apple", stage, error, attemptId);
    }
  }, [completeAppleSignIn]);

  /**
   * Verifies a WhatsApp OTP and establishes a Supabase session.
   * Gated by EXPO_PUBLIC_ENABLE_WHATSAPP_OTP_LOGIN + server ENABLE_WHATSAPP_OTP_LOGIN.
   */
  const signInWithWhatsAppOtp = useCallback(
    async (phoneE164: string, code: string) => {
      try {
        const result = await verifyWhatsAppOtp(phoneE164, code);
        pendingAuthMethodRef.current = "whatsapp";
        const outcome = await fencedSignIn("signed-in", async (client) => {
          const { data, error } = await client.setSession({
            access_token: result.session.access_token,
            refresh_token: result.session.refresh_token,
          });
          return sessionOf(data, error);
        });
        if (outcome.status === "committed") {
          await runGate();
          return { error: null };
        }
        pendingAuthMethodRef.current = null;
        // A newer choice won meanwhile: no error on the winner's screen.
        if (outcome.status !== "error") return { error: null };
        const error =
          outcome.error instanceof Error
            ? outcome.error
            : new Error("Session was not created after WhatsApp OTP sign-in");
        recordWhatsAppOtpFailure({ step: "verify", error });
        return { error };
      } catch (err) {
        pendingAuthMethodRef.current = null;
        const error =
          err instanceof Error
            ? err
            : new Error("WhatsApp sign-in failed. Please try again.");
        recordWhatsAppOtpFailure({ step: "verify", error });
        return { error };
      }
    },
    [runGate],
  );

  /**
   * Signs out the current user
   * Clears the session state and signs out from Supabase
   */
  const signOut = useCallback(async () => {
    // Capture the outgoing token before the tombstone hides it from the SDK.
    const outgoingToken = sessionRef.current?.access_token ?? null;
    const result = await performLocalLogout({
      commitTombstone: () => sessionCoordinator.commitTombstone(),
      isTombstoneCurrent: (epoch) =>
        sessionCoordinator.isTombstoneCurrent(epoch),
      cleanupPushToken: async () => {
        try {
          return await unregisterCurrentPushToken(outgoingToken ?? undefined);
        } finally {
          // The SDK sees no session under the tombstone, so revoke explicitly.
          if (outgoingToken) {
            await supabase.auth.admin
              .signOut(outgoingToken, "local")
              .catch(() => undefined);
          }
        }
      },
      signOut: (options) => supabase.auth.signOut(options),
      clearAuthState: () => updateAuthState(null),
    });

    const cleanupFailures = result.cleanupResult?.failureStages ?? [];
    if (cleanupFailures.length > 0 || result.failureStages.length > 0) {
      log(
        "Local logout completed with fallback cleanup",
        {
          cleanupStatus: result.cleanupResult?.status,
          cleanupFailures,
          logoutFailures: result.failureStages,
        },
        "warn",
      );
    }
  }, [updateAuthState]);

  // Memoize context value to prevent unnecessary re-renders
  const contextValue = useMemo(
    () => ({
      session,
      user,
      loading,
      signIn,
      signUp,
      signInWithGoogle,
      signInWithApple,
      completeAppleSignIn,
      signInWithWhatsAppOtp,
      signInAnonymously,
      signOut,
    }),
    [
      session,
      user,
      loading,
      signIn,
      signUp,
      signInWithGoogle,
      signInWithApple,
      completeAppleSignIn,
      signInWithWhatsAppOtp,
      signInAnonymously,
      signOut,
    ]
  );

  return (
    <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>
  );
};

/**
 * Hook to access the authentication context
 * @returns The authentication context with session, user, loading state, and auth methods
 * @throws Error if used outside of AuthProvider
 */
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
