import * as AppleAuthentication from "expo-apple-authentication";
import React, { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { Button, TextInput, useTheme } from "react-native-paper";
import { useAuth } from "../../contexts/AuthContext";
import { isGuestUser, guestSignInCopy } from "../../utils/guestMode";
import { setGuestGateListener, type GuestSignInRequest } from "../../utils/guestGate";
import {
  clearStashedGuestUpgrade,
  discardStashedGuest,
  linkGuestEmail,
  linkGuestProvider,
  mergeStashedGuest,
  mintAndStashGuestUpgrade,
  previewGuestMerge,
  readStashedGuestUpgrade,
  restoreStashedGuestSession,
  signInExistingAccountWithIdToken,
  stashRefOf,
  type GuestMergePreview,
  type StashedGuestUpgrade,
} from "../../utils/guestUpgrade";
import { canUseNativeGoogleSignIn, signInWithNativeGoogle } from "../../utils/nativeGoogleAuth";
import { getConfiguredWebAppPath } from "../../utils/inviteLinks";
import { isWhatsAppOtpLoginEnabled } from "../../utils/whatsappOtpLogin";
import { aliasAnalyticsUser, captureAnalyticsEvent } from "../../utils/posthogAnalytics";
import { ANALYTICS_EVENTS } from "../../utils/posthogEvents";
import { sendWhatsAppOtp } from "../../utils/whatsappOtpApi";
import { recordWhatsAppOtpFailure } from "../../utils/whatsappOtpTelemetry";
import { isSupersededSessionError } from "../../utils/sessionCoordinator";
import { supabase } from "../../supabase";
import { GuestMergeSheet, GuestSignInSheet, GuestSnackbar, type GuestPendingAction } from "./GuestChrome";

type SheetStep = "methods" | "email" | "whatsapp";

function promptTrigger(action: string): "chip" | "gated_action" | "data_warning" | "cleanup_banner" {
  if (action === "chip") return "chip";
  if (action === "cleanup_banner") return "cleanup_banner";
  if (action === "profile" || action === "device_warning") return "data_warning";
  return "gated_action";
}

export function GuestSessionHost() {
  const theme = useTheme();
  const { user, signInWithGoogle, signInWithApple, signInWithWhatsAppOtp, signIn } = useAuth();
  const [request, setRequest] = useState<GuestSignInRequest | null>(null);
  const [step, setStep] = useState<SheetStep>("methods");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [merge, setMerge] = useState<GuestMergePreview | null>(null);
  const [stash, setStash] = useState<StashedGuestUpgrade | null>(null);
  const [failedChoice, setFailedChoice] = useState<"preview" | "return" | "merge" | null>(null);
  const [kept, setKept] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);

  useEffect(() => {
    setGuestGateListener((next) => {
      setStep("methods");
      setRequest(next);
      captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_SIGNIN_PROMPT_SHOWN, {
        trigger: promptTrigger(next.action),
        action: next.action,
      });
    });
    return () => setGuestGateListener(null);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "ios") return;
    void AppleAuthentication.isAvailableAsync().then(setAppleAvailable).catch(() => setAppleAvailable(false));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const saved = await readStashedGuestUpgrade();
      if (cancelled || !saved || !user || user.is_anonymous) return;
      if (user.id === saved.guestUserId) {
        await clearStashedGuestUpgrade(stashRefOf(saved));
        if (cancelled) return;
        captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_CONVERTED, { method: "link", path: "link" });
        captureAnalyticsEvent(ANALYTICS_EVENTS.AUTH_SUCCEEDED, {
          auth_provider: "link",
          platform: Platform.OS,
          is_new_user: true,
          from_guest: true,
        });
        setKept(true);
        return;
      }
      try {
        const preview = await previewGuestMerge(saved);
        if (cancelled) return;
        setStash(saved);
        setMerge(preview);
        setFailedChoice(null);
      } catch {
        if (!cancelled) {
          setStash(saved);
          setMerge({ groups: [], group_count: saved.groupCount, expense_count: saved.expenseCount, payment_count: 0 });
          setFailedChoice("preview");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.is_anonymous]);

  const closeSheet = () => {
    setRequest(null);
    setStep("methods");
  };

  const prepare = async () => {
    const { data } = await supabase.auth.getSession();
    const session = data.session;
    if (!session?.user.is_anonymous) return null;
    return mintAndStashGuestUpgrade(session);
  };

  const finishLinked = async (prepared: StashedGuestUpgrade | null) => {
    if (prepared) await clearStashedGuestUpgrade(stashRefOf(prepared));
    closeSheet();
    setKept(true);
    captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_CONVERTED, { method: "link", path: "link" });
  };

  const onGoogle = async () => {
    setBusy(true);
    captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_SIGNIN_STARTED, { method: "google" });
    try {
      const prepared = isGuestUser(user) ? await prepare() : null;
      if (isGuestUser(user) && canUseNativeGoogleSignIn()) {
        const native = await signInWithNativeGoogle();
        if (native.status !== "success") return;
        const path = await linkGuestProvider({
          provider: "google",
          token: native.idToken,
          nonce: native.rawNonce,
        });
        if (path === "link") {
          await finishLinked(prepared);
          return;
        }
        if (path === "merge") {
          await signInExistingAccountWithIdToken({
            provider: "google",
            token: native.idToken,
            nonce: native.rawNonce,
          });
          closeSheet();
          return;
        }
        return;
      }
      if (isGuestUser(user)) {
        const redirectTo = Platform.OS === "web" && typeof window !== "undefined"
          ? `${window.location.origin}${getConfiguredWebAppPath() || ""}`
          : undefined;
        const path = await linkGuestProvider({ provider: "google", redirectTo });
        if (path === "link") {
          await finishLinked(prepared);
          return;
        }
        if (path !== "merge") return;
      }
      closeSheet();
      await signInWithGoogle();
    } finally {
      setBusy(false);
    }
  };

  const onApple = async () => {
    setBusy(true);
    captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_SIGNIN_STARTED, { method: "apple" });
    try {
      const prepared = isGuestUser(user) ? await prepare() : null;
      if (isGuestUser(user) && Platform.OS === "ios") {
        const credential = await AppleAuthentication.signInAsync({
          requestedScopes: [
            AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
            AppleAuthentication.AppleAuthenticationScope.EMAIL,
          ],
        });
        if (!credential.identityToken) return;
        const path = await linkGuestProvider({
          provider: "apple",
          token: credential.identityToken,
        });
        if (path === "link") {
          await finishLinked(prepared);
          return;
        }
        if (path === "merge") {
          await signInExistingAccountWithIdToken({
            provider: "apple",
            token: credential.identityToken,
          });
          closeSheet();
          return;
        }
        return;
      }
      closeSheet();
      await signInWithApple();
    } catch {
      // User cancelled Apple, or the provider failed. The guest session stays.
    } finally {
      setBusy(false);
    }
  };

  const onEmail = async () => {
    if (step !== "email") {
      setStep("email");
      return;
    }
    setBusy(true);
    captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_SIGNIN_STARTED, { method: "email" });
    try {
      if (isGuestUser(user)) {
        const prepared = await prepare();
        const path = await linkGuestEmail(email.trim(), password);
        if (path === "link") {
          await finishLinked(prepared);
          return;
        }
        if (path === "merge") {
          const result = await signIn(email.trim(), password);
          if (!result.error) closeSheet();
          return;
        }
        return;
      }
      const result = await signIn(email.trim(), password);
      if (!result.error) closeSheet();
    } finally {
      setBusy(false);
    }
  };

  const onWhatsApp = async () => {
    if (step !== "whatsapp") {
      setStep("whatsapp");
      return;
    }
    setBusy(true);
    if (!code.trim()) {
      try {
        await sendWhatsAppOtp(phone.trim());
      } catch (err) {
        recordWhatsAppOtpFailure({ step: "send", error: err });
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_SIGNIN_STARTED, { method: "whatsapp" });
    try {
      if (isGuestUser(user)) await prepare();
      const result = await signInWithWhatsAppOtp(phone.trim(), code.trim());
      if (!result.error) closeSheet();
    } finally {
      setBusy(false);
    }
  };

  // Lock synchronously: two presses can arrive before busy disables the sheet.
  const choicePending = useRef(false);
  const [pendingAction, setPendingAction] = useState<GuestPendingAction | null>(null);
  const retryPreview = async () => {
    if (!stash || busy || choicePending.current) return;
    choicePending.current = true;
    setPendingAction("primary");
    try {
      setMerge(await previewGuestMerge(stash));
      setFailedChoice(null);
    } catch {
      setFailedChoice("preview");
    } finally {
      choicePending.current = false;
      setPendingAction(null);
    }
  };

  const onNotNow = async (action: "return" | "primary" = "return") => {
    if (!stash || busy || choicePending.current) return;
    choicePending.current = true;
    setPendingAction(action);
    try {
      if (!user) return;
      if (user.id !== stash.guestUserId || !user.is_anonymous) {
        await restoreStashedGuestSession(stash);
      }
      await clearStashedGuestUpgrade(stash);
      setMerge(null);
      setStash(null);
      setFailedChoice(null);
      closeSheet();
      setPassword("");
      setCode("");
    } catch (error) {
      // A newer sign-in choice already won: close quietly and leave it alone.
      if (isSupersededSessionError(error)) {
        setMerge(null);
        setStash(null);
        return;
      }
      // Never promise data that is no longer saved on this device.
      if (!(await readStashedGuestUpgrade().catch(() => stash))) {
        setMerge(null);
        setStash(null);
        return;
      }
      setFailedChoice("return");
    } finally {
      choicePending.current = false;
      setPendingAction(null);
    }
  };

  const onBringIn = async () => {
    if (!stash || busy || choicePending.current) return;
    choicePending.current = true;
    setPendingAction("primary");
    // Captured before any await so a late completion clears only this stash.
    const stashRef = stashRefOf(stash);
    try {
      await mergeStashedGuest(stash);
      aliasAnalyticsUser(stash.guestUserId);
      captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_CONVERTED, { method: "merge", path: "merge" });
      await clearStashedGuestUpgrade(stashRef);
      setMerge(null);
      setStash(null);
      setKept(true);
    } catch {
      setFailedChoice("merge");
      captureAnalyticsEvent(ANALYTICS_EVENTS.GUEST_MERGE_FAILED, { reason_code: "merge_failed" });
      // Keep the signed-in destination for a manual merge retry. Only
      // an explicit "Not now" switches back to the original guest.
    } finally {
      choicePending.current = false;
      setPendingAction(null);
    }
  };

  const onDiscard = async () => {
    if (!stash || busy || choicePending.current) return;
    choicePending.current = true;
    setPendingAction("discard");
    const stashRef = stashRefOf(stash);
    try {
      await discardStashedGuest(stash);
      await clearStashedGuestUpgrade(stashRef);
      setMerge(null);
      setStash(null);
    } finally {
      choicePending.current = false;
      setPendingAction(null);
    }
  };

  const sheetBody = request?.action === "chip" && request.body
    ? request.body
    : request?.body;

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <GuestSignInSheet
        visible={request !== null}
        title={request?.title ?? "Keep your data"}
        body={sheetBody ?? guestSignInCopy("chip").body}
        onClose={closeSheet}
        methods={{
          appleAvailable,
          whatsAppAvailable: isWhatsAppOtpLoginEnabled(),
          busy,
          onGoogle: () => { void onGoogle(); },
          onApple: () => { void onApple(); },
          onEmail: () => { void onEmail(); },
          onWhatsApp: () => { void onWhatsApp(); },
        }}
      />
      {request && step === "email" ? (
        <View style={[styles.emailFields, { backgroundColor: theme.colors.surface }]} pointerEvents="box-none">
          <TextInput label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" mode="outlined" />
          <TextInput label="Password" value={password} onChangeText={setPassword} secureTextEntry mode="outlined" />
          <Button mode="contained" onPress={() => { void onEmail(); }} loading={busy}>Continue</Button>
        </View>
      ) : null}
      {request && step === "whatsapp" ? (
        <View style={[styles.emailFields, { backgroundColor: theme.colors.surface }]}>
          <TextInput label="Phone" value={phone} onChangeText={setPhone} mode="outlined" />
          <TextInput label="Code" value={code} onChangeText={setCode} mode="outlined" />
          <Button mode="contained" onPress={() => { void onWhatsApp(); }} loading={busy}>Verify and continue</Button>
        </View>
      ) : null}
      <GuestMergeSheet
        visible={merge !== null}
        groups={(merge?.groups ?? []).map((group) => ({ name: group.name, note: group.note }))}
        account={{ email: user?.email, provider: user?.app_metadata?.provider }}
        counts={{
          groups: merge?.group_count,
          expenses: merge?.expense_count,
          payments: merge?.payment_count,
        }}
        busy={busy || pendingAction !== null}
        pendingAction={pendingAction}
        failed={failedChoice !== null}
        returnFailed={failedChoice === "return"}
        onNotNow={() => { void onNotNow(); }}
        onBringIn={() => { void onBringIn(); }}
        onDiscard={() => { void onDiscard(); }}
        onRetry={() => {
          if (failedChoice === "return") void onNotNow("primary");
          if (failedChoice === "preview") void retryPreview();
          if (failedChoice === "merge") void onBringIn();
        }}
      />
      {kept ? (
        <View style={styles.kept}>
          <GuestSnackbar message="Signed in. Everything is kept." />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  emailFields: {
    position: "absolute",
    left: 20,
    right: 20,
    bottom: 280,
    gap: 8,
  },
  kept: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 88,
  },
});
