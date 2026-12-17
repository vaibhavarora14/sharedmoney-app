import React from "react";
import {
  Pressable,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from "react-native";
import { Surface, useTheme } from "react-native-paper";
import {
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_PADDING_H,
  DENSE_CARD_PADDING_V,
  DENSE_CARD_RADIUS,
  DENSE_ROW_MIN_HEIGHT,
  denseCardSurface,
} from "../utils/denseListTokens";

interface DenseListCardProps {
  children: React.ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: "button";
  accessibilityHint?: string;
  /** e.g. `{ expanded }` for a row that shows or hides a section. */
  accessibilityState?: { expanded?: boolean };
  style?: StyleProp<ViewStyle>;
  /**
   * Inside the card but outside the row's touch target, so a second action
   * (e.g. "Add the first bill") is its own button for taps and screen readers.
   */
  footer?: React.ReactNode;
}

export const DenseListCard: React.FC<DenseListCardProps> = ({
  children,
  onPress,
  disabled = false,
  testID,
  accessibilityLabel,
  accessibilityRole,
  accessibilityHint,
  accessibilityState,
  style,
  footer,
}) => {
  const theme = useTheme();
  const surface = denseCardSurface(theme);
  const body = (
    <View style={styles.body}>{children}</View>
  );

  return (
    <Surface
      elevation={surface.elevation}
      style={[
        styles.card,
        { backgroundColor: surface.backgroundColor },
        style,
      ]}
    >
      {onPress ? (
        <Pressable
          onPress={onPress}
          disabled={disabled}
          testID={testID}
          accessibilityRole={accessibilityRole ?? "button"}
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
          accessibilityState={accessibilityState}
          style={({ pressed }) => [
            pressed && !disabled && { backgroundColor: theme.colors.surfaceVariant },
          ]}
        >
          {body}
        </Pressable>
      ) : (
        <View
          testID={testID}
          accessibilityLabel={accessibilityLabel}
        >
          {body}
        </View>
      )}
      {footer}
    </Surface>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: DENSE_CARD_RADIUS,
    overflow: "hidden",
  },
  body: {
    minHeight: DENSE_ROW_MIN_HEIGHT,
    paddingHorizontal: DENSE_CARD_PADDING_H,
    paddingVertical: DENSE_CARD_PADDING_V,
    flexDirection: "row",
    alignItems: "center",
    gap: DENSE_AVATAR_TITLE_GAP,
  },
});
