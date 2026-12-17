import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { Avatar, useTheme } from "react-native-paper";
import { useAuth } from "../contexts/AuthContext";
import { useProfile } from "../hooks/useProfile";
import { personInitials } from "../utils/personInitials";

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
      <Avatar.Text
        size={40}
        label={initials}
        color={theme.colors.onPrimaryContainer}
        style={{ backgroundColor: theme.colors.primaryContainer }}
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
