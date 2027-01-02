import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput as RNTextInput,
  useWindowDimensions,
  View,
  type AlertButton,
} from "react-native";
import {
  ActivityIndicator,
  Button,
  Surface,
  Text,
  TextInput,
  useTheme,
} from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { CountryCodePicker } from "../components/CountryCodePicker";
import { isAuthDesktopWebViewport } from "../constants/layout";
import {
  handleSocialAuthFailure,
  prefetchAppleAuthNonce,
  useAuth,
} from "../contexts/AuthContext";
import { useGuestFlags } from "../hooks/useGuestFlags";
import { useSignInBackoff } from "../hooks/useSignInBackoff";
import {
  canStartGuestSession,
  GuestStartError,
  GUEST_START_FAILED_MESSAGE,
  GUEST_START_UNAVAILABLE_MESSAGE,
} from "../utils/guestStart";
import { guestStartDisplayMessage } from "../utils/guestStartMessage";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import {
  appleSignInRequestFromNonce,
  takePreparedAppleNonce,
} from "../utils/appleAuth";
import {
  CountryCode,
  countryCodes,
  getCountryByCode,
} from "../utils/countryCodes";
import {
  formatE164ForDisplay,
  formatNationalAsYouType,
  formatResendCountdown,
  formatTryAgainCountdown,
  WHATSAPP_OTP_RESEND_COOLDOWN_SECONDS,
  WHATSAPP_SEND_FAILED_DEV_HINT,
  WHATSAPP_SEND_FAILED_LINK_LABEL,
  WHATSAPP_SEND_FAILED_USER_MESSAGE,
} from "../utils/phoneDisplay";
import {
  DEFAULT_PHONE_COUNTRY_CODE,
  normalizePhoneToE164,
} from "../utils/phoneValidation";
import {
  sendWhatsAppOtp,
  WhatsAppOtpApiError,
} from "../utils/whatsappOtpApi";
import { userMessageForWhatsAppOtpError } from "../utils/whatsappOtpErrors";
import { recordWhatsAppOtpFailure } from "../utils/whatsappOtpTelemetry";
import {
  mapAuthFailureReason,
  type AuthFunnelMethod,
  type AuthFunnelMode,
} from "../utils/authFunnelEvents";
import {
  captureAnalyticsEvent,
  captureAuthFailed,
  captureAuthMethodSelected,
  captureAuthScreenViewed,
} from "../utils/posthogAnalytics";
import {
  getBrowserUnavailableAlertActions,
  readSocialAuthKind,
  type BrowserUnavailableAlertAction,
} from "../utils/socialAuth";
import { isWhatsAppOtpLoginEnabled } from "../utils/whatsappOtpLogin";
import {
  dismissWebAuthShell,
  isWebAuthShellActive,
  WEB_AUTH_SHELL_HEADER_HEIGHT,
  WEB_AUTH_SHELL_LOGO_GAP_PX,
  WEB_AUTH_SHELL_LOGO_PX,
  WEB_AUTH_SHELL_TOP_PX,
} from "../utils/webAuthShell";

type AuthStep = "methods" | "email" | "phone" | "otp";
type WhatsAppLoadingKind = "send" | "verify" | null;
type WhatsAppOtpIssue =
  | "send_failed"
  | "mismatch"
  | "expired"
  | "locked"
  | null;

const PHONE_FIELD_HEIGHT = 56;
const PHONE_FIELD_RADIUS = 4;
const OTP_CODE_LENGTH = 6;
/** Widest method label ("Continue with WhatsApp") so icon columns share one x. */
const METHOD_LABEL_MIN_WIDTH = 196;

function browserUnavailableAlertButtons(
  whatsappEnabled: boolean,
  handlers: { onWhatsApp: () => void; onEmail: () => void },
): AlertButton[] {
  return getBrowserUnavailableAlertActions(whatsappEnabled).map((action) =>
    alertButtonForBrowserAction(action, handlers),
  );
}

function alertButtonForBrowserAction(
  action: BrowserUnavailableAlertAction,
  handlers: { onWhatsApp: () => void; onEmail: () => void },
): AlertButton {
  switch (action.id) {
    case "whatsapp":
      return { text: action.text, onPress: handlers.onWhatsApp };
    case "email":
      return { text: action.text, onPress: handlers.onEmail };
    case "dismiss":
      return { text: action.text, style: "cancel" };
    default: {
      const _exhaustive: never = action.id;
      return _exhaustive;
    }
  }
}

function otpIssueFromPreview(
  previewOtpIssue: WhatsAppOtpIssue | undefined,
  previewFormError: string | null | undefined,
): WhatsAppOtpIssue {
  if (previewOtpIssue) return previewOtpIssue;
  if (!previewFormError) return null;
  const lower = previewFormError.toLowerCase();
  if (lower.includes("whatsapp") || lower.includes("couldn't send")) {
    return "send_failed";
  }
  if (lower.includes("expired")) return "expired";
  if (lower.includes("too many")) return "locked";
  if (lower.includes("incorrect")) return "mismatch";
  return null;
}

function messageForOtpIssue(issue: WhatsAppOtpIssue): string | null {
  switch (issue) {
    case "send_failed":
      return WHATSAPP_SEND_FAILED_USER_MESSAGE;
    case "mismatch":
      return "Incorrect code. Try again.";
    case "expired":
      return "This code has expired.";
    case "locked":
      return "Too many incorrect attempts.";
    case null:
      return null;
    default: {
      const _exhaustive: never = issue;
      return _exhaustive;
    }
  }
}

function logWhatsAppSendDevHint(err: unknown): void {
  const isPreview = Boolean(
    process.env.EXPO_PUBLIC_WHATSAPP_OTP_UI_PREVIEW?.trim(),
  );
  if (!__DEV__ && !isPreview) return;
  const detail =
    err instanceof Error ? err.message : String(err ?? "unknown");
  console.warn(`[whatsapp-otp] ${WHATSAPP_SEND_FAILED_DEV_HINT}`, detail);
}

interface AuthScreenProps {
  onToggleMode: () => void;
  isSignUp: boolean;
  /** Design-review only. Never set from production App.tsx. */
  previewInitialStep?: AuthStep;
  /** Design-review only. Seeds the OTP screen phone label. */
  previewPhoneE164?: string;
  /** Design-review only. Seeds error copy on phone/OTP screens. */
  previewFormError?: string | null;
  /** Design-review only. Structured WhatsApp OTP error state. */
  previewOtpIssue?: WhatsAppOtpIssue;
  /** Design-review only. Locks a send/verify button loading label. */
  previewWhatsAppLoading?: WhatsAppLoadingKind;
  /** Design-review only. Seeds resend cooldown seconds. */
  previewResendSeconds?: number;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  onToggleMode,
  isSignUp,
  previewInitialStep,
  previewPhoneE164,
  previewFormError = null,
  previewOtpIssue,
  previewWhatsAppLoading = null,
  previewResendSeconds,
}) => {
  const whatsappOtpEnabled = isWhatsAppOtpLoginEnabled();
  const initialCountry =
    getCountryByCode(DEFAULT_PHONE_COUNTRY_CODE) ??
    countryCodes.find((c) => c.code === "IN") ??
    countryCodes[0];
  const initialOtpIssue = otpIssueFromPreview(previewOtpIssue, previewFormError);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phoneNational, setPhoneNational] = useState(() => {
    if (previewInitialStep !== "phone" && previewInitialStep !== "otp") {
      return "";
    }
    return formatNationalAsYouType("9876543210", initialCountry.dialCode);
  });
  const [otpCode, setOtpCode] = useState("");
  const [phoneE164, setPhoneE164] = useState<string | null>(
    previewPhoneE164 ?? null,
  );
  const [selectedCountry, setSelectedCountry] = useState<CountryCode>(
    () => initialCountry,
  );
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  const [authStep, setAuthStep] = useState<AuthStep>(
    previewInitialStep && whatsappOtpEnabled ? previewInitialStep : "methods",
  );
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [appleLoading, setAppleLoading] = useState(false);
  const [guestLoading, setGuestLoading] = useState(false);
  const [guestStopped, setGuestStopped] = useState(false);
  const [guestError, setGuestError] = useState<string | null>(null);
  const [whatsappLoading, setWhatsappLoading] = useState<WhatsAppLoadingKind>(
    previewWhatsAppLoading,
  );
  const [appleSignInAvailable, setAppleSignInAvailable] = useState(false);
  const [appleAvailabilityResolved, setAppleAvailabilityResolved] = useState(
    () => Platform.OS !== "ios",
  );
  const [showPassword, setShowPassword] = useState(false);
  const [phoneFieldFocused, setPhoneFieldFocused] = useState(false);
  const [countryFieldFocused, setCountryFieldFocused] = useState(false);
  const [otpIssue, setOtpIssue] = useState<WhatsAppOtpIssue>(initialOtpIssue);
  const [formError, setFormError] = useState<string | null>(
    messageForOtpIssue(initialOtpIssue) ?? previewFormError,
  );
  const [resendSeconds, setResendSeconds] = useState(
    previewResendSeconds ??
      (previewInitialStep === "otp" ? WHATSAPP_OTP_RESEND_COOLDOWN_SECONDS : 0),
  );
  const emailInputRef = useRef<any>(null);
  const phoneInputRef = useRef<any>(null);
  const otpInputRef = useRef<any>(null);
  const otpSubmitLockRef = useRef(false);
  // Set synchronously when Google, Apple or guest starts, so two taps in the
  // same frame (before the disabled state renders) cannot both start (#804).
  const socialStartLockRef = useRef(false);
  const lastAuthScreenViewKey = useRef<string | null>(null);
  const {
    signIn,
    signUp,
    signInWithGoogle,
    signInWithApple,
    completeAppleSignIn,
    signInWithWhatsAppOtp,
    signInAnonymously,
  } = useAuth();
  const { entryEnabled: guestFlagOn } = useGuestFlags();
  // Guest start needs a Turnstile token (web + site key). Hide the entry
  // where it cannot complete instead of failing after the tap.
  const guestEntryEnabled =
    guestFlagOn &&
    canStartGuestSession(process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY, Platform.OS);
  useEffect(() => {
    if (!guestEntryEnabled) return;
    captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_ENTRY_SHOWN, { platform: Platform.OS });
  }, [guestEntryEnabled]);
  const theme = useTheme();
  const signInBackoff = useSignInBackoff();
  const { width } = useWindowDimensions();
  const isDesktopWeb = isAuthDesktopWebViewport(Platform.OS, width);
  const [loginShellVisible, setLoginShellVisible] = useState(
    () => Platform.OS === "web" && isWebAuthShellActive(),
  );
  // The HTML title is the mobile LCP element. Keep React from painting a
  // second copy until the visitor leaves the methods step.
  const shellOwnsHeader =
    loginShellVisible && !isDesktopWeb && authStep === "methods" && !isSignUp;
  const socialLoading =
    googleLoading || appleLoading || guestLoading || Boolean(whatsappLoading);
  const formDisabled = loading || socialLoading;
  // Per-button wait after a failed start (#804); other ways stay usable.
  const googleDisabled = formDisabled || signInBackoff.google.blocked;
  const appleDisabled = formDisabled || signInBackoff.apple.blocked;
  const guestDisabled = formDisabled || signInBackoff.guest.blocked;
  const sendButtonLabel =
    whatsappLoading === "send" ? "Sending…" : "Send WhatsApp code";
  const verifyButtonLabel =
    whatsappLoading === "verify" ? "Verifying…" : "Verify and continue";
  const displayedPhone = phoneE164
    ? formatE164ForDisplay(phoneE164)
    : "your WhatsApp";
  const emailInvalid = Boolean(formError && formError.toLowerCase().includes("email"));
  const passwordInvalid = Boolean(
    formError && formError.toLowerCase().includes("password")
  );
  const accountPrompt = isSignUp
    ? "Already have an account?"
    : "New to SharedMoney?";
  const accountAction = isSignUp ? "Sign In" : "Create account";
  const authMode: AuthFunnelMode = isSignUp ? "sign_up" : "sign_in";
  const trackAuthMethod = (method: AuthFunnelMethod) => {
    captureAuthMethodSelected(method, authMode);
  };

  useEffect(() => {
    if (!loginShellVisible) return;
    if (isSignUp || authStep !== "methods") {
      dismissWebAuthShell();
      setLoginShellVisible(false);
    }
  }, [authStep, isSignUp, loginShellVisible]);

  useEffect(() => {
    let mounted = true;

    if (Platform.OS !== "ios") {
      setAppleSignInAvailable(false);
      return () => {
        mounted = false;
      };
    }

    void prefetchAppleAuthNonce();
    AppleAuthentication.isAvailableAsync()
      .then((available) => {
        if (!mounted) return;
        setAppleSignInAvailable(available);
        setAppleAvailabilityResolved(true);
      })
      .catch(() => {
        if (!mounted) return;
        setAppleSignInAvailable(false);
        setAppleAvailabilityResolved(true);
      });

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!appleAvailabilityResolved) return;
    const viewKey = `${authStep}|${authMode}`;
    if (lastAuthScreenViewKey.current === viewKey) return;
    lastAuthScreenViewKey.current = viewKey;
    captureAuthScreenViewed({
      step: authStep,
      mode: authMode,
      whatsappEnabled: whatsappOtpEnabled,
      appleAvailable: appleSignInAvailable,
    });
  }, [
    appleAvailabilityResolved,
    appleSignInAvailable,
    authMode,
    authStep,
    whatsappOtpEnabled,
  ]);

  useEffect(() => {
    if (authStep === "email") {
      const focusTimer = setTimeout(() => emailInputRef.current?.focus(), 0);
      return () => clearTimeout(focusTimer);
    }
    if (authStep === "phone") {
      setPhoneFieldFocused(true);
      const focusTimer = setTimeout(() => phoneInputRef.current?.focus(), 0);
      return () => clearTimeout(focusTimer);
    }
    if (authStep === "otp") {
      const focusTimer = setTimeout(() => otpInputRef.current?.focus(), 0);
      return () => clearTimeout(focusTimer);
    }
  }, [authStep]);

  useEffect(() => {
    // Freeze countdown when a design-review preview seeds a fixed value.
    if (previewResendSeconds != null) return;
    if (resendSeconds <= 0) return;
    const timer = setTimeout(() => setResendSeconds((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [previewResendSeconds, resendSeconds]);

  const clearFormError = () => {
    if (formError) setFormError(null);
    if (otpIssue) setOtpIssue(null);
  };

  const focusOtpInput = () => {
    setTimeout(() => {
      otpInputRef.current?.focus?.();
    }, 0);
  };

  const applyOtpApiError = (
    err: unknown,
    fallback: string,
    step: "send" | "verify",
  ) => {
    const mapped = err instanceof Error ? err : new Error(fallback);
    captureAuthFailed("whatsapp", mapAuthFailureReason(mapped));
    if (step === "send") {
      recordWhatsAppOtpFailure({ step, error: mapped });
    }
    if (err instanceof WhatsAppOtpApiError) {
      switch (err.code) {
        case "WHATSAPP_SEND_FAILED":
          logWhatsAppSendDevHint(err);
          setOtpIssue("send_failed");
          setFormError(WHATSAPP_SEND_FAILED_USER_MESSAGE);
          return;
        case "OTP_MISMATCH":
          setOtpIssue("mismatch");
          setFormError(err.message || "Incorrect code. Try again.");
          setOtpCode("");
          focusOtpInput();
          return;
        case "OTP_EXPIRED":
          setOtpIssue("expired");
          setFormError(err.message || "This code has expired. Request a new one.");
          setOtpCode("");
          return;
        case "OTP_LOCKED": {
          setOtpIssue("locked");
          setFormError(err.message || "Too many incorrect attempts.");
          setOtpCode("");
          if (
            typeof err.retryAfterSeconds === "number" &&
            err.retryAfterSeconds > 0
          ) {
            setResendSeconds(err.retryAfterSeconds);
          }
          return;
        }
        case "OTP_INVALID":
          if (/expired/i.test(err.message)) {
            setOtpIssue("expired");
          } else if (/too many/i.test(err.message)) {
            setOtpIssue("locked");
          } else {
            setOtpIssue(null);
          }
          setFormError(userMessageForWhatsAppOtpError(err, fallback));
          setOtpCode("");
          return;
        case "RATE_LIMITED":
        case "RATE_LIMIT":
          setOtpIssue(null);
          setFormError(err.message || fallback);
          if (
            typeof err.retryAfterSeconds === "number" &&
            err.retryAfterSeconds > 0
          ) {
            setResendSeconds(err.retryAfterSeconds);
          }
          return;
        case "FEATURE_DISABLED":
        case "VALIDATION_ERROR":
        case "METHOD_NOT_ALLOWED":
        case "WHATSAPP_BUDGET_EXHAUSTED":
          setOtpIssue(null);
          setFormError(userMessageForWhatsAppOtpError(err, fallback));
          return;
        default:
          setOtpIssue(null);
          setFormError(userMessageForWhatsAppOtpError(err, fallback));
          return;
      }
    }
    const message = userMessageForWhatsAppOtpError(err, fallback);
    if (/couldn't send|could not send/i.test(message)) {
      logWhatsAppSendDevHint(err);
      setOtpIssue("send_failed");
      setFormError(WHATSAPP_SEND_FAILED_USER_MESSAGE);
      return;
    }
    setOtpIssue(null);
    setFormError(message);
  };

  const showEmailForm = () => {
    trackAuthMethod("email");
    clearFormError();
    setAuthStep("email");
  };

  const showPhoneForm = () => {
    clearFormError();
    setOtpCode("");
    setAuthStep("phone");
  };

  const showMethods = () => {
    Keyboard.dismiss();
    clearFormError();
    setOtpCode("");
    setAuthStep("methods");
  };

  const toggleMode = () => {
    clearFormError();
    onToggleMode();
  };

  const handleSubmit = async () => {
    const trimmedEmail = email.trim();
    setFormError(null);

    if (!trimmedEmail) {
      setFormError("Enter your email address.");
      Alert.alert("Error", "Please fill in all fields");
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError("Enter a valid email address.");
      return;
    }

    if (!password.trim()) {
      setFormError("Enter your password.");
      Alert.alert("Error", "Please fill in all fields");
      return;
    }

    if (password.length < 6) {
      setFormError("Password must be at least 6 characters.");
      Alert.alert("Error", "Password must be at least 6 characters");
      return;
    }

    setLoading(true);
    try {
      const result = isSignUp
        ? await signUp(trimmedEmail, password)
        : await signIn(trimmedEmail, password);

      if (result.error) {
        captureAuthFailed("email", mapAuthFailureReason(result.error));
        const errorMessage = result.error.message || "An error occurred";
        const errorTitle = isSignUp ? "Sign Up Failed" : "Sign In Failed";
        setFormError(errorMessage);
        Alert.alert(errorTitle, errorMessage, [{ text: "OK", style: "default" }]);
      }
    } catch (err) {
      console.error("Unexpected error in authentication:", err);
      captureAuthFailed("email", mapAuthFailureReason(err));
      Alert.alert("Error", "An unexpected error occurred");
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (googleDisabled || socialStartLockRef.current) return;
    trackAuthMethod("google");
    socialStartLockRef.current = true;
    setGoogleLoading(true);
    try {
      const { error } = await signInWithGoogle();
      if (error) {
        // A cancelled sheet comes back as { error: null }, so it never waits.
        signInBackoff.recordResult("google", { error });
        const socialKind = readSocialAuthKind(error);
        if (!socialKind) {
          captureAuthFailed("google", mapAuthFailureReason(error));
        }
        if (socialKind === "browser_unavailable") {
          Alert.alert(
            "Google sign-in needs a browser",
            error.message,
            browserUnavailableAlertButtons(whatsappOtpEnabled, {
              onWhatsApp: showPhoneForm,
              onEmail: showEmailForm,
            }),
          );
          return;
        }
        Alert.alert("Google Sign In Failed", error.message || "Failed to sign in with Google", [
          { text: "OK", style: "default" },
        ]);
      }
    } catch (err) {
      console.error("Error in Google sign in:", err);
      signInBackoff.recordFailure("google");
      captureAuthFailed("google", mapAuthFailureReason(err));
      Alert.alert("Error", "An unexpected error occurred. Please try again.", [
        { text: "OK", style: "default" },
      ]);
    } finally {
      socialStartLockRef.current = false;
      setGoogleLoading(false);
    }
  };

  const showAppleSignInError = (error: unknown) => {
    const err = error instanceof Error ? error : new Error("Failed to sign in with Apple");
    // Only real failures reach here: a cancel returns { error: null }.
    signInBackoff.recordResult("apple", { error: err });
    if (!readSocialAuthKind(err)) {
      captureAuthFailed("apple", mapAuthFailureReason(err));
    }
    Alert.alert("Apple Sign In Failed", err.message || "Failed to sign in with Apple", [
      { text: "OK", style: "default" },
    ]);
  };

  const handleAppleSignIn = () => {
    if (appleDisabled || socialStartLockRef.current) return;
    trackAuthMethod("apple");
    const prepared = takePreparedAppleNonce();
    if (!prepared) {
      socialStartLockRef.current = true;
      setAppleLoading(true);
      void signInWithApple()
        .then(({ error }) => {
          if (error) showAppleSignInError(error);
        })
        .catch((err) => {
          console.error("Error in Apple sign in:", err);
          signInBackoff.recordFailure("apple");
          captureAuthFailed("apple", mapAuthFailureReason(err));
          Alert.alert("Error", "An unexpected error occurred. Please try again.", [
            { text: "OK", style: "default" },
          ]);
        })
        .finally(() => {
          socialStartLockRef.current = false;
          setAppleLoading(false);
        });
      return;
    }

    const request = appleSignInRequestFromNonce(prepared.hashedNonce);
    const nativePromise = AppleAuthentication.signInAsync({
      nonce: request.nonce,
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
    });
    socialStartLockRef.current = true;
    setAppleLoading(true);
    void nativePromise
      .then(async (credential) => {
        const { error } = await completeAppleSignIn(credential, prepared.rawNonce);
        if (error) showAppleSignInError(error);
      })
      .catch((err) => {
        const { error } = handleSocialAuthFailure(
          "apple",
          "native_request",
          err,
          Crypto.randomUUID(),
        );
        if (error) showAppleSignInError(error);
      })
      .finally(() => {
        socialStartLockRef.current = false;
        setAppleLoading(false);
        void prefetchAppleAuthNonce();
      });
  };

  const handleGuestStart = async () => {
    if (guestDisabled || socialStartLockRef.current) return;
    socialStartLockRef.current = true;
    setGuestError(null);
    setGuestLoading(true);
    try {
      captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_START_TAPPED, { platform: Platform.OS });
      const { error } = await signInAnonymously();
      if (error) {
        captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_START_FAILED, {
          platform: Platform.OS,
          reason_code: error instanceof GuestStartError ? error.code : "GUEST_START_FAILED",
        });
        const { confirmedShutdown, status } = error as { confirmedShutdown?: boolean; status?: number };
        if (status === 426) return;
        if (confirmedShutdown) {
          setGuestStopped(true);
          setGuestError(GUEST_START_UNAVAILABLE_MESSAGE);
          return;
        }
        signInBackoff.recordResult("guest", { error });
        setGuestError(guestStartDisplayMessage(error));
      }
    } catch {
      signInBackoff.recordFailure("guest");
      setGuestError(GUEST_START_FAILED_MESSAGE);
    } finally {
      socialStartLockRef.current = false;
      setGuestLoading(false);
    }
  };

  const handleSendWhatsAppOtp = async () => {
    if (whatsappLoading) return;
    clearFormError();
    const normalized = normalizePhoneToE164(
      phoneNational,
      selectedCountry.code,
    );
    if (!normalized) {
      setFormError("Enter a valid phone number with country code.");
      return;
    }

    trackAuthMethod("whatsapp");
    setWhatsappLoading("send");
    try {
      const result = await sendWhatsAppOtp(normalized);
      setPhoneE164(normalized);
      setOtpIssue(null);
      setOtpCode("");
      setResendSeconds(
        result.resend_after || WHATSAPP_OTP_RESEND_COOLDOWN_SECONDS,
      );
      setAuthStep("otp");
    } catch (err) {
      applyOtpApiError(err, "Couldn't send WhatsApp code.", "send");
    } finally {
      setWhatsappLoading(null);
    }
  };

  const handleVerifyWhatsAppOtp = async (codeOverride?: string) => {
    if (
      whatsappLoading ||
      otpSubmitLockRef.current ||
      otpIssue === "expired" ||
      otpIssue === "locked"
    ) {
      return;
    }
    clearFormError();
    if (!phoneE164) {
      setFormError("Request a new code and try again.");
      setAuthStep("phone");
      return;
    }
    const trimmed = (codeOverride ?? otpCode).trim();
    if (!/^\d{6}$/.test(trimmed)) {
      setFormError("Enter the 6-digit code from WhatsApp.");
      return;
    }

    otpSubmitLockRef.current = true;
    setWhatsappLoading("verify");
    try {
      const { error } = await signInWithWhatsAppOtp(phoneE164, trimmed);
      if (error) {
        applyOtpApiError(error, "Incorrect code. Try again.", "verify");
      }
    } catch (err) {
      applyOtpApiError(err, "Couldn't verify the code. Try again.", "verify");
    } finally {
      otpSubmitLockRef.current = false;
      setWhatsappLoading(null);
    }
  };

  const handleOtpCodeChange = (value: string) => {
    if (otpIssue === "expired" || otpIssue === "locked") return;
    const digits = value.replace(/\D/g, "").slice(0, OTP_CODE_LENGTH);
    setOtpCode(digits);
    if (otpIssue === "mismatch") {
      setOtpIssue(null);
      setFormError(null);
    } else {
      clearFormError();
    }
    if (digits.length === OTP_CODE_LENGTH) {
      void handleVerifyWhatsAppOtp(digits);
    }
  };

  const handleResendWhatsAppOtp = async () => {
    if (resendSeconds > 0 || !phoneE164 || whatsappLoading) return;
    setWhatsappLoading("send");
    clearFormError();
    try {
      const result = await sendWhatsAppOtp(phoneE164);
      setOtpIssue(null);
      setOtpCode("");
      setResendSeconds(
        result.resend_after || WHATSAPP_OTP_RESEND_COOLDOWN_SECONDS,
      );
      focusOtpInput();
    } catch (err) {
      applyOtpApiError(err, "Couldn't send a new code.", "send");
    } finally {
      setWhatsappLoading(null);
    }
  };

  const phoneControlBorder = (focused: boolean) => {
    if (formError) return theme.colors.error;
    if (focused) return theme.colors.primary;
    return theme.colors.outline;
  };

  const renderLogo = (size: "compact" | "desktop") => (
    <Image
      source={require("../assets/logo.png")}
      style={size === "desktop" ? styles.desktopLogo : styles.logo}
      resizeMode="contain"
      accessibilityLabel="SharedMoney app icon"
    />
  );

  const renderAccountToggle = () => (
    <View style={styles.accountToggle}>
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
        {accountPrompt}{" "}
      </Text>
      <Button
        mode="text"
        compact
        onPress={toggleMode}
        disabled={formDisabled}
        contentStyle={styles.accountToggleButtonContent}
        labelStyle={styles.accountToggleButtonLabel}
      >
        {accountAction}
      </Button>
    </View>
  );

  const renderMethods = () => (
    <View style={styles.methodScreen}>
      {shellOwnsHeader ? (
        <View
          style={styles.shellHeaderSlot}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
      ) : (
        <>
          {!isDesktopWeb ? renderLogo("compact") : null}
          <Text variant="headlineSmall" style={[styles.methodTitle, { color: theme.colors.onBackground }]}>
            {isSignUp ? "Create your account" : "Log in to SharedMoney"}
          </Text>
        </>
      )}

      <View style={styles.methodStack}>
        {appleSignInAvailable ? (
          <View
            testID="auth-apple-button-container"
            pointerEvents={appleDisabled ? "none" : "auto"}
            style={[
              styles.appleButtonContainer,
              appleDisabled && styles.disabledSocialButton,
            ]}
          >
            <AppleAuthentication.AppleAuthenticationButton
              buttonType={
                AppleAuthentication.AppleAuthenticationButtonType.CONTINUE
              }
              buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
              cornerRadius={8}
              onPress={handleAppleSignIn}
              style={styles.appleButton}
              // Apple draws the button text natively; only the spoken label
              // can carry the wait.
              accessibilityLabel={signInBackoff.apple.label ?? "Continue with Apple"}
            />
          </View>
        ) : null}

        <Button
          testID="auth-google-button"
          mode="contained"
          icon="google"
          onPress={handleGoogleSignIn}
          disabled={googleDisabled}
          loading={googleLoading}
          style={styles.methodButton}
          contentStyle={styles.methodButtonContent}
          labelStyle={styles.methodButtonLabel}
        >
          {signInBackoff.google.label ?? "Continue with Google"}
        </Button>

        <Button
          testID="auth-email-button"
          mode="outlined"
          icon="email"
          onPress={showEmailForm}
          disabled={formDisabled}
          style={styles.methodButton}
          contentStyle={styles.methodButtonContent}
          labelStyle={styles.methodButtonLabel}
        >
          Continue with email
        </Button>

        {whatsappOtpEnabled ? (
          <Button
            mode="outlined"
            icon="whatsapp"
            onPress={showPhoneForm}
            disabled={formDisabled}
            style={styles.methodButton}
            contentStyle={styles.methodButtonContent}
            labelStyle={styles.methodButtonLabel}
            accessibilityLabel="Continue with WhatsApp"
          >
            Continue with WhatsApp
          </Button>
        ) : null}
      </View>

      {(guestEntryEnabled || guestStopped) && guestError ? (
        <Text
          testID="guest-start-error"
          style={[styles.guestError, { color: theme.colors.error }]}
        >
          {guestError}
        </Text>
      ) : null}

      {guestEntryEnabled && !guestStopped ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={signInBackoff.guest.label ?? "Try it without an account"}
          accessibilityState={{ disabled: guestDisabled, busy: guestLoading }}
          onPress={() => handleGuestStart()}
          disabled={guestDisabled}
          testID="guest-try-without-account"
          style={[styles.guestEntry, guestError ? styles.guestEntryAfterError : null]}
        >
          <View style={styles.guestEntryRow}>
            {guestLoading ? (
              <ActivityIndicator
                size={14}
                color={theme.colors.onSurfaceDisabled}
                style={styles.guestEntrySpinner}
              />
            ) : null}
            <Text
              style={{
                color: guestDisabled ? theme.colors.onSurfaceDisabled : theme.colors.primary,
                fontWeight: "600",
                textAlign: "center",
              }}
            >
              {signInBackoff.guest.label ?? "Try it without an account"}
            </Text>
          </View>
        </Pressable>
      ) : null}

      {renderAccountToggle()}
    </View>
  );

  const renderEmailForm = () => (
    <View style={styles.emailScreen}>
      <Button
        mode="text"
        icon="arrow-left"
        onPress={showMethods}
        disabled={formDisabled}
        style={styles.backButton}
        contentStyle={styles.backButtonContent}
      >
        All sign-in methods
      </Button>

      <Text variant="headlineSmall" style={[styles.emailTitle, { color: theme.colors.onBackground }]}>
        {isSignUp ? "Create your account" : "Log in with email"}
      </Text>

      <TextInput
        ref={emailInputRef}
        label="Email"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          clearFormError();
        }}
        mode="outlined"
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        textContentType="emailAddress"
        accessibilityLabel="Email"
        accessibilityHint="Enter the email address for your SharedMoney account"
        aria-describedby={formError ? "auth-form-error" : undefined}
        aria-invalid={emailInvalid || undefined}
        disabled={formDisabled}
        error={emailInvalid}
        style={styles.input}
      />

      <TextInput
        label="Password"
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          clearFormError();
        }}
        mode="outlined"
        secureTextEntry={!showPassword}
        autoCapitalize="none"
        autoComplete="password"
        textContentType={isSignUp ? "newPassword" : "password"}
        accessibilityLabel="Password"
        accessibilityHint="Enter your SharedMoney password"
        aria-describedby={formError ? "auth-form-error" : undefined}
        aria-invalid={passwordInvalid || undefined}
        disabled={formDisabled}
        error={passwordInvalid}
        style={styles.input}
        right={
          <TextInput.Icon
            icon={showPassword ? "eye-off" : "eye"}
            accessibilityLabel={showPassword ? "Hide password" : "Show password"}
            forceTextInputFocus={false}
            onPress={() => setShowPassword(!showPassword)}
          />
        }
      />

      {formError ? (
        <Text
          nativeID="auth-form-error"
          accessibilityRole="alert"
          variant="bodyMedium"
          style={[styles.formError, { color: theme.colors.error }]}
        >
          {formError}
        </Text>
      ) : null}

      <Button
        mode="contained"
        onPress={handleSubmit}
        disabled={formDisabled}
        loading={loading}
        style={styles.methodButton}
        contentStyle={styles.methodButtonContent}
      >
        {isSignUp ? "Create account" : "Sign In"}
      </Button>

      {renderAccountToggle()}
    </View>
  );

  const renderPhoneForm = () => (
    <View style={styles.emailScreen} testID="auth-whatsapp-phone">
      <Button
        mode="text"
        icon="arrow-left"
        onPress={showMethods}
        disabled={formDisabled}
        style={styles.backButton}
        contentStyle={styles.backButtonContent}
      >
        All sign-in methods
      </Button>

      <Text variant="headlineSmall" style={[styles.emailTitle, { color: theme.colors.onBackground }]}>
        Continue with WhatsApp
      </Text>
      <Text
        variant="bodyMedium"
        style={[styles.phoneHint, { color: theme.colors.onSurfaceVariant }]}
      >
        We’ll send a one-time code to your WhatsApp number.
      </Text>

      <Text
        variant="labelLarge"
        style={[styles.fieldLabel, { color: theme.colors.onSurface }]}
      >
        Phone number
      </Text>
      <View style={styles.phoneRow}>
        <Pressable
          onPress={() => setShowCountryPicker(true)}
          onFocus={() => setCountryFieldFocused(true)}
          onBlur={() => setCountryFieldFocused(false)}
          disabled={formDisabled}
          style={[
            styles.countryButton,
            {
              borderColor: phoneControlBorder(countryFieldFocused),
              backgroundColor: theme.colors.surface,
            },
          ]}
          accessibilityLabel={`Country code ${selectedCountry.name} ${selectedCountry.dialCode}`}
        >
          <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
            {selectedCountry.flag} {selectedCountry.dialCode}
          </Text>
        </Pressable>
        <View
          style={[
            styles.phoneInputShell,
            {
              borderColor: phoneControlBorder(phoneFieldFocused),
              backgroundColor: theme.colors.surface,
            },
          ]}
        >
          <RNTextInput
            ref={phoneInputRef}
            value={phoneNational}
            onChangeText={(value) => {
              setPhoneNational(
                formatNationalAsYouType(value, selectedCountry.dialCode),
              );
              clearFormError();
            }}
            onFocus={() => setPhoneFieldFocused(true)}
            onBlur={() => setPhoneFieldFocused(false)}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            accessibilityLabel="Phone number"
            editable={!formDisabled}
            style={[
              styles.phoneInput,
              { color: theme.colors.onSurface },
              Platform.OS === "web" ? styles.phoneInputWeb : null,
            ]}
          />
        </View>
      </View>

      {otpIssue === "send_failed" ? (
        <Text
          accessibilityRole="alert"
          variant="bodyMedium"
          style={[styles.formError, { color: theme.colors.error }]}
        >
          {"We couldn't send a code to this number. Check it's on WhatsApp, or "}
          <Text
            onPress={() => {
              clearFormError();
              setAuthStep("methods");
            }}
            style={[styles.inlineLink, { color: theme.colors.primary }]}
            accessibilityRole="link"
            accessibilityLabel="Use another sign-in method"
          >
            {WHATSAPP_SEND_FAILED_LINK_LABEL}
          </Text>
          {"."}
        </Text>
      ) : formError ? (
        <Text
          accessibilityRole="alert"
          variant="bodyMedium"
          style={[styles.formError, { color: theme.colors.error }]}
        >
          {formError}
        </Text>
      ) : null}

      <Button
        mode="contained"
        onPress={handleSendWhatsAppOtp}
        disabled={formDisabled}
        loading={whatsappLoading === "send"}
        style={styles.methodButton}
        contentStyle={styles.methodButtonContent}
      >
        {sendButtonLabel}
      </Button>

      <CountryCodePicker
        visible={showCountryPicker}
        onDismiss={() => setShowCountryPicker(false)}
        onSelect={(country) => {
          setSelectedCountry(country);
          setPhoneNational((current) =>
            formatNationalAsYouType(current, country.dialCode),
          );
        }}
        selectedCountry={selectedCountry}
      />
    </View>
  );

  const renderOtpForm = () => {
    const otpLocked = otpIssue === "locked";
    const otpExpired = otpIssue === "expired";
    const codeDisabled = formDisabled || otpLocked || otpExpired;
    const verifyDisabled = formDisabled || otpLocked || otpExpired;
    const showVerifyButton = !otpLocked && !otpExpired;
    const showResendLink = !otpLocked && !otpExpired;
    const sendNewCodeLabel =
      whatsappLoading === "send"
        ? "Sending…"
        : resendSeconds > 0
          ? formatTryAgainCountdown(resendSeconds)
          : "Send a new code";
    const lockoutHint =
      otpLocked && resendSeconds > 0
        ? formatTryAgainCountdown(resendSeconds)
        : null;

    return (
      <View style={styles.emailScreen} testID="auth-whatsapp-otp">
        <Button
          mode="text"
          icon="arrow-left"
          onPress={() => {
            clearFormError();
            setOtpCode("");
            otpSubmitLockRef.current = false;
            setAuthStep("phone");
          }}
          disabled={formDisabled}
          style={styles.backButton}
          contentStyle={styles.backButtonContent}
        >
          Change number
        </Button>

        <Text
          variant="headlineSmall"
          style={[styles.emailTitle, { color: theme.colors.onBackground }]}
        >
          Enter WhatsApp code
        </Text>
        <Text
          variant="bodyMedium"
          style={[styles.phoneHint, { color: theme.colors.onSurfaceVariant }]}
        >
          Code sent to {displayedPhone}
        </Text>

        <TextInput
          ref={otpInputRef}
          label="6-digit code"
          value={otpCode}
          onChangeText={handleOtpCodeChange}
          mode="outlined"
          keyboardType="number-pad"
          inputMode="numeric"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          accessibilityLabel="WhatsApp verification code"
          disabled={codeDisabled}
          // Locked is non-typeable: disabled grey fill/border, not red error outline.
          error={Boolean(formError) && !otpLocked}
          outlineColor={
            otpLocked ? theme.colors.outlineVariant : undefined
          }
          activeOutlineColor={
            otpLocked ? theme.colors.outlineVariant : undefined
          }
          style={[
            styles.input,
            otpLocked
              ? { backgroundColor: theme.colors.surfaceVariant }
              : null,
          ]}
          maxLength={OTP_CODE_LENGTH}
        />

        {formError ? (
          <Text
            accessibilityRole="alert"
            variant="bodyMedium"
            style={[styles.formError, { color: theme.colors.error }]}
          >
            {formError}
            {lockoutHint ? ` ${lockoutHint}.` : ""}
          </Text>
        ) : null}

        {showVerifyButton ? (
          <Button
            mode="contained"
            onPress={() => void handleVerifyWhatsAppOtp()}
            disabled={verifyDisabled}
            loading={whatsappLoading === "verify"}
            style={styles.methodButton}
            contentStyle={styles.methodButtonContent}
          >
            {verifyButtonLabel}
          </Button>
        ) : (
          <Button
            mode="contained"
            onPress={() => void handleResendWhatsAppOtp()}
            disabled={formDisabled || resendSeconds > 0}
            loading={whatsappLoading === "send"}
            style={styles.methodButton}
            contentStyle={styles.methodButtonContent}
          >
            {sendNewCodeLabel}
          </Button>
        )}

        {showResendLink ? (
          <Button
            mode="text"
            onPress={handleResendWhatsAppOtp}
            disabled={formDisabled || resendSeconds > 0}
            style={styles.resendButton}
            contentStyle={styles.resendButtonContent}
          >
            {resendSeconds > 0
              ? formatResendCountdown(resendSeconds)
              : "Resend code"}
          </Button>
        ) : null}
      </View>
    );
  };

  const renderAuthStep = () => {
    switch (authStep) {
      case "methods":
        return renderMethods();
      case "email":
        return renderEmailForm();
      case "phone":
        return renderPhoneForm();
      case "otp":
        return renderOtpForm();
      default: {
        const _exhaustive: never = authStep;
        return _exhaustive;
      }
    }
  };

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      edges={["top", "bottom"]}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.keyboardView}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            isDesktopWeb && styles.desktopScrollContent,
          ]}
          keyboardShouldPersistTaps="handled"
        >
          {isDesktopWeb ? (
            <View style={styles.desktopBrandPane}>
              <View style={styles.desktopBrandTop}>{renderLogo("desktop")}</View>
              <View style={styles.desktopStatement}>
                <Text variant="displaySmall" style={[styles.desktopStatementTitle, { color: theme.colors.onBackground }]}>
                  One shared record for group money.
                </Text>
                <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                  Shared expenses, clearly settled.
                </Text>
              </View>
              <View style={styles.desktopProof}>
                <View style={[styles.proofLine, { backgroundColor: theme.colors.primary }]} />
                <View style={[styles.proofDot, { backgroundColor: theme.colors.tertiary }]} />
                <View style={[styles.proofDot, { backgroundColor: theme.colors.secondary }]} />
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  Add · See · Settle
                </Text>
              </View>
            </View>
          ) : null}

          <Surface
            style={[
              styles.authPane,
              isDesktopWeb && styles.desktopAuthPane,
              { backgroundColor: isDesktopWeb ? theme.colors.surface : theme.colors.background },
            ]}
            elevation={0}
          >
            {renderAuthStep()}
          </Surface>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "flex-start",
    paddingHorizontal: 20,
    paddingTop: WEB_AUTH_SHELL_TOP_PX,
    paddingBottom: 40,
  },
  desktopScrollContent: {
    flexDirection: "row",
    minHeight: "100%",
    width: "100%",
    alignItems: "stretch",
    justifyContent: "flex-start",
    // `padding: 0` does not clear scrollContent's paddingHorizontal / paddingBottom on web.
    paddingTop: 0,
    paddingBottom: 0,
    paddingHorizontal: 0,
  },
  desktopBrandPane: {
    flex: 1.32,
    justifyContent: "space-between",
    paddingHorizontal: 72,
    paddingVertical: 56,
  },
  desktopBrandTop: {
    alignItems: "flex-start",
  },
  desktopLogo: {
    width: 56,
    height: 56,
  },
  desktopStatement: {
    maxWidth: 620,
    gap: 20,
  },
  desktopStatementTitle: {
    fontWeight: "700",
    letterSpacing: -1.6,
    lineHeight: 60,
  },
  desktopProof: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  proofLine: {
    width: 26,
    height: 3,
    borderRadius: 2,
  },
  proofDot: {
    width: 6,
    height: 3,
    borderRadius: 2,
  },
  authPane: {
    alignItems: "center",
    flex: 1,
    justifyContent: "flex-start",
  },
  desktopAuthPane: {
    alignSelf: "stretch",
    flex: 0.68,
    justifyContent: "center",
    minWidth: 420,
    minHeight: "100%",
    paddingHorizontal: 48,
    paddingTop: 56,
  },
  methodScreen: {
    alignItems: "center",
    width: "100%",
    maxWidth: 342,
  },
  logo: {
    width: WEB_AUTH_SHELL_LOGO_PX,
    height: WEB_AUTH_SHELL_LOGO_PX,
    marginBottom: WEB_AUTH_SHELL_LOGO_GAP_PX,
  },
  shellHeaderSlot: {
    height: WEB_AUTH_SHELL_HEADER_HEIGHT,
    width: "100%",
  },
  methodTitle: {
    fontWeight: "700",
    textAlign: "center",
  },
  methodStack: {
    gap: 12,
    marginTop: 30,
    width: "100%",
  },
  guestEntry: {
    marginTop: 20,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 12,
  },
  guestEntryAfterError: {
    marginTop: 4,
  },
  guestEntryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  guestEntrySpinner: {
    marginRight: 8,
  },
  guestError: {
    marginTop: 20,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    textAlign: "center",
  },
  methodButton: {
    width: "100%",
  },
  methodButtonContent: {
    minHeight: 48,
  },
  methodButtonLabel: {
    minWidth: METHOD_LABEL_MIN_WIDTH,
    textAlign: "left",
  },
  appleButtonContainer: {
    height: 48,
  },
  appleButton: {
    height: 48,
    width: "100%",
  },
  disabledSocialButton: {
    opacity: 0.6,
  },
  accountToggle: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    marginTop: 20,
  },
  accountToggleButtonContent: {
    minHeight: 32,
  },
  accountToggleButtonLabel: {
    marginHorizontal: 0,
  },
  emailScreen: {
    width: "100%",
    maxWidth: 342,
  },
  backButton: {
    alignSelf: "flex-start",
    marginBottom: 20,
    marginLeft: -8,
  },
  backButtonContent: {
    minHeight: 40,
  },
  emailTitle: {
    fontWeight: "700",
    marginBottom: 28,
  },
  input: {
    marginBottom: 16,
  },
  inlineLink: {
    textDecorationLine: "underline",
  },
  formError: {
    fontWeight: "600",
    marginBottom: 16,
  },
  phoneHint: {
    marginBottom: 20,
    marginTop: -12,
  },
  fieldLabel: {
    fontWeight: "600",
    marginBottom: 8,
  },
  phoneRow: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: 10,
    marginBottom: 16,
    width: "100%",
  },
  countryButton: {
    alignItems: "center",
    borderRadius: PHONE_FIELD_RADIUS,
    borderWidth: 1,
    height: PHONE_FIELD_HEIGHT,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  phoneInputShell: {
    borderRadius: PHONE_FIELD_RADIUS,
    borderWidth: 1,
    flex: 1,
    height: PHONE_FIELD_HEIGHT,
    justifyContent: "center",
    overflow: "hidden",
  },
  phoneInput: {
    backgroundColor: "transparent",
    fontSize: 16,
    height: PHONE_FIELD_HEIGHT - 2,
    margin: 0,
    paddingHorizontal: 12,
    paddingVertical: 0,
  },
  phoneInputWeb: {
    outlineStyle: "solid",
    outlineWidth: 0,
  },
  resendButton: {
    marginTop: 8,
  },
  resendButtonContent: {
    minHeight: 40,
  },
});
