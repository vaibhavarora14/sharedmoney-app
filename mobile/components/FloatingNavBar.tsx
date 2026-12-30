import React from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { Icon, Surface, Text, useTheme } from "react-native-paper";
import { LARGE_TEXT_LAYOUT_MIN_FONT_SCALE } from "../utils/largeTextLayout";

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

/** Bar height at default text: 8 top + 64 Split + 12 bottom. Capped labels keep it one row; App still measures it. */
export const FLOATING_NAV_HEIGHT = 84;
/** Space between the last list row and the top of the floating bar. */
export const FLOATING_NAV_LIST_GAP = 16;

/** Bottom padding for a list the bar floats over: nav height + 16, so the last row scrolls fully clear. */
export function floatingNavListClearance(navHeight: number = FLOATING_NAV_HEIGHT): number {
  return Math.max(navHeight, FLOATING_NAV_HEIGHT) + FLOATING_NAV_LIST_GAP;
}

/**
 * Badge text, capped like the old bottom bar ("9+"). The badge uses the accent
 * (primary / onPrimary), not error red: red means "you owe" in this app, and
 * this badge counts the people in People home's "Needs you" section.
 */
export function floatingNavBadgeText(count: number): string {
  return count > 9 ? "9+" : String(count);
}

/** Tab name with its badge for screen readers, e.g. "People, 3 need you". */
export function floatingNavTabLabel(label: string, count: number): string {
  if (count <= 0) return label;
  return `${label}, ${count} ${count === 1 ? "needs" : "need"} you`;
}

/** Ring around the badge, in the pill's surface colour, so it stands off the selected tab. */
export const FLOATING_NAV_BADGE_RING = 2;

/** Default text: narrow phones (320 px) drop the Split label; the button keeps its name for screen readers. Large text: see floatingNavLayout. */
export function floatingNavCompact(width: number, fontScale: number): boolean {
  return width < 360 || fontScale >= FLOATING_NAV_LARGE_TEXT_FONT_SCALE;
}

/**
 * Large text follows the platform tab-bar convention: UITabBar does not grow
 * with Dynamic Type; a long-press shows the item in the large content viewer.
 * So from fontScale 1.3 the bar stays ONE row: tab and Split labels scale
 * with the user's setting only up to this cap and the tabs stay three equal
 * slots. The tab labels always show (Android has no large content viewer);
 * where room runs out the Split button drops its word first, as at default
 * text. Spoken labels are unchanged. (Before, three wrapped rows covered half
 * the People screen.)
 */
export const FLOATING_NAV_LARGE_TEXT_FONT_SCALE = LARGE_TEXT_LAYOUT_MIN_FONT_SCALE;
export const FLOATING_NAV_LABEL_MAX_FONT_SCALE = 1.3;

/*
 * Width arithmetic at the 1.3 cap (pt; SF Pro / Roboto, rounded up):
 *  - Fixed: 12 + 12 container padding + 8 gap + 2×4 pill padding + 1 border = 41.
 *  - Split with its word: 2×20 padding + 24 icon + 6 gap + "Split" (titleMedium
 *    16 bold ≈ 36 at 1×, ≈ 47 at 1.3) = 117 → 120. Icon-only Split: 64.
 *  - Tab with its label: widest word "Activity" (labelMedium 12, 0.5 tracking,
 *    bold when selected ≈ 48.5 at 1×, ≈ 63 at 1.3) + 2×2 tab padding = 67.
 *    The tabs share the pill equally, so each gets (width − 41 − Split) / 3.
 *  - 402 pt wide (iPhone 17): (402 − 41 − 120) / 3 = 80 ≥ 72 (67 rounded up),
 *    so all three labels fit one row next to "Split".
 *  - Narrower than 377 pt (41 + 120 + 3 × 72) Split shows its "+" only:
 *    at 320 pt (320 − 41 − 64) / 3 ≈ 71.7 ≥ 67, so the three whole labels
 *    still fit, each on one line.
 *  - Only below 306 pt (41 + 64 + 3 × 67) would a label no longer fit its
 *    slot; there (no current phone) the tabs fall back to the icon only.
 */
export const FLOATING_NAV_FIXED_WIDTH = 41;
export const FLOATING_NAV_SPLIT_WITH_WORD_WIDTH = 120;
export const FLOATING_NAV_SPLIT_ICON_WIDTH = 64;
/** Slot that leaves room to spare for the widest tab label beside the "Split" word. */
export const FLOATING_NAV_TAB_LABEL_SLOT = 72;
/** Narrowest tab slot that still holds the widest label ("Activity", bold) on one line. */
export const FLOATING_NAV_TAB_LABEL_MIN_SLOT = 67;

export interface FloatingNavLayout {
  /** Caps tab and Split labels (large text only). */
  labelMaxFontScale: number | undefined;
  showTabLabels: boolean;
  showSplitWord: boolean;
}

export function floatingNavLayout(width: number, fontScale: number): FloatingNavLayout {
  if (fontScale < FLOATING_NAV_LARGE_TEXT_FONT_SCALE) {
    // Default text: unchanged (labels always shown, the "Split" word from 360 pt).
    return { labelMaxFontScale: undefined, showTabLabels: true, showSplitWord: !floatingNavCompact(width, fontScale) };
  }
  // The Split word goes first; the tab labels stay as long as each equal slot
  // holds the widest label whole.
  const showSplitWord =
    width - FLOATING_NAV_FIXED_WIDTH - FLOATING_NAV_SPLIT_WITH_WORD_WIDTH >= 3 * FLOATING_NAV_TAB_LABEL_SLOT;
  const splitWidth = showSplitWord ? FLOATING_NAV_SPLIT_WITH_WORD_WIDTH : FLOATING_NAV_SPLIT_ICON_WIDTH;
  const tabSlot = (width - FLOATING_NAV_FIXED_WIDTH - splitWidth) / 3;
  const showTabLabels = tabSlot >= FLOATING_NAV_TAB_LABEL_MIN_SLOT;
  return { labelMaxFontScale: FLOATING_NAV_LABEL_MAX_FONT_SCALE, showTabLabels, showSplitWord };
}

/**
 * The badge repeats the count that the tab's spoken label and the People
 * screen's "Needs you" header already give, so it may stop growing here and
 * stay a badge instead of covering the tab.
 */
export const FLOATING_NAV_BADGE_MAX_FONT_SCALE = 1.5;

interface FloatingNavBarProps {
  /** Highlighted tab, or null on screens outside the three tabs (Profile, Settle up). */
  activeTab: PeopleShellTab | null;
  onTabPress: (tab: PeopleShellTab) => void;
  /** Opens the expense form. Omit to hide the Split button (e.g. inside a group). */
  onSplitPress?: () => void;
  /** Shown but inert while Home waits for its first answer. */
  disabled?: boolean;
  /**
   * Float over the screen (People, Groups, Activity tabs). The list under it
   * must pad by `floatingNavListClearance(...)`. Other screens keep the bar in
   * the layout, below their content.
   */
  overlay?: boolean;
  /** Reports the bar's height so lists can pad by it (large text makes it taller). */
  onHeightChange?: (height: number) => void;
  /** Count shown on a tab, e.g. people with an open balance on People. */
  badges?: Partial<Record<PeopleShellTab, number>>;
}

/**
 * People-first navigation: a floating pill with People,
 * Groups and Activity, plus one Split button beside it.
 *
 * By default the bar sits in the layout below the screen. With `overlay` (the
 * People, Groups and Activity tabs) it floats over the screen with touch
 * pass-through, and each list ends with `floatingNavListClearance(height)` of
 * space so the last row always scrolls clear of the pill and Split.
 */
export const FloatingNavBar: React.FC<FloatingNavBarProps> = ({
  activeTab,
  onTabPress,
  onSplitPress,
  disabled = false,
  overlay = false,
  onHeightChange,
  badges,
}) => {
  const theme = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const layout = floatingNavLayout(width, fontScale);
  const pillBackground = theme.dark
    ? theme.colors.elevation?.level2 ?? theme.colors.surface
    : theme.colors.surface;

  return (
    <View
      testID="floating-nav"
      pointerEvents={overlay ? "box-none" : "auto"}
      onLayout={onHeightChange ? (event) => onHeightChange(event.nativeEvent.layout.height) : undefined}
      style={[
        styles.container,
        overlay ? styles.overlay : { backgroundColor: theme.colors.background },
      ]}
    >
      <Surface
        elevation={2}
        style={[
          styles.pill,
          { backgroundColor: pillBackground, borderColor: theme.colors.outlineVariant },
        ]}
      >
        <View
          testID="floating-nav-tabs"
          style={styles.tabs}
          accessibilityRole="tablist"
        >
          {PEOPLE_SHELL_TABS.map((tab) => {
            const active = tab.key === activeTab;
            const ink = active ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant;
            const badge = badges?.[tab.key] ?? 0;
            return (
              <Pressable
                key={tab.key}
                testID={`nav-tab-${tab.key}`}
                accessibilityRole="tab"
                accessibilityLabel={floatingNavTabLabel(tab.label, badge)}
                accessibilityState={{ selected: active, disabled }}
                // iOS: long-press shows the tab name enlarged, Apple's pattern for bar items.
                accessibilityShowsLargeContentViewer
                accessibilityLargeContentTitle={tab.label}
                disabled={disabled}
                onPress={() => onTabPress(tab.key)}
                style={[
                  styles.tab,
                  active ? { backgroundColor: theme.colors.primaryContainer } : null,
                ]}
              >
                <View>
                  {/* Bar icons keep their size (as iOS tab bars do): a font-scaled glyph
                      vanished at the largest text, and the badge is placed on it. */}
                  <Icon
                    source={active ? tab.activeIcon : tab.icon}
                    size={22}
                    color={ink}
                    allowFontScaling={false}
                  />
                  {badge > 0 && !(active && tab.key === "people") ? (
                    <View
                      testID={`nav-tab-${tab.key}-badge`}
                      style={[
                        styles.badge,
                        { backgroundColor: theme.colors.primary, borderColor: pillBackground },
                      ]}
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                    >
                      <Text
                        maxFontSizeMultiplier={FLOATING_NAV_BADGE_MAX_FONT_SCALE}
                        style={[styles.badgeText, { color: theme.colors.onPrimary }]}
                      >
                        {floatingNavBadgeText(badge)}
                      </Text>
                    </View>
                  ) : null}
                </View>
                {layout.showTabLabels ? (
                  <Text
                    variant="labelMedium"
                    maxFontSizeMultiplier={layout.labelMaxFontScale}
                    style={[styles.tabLabel, { color: ink, fontWeight: active ? "700" : "500" }]}
                  >
                    {tab.label}
                  </Text>
                ) : null}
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
          accessibilityShowsLargeContentViewer
          accessibilityLargeContentTitle="Split"
          disabled={disabled}
          onPress={onSplitPress}
          style={[
            styles.split,
            layout.showSplitWord ? null : styles.splitCompact,
            { backgroundColor: theme.colors.primary },
          ]}
        >
          {/* Fixed size so the "+" always shows, even where the "Split" word is dropped. */}
          <Icon source="plus" size={24} color={theme.colors.onPrimary} allowFontScaling={false} />
          {layout.showSplitWord ? (
            <Text
              variant="titleMedium"
              maxFontSizeMultiplier={layout.labelMaxFontScale}
              style={[styles.splitLabel, { color: theme.colors.onPrimary }]}
            >
              Split
            </Text>
          ) : null}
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
  overlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "transparent",
  },
  // A 16 px badge plus a 2 px ring on each side; the ring overlaps the
  // selected pill, not the badge face.
  badge: {
    position: "absolute",
    top: -4 - FLOATING_NAV_BADGE_RING,
    left: 14 - FLOATING_NAV_BADGE_RING,
    minWidth: 16 + FLOATING_NAV_BADGE_RING * 2,
    minHeight: 16 + FLOATING_NAV_BADGE_RING * 2,
    borderRadius: 8 + FLOATING_NAV_BADGE_RING,
    borderWidth: FLOATING_NAV_BADGE_RING,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 12,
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
  // Three equal tabs at every text size (one row; see FLOATING_NAV_LABEL_MAX_FONT_SCALE).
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
