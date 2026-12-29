import React, { useState } from "react";
import {
  ActivityIndicator, Platform, Pressable, StyleSheet, View, useWindowDimensions,
  type PressableProps, type ViewStyle,
} from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { layout, spacing, typography } from "../themeTokens";
import { usesLargeTextLayout } from "../utils/largeTextLayout";
import { WholeWordsText } from "./WholeWordsText";

// React Native Web forwards the browser focus event. Keep pointer focus quiet.
export function useKeyboardRing(color: string, offset = 2) {
  const [visible, setVisible] = useState(false);
  const onFocus: PressableProps["onFocus"] = event => {
    const target = event.currentTarget as unknown as { matches?: (selector: string) => boolean };
    setVisible(target.matches?.(":focus-visible") ?? true);
  };
  const ring: ViewStyle | undefined = visible
    ? { outlineWidth: 2, outlineStyle: "solid", outlineColor: color, outlineOffset: offset }
    : undefined;
  return {
    events: Platform.OS === "web" ? { onFocus, onBlur: () => setVisible(false) } : {},
    ring,
  };
}

type Action = {
  label: string;
  onPress: () => void;
  testID?: string;
  busyLabel?: string;
  keepWebFocusWhileBusy?: boolean;
  /** Empty panels may opt in. Recovery actions fill the panel by default. */
  compact?: boolean;
};

type StatusPanelProps = {
  icon: string | React.ReactElement;
  caption?: string;
  title: string;
  detail?: string;
  action?: Action;
  beforeAction?: React.ReactNode;
  afterAction?: React.ReactNode;
  testID?: string;
};

/** The parent owns scrolling and safe areas. No navigation or session required. */
export function StatusPanel({
  icon, caption, title, detail, action, beforeAction, afterAction, testID,
}: StatusPanelProps) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const Copy = usesLargeTextLayout(fontScale) ? WholeWordsText : Text;
  const focus = useKeyboardRing(colors.primary);
  const busy = Boolean(action?.busyLabel);
  const keepFocus = Platform.OS === "web" && action?.keepWebFocusWhileBusy;
  const ink = busy ? colors.onSurfaceDisabled : colors.onPrimary;
  return (
    <View testID={testID} style={styles.panel}>
      <View aria-hidden style={[styles.picture, typeof icon === "string" && { backgroundColor: colors.surfaceVariant }]}>
        {typeof icon === "string" ? <Icon source={icon} size={28} color={colors.onSurfaceVariant} /> : icon}
      </View>
      {caption ? (
        <Copy style={[typography.sectionLabel, styles.caption, { color: colors.onSurfaceVariant }]}>{caption}</Copy>
      ) : null}
      <Copy accessibilityRole="header" style={[styles.title, { color: colors.onBackground }]}>{title}</Copy>
      {detail ? (
        <View style={styles.detail}>
          <Copy style={[styles.body, { color: colors.onSurfaceVariant }]}>{detail}</Copy>
        </View>
      ) : null}
      {beforeAction}
      {action ? (
        <Pressable
          {...focus.events}
          testID={action.testID}
          accessibilityRole="button"
          accessibilityLabel={action.busyLabel ?? action.label}
          accessibilityState={{ busy, disabled: busy }}
          // RN Web maps disabled to HTML disabled (which blurs the button)
          // and overwrites aria-disabled. Expose the state without moving focus.
          ref={keepFocus ? node => {
            if (node instanceof HTMLElement) {
              if (busy) node.setAttribute("aria-disabled", "true");
              else node.removeAttribute("aria-disabled");
            }
          } : undefined}
          aria-busy={keepFocus && busy ? true : undefined}
          disabled={busy && !keepFocus}
          onPress={keepFocus && busy ? undefined : action.onPress}
          style={({ pressed }) => [
            styles.action,
            action.compact && styles.compactAction,
            { backgroundColor: busy ? colors.surfaceDisabled : pressed ? colors.onPrimaryContainer : colors.primary },
            focus.ring,
          ]}
        >
          {busy ? <ActivityIndicator color={ink} aria-hidden /> : null}
          <Text adjustsFontSizeToFit style={[typography.button, styles.label, { color: ink }]}>{action.label}</Text>
        </Pressable>
      ) : null}
      {afterAction}
    </View>
  );
}

// Android's system font maps 600 to regular for a named font family.
const emphasisWeight = Platform.OS === "android" ? "700" : "600";

const styles = StyleSheet.create({
  panel: { width: "100%", maxWidth: 420, alignSelf: "center", alignItems: "center" },
  picture: {
    width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center",
    marginBottom: spacing.s4,
  },
  caption: { textAlign: "center", marginBottom: spacing.s1 },
  title: { fontSize: 20, lineHeight: 26, fontWeight: emphasisWeight, textAlign: "center" },
  detail: { width: "100%", maxWidth: 340, marginTop: spacing.s2 },
  body: { fontSize: 16, lineHeight: 22, textAlign: "center" },
  action: {
    width: "100%", minHeight: 52, borderRadius: 26, padding: spacing.s3,
    marginTop: spacing.s6, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.s2,
  },
  compactAction: {
    width: "auto", maxWidth: "100%", alignSelf: "center", minWidth: layout.minTarget,
    minHeight: layout.minTarget, borderRadius: layout.minTarget / 2,
    paddingHorizontal: spacing.s5, paddingVertical: spacing.s2,
  },
  label: { fontWeight: emphasisWeight, flexShrink: 1, textAlign: "center" },
});
