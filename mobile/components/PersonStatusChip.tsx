import React from "react";
import { StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import type { PersonStatusText } from "../utils/personStatus";

/**
 * Small "Joined" / "Invited" / "Name only" chip (redesign slice 5). Icon plus
 * text, so the state never depends on colour. Joined is filled; people not on
 * SharedMoney yet get an outlined chip. The label wraps instead of being cut.
 */
export function PersonStatusChip({
  status,
  label = status.chip,
  testID,
  accessibilityLabel,
}: {
  status: PersonStatusText;
  /** Defaults to the short chip text; the Person screen adds the detail. */
  label?: string;
  testID?: string;
  /**
   * Set when the chip stands alone (Person screen). Inside a row the row's own
   * label already reads the status, so the chip is not a separate stop.
   */
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const ink = theme.colors.onSurfaceVariant;
  const tone =
    status.tone === "filled"
      ? { backgroundColor: theme.colors.surfaceVariant, borderColor: theme.colors.surfaceVariant }
      : { backgroundColor: "transparent", borderColor: theme.colors.outline };
  return (
    <View
      testID={testID}
      accessible={Boolean(accessibilityLabel)}
      accessibilityLabel={accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? "yes" : "no-hide-descendants"}
      style={[styles.chip, tone]}
    >
      <Icon source={status.icon} size={14} color={ink} />
      <Text testID={testID ? `${testID}-label` : undefined} variant="labelMedium" style={[styles.label, { color: ink }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    minHeight: 24,
    gap: 3,
    paddingLeft: 5,
    paddingRight: 8,
    paddingVertical: 2,
    borderRadius: 12,
    borderWidth: 1,
  },
  label: { flexShrink: 1 },
});
