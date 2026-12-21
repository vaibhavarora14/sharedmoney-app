import React from "react";
import { StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { compositeHex, contrastRatio } from "../utils/colorContrast";
import type { PersonStatusText } from "../utils/personStatus";

/** Joined fill: about 20% primary over the surface the chip sits on. */
export const JOINED_CHIP_TINT = 0.2;
/** WCAG 1.4.11: a non-text boundary needs 3:1 against its surface. */
const BORDER_MIN_CONTRAST = 3;

type ChipColors = {
  primary: string;
  outline: string;
  onSurface: string;
  onSurfaceVariant: string;
};

/**
 * Chip colours from theme tokens for the surface it sits on.
 * - Joined: filled with a primary tint and no visible border.
 * - Name only / Invited: transparent with a border of at least 3:1 against the
 *   surface. `outline` when it reaches 3:1 (light theme), else
 *   `onSurfaceVariant` (dark theme's `outline` is too faint on its cards).
 */
export function personStatusChipColors(
  tone: PersonStatusText["tone"],
  colors: ChipColors,
  surface: string,
): { backgroundColor: string; borderColor: string; ink: string } {
  if (tone === "filled") {
    const fill = safeComposite(colors.primary, JOINED_CHIP_TINT, surface);
    return { backgroundColor: fill, borderColor: fill, ink: colors.onSurface };
  }
  const borderColor = safeContrast(colors.outline, surface) >= BORDER_MIN_CONTRAST
    ? colors.outline
    : colors.onSurfaceVariant;
  return { backgroundColor: "transparent", borderColor, ink: colors.onSurfaceVariant };
}

function safeComposite(top: string, alpha: number, bottom: string): string {
  try {
    return compositeHex(top, alpha, bottom);
  } catch {
    return bottom;
  }
}

function safeContrast(a: string, b: string): number {
  try {
    return contrastRatio(a, b);
  } catch {
    return 0;
  }
}

/**
 * Small "Joined" / "Invited" / "Name only" chip (redesign slice 5). Icon plus
 * text, so the state never depends on colour. Joined is filled; people not on
 * SharedMoney yet get an outlined chip. In a row it is one line: the chip
 * hugs its label and never wraps; the full text is in the row's accessible
 * label. With `wrap` (Person screen, where the chip carries the detail) the
 * label wraps onto more lines instead of ending in "…".
 */
export function PersonStatusChip({
  status,
  label = status.chip,
  testID,
  accessibilityLabel,
  surfaceColor,
  wrap = false,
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
  /** The surface under the chip (card or screen). Defaults to `surface`. */
  surfaceColor?: string;
  /** Let the label wrap (no line limit, rounded box) instead of one line. */
  wrap?: boolean;
}) {
  const theme = useTheme();
  const { backgroundColor, borderColor, ink } = personStatusChipColors(
    status.tone,
    theme.colors,
    surfaceColor ?? theme.colors.surface,
  );
  return (
    <View
      testID={testID}
      accessible={Boolean(accessibilityLabel)}
      accessibilityLabel={accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? "yes" : "no-hide-descendants"}
      style={[styles.chip, wrap ? styles.chipWrap : null, { backgroundColor, borderColor }]}
    >
      <Icon source={status.icon} size={14} color={ink} />
      <Text
        testID={testID ? `${testID}-label` : undefined}
        variant="labelMedium"
        numberOfLines={wrap ? undefined : 1}
        style={[styles.label, { color: ink }]}
      >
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
    flexShrink: 0,
    maxWidth: "100%",
    minHeight: 24,
    gap: 3,
    paddingLeft: 5,
    paddingRight: 8,
    paddingVertical: 2,
    borderRadius: 12,
    borderWidth: 1,
  },
  // Wrapped: a multi-line pill reads badly, so round the corners less and
  // keep the icon on the first line.
  chipWrap: { alignItems: "flex-start", borderRadius: 8, paddingVertical: 4 },
  // One line (rows); only an impossible width (wider than the whole text
  // column) would end it with "…", never a second line.
  label: { flexShrink: 1 },
});
