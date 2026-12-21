import React, { useEffect, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { Snackbar, Text, useTheme } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ExpenseSaveSummary } from "../utils/expenseSaveSummary";

type Props = { summary: ExpenseSaveSummary; onDismiss: () => void };

export function ExpenseSavedSnackbar({ bottomOffset = 0, ...props }: Props & { bottomOffset?: number }) {
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const insets = useSafeAreaInsets();
  // Paper's surface margins (8) and content margins (16), on both sides.
  const textWidth = Math.max(0, width - 48 - 2 * Math.max(insets.left, insets.right));
  return (
    <View pointerEvents="box-none" style={[styles.host, { bottom: bottomOffset }]}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      {textWidth > 0 ? (
        <MeasuredSnackbar key={`${textWidth}:${fontScale}`} {...props}
          textWidth={textWidth} fontScale={fontScale} />
      ) : null}
    </View>
  );
}

function MeasuredSnackbar({ summary, onDismiss, textWidth, fontScale }: Props & {
  textWidth: number; fontScale: number;
}) {
  const theme = useTheme();
  const [fits, setFits] = useState<Record<string, boolean>>({});
  const candidates = summary.named ? [summary.named, summary.aggregate] : [summary.aggregate];
  const ready = candidates.every((text) => fits[text] !== undefined);
  // At extreme text sizes even the aggregate may not fit. Keep the full
  // aggregate available to assistive technology without shrinking the font.
  const message = ready ? candidates.find((text) => fits[text]) ?? "Saved" : null;
  const accessibilityLabel = message === "Saved" ? summary.aggregate : message;

  useEffect(() => {
    if (accessibilityLabel && Platform.OS === "ios") {
      AccessibilityInfo.announceForAccessibilityWithOptions(accessibilityLabel, { queue: true });
    }
  }, [accessibilityLabel]);

  return (
    <>
      <View pointerEvents="none" accessible={false} accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants" style={styles.measurement}>
        {candidates.map((text) => (
          <Text key={text} variant="bodyMedium" style={{ width: textWidth }}
            onTextLayout={({ nativeEvent }) => setFits((previous) => ({
              ...previous,
              [text]: nativeEvent.lines.length === 1 && nativeEvent.lines[0].width <= textWidth,
            }))}
            // React Native Web does not emit onTextLayout.
            onLayout={Platform.OS === "web" ? ({ nativeEvent }) => setFits((previous) => ({
              ...previous,
              [text]: nativeEvent.layout.height <= theme.fonts.bodyMedium.lineHeight * fontScale + 1,
            })) : undefined}>
            {text}
          </Text>
        ))}
      </View>
      {message ? (
        <Snackbar visible duration={4000} onDismiss={onDismiss}
          testID="expense-saved-snackbar" accessible accessibilityLiveRegion="polite"
          accessibilityLabel={accessibilityLabel ?? undefined}>
          <Text variant="bodyMedium" numberOfLines={1} accessible={false}
            style={{ color: theme.colors.inverseOnSurface }}>
            {message}
          </Text>
        </Snackbar>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  host: { position: "absolute", width: "100%" },
  measurement: { position: "absolute", opacity: 0 },
});
