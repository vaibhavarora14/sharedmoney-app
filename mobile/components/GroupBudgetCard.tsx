import React from "react";
import { StyleSheet, View } from "react-native";
import { Surface, Text, TouchableRipple, useTheme } from "react-native-paper";
import {
  budgetBarFill,
  budgetPeriodLabel,
  budgetRemainingLine,
  budgetSpentLine,
  type GroupBudgetStatus,
} from "../utils/groupBudget";

interface GroupBudgetCardProps {
  status: GroupBudgetStatus;
  /** Opens the budget sheet. Omitted for people who can't edit the group. */
  onPress?: () => void;
}

/** Budget progress for the group: spent of limit, what's left, and a bar. */
export const GroupBudgetCard: React.FC<GroupBudgetCardProps> = ({ status, onPress }) => {
  const theme = useTheme();
  const percent = Math.floor(status.ratio * 100);
  const accent = status.level === "over"
    ? theme.colors.error
    : status.level === "near"
      ? theme.colors.secondary
      : theme.colors.primary;
  const stateLabel = status.level === "over"
    ? "Over budget"
    : `${percent}% used`;
  const period = budgetPeriodLabel(status.period, status.period_key);
  const fillWidth = `${budgetBarFill(status) * 100}%` as `${number}%`;
  const spentLine = budgetSpentLine(status);
  const remainingLine = budgetRemainingLine(status);
  const missingNote = status.unconverted_currencies.length > 0
    ? `${status.unconverted_currencies.join(", ")} expenses aren't counted: no exchange rate to ${status.currency}.`
    : null;

  const content = (
    <View style={styles.content}>
      <View style={styles.headerRow}>
        <Text variant="titleSmall" style={[styles.heading, { color: theme.colors.onSurface }]}>
          {status.period === "monthly" ? `Budget · ${period}` : "Budget"}
        </Text>
        <Text variant="labelMedium" style={{ color: accent, fontWeight: "700" }}>
          {stateLabel}
        </Text>
      </View>
      <View
        style={[styles.track, { backgroundColor: theme.colors.surfaceVariant }]}
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: Math.min(100, Math.max(0, percent)) }}
      >
        <View
          style={[
            styles.fill,
            { backgroundColor: accent, width: fillWidth },
          ]}
        />
      </View>
      <View style={styles.headerRow}>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {spentLine}
        </Text>
        <Text
          variant="bodySmall"
          style={{ color: status.level === "over" ? theme.colors.error : theme.colors.onSurfaceVariant }}
        >
          {remainingLine}
        </Text>
      </View>
      {missingNote ? (
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {missingNote}
        </Text>
      ) : null}
    </View>
  );

  return (
    <Surface
      style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant }]}
      elevation={0}
      testID="group-budget-card"
    >
      {onPress ? (
        <TouchableRipple
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={`Budget. ${stateLabel}. ${spentLine}. ${remainingLine}. Edit budget`}
          testID="group-budget-card-edit"
        >
          {content}
        </TouchableRipple>
      ) : (
        <View accessible accessibilityLabel={`Budget. ${stateLabel}. ${spentLine}. ${remainingLine}`}>
          {content}
        </View>
      )}
    </Surface>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    marginHorizontal: 16,
    marginBottom: 12,
  },
  content: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  heading: {
    flexShrink: 1,
    fontWeight: "700",
  },
  track: {
    height: 8,
    borderRadius: 4,
    overflow: "hidden",
  },
  fill: {
    height: "100%",
    borderRadius: 4,
  },
});
