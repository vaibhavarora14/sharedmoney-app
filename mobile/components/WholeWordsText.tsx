import React, { useEffect, useState } from "react";
import {
  LayoutChangeEvent,
  StyleSheet,
  TextLayoutEvent,
  useWindowDimensions,
} from "react-native";
import { Text, useTheme } from "react-native-paper";
import {
  hasSplitWord,
  nextWholeWordsScale,
  wholeWordsResetKey,
  WHOLE_WORDS_MIN_SCALE,
} from "../utils/wholeWords";

type PaperTextProps = React.ComponentProps<typeof Text>;

export interface WholeWordsTextProps extends Omit<PaperTextProps, "children" | "numberOfLines" | "adjustsFontSizeToFit"> {
  /** Plain text: it is both what is shown and what is spoken. */
  children: string;
  /** Smallest fraction of the user-scaled size to shrink to. */
  minimumScale?: number;
}

/** If a shrink pass gets no layout event, show the text anyway after this long. */
export const WHOLE_WORDS_SETTLE_TIMEOUT_MS = 300;
const FALLBACK_FONT_SIZE = 16;

interface Fit {
  key: string;
  scale: number;
  settled: boolean;
}

/**
 * Text that wraps between words but never breaks inside one, at any text size.
 * It renders with no line limit at the user's text size, reads the laid-out
 * lines, and while a word is split it steps the font down 10% of the scaled
 * size per pass to `minimumScale` (at the floor a word may still break).
 * Starts over when the text, its width or the user's text size changes. The
 * Text takes the full width of its parent so its width (and the reset key)
 * does not depend on the font size it is shrinking.
 */
export function WholeWordsText({
  children,
  minimumScale = WHOLE_WORDS_MIN_SCALE,
  style,
  variant,
  onLayout,
  onTextLayout,
  accessibilityLabel,
  ...rest
}: WholeWordsTextProps) {
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const key = wholeWordsResetKey(children, width, fontScale);
  const [stored, setFit] = useState<Fit>({ key, scale: 1, settled: true });
  const fit: Fit = stored.key === key ? stored : { key, scale: 1, settled: true };

  // Safety net: a pending pass never leaves the text hidden.
  useEffect(() => {
    if (fit.settled) return undefined;
    const timer = setTimeout(() => {
      setFit(prev => (prev.key === key ? { ...prev, settled: true } : prev));
    }, WHOLE_WORDS_SETTLE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [fit.settled, key]);

  const handleLayout = (event: LayoutChangeEvent) => {
    onLayout?.(event);
    const next = event.nativeEvent.layout.width;
    if (Math.round(next) !== Math.round(width)) setWidth(next);
  };

  const handleTextLayout = (event: TextLayoutEvent) => {
    onTextLayout?.(event);
    const lines = event.nativeEvent.lines.map(line => line.text);
    const split = hasSplitWord(children, lines);
    setFit(prev => {
      const current = prev.key === key ? prev : { key, scale: 1, settled: true };
      // A settled fit only moves on when it still shows a split at its scale.
      if (!split) return current.settled ? current : { ...current, settled: true };
      const step = nextWholeWordsScale(current.scale, split, { floor: minimumScale });
      if (step.scale === current.scale && current.settled) return current;
      return { key, scale: step.scale, settled: step.settled };
    });
  };

  const flat = StyleSheet.flatten(style) ?? {};
  const variantFont = variant
    ? (theme.fonts as Record<string, { fontSize?: number; lineHeight?: number } | undefined>)?.[variant]
    : undefined;
  const baseSize = flat.fontSize ?? variantFont?.fontSize ?? FALLBACK_FONT_SIZE;
  const baseLineHeight = flat.lineHeight ?? variantFont?.lineHeight;
  const shrunk = fit.scale < 1
    ? {
        fontSize: baseSize * fit.scale,
        ...(baseLineHeight ? { lineHeight: baseLineHeight * fit.scale } : null),
      }
    : null;

  return (
    <Text
      {...rest}
      variant={variant}
      accessibilityLabel={accessibilityLabel ?? children}
      onLayout={handleLayout}
      onTextLayout={handleTextLayout}
      style={[style, styles.fullWidth, shrunk, fit.settled ? null : styles.pending]}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  fullWidth: { width: "100%" },
  // Hidden only while a shrink pass is pending, so a mid-word break never shows.
  pending: { opacity: 0 },
});
