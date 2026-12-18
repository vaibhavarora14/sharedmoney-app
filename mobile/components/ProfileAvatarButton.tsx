import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { Avatar, useTheme } from "react-native-paper";
import { useAuth } from "../contexts/AuthContext";
import { useProfile } from "../hooks/useProfile";
import { personInitials } from "../utils/personInitials";
import { AVATAR_INITIALS_MAX_FONT_SCALE } from "../utils/denseListTokens";

const PROFILE_AVATAR_SIZE = 40;

interface ProfileAvatarButtonProps {
  onPress: () => void;
}

/** Your avatar in the header; opens Profile and settings (people_home shell). */
export const ProfileAvatarButton: React.FC<ProfileAvatarButtonProps> = ({ onPress }) => {
  const theme = useTheme();
  const { user } = useAuth();
  const { data: profile } = useProfile();
  const initials = personInitials(profile?.full_name?.trim() || user?.email || "");

  return (
    <Pressable
      testID="header-profile-avatar"
      accessibilityRole="button"
      accessibilityLabel="Profile and settings"
      onPress={onPress}
      hitSlop={4}
      style={styles.target}
    >
      {/* Initials stay inside the circle at large text; the button is read as "Profile and settings". */}
      <Avatar.Text
        size={PROFILE_AVATAR_SIZE}
        label={initials}
        color={theme.colors.onPrimaryContainer}
        style={{ backgroundColor: theme.colors.primaryContainer }}
        labelStyle={{ lineHeight: PROFILE_AVATAR_SIZE }}
        maxFontSizeMultiplier={AVATAR_INITIALS_MAX_FONT_SCALE}
      />
    </Pressable>
  );
};

const styles = StyleSheet.create({
  target: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
  },
});
