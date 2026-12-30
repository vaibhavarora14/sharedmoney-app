import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Button, Icon, Menu, Text, useTheme, type MD3Theme } from "react-native-paper";
import { floatingNavListClearance } from "../components/FloatingNavBar";
import { PersonAvatar } from "../components/PersonAvatar";
import { SafetyActionModal, type SafetyAction } from "../components/SafetyActionModal";
import { ShellHeader } from "../components/ShellHeaderTitle";
import { useAuth } from "../contexts/AuthContext";
import { useModeration, type SafetyTarget } from "../hooks/useModeration";
import { useMyActivity } from "../hooks/useMyActivity";
import type { MyActivityItem, MyActivityKind } from "../types";
import { activityOpenTarget } from "../utils/activityOpenTarget";
import { getUserFriendlyErrorMessage } from "../utils/errorMessages";
import { isGuestUser } from "../utils/guestMode";
import {
  DENSE_AVATAR_SIZE,
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_PADDING_H,
  DENSE_CARD_PADDING_V,
  DENSE_ROW_MIN_HEIGHT,
  denseCardSurface,
} from "../utils/denseListTokens";
import {
  buildMyActivityEntries,
  myActivityRowModel,
  type MyActivityEntry,
  type MyActivityRowModel,
} from "../utils/myActivityRows";

export const MY_ACTIVITY_CHIPS: ReadonlyArray<{ kind: MyActivityKind; label: string }> = [
  { kind: "all", label: "All" },
  { kind: "bills", label: "Bills" },
  { kind: "payments", label: "Payments" },
];

const EMPTY_COPY: Record<MyActivityKind, { title: string; body: string }> = {
  all: {
    title: "No activity yet",
    body: "Bills and payments from all your groups show up here.",
  },
  bills: { title: "No bills yet", body: "Bills added in your groups show up here." },
  payments: { title: "No payments yet", body: "Payments recorded in your groups show up here." },
};

/** Minimum touch target for chips, retry links and rows. */
const TOUCH_TARGET = 44;
const BADGE_SIZE = 18;

type ActivitySafety = { action: SafetyAction; groupId: string; target: SafetyTarget };

export type PeopleActivityViewProps = {
  kind: MyActivityKind;
  onKindChange: (kind: MyActivityKind) => void;
  activities: MyActivityItem[];
  currentUserId?: string;
  /** First load with nothing cached yet. */
  loading: boolean;
  /** First load failed and there is nothing to show. */
  loadFailed: boolean;
  /** A refresh failed; the rows already shown stay. */
  refreshFailed: boolean;
  /** Pull to refresh in progress. */
  refreshing: boolean;
  /** Includes automatic refresh after returning from a detail. */
  refetching?: boolean;
  isPageBusy?: () => boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  hasMore: boolean;
  onRefresh: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onOpenActivity: (activity: MyActivityItem) => void;
  onSafety?: (selection: ActivitySafety) => void;
  onSplitPress?: () => void;
  headerRight?: React.ReactNode;
  covered?: boolean;
  /** Space under the list so it scrolls clear of the floating nav (nav height + 16). */
  listBottomPadding?: number;
  /** Restores the scroll position after coming back from a group. */
  initialScrollOffset?: number;
  onScrollOffsetChange?: (offset: number) => void;
  /** The last measured range belongs only to the cached feed that produced it. */
  pages?: object;
  /** For tests: the clock date headers are computed against. */
  now?: Date;
};

// A weak key lets React Query evict pages without retaining Activity data.
const ranges = new WeakMap<object, { layout: string; offset: number; height: number }>();

// Android remounts on Back, while iOS can also uncover a retained list.
const nativeRestoration = Platform.OS === "ios" || Platform.OS === "android";

function KindChips({
  kind,
  onKindChange,
}: {
  kind: MyActivityKind;
  onKindChange: (kind: MyActivityKind) => void;
}) {
  const theme = useTheme();
  return (
    <View testID="activity-chips" accessibilityRole="tablist" style={styles.chips}>
      {MY_ACTIVITY_CHIPS.map((chip) => {
        const selected = chip.kind === kind;
        return (
          <Pressable
            key={chip.kind}
            testID={`activity-chip-${chip.kind}`}
            accessibilityRole="tab"
            accessibilityLabel={`${chip.label}${selected ? ", selected" : ""}`}
            accessibilityHint={selected ? undefined : `Shows ${chip.label.toLowerCase()} activity`}
            accessibilityState={{ selected }}
            onPress={() => {
              if (!selected) onKindChange(chip.kind);
            }}
            style={[
              styles.chip,
              selected
                ? { backgroundColor: theme.colors.onSurface, borderColor: theme.colors.onSurface }
                : { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
            ]}
          >
            <Text
              variant="labelLarge"
              style={{ color: selected ? theme.colors.surface : theme.colors.onSurface }}
            >
              {chip.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Neutral, one line: red means "you owe" in this app, so a failed refresh is not red. */
function RefreshFailedBanner({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme();
  return (
    <View
      testID="activity-refresh-error"
      accessibilityLiveRegion="polite"
      style={[styles.banner, { backgroundColor: theme.colors.surfaceVariant }]}
    >
      <Icon source="cloud-alert-outline" size={20} color={theme.colors.onSurfaceVariant} />
      <Text variant="bodyMedium" style={[styles.bannerText, { color: theme.colors.onSurfaceVariant }]}>
        Couldn’t refresh
      </Text>
      <Button
        mode="text"
        compact
        testID="activity-refresh-retry"
        accessibilityLabel="Try loading activity again"
        onPress={onRetry}
        contentStyle={styles.buttonContent}
      >
        Try again
      </Button>
    </View>
  );
}

/**
 * Badge fill: only payments that involve the viewer get colour (paid to you =
 * tertiary, you paid = primary). Bills, edits, deletes and payments between
 * other people stay neutral; red is kept for "you owe".
 */
function badgeColors(model: MyActivityRowModel, colors: MD3Theme["colors"]) {
  if (model.badge === "payment" && model.paymentDirection === "in") {
    return { fill: colors.tertiary, ink: colors.onTertiary };
  }
  if (model.badge === "payment" && model.paymentDirection === "out") {
    return { fill: colors.primary, ink: colors.onPrimary };
  }
  return { fill: colors.onSurfaceVariant, ink: colors.surface };
}

export function MyActivityRow({
  activity,
  currentUserId,
  first,
  last,
  expandedText,
  now,
  onPress,
  onSafety,
}: {
  activity: MyActivityItem;
  currentUserId?: string;
  first: boolean;
  last: boolean;
  expandedText: boolean;
  now?: Date;
  onPress: (activity: MyActivityItem) => void;
  onSafety?: PeopleActivityViewProps["onSafety"];
}) {
  const theme = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const surface = denseCardSurface(theme);
  const model = myActivityRowModel(activity, currentUserId, now);
  const hint = Platform.OS === "web" ? undefined
    : activityOpenTarget(activity).kind === "group" ? "Opens the group" : "Opens the bill or payment";
  const badge = badgeColors(model, theme.colors);
  // The person who edited or deleted a bill can differ from its creator.
  const actorId = activity.changed_by?.id;
  const canModerate = !!onSafety && !!currentUserId && !!actorId && actorId !== currentUserId
    && !!activity.id && !!activity.group_id;
  const select = (action: SafetyAction) => {
    setMenuOpen(false);
    if (!canModerate) return;
    onSafety({
      action,
      groupId: activity.group_id,
      target: {
        contentType: "activity",
        contentId: String(activity.id),
        targetUserId: actorId,
        targetName: model.actorName,
      },
    });
  };
  return (
    <View
      style={[
        styles.rowCard,
        { backgroundColor: surface.backgroundColor },
        first ? styles.rowCardFirst : null,
        last ? styles.rowCardLast : null,
      ]}
    >
      {first ? null : (
        <View style={[styles.divider, { backgroundColor: theme.colors.outlineVariant }]} />
      )}
      <View style={styles.rowBody}>
        <Pressable
          testID={`activity-row-${activity.id}`}
          accessibilityRole="button"
          accessibilityLabel={model.accessibilityLabel}
          accessibilityHint={hint}
          onPress={() => onPress(activity)}
          style={({ pressed }) => [
            styles.row,
            canModerate ? styles.rowWithMenu : null,
            pressed ? { backgroundColor: theme.colors.surfaceVariant } : null,
          ]}
        >
          <View style={styles.avatarWrap} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <PersonAvatar
              name={model.avatarName}
              uri={model.avatarUri}
              personKey={model.actorKey}
              size={DENSE_AVATAR_SIZE + 4}
            />
            <View
              testID={`activity-badge-${activity.id}-${model.badge}`}
              style={[styles.badge, { backgroundColor: badge.fill, borderColor: surface.backgroundColor }]}
            >
              <Icon source={model.badgeIcon} size={11} color={badge.ink} />
            </View>
          </View>
          <View style={styles.rowText}>
            {/* Titles wrap; at large text nothing is cut. */}
            <Text
              variant="titleMedium"
              testID={`activity-title-${activity.id}`}
              style={[styles.rowTitle, { color: theme.colors.onSurface }]}
            >
              {model.title}
            </Text>
            {/* "UPI · Goa trip" shrinks with an ellipsis; the time never does. Large text wraps instead. */}
            <View
              testID={`activity-subtitle-${activity.id}`}
              style={[styles.subtitle, expandedText ? styles.subtitleWrap : null]}
            >
              <Text
                variant="bodyMedium"
                testID={`activity-subtitle-place-${activity.id}`}
                numberOfLines={expandedText ? undefined : 1}
                ellipsizeMode="tail"
                style={[styles.subtitlePlace, { color: theme.colors.onSurfaceVariant }]}
              >
                {model.place}
              </Text>
              {model.time ? (
                <Text
                  variant="bodyMedium"
                  testID={`activity-subtitle-time-${activity.id}`}
                  style={[styles.subtitleTime, { color: theme.colors.onSurfaceVariant }]}
                >
                  {` · ${model.time}`}
                </Text>
              ) : null}
            </View>
          </View>
        </Pressable>
        {canModerate ? (
          <Menu
            visible={menuOpen}
            onDismiss={() => setMenuOpen(false)}
            anchor={
              <Pressable
                testID={`activity-safety-${activity.id}`}
                accessibilityRole="button"
                accessibilityLabel={`Safety options for ${model.actorName}`}
                onPress={() => setMenuOpen(true)}
                style={styles.safetyButton}
              >
                <Icon source="dots-vertical" size={20} color={theme.colors.onSurfaceVariant} />
              </Pressable>
            }
          >
            <Menu.Item title="Report this activity" onPress={() => select("report")} />
            <Menu.Item title={`Block ${model.actorName} everywhere`} onPress={() => select("block")} />
          </Menu>
        ) : null}
      </View>
    </View>
  );
}

function ListFooter({
  hasRows,
  loadingMore,
  loadMoreFailed,
  hasMore,
  onLoadMore,
  listBottomPadding,
}: {
  hasRows: boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  listBottomPadding: number;
}) {
  const theme = useTheme();
  let content: React.ReactNode = null;
  if (hasRows && loadingMore) {
    content = (
      <View testID="activity-loading-more" style={styles.footerRow} accessibilityLiveRegion="polite">
        <ActivityIndicator color={theme.colors.primary} accessibilityLabel="Loading more activity" />
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          Loading more…
        </Text>
      </View>
    );
  } else if (hasRows && loadMoreFailed) {
    content = (
      <View testID="activity-load-more-error" style={styles.footerRow}>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          Couldn’t load more.
        </Text>
        <Button
          mode="text"
          testID="activity-load-more-retry"
          accessibilityLabel="Try loading more activity again"
          onPress={onLoadMore}
          contentStyle={styles.buttonContent}
        >
          Try again
        </Button>
      </View>
    );
  } else if (hasRows && !hasMore) {
    content = (
      <Text
        testID="activity-end"
        variant="bodySmall"
        style={[styles.endText, { color: theme.colors.onSurfaceVariant }]}
      >
        That’s everything
      </Text>
    );
  }
  return (
    <View>
      {content}
      {/* The nav floats over this list: nav height + 16 lets the last row scroll fully clear. */}
      <View testID="activity-list-clearance" style={{ height: listBottomPadding }} />
    </View>
  );
}

/** Presentational Activity tab; the screen below feeds it live data. */
export function PeopleActivityView({
  kind,
  onKindChange,
  activities,
  currentUserId,
  loading,
  loadFailed,
  refreshFailed,
  refreshing,
  refetching = false,
  isPageBusy,
  loadingMore,
  loadMoreFailed,
  hasMore,
  onRefresh,
  onRetry,
  onLoadMore,
  onOpenActivity,
  onSafety,
  onSplitPress,
  headerRight,
  covered = false,
  listBottomPadding = floatingNavListClearance(),
  initialScrollOffset = 0,
  onScrollOffsetChange,
  pages,
  now,
}: PeopleActivityViewProps) {
  const theme = useTheme();
  const { fontScale, width, height } = useWindowDimensions();
  const expandedText = fontScale > 1;
  const entries = useMemo(() => buildMyActivityEntries(activities, now), [activities, now]);
  const hasRows = entries.length > 0;
  const listRef = useRef<FlatList<MyActivityEntry> | null>(null);
  const restoredRef = useRef(false);

  const retired = useRef(false);
  const leftEnd = useRef(false);
  const pendingEnd = useRef<string | undefined>(undefined);
  // A refresh can replace every page without changing list height. The
  // request belongs to this viewer, filter and page depth, not the old cursor.
  const pageDepth = Array.isArray(pages) ? pages.length : 0;
  const endKey = JSON.stringify([currentUserId, kind, pageDepth]);
  // During re-enable the optimistic result may still report the previous
  // forward fetch. Wait for either kind of in-flight request to settle.
  const waitForFeed = Platform.OS === "ios" && (refetching || refreshFailed || loadingMore);
  const canPage = hasRows && hasMore && !loadingMore && !loadMoreFailed;
  const target = useRef(nativeRestoration ? initialScrollOffset : 0).current;
  const measured = useRef({ viewport: 0, content: 0 });
  const saved = useRef(pages && target > 0 ? ranges.get(pages) : undefined).current;
  const source = useRef(pages).current;

  // FlatList only measures a window on mount. Reuse the known scrollable
  // range on Back, without forcing a larger batch or scrolling through pages.
  // New pages can arrive during detail. Each unique bill/payment occupies
  // at least one row. Ignore headers in this lower bound so it cannot create
  // a blank tail, and never pad beyond the requested screen.
  const rowFloor = useMemo(() => {
    if (!target) return 0;
    let total = 0;
    for (const entry of entries) {
      if (entry.kind === "item") total += DENSE_ROW_MIN_HEIGHT;
      if (total >= target + height) return target + height;
    }
    return total;
  }, [entries, height, target]);
  // React Query can preserve the same pages when a retry removes a
  // banner or footer. Reuse measured date-header space only when the
  // surrounding layout also matches the one that produced the offset.
  const layout = [width, height, fontScale, listBottomPadding, refreshFailed,
    refreshing, loadingMore, loadMoreFailed, hasMore].join("|");
  const minHeight = pages === source && saved?.layout === layout && saved.offset === target
    ? saved.height : rowFloor;

  function restoreMeasured(atEnd = false) {
    const { viewport, content } = measured.current;
    if (covered || !target || !hasRows || retired.current || restoredRef.current || !viewport || !content || !listRef.current) return;
    const limit = Math.max(0, content - viewport);
    // Native layout rounds fractional points to the device pixel grid.
    if (target > limit && !atEnd && content + 0.5 < minHeight) return;
    restoredRef.current = true;
    const offset = Math.min(target, limit);
    onScrollOffsetChange?.(offset);
    if (offset > 0) listRef.current.scrollToOffset({ offset, animated: false });
  }

  // Native scrolling can finish between samples. Preserve fractional points
  // and ignore mount-time samples until the list can accept the target.
  const saveOffset = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>, scrollSample = false) => {
    if (covered || retired.current || (target > 0 && !restoredRef.current)) return;
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    if (!nativeRestoration) {
      onScrollOffsetChange?.(contentOffset.y);
      return;
    }
    const offset = Math.max(0, Math.min(contentOffset.y, contentSize.height - layoutMeasurement.height));
    // Only onScroll updates VirtualizedList’s end latch. Final drag and
    // momentum events refine the position without rearming pagination.
    if (scrollSample) {
      leftEnd.current = contentSize.height - layoutMeasurement.height - contentOffset.y > layoutMeasurement.height * 0.5;
      if (leftEnd.current) pendingEnd.current = undefined;
    }
    if (pages && hasRows) {
      ranges.set(pages, { layout, offset, height: offset + layoutMeasurement.height });
    }
    onScrollOffsetChange?.(offset);
  };

  // A detour through group stats can mount the list underneath detail.
  // Layout need not fire again when the overlay closes.
  useEffect(() => {
    if (!covered && target > 0 && !restoredRef.current) restoreMeasured();
  });

  // VirtualizedList signals the end only once per content length. Resume
  // a missed request on Back only if the same page still needs it.
  useEffect(() => {
    // Covering cancels an in-flight page. Preserve its intent even if
    // VirtualizedList already reported the end before navigation.
    if (covered && loadingMore && hasMore && hasRows && !leftEnd.current) pendingEnd.current = endKey;
    if (covered || waitForFeed || !pendingEnd.current || isPageBusy?.()) return;
    const pending = pendingEnd.current;
    pendingEnd.current = undefined;
    if (!retired.current && pending === endKey && canPage) onLoadMore();
  }, [covered, loadingMore, hasMore, hasRows, waitForFeed, endKey, canPage, onLoadMore, isPageBusy]);

  // Other platforms retain the existing one-shot restoration.
  useEffect(() => {
    if (nativeRestoration || restoredRef.current || !hasRows) return;
    restoredRef.current = true;
    if (initialScrollOffset > 0) {
      listRef.current?.scrollToOffset({ offset: initialScrollOffset, animated: false });
    }
  }, [hasRows, initialScrollOffset]);

  const renderItem = ({ item, index }: { item: MyActivityEntry; index: number }) => {
    if (item.kind === "header") {
      return (
        <Text
          variant="titleSmall"
          accessibilityRole="header"
          testID={`activity-date-${index}`}
          style={[styles.dateHeader, { color: theme.colors.onSurfaceVariant }]}
        >
          {item.title}
        </Text>
      );
    }
    const previous = entries[index - 1];
    const next = entries[index + 1];
    return (
      <MyActivityRow
        activity={item.activity}
        currentUserId={currentUserId}
        first={!previous || previous.kind === "header"}
        last={!next || next.kind === "header"}
        expandedText={expandedText}
        now={now}
        onPress={onOpenActivity}
        onSafety={onSafety}
      />
    );
  };

  let emptyBody: React.ReactElement | null = null;
  if (!hasRows) {
    if (loading) {
      emptyBody = (
        <View
          testID="activity-loading"
          style={styles.loading}
          accessibilityRole="progressbar"
          accessibilityLabel="Loading activity"
          accessibilityLiveRegion="polite"
        >
          {[0, 1, 2].map((key) => (
            <View key={key} style={[styles.loadingRow, { backgroundColor: theme.colors.surfaceVariant }]} />
          ))}
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            Loading activity…
          </Text>
        </View>
      );
    } else if (loadFailed) {
      emptyBody = (
        <View testID="activity-load-error" style={styles.empty} accessibilityLiveRegion="polite">
          <Text
            variant="titleMedium"
            accessibilityRole="header"
            style={[styles.emptyTitle, { color: theme.colors.onSurface }]}
          >
            Couldn’t load activity
          </Text>
          <Text variant="bodyMedium" style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]}>
            Check your connection and try again.
          </Text>
          <Button
            mode="contained"
            testID="activity-load-retry"
            accessibilityLabel="Try loading activity again"
            onPress={onRetry}
            style={styles.emptyButton}
            contentStyle={styles.buttonContent}
          >
            Try again
          </Button>
        </View>
      );
    } else {
      const copy = EMPTY_COPY[kind];
      emptyBody = (
        <View testID={`activity-empty-${kind}`} style={styles.empty}>
          <View
            style={[styles.emptyIcon, { backgroundColor: theme.colors.primaryContainer }]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Icon source="history" size={28} color={theme.colors.onPrimaryContainer} />
          </View>
          <Text
            variant="titleMedium"
            accessibilityRole="header"
            style={[styles.emptyTitle, { color: theme.colors.onSurface }]}
          >
            {copy.title}
          </Text>
          <Text variant="bodyMedium" style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]}>
            {copy.body}
          </Text>
          {kind !== "payments" && onSplitPress ? (
            <Button
              mode="contained"
              icon="plus"
              testID="activity-empty-split"
              accessibilityLabel="Split a bill"
              onPress={onSplitPress}
              style={styles.emptyButton}
              contentStyle={styles.buttonContent}
            >
              Split a bill
            </Button>
          ) : null}
        </View>
      );
    }
  }

  // A feed with nothing at all has nothing to filter: hide the chips there.
  const fullyEmpty = kind === "all" && !hasRows && !loading && !loadFailed;

  return (
    <View
      testID="people-activity"
      style={[styles.container, { backgroundColor: theme.colors.background }, covered && styles.covered]}
      pointerEvents={covered ? "none" : "auto"}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
    >
      <ShellHeader title="Activity" backgroundColor={theme.colors.background} titleColor={theme.colors.onSurface}>
        {headerRight}
      </ShellHeader>
      <FlatList
        ref={listRef}
        onLayout={target > 0 ? (event) => {
          measured.current.viewport = event.nativeEvent.layout.height;
          restoreMeasured();
        } : undefined}
        onContentSizeChange={target > 0 ? (_, height) => {
          measured.current.content = hasRows ? height : 0;
          restoreMeasured();
        } : undefined}
        onScrollBeginDrag={target > 0 ? () => { restoredRef.current = true; } : undefined}
        testID="activity-list"
        data={entries}
        keyExtractor={(entry) => entry.key}
        renderItem={renderItem}
        ListHeaderComponent={
          <View>
            {fullyEmpty ? null : (
              <KindChips
                kind={kind}
                onKindChange={(next) => {
                  // Ignore late callbacks even before the keyed list unmounts.
                  if (nativeRestoration) retired.current = true;
                  onKindChange(next);
                }}
              />
            )}
            {refreshFailed && hasRows ? <RefreshFailedBanner onRetry={onRetry} /> : null}
          </View>
        }
        // FlatList clones this with onLayout/style, so it must be a View, not a fragment.
        ListEmptyComponent={emptyBody ?? undefined}
        ListFooterComponent={
          <ListFooter
            hasRows={hasRows}
            // Preserve bottom clearance while the interrupted page resumes.
            loadingMore={loadingMore || (pendingEnd.current === endKey && canPage && !refreshFailed)}
            loadMoreFailed={loadMoreFailed}
            hasMore={hasMore}
            onLoadMore={onLoadMore}
            listBottomPadding={listBottomPadding}
          />
        }
        onEndReached={() => {
          if (retired.current) return;
          leftEnd.current = false;
          if (!covered) restoreMeasured(true);
          if (covered || waitForFeed || isPageBusy?.()) {
            if (hasRows && hasMore && !loadMoreFailed) pendingEnd.current = endKey;
            return;
          }
          pendingEnd.current = undefined;
          if (canPage) onLoadMore();
        }}
        onEndReachedThreshold={0.5}
        onScroll={(event) => saveOffset(event, true)}
        onScrollEndDrag={nativeRestoration ? saveOffset : undefined}
        onMomentumScrollEnd={nativeRestoration ? saveOffset : undefined}
        scrollEventThrottle={100}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[theme.colors.primary]}
            tintColor={theme.colors.primary}
          />
        }
        contentContainerStyle={minHeight ? [styles.listContent, { minHeight }] : styles.listContent}
      />
    </View>
  );
}

type PeopleActivityScreenProps = Pick<
  PeopleActivityViewProps,
  | "covered"
  | "headerRight"
  | "listBottomPadding"
  | "onSplitPress"
  | "initialScrollOffset"
  | "onScrollOffsetChange"
  | "onOpenActivity"
> & {
  kind: MyActivityKind;
  onKindChange: (kind: MyActivityKind) => void;
};

/** Activity across every group the viewer is active in. */
export function PeopleActivityScreen({
  kind,
  onKindChange,
  ...props
}: PeopleActivityScreenProps) {
  const { user } = useAuth();
  const [pulled, setPulled] = useState(false);
  const [selection, setSelection] = useState<ActivitySafety | null>(null);
  const moderation = useModeration(selection?.groupId ?? "");
  const submitting = moderation.isReporting || moderation.isBlocking;
  // A covered iOS list retains native scroll state but must not fetch off-tab.
  const feed = useMyActivity(kind, { enabled: !props.covered });
  const hasRows = feed.activities.length > 0;
  // Guests too: an error shows the error state (one Try again, no retry loop);
  // only a real empty response shows the empty state.
  const firstLoadFailed = !hasRows && !!feed.error && !feed.isLoading;
  return (
    <>
      <PeopleActivityView
        key={nativeRestoration ? kind : undefined}
        {...props}
        kind={kind}
        onKindChange={onKindChange}
        activities={feed.activities}
        pages={feed.pages}
        currentUserId={user?.id}
        onSafety={isGuestUser(user) ? undefined : setSelection}
        loading={feed.isLoading}
        loadFailed={firstLoadFailed}
        refreshFailed={hasRows && !!feed.error && !feed.isFetchNextPageError}
        refreshing={pulled && feed.isRefetching}
        isPageBusy={Platform.OS === "ios" ? feed.isPageBusy : undefined}
        refetching={Platform.OS === "ios" && feed.isRefetching}
        loadingMore={feed.isFetchingNextPage}
        loadMoreFailed={feed.isFetchNextPageError}
        hasMore={!!feed.hasNextPage}
        onRefresh={() => {
          if (props.covered) return;
          setPulled(true);
          void feed.refetch().finally(() => setPulled(false));
        }}
        onRetry={() => {
          if (props.covered) return;
          void feed.refetch();
        }}
        onLoadMore={() => {
          if (props.covered) return;
          void feed.fetchNextPage(Platform.OS === "ios" ? { cancelRefetch: false } : undefined);
        }}
      />
      {selection ? (
        <SafetyActionModal
          action={selection.action}
          target={selection.target}
          submitting={submitting}
          onDismiss={() => { if (!submitting) setSelection(null); }}
          onReport={async (reason, details) => {
            try {
              await moderation.report({ ...selection.target, reason, details });
              setSelection(null);
              Alert.alert("Report submitted", "Thank you. The SharedMoney team will review this content.");
            } catch (error) {
              Alert.alert("Could not submit report", getUserFriendlyErrorMessage(error));
            }
          }}
          onBlock={async () => {
            try {
              await moderation.block(selection.target);
              setSelection(null);
              Alert.alert("User blocked", `${selection.target.targetName}'s activity has been removed from your feed.`);
            } catch (error) {
              Alert.alert("Could not block user", getUserFriendlyErrorMessage(error));
            }
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  covered: { opacity: 0 },
  container: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 16,
    flexGrow: 1,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 4,
    paddingBottom: 8,
  },
  chip: {
    minHeight: TOUCH_TARGET,
    minWidth: TOUCH_TARGET,
    paddingHorizontal: 18,
    borderRadius: TOUCH_TARGET / 2,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  banner: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    borderRadius: 16,
    paddingLeft: 14,
    paddingRight: 4,
    paddingVertical: 2,
    marginTop: 4,
  },
  bannerText: {
    flexGrow: 1,
    flexShrink: 1,
  },
  buttonContent: {
    minHeight: TOUCH_TARGET + 4,
  },
  dateHeader: {
    marginTop: 20,
    marginBottom: 8,
    marginHorizontal: 4,
  },
  rowCard: {
    overflow: "hidden",
  },
  rowCardFirst: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  rowCardLast: {
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: DENSE_CARD_PADDING_H + DENSE_AVATAR_SIZE + 4 + DENSE_AVATAR_TITLE_GAP,
  },
  rowBody: { flexDirection: "row", alignItems: "center" },
  rowWithMenu: { paddingRight: 0 },
  safetyButton: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flex: 1,
    minHeight: DENSE_ROW_MIN_HEIGHT,
    paddingHorizontal: DENSE_CARD_PADDING_H,
    paddingVertical: DENSE_CARD_PADDING_V,
    flexDirection: "row",
    alignItems: "center",
    gap: DENSE_AVATAR_TITLE_GAP,
  },
  avatarWrap: {
    alignSelf: "flex-start",
  },
  badge: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: BADGE_SIZE + 4,
    height: BADGE_SIZE + 4,
    borderRadius: (BADGE_SIZE + 4) / 2,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontWeight: "600",
  },
  subtitle: {
    flexDirection: "row",
    alignItems: "baseline",
    minWidth: 0,
  },
  subtitleWrap: {
    flexWrap: "wrap",
  },
  subtitlePlace: {
    flexShrink: 1,
    minWidth: 0,
  },
  subtitleTime: {
    flexShrink: 0,
  },
  footerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 16,
  },
  endText: {
    textAlign: "center",
    paddingVertical: 16,
  },
  loading: {
    gap: 12,
    paddingTop: 16,
  },
  loadingRow: {
    height: DENSE_ROW_MIN_HEIGHT,
    borderRadius: 20,
  },
  empty: {
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 48,
    gap: 12,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    fontWeight: "700",
    textAlign: "center",
  },
  emptyText: {
    textAlign: "center",
  },
  emptyButton: {
    alignSelf: "stretch",
    marginTop: 12,
    borderRadius: 16,
  },
});
