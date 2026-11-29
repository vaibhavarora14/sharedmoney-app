import React from "react";
import { StyleProp, StyleSheet, ViewStyle } from "react-native";
import { Avatar, useTheme } from "react-native-paper";
import {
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
    return <Avatar.Image source={{ uri }} size={size} style={style} />;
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
      labelStyle={{ fontWeight: "600", fontSize: avatarInitialsFontSize(size) }}
    />
  );
};
