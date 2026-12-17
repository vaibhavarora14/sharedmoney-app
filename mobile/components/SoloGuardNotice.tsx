import React, { useEffect } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { SOLO_GUARD_COPY, soloNoticeColors } from "../utils/soloGuard";

/**
 * "Only you are on this bill" (solo_guard flag). Sits in the Split among card,
 * under the You chip. One accessibility stop, announced once when it appears:
 * a polite live region on Android and web, a queued announcement on iOS.
 */
export function SoloGuardNotice() {
  const theme = useTheme();
  const colors = soloNoticeColors(theme.colors, theme.dark);
  const label = `${SOLO_GUARD_COPY.title}. ${SOLO_GUARD_COPY.body}`;

  useEffect(() => {
    if (Platform.OS === "ios") {
      AccessibilityInfo.announceForAccessibilityWithOptions(label, { queue: true });
    }
  }, [label]);

  return (
    <View
      style={[styles.notice, { backgroundColor: colors.background }]}
      testID="solo-guard-notice"
      accessible
      accessibilityRole="summary"
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
    >
      <View style={styles.icon} accessible={false} importantForAccessibility="no-hide-descendants">
        <Icon source="account-multiple-outline" size={24} color={colors.icon} />
      </View>
      <View style={styles.copy}>
        <Text variant="titleSmall" style={[styles.title, { color: colors.text }]}>
          {SOLO_GUARD_COPY.title}
        </Text>
        <Text variant="bodyMedium" style={{ color: colors.text }}>
          {SOLO_GUARD_COPY.body}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    marginTop: 12,
  },
  icon: {
    paddingTop: 2,
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  title: {
    fontWeight: "700",
  },
});
