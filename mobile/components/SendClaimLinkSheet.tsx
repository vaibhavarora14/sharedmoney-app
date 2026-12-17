import React, { useRef, useState } from "react";
import { Clipboard, Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { ActivityIndicator, Icon, Text, TouchableRipple, useTheme } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { createParticipantInviteLinkRPC } from "../hooks/useGroupInvitations";
import { claimLinkCopy, claimLinkRefusal, reusableClaimLink, type CreatedClaimLink } from "../utils/inviteClaim";
import { getInviteLinkUrl } from "../utils/inviteLinks";
import { shareInviteLink } from "../utils/inviteShareAction";
import {
  INVITE_PROMPT_SCRIM,
  INVITE_PROMPT_WEB_MAX_WIDTH,
  invitePromptSheetPaddingBottom,
  isInvitePromptBottomSheet,
} from "../utils/invitePromptLayout";
import { captureIdentifiedAnalyticsEvent } from "../utils/posthogAnalytics";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";

const MIN_TAP_TARGET = 48;

export type ClaimLinkCopy = ReturnType<typeof claimLinkCopy>;

function SheetButton({
  mode,
  icon,
  label,
  accessibilityLabel,
  testID,
  disabled,
  busy,
  onPress,
}: {
  /** Text = quiet secondary action (no border, no icon). */
  mode: "contained" | "outlined" | "text";
  icon?: string;
  label: string;
  accessibilityLabel: string;
  testID: string;
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const ink = mode === "contained" ? theme.colors.onPrimary : theme.colors.primary;
  return (
    <TouchableRipple
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(busy) }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        mode === "contained"
          ? { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary }
          : mode === "outlined"
            ? { borderColor: theme.colors.outline }
            : styles.textButton,
        disabled && !busy ? styles.disabled : null,
      ]}
    >
      <View style={styles.buttonInner}>
        {busy ? (
          <ActivityIndicator size="small" color={ink} />
        ) : icon && mode !== "text" ? (
          <Icon source={icon} size={18} color={ink} />
        ) : null}
        <Text variant="labelLarge" style={[styles.buttonLabel, { color: ink }]}>
          {label}
        </Text>
      </View>
    </TouchableRipple>
  );
}

/**
 * "Send <name> a link" sheet (11-send-link). Presentational: the container
 * below creates the link and shares or copies it.
 */
export function SendClaimLinkSheetView({
  visible,
  copy,
  busy = false,
  copied = false,
  error = null,
  bottomInset,
  onShare,
  onCopy,
  onNewLink,
  onClose,
}: {
  visible: boolean;
  copy: ClaimLinkCopy;
  busy?: boolean;
  copied?: boolean;
  error?: string | null;
  bottomInset?: number;
  onShare: () => void;
  onCopy: () => void;
  /** Shown only once a link was made in this sheet: makes and shares a new one. */
  onNewLink?: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isSheet = isInvitePromptBottomSheet(Platform.OS, width);
  const surface = theme.dark ? theme.colors.elevation.level2 : theme.colors.surface;
  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType={isSheet ? "slide" : "fade"}
      statusBarTranslucent
      onRequestClose={close}
    >
      <View style={[styles.root, { justifyContent: isSheet ? "flex-end" : "center" }]}>
        <Pressable
          style={[styles.scrim, { backgroundColor: INVITE_PROMPT_SCRIM }]}
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel={copy.closeAccessibilityLabel}
          testID="send-claim-link-scrim"
        />
        <View
          testID="send-claim-link-sheet"
          style={[
            styles.sheet,
            isSheet ? styles.sheetMobile : styles.sheetWeb,
            {
              backgroundColor: surface,
              borderColor: theme.colors.outlineVariant,
              alignSelf: isSheet ? "stretch" : "center",
              paddingHorizontal: width < 360 ? 16 : 24,
              paddingBottom: isSheet ? invitePromptSheetPaddingBottom(bottomInset ?? insets.bottom) : 24,
            },
          ]}
        >
          {isSheet ? <View style={[styles.handle, { backgroundColor: theme.colors.outline }]} /> : null}
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <Text
              testID="send-claim-link-title"
              variant="headlineSmall"
              accessibilityRole="header"
              style={[styles.bold, { color: theme.colors.onSurface }]}
            >
              {copy.title}
            </Text>
            <Text testID="send-claim-link-body" variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
              {copy.body}
            </Text>
            <View
              testID="send-claim-link-privacy"
              style={[styles.note, { backgroundColor: theme.colors.surfaceVariant }]}
            >
              <Icon source="eye-outline" size={18} color={theme.colors.onSurfaceVariant} />
              <View style={styles.noteText}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                  {copy.privacyNote}
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  {copy.validity}
                </Text>
              </View>
            </View>
            {error ? (
              <Text
                testID="send-claim-link-error"
                variant="bodyMedium"
                accessibilityLiveRegion="polite"
                style={{ color: theme.colors.error }}
              >
                {error}
              </Text>
            ) : null}
            {copied ? (
              <View testID="send-claim-link-copied" style={styles.copied} accessibilityLiveRegion="polite">
                <Icon source="check" size={18} color={theme.colors.primary} />
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                  {copy.copiedLabel}
                </Text>
              </View>
            ) : null}
            <View style={styles.buttons}>
              <SheetButton
                mode="contained"
                icon="share-variant"
                testID="send-claim-link-share"
                label={copy.shareLabel}
                accessibilityLabel={copy.shareAccessibilityLabel}
                disabled={busy}
                busy={busy}
                onPress={onShare}
              />
              <SheetButton
                mode="outlined"
                icon="content-copy"
                testID="send-claim-link-copy"
                label={copy.copyLabel}
                accessibilityLabel={copy.copyAccessibilityLabel}
                disabled={busy}
                onPress={onCopy}
              />
              {onNewLink ? (
                <SheetButton
                  mode="text"
                  testID="send-claim-link-new"
                  label={copy.newLinkLabel}
                  accessibilityLabel={copy.newLinkAccessibilityLabel}
                  disabled={busy}
                  onPress={onNewLink}
                />
              ) : null}
              <SheetButton
                mode="text"
                testID="send-claim-link-close"
                label={copy.closeLabel}
                accessibilityLabel={copy.closeAccessibilityLabel}
                disabled={busy}
                onPress={close}
              />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

async function copyToClipboard(url: string): Promise<void> {
  if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard) {
    await navigator.clipboard.writeText(url);
    return;
  }
  Clipboard.setString(url);
}

export type SendClaimLinkTarget = {
  participantId: string;
  personName: string;
  groupId: string;
  groupName: string;
};

/**
 * Creates the person's link on the first Share or Copy (not on open, since a
 * new link replaces the old one), then reuses it, also when the sheet is
 * opened again for the same person. Only "Make a new link" makes another.
 */
export function SendClaimLinkSheet({
  target,
  userId,
  source,
  onDismiss,
}: {
  /** null = closed. */
  target: SendClaimLinkTarget | null;
  userId: string | null | undefined;
  source: "person_screen" | "members_list";
  onDismiss: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = useRef<CreatedClaimLink | null>(null);
  // Re-render when a link is made, so "Make a new link" can show.
  const [, setLinkMade] = useState(0);
  const copy = claimLinkCopy(target?.personName, target?.groupName);
  const existing = target ? reusableClaimLink(link.current, target.participantId, Date.now()) : null;

  const ensureLink = async (current: SendClaimLinkTarget, fresh: boolean): Promise<string> => {
    const reusable = fresh ? null : reusableClaimLink(link.current, current.participantId, Date.now());
    if (reusable) return reusable.url;
    const token = await createParticipantInviteLinkRPC(current.participantId);
    const url = getInviteLinkUrl(token);
    link.current = { participantId: current.participantId, url, createdAt: Date.now() };
    setLinkMade((count) => count + 1);
    captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_LINK_CREATED, {
      group_id: current.groupId,
      invite_type: "named_link",
      source,
    });
    return url;
  };

  const run = async (action: "share" | "copy", fresh = false) => {
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    let url: string;
    try {
      url = await ensureLink(target, fresh);
    } catch (err) {
      setError(claimLinkRefusal(err).message);
      setBusy(false);
      return;
    }
    try {
      let channel: string | null = null;
      if (action === "copy") {
        await copyToClipboard(url);
        setCopied(true);
        channel = "copy";
      } else {
        const result = await shareInviteLink(url, target.groupName);
        if (result === "shared") channel = Platform.OS === "web" ? "web" : Platform.OS;
        if (result === "unavailable") {
          await copyToClipboard(url);
          setCopied(true);
          channel = "copy";
        }
      }
      if (channel) {
        captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_LINK_SHARED, {
          group_id: target.groupId,
          invite_type: "named_link",
          share_channel: channel,
          source,
        });
      }
    } catch {
      setError(action === "copy" ? "Couldn't copy the link. Try Share link instead." : "Couldn't open sharing. Try Copy link instead.");
    } finally {
      setBusy(false);
    }
  };

  // The link made here stays for this person; reopening shares the same one.
  const close = () => {
    setCopied(false);
    setError(null);
    onDismiss();
  };

  return (
    <SendClaimLinkSheetView
      visible={target !== null}
      copy={copy}
      busy={busy}
      copied={copied}
      error={error}
      onShare={() => void run("share")}
      onCopy={() => void run("copy")}
      onNewLink={existing ? () => void run("share", true) : undefined}
      onClose={close}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: "center" },
  scrim: { ...StyleSheet.absoluteFill },
  sheet: { width: "100%", maxHeight: "90%", borderWidth: 1, paddingTop: 8, zIndex: 1 },
  sheetMobile: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderBottomWidth: 0,
  },
  sheetWeb: {
    maxWidth: INVITE_PROMPT_WEB_MAX_WIDTH,
    marginHorizontal: 24,
    borderRadius: 28,
    paddingTop: 24,
  },
  handle: { width: 32, height: 4, borderRadius: 2, opacity: 0.5, alignSelf: "center", marginBottom: 14 },
  content: { gap: 12 },
  bold: { fontWeight: "700" },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 10, borderRadius: 16, padding: 12 },
  noteText: { flex: 1, minWidth: 0, gap: 4 },
  copied: { flexDirection: "row", alignItems: "center", gap: 8 },
  // One full-width button per line: 320 px and large text never squeeze.
  buttons: { flexDirection: "column", alignItems: "stretch", gap: 10, marginTop: 4 },
  button: {
    minHeight: MIN_TAP_TARGET,
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 10,
    justifyContent: "center",
    alignSelf: "stretch",
    overflow: "hidden",
  },
  textButton: { borderColor: "transparent" },
  disabled: { opacity: 0.6 },
  buttonInner: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  buttonLabel: { flexShrink: 1, textAlign: "center", fontWeight: "600" },
});
