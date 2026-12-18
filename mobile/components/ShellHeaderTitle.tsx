import React from "react";
import { View, useWindowDimensions } from "react-native";
import type { ViewStyle } from "react-native";
import { Appbar, Text } from "react-native-paper";
import { LARGE_TEXT_LAYOUT_MIN_FONT_SCALE } from "../utils/largeTextLayout";

/** Paper's default (small / center-aligned) app bar height. */
export const SHELL_HEADER_MIN_HEIGHT = 64;

/**
 * From this text size the title leaves the app bar for its own full-width
 * row below it (the iOS "large title" pattern). Below it the header is
 * exactly Paper's default bar.
 */
export const SHELL_HEADER_LARGE_TITLE_FONT_SCALE = LARGE_TEXT_LAYOUT_MIN_FONT_SCALE;

/**
 * Smallest a one-word title may shrink to (of its scaled size) to stay whole.
 * At the largest text size half of titleLarge is still well above body text.
 */
export const SHELL_HEADER_TITLE_MIN_FONT_SCALE = 0.5;

/** Horizontal inset of the large-title row: Paper's Appbar.Content left edge (4 + 12). */
export const SHELL_HEADER_LARGE_TITLE_INSET = 16;

/**
 * App bar style at large text. Paper fixes the bar at 64 px; at the largest
 * text sizes that clipped the profile avatar and text actions ("New group").
 * 64 px is now the minimum and the bar grows with its actions.
 */
export function shellHeaderStyle(backgroundColor: string): ViewStyle {
  return { backgroundColor, height: "auto", minHeight: SHELL_HEADER_MIN_HEIGHT };
}

export function shellHeaderUsesLargeTitle(fontScale: number): boolean {
  return fontScale >= SHELL_HEADER_LARGE_TITLE_FONT_SCALE;
}

/** True when `title` has no whitespace, so it cannot wrap between words. */
export function isOneWordTitle(title: string): boolean {
  return !/\s/.test(title.trim());
}

/**
 * Large-text title. Several words wrap between words. A single word cannot
 * wrap without breaking inside it, so it stays on one line and shrinks only as
 * far as it must; it still scales with the user's text size first. It is only
 * rendered in the full-width title row (see ShellHeader), whose width is the
 * screen width minus the insets, so iOS always has a definite width to fit
 * the word into.
 */
export function shellHeaderTitle(title: string, color: string): React.ReactElement {
  const oneWord = isOneWordTitle(title);
  return (
    <Text
      variant="titleLarge"
      accessibilityRole="header"
      testID="shell-header-title"
      numberOfLines={oneWord ? 1 : undefined}
      adjustsFontSizeToFit={oneWord}
      minimumFontScale={oneWord ? SHELL_HEADER_TITLE_MIN_FONT_SCALE : undefined}
      style={{ color, fontWeight: "bold" }}
    >
      {title}
    </Text>
  );
}

interface ShellHeaderProps {
  title: string;
  backgroundColor: string;
  titleColor: string;
  /** Header actions (bell, profile avatar, text actions), right-aligned. */
  children?: React.ReactNode;
}

/**
 * Header of the People, Groups and Activity tabs.
 *
 * Default text: Paper's app bar with the title in Appbar.Content, as before.
 *
 * Large text (fontScale >= 1.3): the bar keeps only the actions, and the title
 * sits on its own full-width row below it, like an iOS large title. A title
 * element with shrink-to-fit inside Appbar.Content drew nothing on iOS at the
 * largest size (its container had no definite width); a plain row that
 * stretches across the screen does.
 */
export const ShellHeader: React.FC<ShellHeaderProps> = ({ title, backgroundColor, titleColor, children }) => {
  const { fontScale } = useWindowDimensions();
  if (!shellHeaderUsesLargeTitle(fontScale)) {
    return (
      <Appbar.Header style={{ backgroundColor }}>
        <Appbar.Content title={title} titleStyle={{ fontWeight: "bold" }} />
        {children}
      </Appbar.Header>
    );
  }
  return (
    <>
      <Appbar.Header style={shellHeaderStyle(backgroundColor)}>
        {/* Spacer: keeps the actions at the right edge, as with a title. */}
        <View style={{ flex: 1, minWidth: 0 }} />
        {children}
      </Appbar.Header>
      <View
        testID="shell-header-large-title"
        style={{
          alignSelf: "stretch",
          backgroundColor,
          paddingHorizontal: SHELL_HEADER_LARGE_TITLE_INSET,
          paddingBottom: 8,
        }}
      >
        {shellHeaderTitle(title, titleColor)}
      </View>
    </>
  );
};
