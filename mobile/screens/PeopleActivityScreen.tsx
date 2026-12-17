import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Appbar, Button, Icon, Text, useTheme } from "react-native-paper";
import { floatingNavListClearance } from "../components/FloatingNavBar";

type PeopleActivityScreenProps = {
  headerRight?: React.ReactNode;
  onOpenGroups: () => void;
  /** Present only when the notification inbox is available. */
  onOpenNotifications?: () => void;
  /** Space under the content so it scrolls clear of the floating nav (nav height + 16). */
  listBottomPadding?: number;
};

/**
 * Activity tab placeholder for the people_home shell. A cross-group feed needs
 * a new backend read, which is out of scope for this slice.
 */
export function PeopleActivityScreen({
  headerRight,
  onOpenGroups,
  onOpenNotifications,
  listBottomPadding = floatingNavListClearance(),
}: PeopleActivityScreenProps) {
  const theme = useTheme();
  return (
    <View testID="people-activity" style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Appbar.Header style={{ backgroundColor: theme.colors.background }}>
        <Appbar.Content title="Activity" titleStyle={styles.title} />
        {headerRight}
      </Appbar.Header>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: listBottomPadding }]}>
        <View
          style={[styles.icon, { backgroundColor: theme.colors.primaryContainer }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Icon source="history" size={28} color={theme.colors.onPrimaryContainer} />
        </View>
        <Text
          variant="titleLarge"
          accessibilityRole="header"
          style={[styles.heading, { color: theme.colors.onSurface }]}
        >
          Activity is coming soon
        </Text>
        <Text variant="bodyLarge" style={[styles.body, { color: theme.colors.onSurfaceVariant }]}>
          For now, open a group to see what changed.
        </Text>
        <Button
          mode="contained"
          testID="activity-open-groups"
          accessibilityLabel="Open Groups"
          onPress={onOpenGroups}
          style={styles.button}
          contentStyle={styles.buttonContent}
        >
          Open Groups
        </Button>
        {onOpenNotifications ? (
          <Button
            mode="text"
            testID="activity-open-notifications"
            accessibilityLabel="See notifications"
            onPress={onOpenNotifications}
            contentStyle={styles.buttonContent}
          >
            See notifications
          </Button>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  title: {
    fontWeight: "bold",
  },
  content: {
    alignItems: "center",
    paddingHorizontal: 24,
    paddingVertical: 48,
    gap: 12,
  },
  icon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  heading: {
    fontWeight: "700",
    textAlign: "center",
  },
  body: {
    textAlign: "center",
  },
  button: {
    alignSelf: "stretch",
    marginTop: 12,
    borderRadius: 16,
  },
  buttonContent: {
    minHeight: 48,
  },
});
