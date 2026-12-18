import React from "react";
import { StyleProp, StyleSheet, ViewStyle } from "react-native";
import { Avatar, useTheme } from "react-native-paper";
import {
  AVATAR_INITIALS_MAX_FONT_SCALE,
  DENSE_AVATAR_SIZE,
  avatarInitialsFontSize,
  avatarToneFill,
  avatarToneInk,
} from "../utils/denseListTokens";
import { avatarGlyph, avatarToneIndex } from "../utils/personInitials";

interface PersonAvatarProps {
  name: string;
  uri?: string | null;
  size?: number;
  personKey?: string;
  glyph?: string;
  /** Own name when `name` is the You pronoun. Initials never come from "You". */
  profileName?: string | null;
  style?: StyleProp<ViewStyle>;
}

/**
 * Decorative: every avatar sits next to the person's name, which is what
 * screen readers read, so the initials are hidden from them and do not grow
 * past the circle at large text.
 */
const DECORATIVE = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

export const PersonAvatar: React.FC<PersonAvatarProps> = ({
  name,
  uri,
  size = DENSE_AVATAR_SIZE,
  personKey,
  glyph,
  profileName,
  style,
}) => {
  const theme = useTheme();
  if (uri) {
    return <Avatar.Image source={{ uri }} size={size} style={style} {...DECORATIVE} />;
  }
  const tone = avatarToneFill(theme.dark, avatarToneIndex(personKey || name));
  const label = glyph ?? avatarGlyph(name, { profileName });
  return (
    <Avatar.Text
      size={size}
      label={label}
      style={StyleSheet.flatten([
        { backgroundColor: tone },
        style,
      ])}
      color={avatarToneInk(theme.dark)}
      // Paper sets lineHeight to size / fontScale; with the cap that would
      // shrink the line box below the glyphs, so it is the circle again.
      labelStyle={{ fontWeight: "600", fontSize: avatarInitialsFontSize(size), lineHeight: size }}
      maxFontSizeMultiplier={AVATAR_INITIALS_MAX_FONT_SCALE}
      {...DECORATIVE}
    />
  );
};
