import React, { useEffect, useState } from "react";
import {
  LayoutChangeEvent,
  StyleSheet,
  TextStyle,
  useWindowDimensions,
  View,
} from "react-native";
import { Text, useTheme } from "react-native-paper";
import {
  wholeWordsFitScale,
  wholeWordsMeasureKey,
  wholeWordsTokens,
  WHOLE_WORDS_MIN_SCALE,
} from "../utils/wholeWords";

type PaperTextProps = React.ComponentProps<typeof Text>;

export interface WholeWordsTextProps
  extends Omit<PaperTextProps, "children" | "numberOfLines" | "adjustsFontSizeToFit" | "onTextLayout"> {
  /** Plain text: it is both what is shown and what is spoken. */
  children: string;
  /** Smallest fraction of the user-scaled size to shrink to. */
  minimumScale?: number;
}

/** If a measurement never arrives, show the text anyway (at the user's size) after this long. */
export const WHOLE_WORDS_SETTLE_TIMEOUT_MS = 300;
const FALLBACK_FONT_SIZE = 16;
/** Off-layout width for the word measurements: wide enough that no word ever wraps. */
export const WHOLE_WORDS_MEASURE_WIDTH = 10000;

/** Style keys that change how wide a word is drawn (the rest is layout or colour). */
const FONT_KEYS = [
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "fontVariant",
  "letterSpacing",
  "textTransform",
] as const;
/** Font-scaling props the measurements must share with the visible text. */
const SCALING_KEYS = ["allowFontScaling", "maxFontSizeMultiplier"] as const;

function pick<T extends object, K extends string>(source: T, keys: readonly K[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = (source as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Text that wraps between words but never breaks inside one, at any text size.
 *
 * Deterministic measurement (no reliance on onTextLayout): each word is laid
 * out off-screen on its own, in a very wide hidden box, with the same variant,
 * font style and font scaling, and its width is read with onLayout. The text's
 * own width comes from its onLayout. If the widest word is wider than the
 * text, the font (and line height, letter spacing) shrinks by
 * min(1, available / widest) less 2%, floored at `minimumScale` (at the floor
 * a word may still break). Lines still wrap between words with no line limit;
 * the full text is spoken. It measures again when the text, its width, the
 * user's text size or the font changes. While a measurement is pending the
 * text is hidden for one pass, and never longer than the settle timeout.
 */
export function WholeWordsText({
  children,
  minimumScale = WHOLE_WORDS_MIN_SCALE,
  style,
  variant,
  onLayout,
  accessibilityLabel,
  ...rest
}: WholeWordsTextProps) {
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const [available, setAvailable] = useState(0);
  // Word widths at scale 1, keyed by `${measureKey}|${word}`.
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const fontStyle = pick(flat, FONT_KEYS);
  const scaling = pick(rest, SCALING_KEYS);
  const measureKey = wholeWordsMeasureKey(fontScale, variant as string | undefined, { ...fontStyle, ...scaling });
  const tokens = wholeWordsTokens(children);
  const widthKeys = tokens.map(token => `${measureKey}|${token}`);
  const fitted = wholeWordsFitScale(available, widthKeys.map(k => widths[k]), { floor: minimumScale });
  const pendingKey = `${measureKey}|${Math.round(available)}|${children}`;
  const pending = fitted === null && revealedKey !== pendingKey;
  const scale = fitted ?? 1;

  // Safety net: a measurement that never arrives never leaves the text hidden.
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => setRevealedKey(pendingKey), WHOLE_WORDS_SETTLE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending, pendingKey]);

  const handleLayout = (event: LayoutChangeEvent) => {
    onLayout?.(event);
    const next = event.nativeEvent.layout.width;
    // Height changes as the font shrinks; only a new width measures again.
    if (Math.round(next) !== Math.round(available)) setAvailable(next);
  };

  const recordWidth = (widthKey: string) => (event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.width;
    setWidths(prev => {
      if (prev[widthKey] === measured) return prev;
      // Keep only the current words' widths.
      const next: Record<string, number> = {};
      for (const key of widthKeys) if (prev[key] !== undefined) next[key] = prev[key];
      next[widthKey] = measured;
      return next;
    });
  };

  const variantFont = variant
    ? (theme.fonts as Record<string, { fontSize?: number; lineHeight?: number; letterSpacing?: number } | undefined>)?.[
        variant as string
      ]
    : undefined;
  const baseSize = flat.fontSize ?? variantFont?.fontSize ?? FALLBACK_FONT_SIZE;
  const baseLineHeight = flat.lineHeight ?? variantFont?.lineHeight;
  const baseLetterSpacing = flat.letterSpacing ?? variantFont?.letterSpacing;
  const shrunk = scale < 1
    ? {
        fontSize: baseSize * scale,
        ...(baseLineHeight ? { lineHeight: baseLineHeight * scale } : null),
        ...(baseLetterSpacing ? { letterSpacing: baseLetterSpacing * scale } : null),
      }
    : null;

  return (
    <View style={styles.fullWidth}>
      <Text
        {...rest}
        variant={variant}
        accessibilityLabel={accessibilityLabel ?? children}
        onLayout={handleLayout}
        style={[style, styles.fullWidth, shrunk, pending ? styles.pending : null]}
      >
        {children}
      </Text>
      {tokens.length > 0 ? (
        <View
          testID="whole-words-measure"
          style={styles.measureBox}
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          {tokens.map((token, i) => (
            <Text
              // A new font setup remounts the measurement, so onLayout always reports again.
              key={widthKeys[i]}
              {...scaling}
              variant={variant}
              style={[fontStyle, styles.measureWord]}
              onLayout={recordWidth(widthKeys[i])}
            >
              {token}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Width from the parent, never from the font size being fitted.
  fullWidth: { width: "100%" },
  // Hidden only while a measurement is pending, so a mid-word break never shows.
  pending: { opacity: 0 },
  // Out of the flow, unclipped horizontally so a word lays out at its natural
  // width; zero height and clipped so nothing ever draws or takes touches.
  measureBox: {
    position: "absolute",
    top: 0,
    left: 0,
    width: WHOLE_WORDS_MEASURE_WIDTH,
    height: 0,
    overflow: "hidden",
    opacity: 0,
    alignItems: "flex-start",
  },
  measureWord: { flexShrink: 0 },
});
