import React, { useEffect, useRef, useState } from "react";
import { Modal, Platform, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { ActivityIndicator, Icon, Text, TouchableRipple, useTheme } from "react-native-paper";
import type { InviteClaimNotice, InviteClaimViewModel } from "../utils/inviteClaim";
import { inviteClaimPrompt, type InviteClaimPromptState } from "../utils/inviteClaimPrompt";

/** Readable column on wide web; full width on phones (320 px included). */
const COLUMN_MAX_WIDTH = 480;
const MIN_TAP_TARGET = 48;

type ButtonMode = "contained" | "outlined" | "text";

/** Pill button whose label wraps under large text instead of truncating. */
function ClaimButton({
  mode,
  label,
  accessibilityLabel,
  testID,
  disabled,
  busy,
  onPress,
}: {
  mode: ButtonMode;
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
        {busy ? <ActivityIndicator size="small" color={ink} /> : null}
        <Text variant="labelLarge" style={[styles.buttonLabel, { color: ink }]}>
          {label}
        </Text>
      </View>
    </TouchableRipple>
  );
}

function Column({ testID, children }: { testID: string; children: React.ReactNode }) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  // 16 px gutters at 320 px; a bit more room on larger phones.
  const gutter = width < 360 ? 16 : 24;
  return (
    <View testID={testID} style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingHorizontal: gutter }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.column}>{children}</View>
      </ScrollView>
    </View>
  );
}

/**
 * On web the modal moves focus to its first button when it opens, which
 * draws a focus ring before anyone presses a key. Start on the heading
 * instead so the ring shows only after a keyboard Tab.
 */
function useHeadingFocus() {
  const ref = useRef<React.ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    // The modal settles its own focus a moment after mounting, so retry for
    // up to a second. Never take focus from a real tab stop.
    let tries = 0;
    const id = setInterval(() => {
      tries += 1;
      const heading = ref.current as unknown as HTMLElement | null;
      const active = document.activeElement as HTMLElement | null;
      if (heading && active === heading) return clearInterval(id);
      const onTabStop = active != null && active !== document.body && active.tabIndex >= 0;
      if (heading && !onTabStop) heading.focus?.();
      if (onTabStop || tries >= 20) clearInterval(id);
    }, 50);
    return () => clearInterval(id);
  }, []);
  return ref;
}

const headingFocusProps =
  Platform.OS === "web" ? ({ tabIndex: -1 } as Record<string, unknown>) : {};

/**
 * Join step "Is that you?" (24-web-invite). Shows only the group name, the
 * inviter's first name, the placeholder name and the member count.
 */
export function InviteClaimView({
  model,
  busy = false,
  onYes,
  onNotMe,
  onLater,
}: {
  model: InviteClaimViewModel;
  busy?: boolean;
  onYes: () => void;
  onNotMe: () => void;
  onLater: () => void;
}) {
  const theme = useTheme();
  const card = theme.dark ? theme.colors.elevation.level2 : theme.colors.elevation.level1;
  const headingRef = useHeadingFocus();
  return (
    <Column testID="invite-claim-screen">
      <View ref={headingRef} {...headingFocusProps} style={styles.heading}>
        <Text
          testID="invite-claim-title"
          variant="headlineMedium"
          accessibilityRole="header"
          style={[styles.title, { color: theme.colors.onSurface }]}
        >
          {model.title}
        </Text>
      </View>
      <Text testID="invite-claim-subtitle" variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
        {model.subtitle}
      </Text>

      <View
        testID="invite-claim-placeholder"
        accessible
        accessibilityLabel={model.placeholderAccessibilityLabel}
        style={[styles.placeholder, { borderColor: theme.colors.primary, backgroundColor: theme.colors.primaryContainer }]}
      >
        <View style={[styles.placeholderDash, { borderColor: theme.colors.onPrimaryContainer }]}>
          <Text variant="titleLarge" style={[styles.bold, { color: theme.colors.onPrimaryContainer }]}>
            {model.placeholder}
          </Text>
        </View>
      </View>

      <View
        testID="invite-claim-card"
        style={[styles.card, { backgroundColor: card, borderColor: theme.colors.outlineVariant }]}
      >
        <Text testID="invite-claim-question" variant="titleLarge" style={[styles.bold, { color: theme.colors.onSurface }]}>
          {model.question}
        </Text>
        <Text testID="invite-claim-body" variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
          {model.body}
        </Text>
        <Text testID="invite-claim-not-me-note" variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {model.notMeNote}
        </Text>
        <View style={styles.buttons}>
          <ClaimButton
            mode="contained"
            testID="invite-claim-yes"
            label={model.yesLabel}
            accessibilityLabel={model.yesAccessibilityLabel}
            disabled={busy}
            busy={busy}
            onPress={onYes}
          />
          <ClaimButton
            mode="outlined"
            testID="invite-claim-not-me"
            label={model.notMeLabel}
            accessibilityLabel={model.notMeAccessibilityLabel}
            disabled={busy}
            onPress={onNotMe}
          />
          <ClaimButton
            mode="text"
            testID="invite-claim-later"
            label={model.laterLabel}
            accessibilityLabel={model.laterAccessibilityLabel}
            disabled={busy}
            onPress={onLater}
          />
        </View>
      </View>

      <View style={styles.footnote}>
        <Icon source="shield-check-outline" size={18} color={theme.colors.onSurfaceVariant} />
        <Text testID="invite-claim-footnote" variant="bodyMedium" style={[styles.footnoteText, { color: theme.colors.onSurfaceVariant }]}>
          {model.footnote}
        </Text>
      </View>
    </Column>
  );
}

/**
 * The one generic screen for a link that can't be used: invalid, used,
 * cancelled and expired links all look exactly the same.
 */
export function InviteLinkNoticeView({
  notice,
  onDone,
}: {
  notice: InviteClaimNotice;
  onDone: () => void;
}) {
  const theme = useTheme();
  const headingRef = useHeadingFocus();
  return (
    <Column testID="invite-link-notice">
      <View style={[styles.noticeIcon, { backgroundColor: theme.colors.surfaceVariant }]}>
        <Icon source="link-variant-off" size={32} color={theme.colors.onSurfaceVariant} />
      </View>
      <View ref={headingRef} {...headingFocusProps} style={styles.heading}>
        <Text
          testID="invite-link-notice-title"
          variant="headlineSmall"
          accessibilityRole="header"
          style={[styles.bold, { color: theme.colors.onSurface }]}
        >
          {notice.title}
        </Text>
      </View>
      <Text testID="invite-link-notice-message" variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
        {notice.message}
      </Text>
      <View style={styles.buttons}>
        <ClaimButton
          mode="contained"
          testID="invite-link-notice-done"
          label="Go to your groups"
          accessibilityLabel="Go to your groups"
          onPress={onDone}
        />
      </View>
    </Column>
  );
}

/**
 * Mounted once in the app shell: shows the join step or the generic link
 * screen over any route. Renders nothing unless the invite claim flow asks.
 */
export function InviteClaimHost() {
  const [state, setState] = useState<InviteClaimPromptState>(inviteClaimPrompt.get());
  useEffect(() => {
    setState(inviteClaimPrompt.get());
    return inviteClaimPrompt.subscribe(setState);
  }, []);
  if (!state) return null;
  const dismiss = () => {
    if (state.kind === "ask") {
      if (!state.busy) inviteClaimPrompt.answer("later");
    } else {
      inviteClaimPrompt.close();
    }
  };
  return (
    <Modal visible animationType="fade" statusBarTranslucent onRequestClose={dismiss}>
      {state.kind === "ask" ? (
        <InviteClaimView
          model={state.model}
          busy={state.busy}
          onYes={() => inviteClaimPrompt.answer("yes")}
          onNotMe={() => inviteClaimPrompt.answer("not_me")}
          onLater={() => inviteClaimPrompt.answer("later")}
        />
      ) : (
        <InviteLinkNoticeView notice={state.notice} onDone={() => inviteClaimPrompt.close()} />
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingTop: 48, paddingBottom: 32, alignItems: "center" },
  column: { width: "100%", maxWidth: COLUMN_MAX_WIDTH, gap: 12 },
  bold: { fontWeight: "700" },
  title: { fontWeight: "700" },
  placeholder: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginVertical: 12,
  },
  placeholderDash: {
    width: 62,
    height: 62,
    borderRadius: 31,
    borderWidth: 1.5,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
  },
  card: { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, padding: 20, gap: 10 },
  // Always one full-width button per line, so 320 px and large text never squeeze.
  buttons: { flexDirection: "column", alignItems: "stretch", gap: 10, marginTop: 8 },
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
  footnote: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 8 },
  footnoteText: { flex: 1, minWidth: 0 },
  // The heading takes focus only so the modal doesn't start on a button.
  heading: Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {},
  noticeIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
});
