import React from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { Icon, Surface, Text, useTheme } from "react-native-paper";

export type PeopleShellTab = "people" | "groups" | "activity";

export const PEOPLE_SHELL_TABS: ReadonlyArray<{
  key: PeopleShellTab;
  label: string;
  icon: string;
  activeIcon: string;
}> = [
  { key: "people", label: "People", icon: "account-multiple-outline", activeIcon: "account-multiple" },
  { key: "groups", label: "Groups", icon: "layers-outline", activeIcon: "layers" },
  { key: "activity", label: "Activity", icon: "clock-outline", activeIcon: "clock" },
];

/** Narrow phones (320 px) and large text drop the Split label; the button keeps its name for screen readers. */
export function floatingNavCompact(width: number, fontScale: number): boolean {
  return width < 360 || fontScale >= 1.3;
}

interface FloatingNavBarProps {
  /** Highlighted tab, or null on screens outside the three tabs (Profile, Settle up). */
  activeTab: PeopleShellTab | null;
  onTabPress: (tab: PeopleShellTab) => void;
  /** Opens the expense form. Omit to hide the Split button (e.g. inside a group). */
  onSplitPress?: () => void;
  /** Shown but inert while Home waits for its first answer. */
  disabled?: boolean;
}

/**
 * People-first navigation (people_home flag): a floating pill with People,
 * Groups and Activity, plus one Split button beside it.
 *
 * The bar sits in the layout below the screen instead of over it, so neither
 * the pill nor Split can ever cover a list row.
 */
export const FloatingNavBar: React.FC<FloatingNavBarProps> = ({
  activeTab,
  onTabPress,
  onSplitPress,
  disabled = false,
}) => {
  const theme = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const compact = floatingNavCompact(width, fontScale);
  const pillBackground = theme.dark
    ? theme.colors.elevation?.level2 ?? theme.colors.surface
    : theme.colors.surface;

  return (
    <View
      testID="floating-nav"
      style={[styles.container, { backgroundColor: theme.colors.background }]}
    >
      <Surface
        elevation={2}
        style={[
          styles.pill,
          { backgroundColor: pillBackground, borderColor: theme.colors.outlineVariant },
        ]}
      >
        <View style={styles.tabs} accessibilityRole="tablist">
          {PEOPLE_SHELL_TABS.map((tab) => {
            const active = tab.key === activeTab;
            const ink = active ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant;
            return (
              <Pressable
                key={tab.key}
                testID={`nav-tab-${tab.key}`}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: active, disabled }}
                disabled={disabled}
                onPress={() => onTabPress(tab.key)}
                style={[
                  styles.tab,
                  active ? { backgroundColor: theme.colors.primaryContainer } : null,
                ]}
              >
                <Icon source={active ? tab.activeIcon : tab.icon} size={22} color={ink} />
                <Text
                  variant="labelMedium"
                  style={[styles.tabLabel, { color: ink, fontWeight: active ? "700" : "500" }]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Surface>
      {onSplitPress ? (
        <Pressable
          testID="nav-split"
          accessibilityRole="button"
          accessibilityLabel="Split a bill"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onSplitPress}
          style={[
            styles.split,
            compact ? styles.splitCompact : null,
            { backgroundColor: theme.colors.primary },
          ]}
        >
          <Icon source="plus" size={24} color={theme.colors.onPrimary} />
          {compact ? null : (
            <Text
              variant="titleMedium"
              style={[styles.splitLabel, { color: theme.colors.onPrimary }]}
            >
              Split
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 12,
  },
  pill: {
    flex: 1,
    minWidth: 0,
    borderRadius: 32,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 4,
  },
  tabs: {
    flexDirection: "row",
  },
  tab: {
    flex: 1,
    minWidth: 0,
    minHeight: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 6,
    paddingHorizontal: 2,
  },
  tabLabel: {
    marginTop: 2,
    textAlign: "center",
  },
  split: {
    minHeight: 64,
    minWidth: 64,
    borderRadius: 32,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 20,
  },
  splitCompact: {
    paddingHorizontal: 0,
    width: 64,
  },
  splitLabel: {
    fontWeight: "700",
  },
});
