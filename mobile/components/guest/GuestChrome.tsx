import React, { useCallback, useState } from "react";
import {
  Clipboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { ActivityIndicator, Button, Text, useTheme } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { guestMergeCopy, shortGuestId, type GuestMergeCounts } from "../../utils/guestMode";

export function GuestSaveChip({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Save your data"
      onPress={onPress}
      testID="guest-save-chip"
      style={[styles.chip, { borderColor: theme.colors.outlineVariant }]}
    >
      <View style={[styles.dot, { backgroundColor: theme.colors.primary }]} />
      <Text style={{ color: theme.colors.onSurface, fontSize: 13, fontWeight: "600" }}>
        Save your data
      </Text>
    </Pressable>
  );
}

export function GuestDeviceLine() {
  const theme = useTheme();
  return (
    <Text
      testID="guest-device-line"
      style={{ color: theme.colors.onSurfaceVariant, fontSize: 13, marginTop: 28, textAlign: "center" }}
    >
      Saved on this phone only until you sign in.
    </Text>
  );
}

export function GuestSnackbar({
  message,
  actionLabel,
  onAction,
}: {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const theme = useTheme();
  const background = theme.dark ? theme.colors.surface : "#2A3440";
  const foreground = theme.dark ? theme.colors.onSurface : "#F2F5FA";
  return (
    <View
      testID="guest-snackbar"
      style={[styles.snack, { backgroundColor: background }]}
    >
      <Text style={{ color: foreground, flex: 1, fontSize: 14 }}>{message}</Text>
      {actionLabel && onAction ? (
        <Pressable accessibilityRole="button" onPress={onAction} style={styles.hit}>
          <Text style={{ color: theme.dark ? theme.colors.primary : "#9DBBFF", fontWeight: "700" }}>
            {actionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// In memory only, so the cleanup banner comes back after an app restart.
let cleanupBannerDismissed = false;

/** "Not now" on the cleanup banner hides it for this app session only. */
export function useGuestCleanupBannerDismiss(): [boolean, () => void] {
  const [dismissed, setDismissed] = useState(cleanupBannerDismissed);
  const dismiss = useCallback(() => {
    cleanupBannerDismissed = true;
    setDismissed(true);
  }, []);
  return [dismissed, dismiss];
}

export function GuestCleanupBanner({
  title,
  body,
  onSignIn,
  onDismiss,
  showNotNow = false,
}: {
  title: string;
  body: string;
  onSignIn: () => void;
  onDismiss?: () => void;
  showNotNow?: boolean;
}) {
  const theme = useTheme();
  const background = theme.dark ? "#3A2E14" : "#FFF4E0";
  const ink = theme.dark ? "#FFE2A8" : "#6B4A00";
  return (
    <View testID="guest-cleanup-banner" style={[styles.warn, { backgroundColor: background }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: ink, fontWeight: "700", fontSize: 14 }}>{title}</Text>
        <Text style={{ color: ink, fontSize: 13, marginTop: 2, opacity: 0.85 }}>{body}</Text>
      </View>
      <View style={styles.warnActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sign in"
          onPress={onSignIn}
          style={styles.hit}
          testID="guest-cleanup-sign-in"
        >
          <Text style={{ color: theme.colors.primary, fontWeight: "600", fontSize: 15 }}>Sign in</Text>
        </Pressable>
        {showNotNow && onDismiss ? (
          <Pressable
            accessibilityRole="button"
            onPress={onDismiss}
            style={styles.hit}
            testID="guest-cleanup-not-now"
          >
            <Text style={{ color: ink, fontWeight: "600", fontSize: 15 }}>Not now</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** Quiet Profile row: short guest ID, tap to copy the full id. */
export function GuestIdRow({ guestId }: { guestId: string }) {
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const short = shortGuestId(guestId);
  const onCopy = () => {
    try {
      Clipboard.setString(guestId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be unavailable in some web previews.
    }
  };
  return (
    <View testID="guest-profile-id" style={{ marginTop: 8, marginBottom: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Guest ID ${short}, tap to copy`}
        onPress={onCopy}
        style={styles.guestIdHit}
      >
        <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>Guest ID</Text>
        <Text style={{ color: theme.colors.onSurface, fontVariant: ["tabular-nums"] }}>
          {copied ? "Copied" : short}
        </Text>
      </Pressable>
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
        Include this ID if you email us to delete your guest data.
      </Text>
    </View>
  );
}

export interface GuestAuthMethods {
  appleAvailable: boolean;
  whatsAppAvailable: boolean;
  busy?: boolean;
  onGoogle: () => void;
  onApple: () => void;
  onEmail: () => void;
  onWhatsApp: () => void;
}

export function GuestAuthMethodStack({
  appleAvailable,
  whatsAppAvailable,
  busy,
  onGoogle,
  onApple,
  onEmail,
  onWhatsApp,
}: GuestAuthMethods) {
  return (
    <View style={{ gap: 12 }}>
      <Button mode="contained" icon="google" onPress={onGoogle} disabled={busy} contentStyle={styles.buttonHit} testID="guest-continue-google">
        Continue with Google
      </Button>
      {appleAvailable ? (
        <Button mode="outlined" icon="apple" onPress={onApple} disabled={busy} contentStyle={styles.buttonHit} testID="guest-continue-apple">
          Continue with Apple
        </Button>
      ) : null}
      <Button mode="outlined" icon="email" onPress={onEmail} disabled={busy} contentStyle={styles.buttonHit} testID="guest-continue-email">
        Continue with email
      </Button>
      {whatsAppAvailable ? (
        <Button mode="outlined" icon="whatsapp" onPress={onWhatsApp} disabled={busy} contentStyle={styles.buttonHit} testID="guest-continue-whatsapp">
          Continue with WhatsApp
        </Button>
      ) : null}
    </View>
  );
}

export function GuestSignInSheet({
  visible,
  title,
  body,
  onClose,
  methods,
}: {
  visible: boolean;
  title: string;
  body: string;
  onClose: () => void;
  methods: GuestAuthMethods;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Dismiss sign in" />
      <View style={[styles.sheet, { backgroundColor: theme.colors.surface, paddingBottom: 28 + insets.bottom }]} testID="guest-signin-sheet">
        <View style={[styles.handle, { backgroundColor: theme.colors.outline }]} />
        <Text variant="titleLarge" style={{ fontWeight: "700", marginBottom: 6 }}>{title}</Text>
        <Text style={{ color: theme.colors.onSurfaceVariant, marginBottom: 18 }}>{body}</Text>
        <GuestAuthMethodStack {...methods} />
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.notNow}>
          <Text style={{ color: theme.colors.primary, fontWeight: "600", textAlign: "center" }}>Not now</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

export interface GuestMergeGroup {
  name: string;
  note?: string | null;
}

export interface GuestMergeAccount {
  email?: string | null;
  provider?: string | null;
}

export type GuestPendingAction = "primary" | "return" | "discard";

export function GuestMergeSheet({
  visible,
  groups,
  account,
  counts,
  busy,
  pendingAction,
  failed,
  returnFailed,
  onNotNow,
  onBringIn,
  onDiscard,
  onRetry,
}: {
  visible: boolean;
  groups: GuestMergeGroup[];
  account?: GuestMergeAccount;
  counts?: GuestMergeCounts;
  busy?: boolean;
  pendingAction?: GuestPendingAction | null;
  /** Any step failed: show a retry instead of the choices. */
  failed?: boolean;
  /** That step was "Not now" (#813): only the return can be retried. */
  returnFailed?: boolean;
  onNotNow: () => void;
  onBringIn: () => void;
  onDiscard: () => void;
  onRetry: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const copy = guestMergeCopy({ ...account, ...counts });
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={() => undefined}>
      <View style={styles.scrim} />
      <View style={[styles.sheet, { backgroundColor: theme.colors.surface, paddingBottom: 28 + insets.bottom }]} testID="guest-merge-sheet">
        <View style={[styles.handle, { backgroundColor: theme.colors.outline }]} />
        <Text variant="titleLarge" style={{ fontWeight: "700", marginBottom: 6 }}>
          {returnFailed
            ? "We couldn't go back to your guest data"
            : failed ? "We couldn't move your guest data" : copy.title}
        </Text>
        <Text style={{ color: theme.colors.onSurfaceVariant, marginBottom: 16 }}>
          {failed
            ? "Nothing was lost. Your guest data is still here. Please try again."
            : copy.body}
        </Text>
        {failed ? null : (
          <ScrollView style={{ maxHeight: 180, marginBottom: 16 }}>
            <View style={[styles.list, { borderColor: theme.colors.outlineVariant }]}>
              {groups.map((group) => (
                <View key={group.name} style={[styles.listRow, { borderTopColor: theme.colors.outlineVariant }]}>
                  <Text style={{ fontWeight: "600", flex: 1 }}>{group.name}</Text>
                  {group.note ? (
                    <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>{group.note}</Text>
                  ) : null}
                </View>
              ))}
            </View>
          </ScrollView>
        )}
        <Button
          mode="contained"
          onPress={failed ? onRetry : onBringIn}
          loading={pendingAction === "primary"}
          disabled={busy}
          contentStyle={styles.buttonHit}
          testID="guest-bring-it-in"
        >
          {failed ? "Try again" : "Bring it in"}
        </Button>
        {returnFailed ? null : (
          <Pressable testID="guest-not-now" accessibilityRole="button" onPress={onNotNow} disabled={busy} style={styles.notNow}>
            {pendingAction === "return" ? <ActivityIndicator size={20} /> : (
              <Text style={{ color: busy ? theme.colors.onSurfaceDisabled : theme.colors.primary, fontWeight: "600", textAlign: "center" }}>
                Not now
              </Text>
            )}
          </Pressable>
        )}
        {failed ? null : (
          <Pressable testID="guest-discard" accessibilityRole="button" onPress={onDiscard} disabled={busy} style={styles.notNow}>
            {pendingAction === "discard" ? <ActivityIndicator size={20} color={theme.colors.error} /> : (
              <Text style={{ color: busy ? theme.colors.onSurfaceDisabled : theme.colors.error, fontWeight: "600", textAlign: "center" }}>
                Discard this phone's data
              </Text>
            )}
          </Pressable>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 1,
    marginRight: 8,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  snack: {
    marginHorizontal: 16,
    marginBottom: 12,
    minHeight: 48,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  warn: {
    borderRadius: 12,
    paddingVertical: 12,
    paddingLeft: 14,
    paddingRight: 8,
    marginBottom: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  warnActions: {
    alignItems: "flex-end",
    justifyContent: "center",
  },
  guestIdHit: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  scrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(17,23,29,0.32)",
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 28,
  },
  hit: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  buttonHit: {
    minHeight: 48,
  },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    opacity: 0.5,
    alignSelf: "center",
    marginBottom: 14,
  },
  notNow: { paddingVertical: 14 },
  list: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 13,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
