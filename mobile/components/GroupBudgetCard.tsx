import React from "react";
import { StyleSheet, View } from "react-native";
import { Surface, Text, TouchableRipple, useTheme } from "react-native-paper";
import type { lightTheme } from "../theme";
import { DENSE_CARD_RADIUS, denseCardSurface } from "../utils/denseListTokens";
import {
  budgetAccessibilityLabel,
  budgetBarFill,
  budgetHeading,
  budgetMissingRateLine,
  budgetRemainingLine,
  budgetSpentLine,
  budgetStatusText,
  budgetTone,
  type GroupBudgetStatus,
} from "../utils/groupBudget";

type AppTheme = typeof lightTheme;

export type GroupBudgetCardProps =
  | { state: "ready"; status: GroupBudgetStatus; onPress: () => void }
  /** The group is known to have a budget and its totals are on the way. */
  | { state: "loading" }
  /** The budget was known to exist but could not be loaded. */
  | { state: "error"; onRetry: () => void };

/**
 * Budget progress on the group screen, between the balance block and the
 * expense list. Rows wrap at large text sizes; nothing is cut short.
 */
export const GroupBudgetCard: React.FC<GroupBudgetCardProps> = (props) => {
  const theme = useTheme<AppTheme>();
  const surface = denseCardSurface(theme);

  return (
    <Surface
      style={[styles.card, { backgroundColor: surface.backgroundColor }]}
      elevation={surface.elevation}
      testID="group-budget-card"
    >
      {props.state === "ready" ? (
        <ReadyContent status={props.status} onPress={props.onPress} />
      ) : props.state === "loading" ? (
        <LoadingContent />
      ) : (
        <ErrorContent onRetry={props.onRetry} />
      )}
    </Surface>
  );
};

function ReadyContent({ status, onPress }: { status: GroupBudgetStatus; onPress: () => void }) {
  const theme = useTheme<AppTheme>();
  const tone = budgetTone(status);
  const accent = tone === "error"
    ? theme.colors.error
    : tone === "warning"
      ? theme.colors.budgetWarning
      : theme.colors.primary;
  const fillWidth = `${budgetBarFill(status) * 100}%` as `${number}%`;
  const missingLine = budgetMissingRateLine(status);

  return (
    <TouchableRipple
      onPress={onPress}
      accessible
      accessibilityRole="button"
      accessibilityLabel={budgetAccessibilityLabel(status)}
      accessibilityHint="Double tap to edit"
      testID="group-budget-card-edit"
    >
      <View style={styles.content}>
        <View style={styles.row}>
          <Text style={[styles.heading, { color: theme.colors.onSurface }]}>
            {budgetHeading(status)}
          </Text>
          <Text style={[styles.status, { color: accent }]} testID="group-budget-status">
            {budgetStatusText(status)}
          </Text>
        </View>
        <View style={[styles.track, { backgroundColor: theme.colors.surfaceVariant }]}>
          <View style={[styles.fill, { backgroundColor: accent, width: fillWidth }]} />
        </View>
        <View style={styles.row}>
          <Text style={[styles.amount, { color: theme.colors.onSurface }]}>
            {budgetSpentLine(status)}
          </Text>
          <Text
            style={[
              styles.amount,
              status.level === "over"
                ? { color: theme.colors.error, fontWeight: "700" }
                : status.level === "full"
                  ? { color: theme.colors.onSurface, fontWeight: "700" }
                  : { color: theme.colors.onSurface },
            ]}
            testID="group-budget-remaining"
          >
            {budgetRemainingLine(status)}
          </Text>
        </View>
        {missingLine ? (
          <Text style={[styles.note, { color: theme.colors.onSurfaceVariant }]} testID="group-budget-missing-rate">
            {missingLine}
          </Text>
        ) : null}
      </View>
    </TouchableRipple>
  );
}

/** Same rows as the loaded card, so the list does not move when it arrives. */
function LoadingContent() {
  const theme = useTheme<AppTheme>();
  const block = { backgroundColor: theme.colors.surfaceVariant };
  return (
    <View
      style={styles.content}
      accessible
      accessibilityLabel="Budget, loading"
      testID="group-budget-card-loading"
    >
      <View style={styles.row}>
        <View style={[styles.placeholderLine, styles.placeholderShort, block]} />
        <View style={[styles.placeholderLine, styles.placeholderMedium, block]} />
      </View>
      <View style={[styles.track, block]} />
      <View style={styles.row}>
        <View style={[styles.placeholderLine, styles.placeholderLong, block]} />
        <View style={[styles.placeholderLine, styles.placeholderMedium, block]} />
      </View>
    </View>
  );
}

function ErrorContent({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme<AppTheme>();
  return (
    <View style={styles.content} testID="group-budget-card-error">
      <View style={styles.row}>
        <Text style={[styles.heading, { color: theme.colors.onSurface }]}>Budget</Text>
      </View>
      <View style={[styles.track, { backgroundColor: theme.colors.surfaceVariant }]} />
      <View style={styles.row}>
        <Text
          style={[styles.amount, { color: theme.colors.onSurface }]}
          accessibilityLiveRegion="polite"
        >
          Couldn’t load budget
        </Text>
        <Text
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel="Retry loading budget"
          style={[styles.amount, styles.retry, { color: theme.colors.primary }]}
          testID="group-budget-retry"
        >
          Retry
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: DENSE_CARD_RADIUS,
    overflow: "hidden",
    marginTop: 20,
    marginBottom: 16,
    marginHorizontal: 16,
  },
  content: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 10,
  },
  // At large text the second item drops under the first instead of being cut.
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
    rowGap: 4,
  },
  heading: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
  },
  status: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
  },
  amount: {
    fontSize: 14,
    lineHeight: 20,
  },
  note: {
    fontSize: 13,
    lineHeight: 18,
  },
  retry: {
    fontWeight: "600",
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
  placeholderLine: {
    height: 16,
    marginVertical: 2,
    borderRadius: 4,
  },
  placeholderShort: {
    width: 72,
  },
  placeholderMedium: {
    width: 96,
  },
  placeholderLong: {
    width: 160,
  },
});
