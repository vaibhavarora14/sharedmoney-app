import React from "react";
import type { ViewStyle } from "react-native";
import { Text } from "react-native-paper";

/** Paper's default (small / center-aligned) app bar height. */
export const SHELL_HEADER_MIN_HEIGHT = 64;

/**
 * Smallest a one-word title may shrink to (of its scaled size) to stay whole.
 * At the largest text size half of titleLarge is still well above body text.
 */
export const SHELL_HEADER_TITLE_MIN_FONT_SCALE = 0.5;

/**
 * App bar style for the People, Groups and Activity headers. Paper fixes the
 * bar at 64 px; at the largest text sizes that clipped the title ("Peo") and
 * the profile avatar. 64 px is now the minimum and the bar grows with its
 * title.
 */
export function shellHeaderStyle(backgroundColor: string): ViewStyle {
  return { backgroundColor, height: "auto", minHeight: SHELL_HEADER_MIN_HEIGHT };
}

/** True when `title` has no whitespace, so it cannot wrap between words. */
export function isOneWordTitle(title: string): boolean {
  return !/\s/.test(title.trim());
}

/**
 * Header title as an element for `Appbar.Content`. Paper renders a string
 * title on one line ending in "…", so a large-text title was cut ("Grou").
 * Several words wrap between words. A single word cannot wrap without
 * breaking inside it, so it stays on one line and shrinks only as far as it
 * must to fit; it still scales with the user's text size first.
 */
export function shellHeaderTitle(title: string, color: string): React.ReactElement {
  const oneWord = isOneWordTitle(title);
  return (
    <Text
      variant="titleLarge"
      accessibilityRole="header"
      numberOfLines={oneWord ? 1 : undefined}
      adjustsFontSizeToFit={oneWord}
      minimumFontScale={oneWord ? SHELL_HEADER_TITLE_MIN_FONT_SCALE : undefined}
      style={{ color, fontWeight: "bold" }}
    >
      {title}
    </Text>
  );
}
