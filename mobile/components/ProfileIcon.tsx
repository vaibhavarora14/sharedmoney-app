import React from "react";
import { StyleSheet, View } from "react-native";
import { Avatar, useTheme } from "react-native-paper";
import { useAuth } from "../contexts/AuthContext";
import { useProfile } from "../hooks/useProfile";
import { personInitials } from "../utils/personInitials";

interface ProfileIconProps {
  // Removed onProfilePress - parent component handles touch events
  // Removed onProfilePress - parent component handles touch events
}

export const ProfileIcon: React.FC<ProfileIconProps> = () => {
  const theme = useTheme();
  const { user } = useAuth();
  const { data: profile } = useProfile();

  const initials = personInitials(profile?.full_name?.trim() || user?.email || "");

  return (
    <View style={styles.container}>
      <Avatar.Text
        size={24}
        label={initials}
        style={[
          styles.avatar,
          { backgroundColor: theme.colors.primaryContainer },
        ]}
      />

    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: "relative",
  },
  avatar: {
    // Avatar styling handled by component
  },

});
