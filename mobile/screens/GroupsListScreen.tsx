import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useMemo, useState } from "react";
import { Modal, Platform, ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions, View } from "react-native";
import {
  ActivityIndicator,
  Button,
  Icon,
  Text,
  useTheme,
} from "react-native-paper";
import {
  GuestCleanupBanner,
  GuestDeviceLine,
  GuestSaveChip,
  GuestSnackbar,
  useGuestCleanupBannerDismiss,
} from "../components/guest/GuestChrome";
import { hasActiveSettlementMembership, shouldReportSettlementError } from "../utils/settlementMembership";
import { DenseAvatarSlot } from "../components/AvatarStack";
import { DenseListCard } from "../components/DenseListCard";
import { FLOATING_NAV_LIST_GAP } from "../components/FloatingNavBar";
import { GroupBalanceBadge } from "../components/GroupBalanceBadge";
import { GroupDenseCard } from "../components/GroupDenseCard";
import { SettledFoldRow } from "../components/SettledFoldRow";
import { PersonAvatar } from "../components/PersonAvatar";
import { ShellHeader } from "../components/ShellHeaderTitle";
import { NotificationBell } from "../components/NotificationBell";
import { useAuth } from "../contexts/AuthContext";
import { useGuestFlags } from "../hooks/useGuestFlags";
import { useProfile } from "../hooks/useProfile";
import { useBalances } from "../hooks/useBalances";
import { useGroups } from "../hooks/useGroups";
import {
  setCachedNotificationPreference,
  useNotifications,
  useUpdateNotificationPreference,
} from "../hooks/useNotifications";
import { enablePushNotifications } from "../services/pushNotifications";
import { useBlockedSettlementGroups, useCreateSettlement } from "../hooks/useSettlements";
import { supabase } from "../supabase";
import { Balance, Group, Participant } from "../types";
import { showErrorAlert } from "../utils/errorHandling";
import {
  getUserFriendlyErrorMessage,
  isSessionExpiredError,
} from "../utils/errorMessages";
import { requestGuestSignIn } from "../utils/guestGate";
import { guestCleanupBanner, guestSignInCopy, isGuestUser, keepDataCounts } from "../utils/guestMode";
import { isTransactionNotificationsEnabled } from "../utils/featureFlags";
import { shouldShowNotificationPrimer } from "../utils/notificationPermission";
import { logError } from "../utils/logger";
import { resolveGroupsHomeLoadedTiming } from "../utils/groupsHomeLoadedTelemetry";
import { captureIdentifiedAnalyticsEvent } from "../utils/posthogAnalytics";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import { getSeenGroupIds, markGroupSeen } from "../utils/seenGroups";
import { rememberAllBalances } from "../utils/groupOpenCache";
import { partitionGroupsBySection } from "../utils/groupListSections";
import {
  partitionActiveGroupsBySettlement,
  shellGroupsWithoutBills,
} from "../utils/groupListBalanceDisplay";
import { fallbackDensePerson } from "../utils/denseListPeople";
import {
  DENSE_AVATAR_SIZE,
  DENSE_CARD_GAP,
  DENSE_HOME_HEADER_BOTTOM,
  DENSE_HOME_HEADER_LINE_GAP,
  DENSE_SECTION_HEADER_PADDING_BOTTOM,
  DENSE_SECTION_HEADER_PADDING_TOP,
  DENSE_SUBLINE_LINE_HEIGHT,
  DENSE_TITLE_LINE_HEIGHT,
  DENSE_TITLE_SUBLINE_GAP,
} from "../utils/denseListTokens";
import { recordSentryListCounts } from "../utils/sentryTelemetry";
import { balanceAmountColor, groupListBalanceWords } from "../utils/balanceRowLabels";
import { BALANCE_ROW_LAYOUT } from "../utils/balanceRowLayout";
import { countGroupsWithViewerBalance, homeBothPartsMutedLine, homeDirectionParts, homePosition, viewerOverallBalances, type HomePosition } from "../utils/homePosition";
import { groupRecencyLine } from "../utils/groupRecency";
import { groupsListStatusLine } from "../utils/groupsListStatus";
import { isBenignConnectivityError } from "../utils/networkErrors";
import { formatShareCurrency } from "../utils/settleShareMessage";
import {
  listRecentBillSplits,
  summarizeUnsettledOneTimeBills,
  type OneTimeBillsHomeSummary,
  type RecentBillSplit,
} from "../utils/recentBillSplits";
import { HomeSettleUpList } from "../components/HomeSettleUpList";
import { QuickSettleSheet, type QuickSettleSource } from "../components/QuickSettleSheet";
import { SettlePayStep } from "../components/SettlePayStep";
import { SettleUpPlan } from "../components/SettleUpPlan";
import { getDefaultCurrency } from "../utils/currency";
import { homeSettleGroups, type HomeSettleGroupPlan } from "../utils/homeSettleGroups";
import { buildDirectHomeRows, directPeopleForHome, type DirectBalanceTone } from "../utils/quickSettle";
import {
  directSublineMaxChars,
  fitDirectRowSubline,
  splitDirectActivity,
} from "../utils/directRowSubline";
import { WEB_MAX_WIDTH } from "../constants/layout";
import {
  paymentInvolvement,
  settlementInputFromPayment,
  settlePayMethodNote,
  type SettlementPayment,
  type SettlePayMethod,
} from "../utils/simplestSettlementPlan";
import { CreateGroupScreen } from "./CreateGroupScreen";
import { SettlementFormScreen } from "./SettlementFormScreen";
import { SplitBillScreen } from "./SplitBillScreen";
import { isHiddenLedger } from "../../shared/groupKind";

interface GroupsListScreenProps {
  onGroupPress: (group: Group) => void;
  onCreateGroup: (groupData: {
    name: string;
    description?: string;
  }) => Promise<void>;
  onLogout?: () => void;
  onRefetchReady?: (refetch: () => Promise<any>) => void;
  refetchTrigger?: number; // Added to trigger refetch from parent
  onNotificationsPress: () => void;
  /** When this home visit began (app open, sign-in, terms, or return). */
  homeLoadStartedAtMs: number;
  /** Groups query was in the empty loading state during this visit. */
  homeSawInitialLoading: boolean;
  /** Extra header control (people_home shell puts the Profile avatar here). */
  headerAccessory?: React.ReactNode;
  /**
   * people_home shell (13-groups): no balance header or Settle up here (the
   * People card owns both), a "New group" card and a "Former groups" section.
   */
  peopleShell?: boolean;
  /** Space under the list; the shell's floating nav needs nav height + 16. */
  listBottomPadding?: number;
  /**
   * people_home shell: the People tab's Settle up entry. Shell rows that used
   * to open QuickSettle here go there instead, so People stays the one entry.
   */
  onSettleUp?: () => void;
  /**
   * people_home shell (Design Q5): "Add the first bill" on a group with no
   * bills opens the existing add-expense form for that group.
   */
  onAddFirstBill?: (group: Group) => void;
}

/** 13-groups subtitle under the Groups title in the people_home shell. */
export const PEOPLE_SHELL_GROUPS_SUBTITLE =
  "Trips, flats and teams. Each group keeps its own balances and currency.";

/** Second line of the Former groups row: left groups never feed Settle up. */
export function formerGroupsSubline(count: number): string {
  return count === 1
    ? "You left this group. Not in Settle up."
    : "You left these groups. Not in Settle up.";
}

function spokenGroupBalance(
  balances: Array<{ user_id?: string; amount: number; currency: string }> | undefined,
  userId: string | undefined,
  ready: boolean,
): string {
  if (!ready || !balances) return "";
  const mine = userId ? balances.filter((row) => row.user_id === userId) : balances;
  const material = mine.filter((row) => Math.abs(row.amount) >= 0.01);
  if (material.length === 0) return "Even";
  const main = [...material].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))[0];
  const words = groupListBalanceWords(
    main.amount,
    formatShareCurrency(Math.abs(main.amount), main.currency),
  );
  return material.length > 1 ? `${words} (+)` : words;
}

function participantsFromBalances(groupId: string, balances: Balance[]): Participant[] {
  return balances.map((row, index) => ({
    id: row.participant_id || `p-${index}`,
    group_id: groupId,
    user_id: row.user_id,
    type: "member",
    full_name: row.full_name ?? null,
    avatar_url: row.avatar_url ?? null,
  }));
}

function directRowSubline(tone: DirectBalanceTone): "You're owed" | "You owe" | "Settled" | "Mixed" {
  switch (tone) {
    case "owed":
      return "You're owed";
    case "owe":
      return "You owe";
    case "even":
      return "Settled";
    case "mixed":
      return "Mixed";
    default: {
      const _never: never = tone;
      return _never;
    }
  }
}

export function HomePositionView({ position }: { position: HomePosition }) {
  const theme = useTheme();
  switch (position.kind) {
    case "unknown":
      return (
        <View testID="home-position-placeholder" style={styles.positionBlock}>
          <View style={[styles.numberPlaceholder, { backgroundColor: theme.colors.surfaceVariant }]} />
        </View>
      );
    case "split":
      return (
        <View testID="home-position-split" style={styles.positionBlock}>
          <Text
            variant="bodySmall"
            testID="home-position-muted"
            style={{ color: theme.colors.onSurfaceVariant }}
          >
            {position.mutedLine}
          </Text>
        </View>
      );
    case "amount":
      return (
        <View
          testID="home-position"
          accessibilityLabel={
            position.numberText
              ? `${position.label}, ${position.numberText}, ${position.mutedLine}`
              : `${position.label}, ${position.mutedLine}`
          }
          style={styles.positionBlock}
        >
          <Text
            variant="bodyMedium"
            testID="home-position-label"
            style={{ color: theme.colors.onSurfaceVariant }}
          >
            {position.label}
          </Text>
          {position.numberText ? (
            <Text
              testID="home-position-number"
              style={[
                styles.positionNumber,
                {
                  color: position.label === "You're even"
                    ? theme.colors.onSurface
                    : balanceAmountColor(
                      position.label === "You're owed" ? 1 : -1,
                      theme.colors,
                      { dark: theme.dark },
                    ),
                },
              ]}
            >
              {position.numberText}
            </Text>
          ) : null}
          <Text
            variant="bodySmall"
            testID="home-position-muted"
            style={{ color: theme.colors.onSurfaceVariant }}
          >
            {position.mutedLine}
          </Text>
        </View>
      );
    default: {
      const _never: never = position;
      return _never;
    }
  }
}

function useIsOffline(): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    const goOnline = () => setOffline(false);
    const goOffline = () => setOffline(true);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    setOffline(typeof navigator !== "undefined" && navigator.onLine === false);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);
  return offline;
}

export const GroupsListScreen: React.FC<GroupsListScreenProps> = ({
  onGroupPress,
  onCreateGroup,
  onRefetchReady,
  refetchTrigger,
  onNotificationsPress,
  homeLoadStartedAtMs,
  homeSawInitialLoading,
  headerAccessory,
  peopleShell = false,
  listBottomPadding = 32,
  onSettleUp,
  onAddFirstBill,
}) => {
  const [showCreateGroup, setShowCreateGroup] = useState<boolean>(false);
  const [quickSettleOpen, setQuickSettleOpen] = useState(false);
  const [quickSettleSource, setQuickSettleSource] = useState<QuickSettleSource>("home_header");
  const [homeSettleOpen, setHomeSettleOpen] = useState(false);
  const [homePlan, setHomePlan] = useState<HomeSettleGroupPlan | null>(null);
  const [homeTickedKeys, setHomeTickedKeys] = useState<Set<string>>(() => new Set());
  const [homeSettlePay, setHomeSettlePay] = useState<SettlementPayment | null>(null);
  const [homeRecordingKey, setHomeRecordingKey] = useState<string | null>(null);
  const [homeUpiBalance, setHomeUpiBalance] = useState<Balance | null>(null);
  const [showSplitBill, setShowSplitBill] = useState(false);
  const [splitBillToken, setSplitBillToken] = useState<string | undefined>();
  const [recentBills, setRecentBills] = useState<RecentBillSplit[]>([]);
  const [formerGroupsExpanded, setFormerGroupsExpanded] = useState<boolean>(false);
  const [archivedGroupsExpanded, setArchivedGroupsExpanded] = useState<boolean>(false);
  const [settledGroupsExpanded, setSettledGroupsExpanded] = useState<boolean>(false);
  const [seenGroupIds, setSeenGroupIds] = useState<Set<string> | null>(null);
  const theme = useTheme();
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const expandedText = fontScale > 1;
  const queryClient = useQueryClient();
  const { signOut, user } = useAuth();
  const isGuest = isGuestUser(user);
  const { cleanupEnabled } = useGuestFlags();
  const [cleanupDismissed, dismissCleanupBanner] = useGuestCleanupBannerDismiss();
  const guestProfile = useProfile();
  const [guestDeviceSnack, setGuestDeviceSnack] = useState(false);
  const notifications = useNotifications();
  const notificationsEnabled =
    isTransactionNotificationsEnabled(notifications.data);
  const preferenceMutation = useUpdateNotificationPreference();
  const [pushError, setPushError] = useState<string | null>(null);
  const [enablingPush, setEnablingPush] = useState(false);
  const [showLoadingLine, setShowLoadingLine] = useState(false);
  const { data: groups, isLoading: loading, error, refetch } = useGroups();
  const deviceOffline = useIsOffline();
  const {
    data: balancesData,
    hasData: balancesHaveData,
    refetch: refetchBalances,
  } = useBalances();
  const blockedGroups = useBlockedSettlementGroups();
  const createSettlement = useCreateSettlement(() => {
    void refetchBalances();
  });
  useEffect(() => {
    if (!user?.id || !balancesHaveData) return;
    void rememberAllBalances(AsyncStorage, user.id, balancesData);
  }, [balancesData, balancesHaveData, user?.id]);
  // A disk-seeded response paints immediately. Missing data is not Even.
  const balancesReady = balancesHaveData;

  // Start time is the visit stamp from App, not Date.now() in this effect.
  // Resetting it here raced the ready effect and logged duration_ms 0 on cache.
  const homeLoadedForStartRef = React.useRef<number | null>(null);
  useEffect(() => {
    if (homeLoadedForStartRef.current === homeLoadStartedAtMs) return;
    if (!user?.id) return;
    if (loading && groups.length === 0) return;
    if (error) return;
    homeLoadedForStartRef.current = homeLoadStartedAtMs;
    const timing = resolveGroupsHomeLoadedTiming({
      startedAtMs: homeLoadStartedAtMs,
      renderedAtMs: Date.now(),
      sawInitialLoading: homeSawInitialLoading,
    });
    captureIdentifiedAnalyticsEvent(
      user.id,
      ANALYTICS_EVENTS.GROUPS_HOME_LOADED,
      {
        duration_ms: timing.duration_ms,
        group_count: groups.length,
        from_cache: timing.from_cache,
      }
    );
  }, [
    homeLoadStartedAtMs,
    homeSawInitialLoading,
    loading,
    groups.length,
    error,
    user?.id,
  ]);
  // Load which groups the user has already opened (for the NEW badge).
  // First run baselines all current groups so existing members see no badges
  // (an empty list stores an empty baseline, so a user's first joined group
  // still gets the badge).
  useEffect(() => {
    if (!user?.id || loading) return;
    let mounted = true;
    getSeenGroupIds(
      user.id,
      groups.map((g) => g.id)
    ).then((ids) => {
      if (mounted) setSeenGroupIds(ids);
    });
    return () => {
      mounted = false;
    };
  }, [user?.id, loading, groups]);

  // Recent one-time bills so closing a bill still leaves a reopen path on Home.
  useEffect(() => {
    if (!user?.id) {
      setRecentBills([]);
      return;
    }
    let mounted = true;
    listRecentBillSplits(user.id).then((rows) => {
      if (mounted) setRecentBills(rows);
    });
    return () => {
      mounted = false;
    };
  }, [user?.id, showSplitBill]);

  const openSplitBill = (token?: string) => {
    setSplitBillToken(token);
    setShowSplitBill(true);
  };
  const oneTimeSummary: OneTimeBillsHomeSummary | null = summarizeUnsettledOneTimeBills(recentBills);

  const markGroupOpened = (group: Group) => {
    if (user?.id) {
      // Clear the NEW badge as soon as the group is opened.
      setSeenGroupIds((prev) => {
        if (!prev || prev.has(group.id)) return prev;
        const next = new Set(prev);
        next.add(group.id);
        return next;
      });
      markGroupSeen(user.id, group.id);
    }
  };

  const handleGroupPress = (group: Group) => {
    markGroupOpened(group);
    onGroupPress(group);
  };

  const handleAddFirstBill = (group: Group) => {
    if (!onAddFirstBill) {
      handleGroupPress(group);
      return;
    }
    markGroupOpened(group);
    onAddFirstBill(group);
  };

  // Expose refetch functions to parent component
  React.useEffect(() => {
    if (onRefetchReady) {
      onRefetchReady(async () => {
        await Promise.all([refetch(), refetchBalances()]);
      });
    }
  }, [onRefetchReady, refetch, refetchBalances]);

  // Handle manual trigger from parent
  React.useEffect(() => {
    if (refetchTrigger) {
      refetch();
      refetchBalances();
    }
  }, [refetchTrigger, refetch, refetchBalances]);

  // Auto sign-out on session expiration with alert
  useEffect(() => {
    if (error && isSessionExpiredError(error)) {
      showErrorAlert(error, signOut, "Session Expired");
    }
  }, [error, signOut]);

  const isInitialLoading = loading && groups.length === 0;
  const sessionExpired = !!error && isSessionExpiredError(error);
  const offline = deviceOffline || (!!error && !sessionExpired && isBenignConnectivityError(error));
  const listStatus = groupsListStatusLine({
    offline,
    hasSavedGroups: groups.length > 0,
    hasError: !!error && !sessionExpired,
  });

  const standardGroups = groups.filter((group) => !isHiddenLedger(group.kind));
  const { activeGroups, archivedGroups, formerGroups } =
    partitionGroupsBySection(standardGroups);
  const settlementPartition = partitionActiveGroupsBySettlement(
    activeGroups,
    balancesData?.group_balances,
    user?.id,
    balancesReady,
  );
  // people_home shell (Design Q5): a group with no bills is new, not settled.
  // Flag off keeps the plain settlement fold.
  const { openGroups, settledGroups, noBillGroupIds } = peopleShell
    ? shellGroupsWithoutBills(activeGroups, settlementPartition, balancesReady)
    : { ...settlementPartition, noBillGroupIds: new Set<string>() };
  const directRows = buildDirectHomeRows({
    groups,
    groupBalances: balancesData?.group_balances ?? [],
    userId: user?.id,
  });
  const hasAnyVisibleGroups =
    activeGroups.length > 0 ||
    archivedGroups.length > 0 ||
    formerGroups.length > 0 ||
    directRows.length > 0;

  const openQuickSettle = (source: QuickSettleSource) => {
    setQuickSettleSource(source);
    setQuickSettleOpen(true);
  };

  const homeSettleRows = useMemo(
    () => homeSettleGroups(
      (balancesData?.group_balances ?? [])
        .filter((entry) => !isHiddenLedger(entry.group_kind) && !blockedGroups.includes(entry.group_id))
        .map((entry) => ({
          groupId: entry.group_id,
          groupName: entry.group_name,
          user_status: groups.find((group) => group.id === entry.group_id)?.user_status,
          balances: entry.balances,
        })),
      user?.id,
    ),
    [balancesData?.group_balances, groups, blockedGroups, user?.id],
  );

  const closeHomeSettle = () => {
    setHomeSettleOpen(false);
    setHomePlan(null);
    setHomeSettlePay(null);
    setHomeUpiBalance(null);
    setHomeTickedKeys(new Set());
  };

  useEffect(() => {
    if (homePlan && (blockedGroups.includes(homePlan.groupId)
      || !hasActiveSettlementMembership(groups.find((group) => group.id === homePlan.groupId)))) {
      setHomePlan(null);
      setHomeSettlePay(null);
      setHomeUpiBalance(null);
    }
  }, [homePlan, groups, blockedGroups]);

  const recordHomePayment = async (payment: SettlementPayment, notes?: string) => {
    if (!homePlan || homeRecordingKey || blockedGroups.includes(homePlan.groupId)) return;
    const payload = settlementInputFromPayment(homePlan.groupId, payment, notes);
    if (!payload) {
      showErrorAlert(new Error("Missing people on this payment"), signOut, "Could not record settlement");
      return;
    }
    setHomeRecordingKey(payment.key);
    try {
      await createSettlement.mutate(payload);
      setHomeTickedKeys((current) => new Set(current).add(payment.key));
      setHomeSettlePay(null);
    } catch (error) {
      showErrorAlert(error, signOut, "Could not record settlement", {
        skipLog: !shouldReportSettlementError(error),
      });
    } finally {
      setHomeRecordingKey(null);
    }
  };

  const handleHomePlanAction = (payment: SettlementPayment) => {
    const involvement = paymentInvolvement(payment, user?.id);
    if (involvement === "pay") {
      setHomeSettlePay(payment);
      return;
    }
    void recordHomePayment(payment);
  };

  const handleHomePayMethod = (method: SettlePayMethod) => {
    const payment = homeSettlePay;
    if (!payment) return;
    if (method === "upi") {
      const involvement = paymentInvolvement(payment, user?.id);
      const counterparty = involvement === "pay" ? payment.to : payment.from;
      setHomeUpiBalance({
        user_id: counterparty.userId || "",
        participant_id: counterparty.participantId || undefined,
        full_name: counterparty.name,
        avatar_url: counterparty.avatarUrl,
        amount: -payment.amount,
        currency: payment.currency,
      });
      return;
    }
    void recordHomePayment(payment, settlePayMethodNote(method));
  };

  useEffect(() => {
    if (!isGuest || !user?.id || !hasAnyVisibleGroups) return;
    const key = `guest-device-warning-shown:${user.id}`;
    void AsyncStorage.getItem(key).then((seen) => {
      if (seen) return;
      setGuestDeviceSnack(true);
      void AsyncStorage.setItem(key, "1");
    });
  }, [hasAnyVisibleGroups, isGuest, user?.id]);
  const guestActivity = guestProfile.data?.last_guest_activity_at;
  const cleanupBanner = isGuest && cleanupEnabled && guestActivity && !cleanupDismissed
    ? guestCleanupBanner(new Date(guestActivity), new Date())
    : null;
  const openGuestSave = () => {
    void (async () => {
      let expenses = 0;
      if (user?.id) {
        const result = await supabase
          .from("transactions")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id);
        expenses = result.count ?? 0;
      }
      requestGuestSignIn(guestSignInCopy("chip", keepDataCounts(activeGroups.length, expenses)));
    })();
  };

  useEffect(() => {
    if (loading) return;
    recordSentryListCounts("groups", {
      itemCount: groups.length,
    });
  }, [loading, groups.length]);

  const groupBalances = balancesData?.group_balances ?? [];
  const fromGroups = viewerOverallBalances(groupBalances, user?.id);
  const position = homePosition({
    hasBalances: balancesReady,
    overallBalances: fromGroups.length > 0 ? fromGroups : (balancesData?.overall_balances ?? []),
    groupsWithBalance: countGroupsWithViewerBalance(
      groupBalances,
      activeGroups.map((group) => group.id),
      user?.id,
    ),
    activeGroupCount: activeGroups.length,
    directPeople: directPeopleForHome(directRows),
    bothPartsLine: homeBothPartsMutedLine(homeDirectionParts(groupBalances, user?.id)),
  });

  useEffect(() => {
    if (!isInitialLoading) {
      setShowLoadingLine(false);
      return;
    }
    const timer = setTimeout(() => setShowLoadingLine(true), 800);
    return () => clearTimeout(timer);
  }, [isInitialLoading]);

  const renderDenseGroupCard = (group: Group) => {
    const isNew =
      seenGroupIds !== null &&
      !seenGroupIds.has(group.id) &&
      group.user_status !== "left" &&
      !group.archived_at;
    const unreadActivityCount = notificationsEnabled
      ? notifications.data?.unread_by_group[group.id] ?? 0
      : 0;
    const groupBalance = balancesData?.group_balances?.find((entry) => entry.group_id === group.id);
    return (
      <GroupDenseCard
        key={group.id}
        group={group}
        currentUserId={user?.id}
        balances={groupBalance?.balances}
        loading={!balancesReady}
        isNew={isNew}
        unreadActivityCount={unreadActivityCount}
        expandedText={expandedText}
        onPress={() => handleGroupPress(group)}
        accessibilityExtra={`${group.archived_at ? ", archived" : ""}${group.user_status === "left" ? ", former member" : ""}`}
        onAddFirstBill={noBillGroupIds.has(group.id)
          ? () => handleAddFirstBill(group)
          : undefined}
      />
    );
  };

  // nested=true: Archived/Former children — compact divider rows (not active cards).
  const renderGroupItem = (group: Group, options?: { nested?: boolean }) => {
    const nested = Boolean(options?.nested);
    if (!nested) return renderDenseGroupCard(group);

    const recency = groupRecencyLine(group, new Date());
    const groupBalance = balancesData?.group_balances?.find((entry) => entry.group_id === group.id);
    const spokenAmount = spokenGroupBalance(groupBalance?.balances, user?.id, balancesReady);
    return (
      <View
        key={group.id}
        style={[
          styles.nestedGroupRow,
          { borderBottomColor: theme.colors.outlineVariant },
        ]}
        testID={`nested-group-row-${group.id}`}
      >
        <TouchableOpacity
          testID={`group-card-${group.id}`}
          style={styles.nestedGroupTouchable}
          onPress={() => handleGroupPress(group)}
          activeOpacity={0.7}
          accessibilityLabel={`${group.name}${recency ? `, ${recency}` : ""}${spokenAmount ? `, ${spokenAmount}` : ""}${group.archived_at ? ", archived" : ""}${group.user_status === "left" ? ", former member" : ""}`}
        >
          <View style={styles.groupMainContent}>
            <View style={styles.groupInfo}>
              <Text
                variant="titleMedium"
                style={[styles.nestedGroupName, { color: theme.colors.onSurfaceVariant }]}
                numberOfLines={1}
              >
                {group.name}
              </Text>
            </View>
          </View>
          <GroupBalanceBadge
            balanceData={groupBalance}
            currentUserId={user?.id}
            loading={!balancesReady}
          />
        </TouchableOpacity>
      </View>
    );
  };

  if (sessionExpired) {
    return (
      <View
        style={[
          styles.centerContainer,
          { backgroundColor: theme.colors.background },
        ]}
      >
        <Text
          variant="headlineSmall"
          style={{ color: theme.colors.error, marginBottom: 16 }}
        >
          Session Expired
        </Text>
        <Text
          variant="bodyMedium"
          style={{ marginBottom: 24, textAlign: "center" }}
        >
          {getUserFriendlyErrorMessage(error)}
        </Text>
        <ActivityIndicator size="small" />
      </View>
    );
  }

  return (
    <View
      style={[styles.container, { backgroundColor: theme.colors.background }]}
    >
      <ShellHeader title="Groups" backgroundColor={theme.colors.background} titleColor={theme.colors.onSurface}>
        {isGuest && !(peopleShell && guestDeviceSnack) ? <GuestSaveChip onPress={openGuestSave} /> : null}
        {notificationsEnabled && !isGuest ? (
          <NotificationBell
            unreadCount={notifications.data?.unread_count ?? 0}
            onPress={onNotificationsPress}
          />
        ) : null}
        {headerAccessory}
      </ShellHeader>

      {listStatus ? (
        <Text
          variant="bodySmall"
          testID={listStatus.kind === "offline" ? "groups-offline-line" : "groups-refresh-error"}
          style={{ color: theme.colors.onSurfaceVariant, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}
        >
          {listStatus.kind === "offline" ? listStatus.text : (
            <>
              Couldn’t refresh ·{" "}
              <Text
                variant="bodySmall"
                onPress={() => {
                  void refetch();
                }}
                accessibilityRole="button"
                accessibilityLabel="Retry loading groups"
                testID="groups-refresh-retry"
                style={{ color: theme.colors.primary, fontWeight: "600" }}
              >
                Retry
              </Text>
            </>
          )}
        </Text>
      ) : null}

      {isInitialLoading ? (
        <View style={styles.scrollContent} testID="groups-loading-placeholders">
          <View testID="home-position-placeholder" style={styles.positionBlock}>
            <View style={[styles.numberPlaceholder, { backgroundColor: theme.colors.surfaceVariant }]} />
          </View>
          {showLoadingLine ? (
            <Text
              variant="bodySmall"
              testID="groups-loading-line"
              style={{ color: theme.colors.onSurfaceVariant, marginTop: 24 }}
            >
              Loading your groups…
            </Text>
          ) : null}
        </View>
      ) : (
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {cleanupBanner?.show ? (
            <GuestCleanupBanner
              title={cleanupBanner.title}
              body={cleanupBanner.body}
              showNotNow={cleanupBanner.showNotNow}
              onSignIn={() => requestGuestSignIn(guestSignInCopy("cleanup_banner"))}
              onDismiss={dismissCleanupBanner}
            />
          ) : null}
          {!hasAnyVisibleGroups && !listStatus ? (
            <View style={styles.emptyContainer} testID="groups-empty-state">
              <Text
                variant="bodyLarge"
                style={{
                  color: theme.colors.onSurfaceVariant,
                  textAlign: "center",
                  marginBottom: 20,
                  maxWidth: 280,
                }}
              >
                Create a group for shared expenses.
              </Text>
              <Button
                mode="contained"
                onPress={() => setShowCreateGroup(true)}
                testID="groups-empty-create"
                style={styles.emptyCreateGroup}
                contentStyle={{ minHeight: 48 }}
              >
                Create a group
              </Button>
              {peopleShell ? null : (
              <Button
                mode="contained-tonal"
                buttonColor={theme.colors.primaryContainer}
                textColor={theme.colors.onPrimaryContainer}
                onPress={() => openQuickSettle("home_empty")}
                testID="home-empty-settle"
                style={{ marginTop: 12 }}
                contentStyle={{ minHeight: 44 }}
              >
                Settle up with someone
              </Button>
              )}
              <Text
                onPress={() => openSplitBill()}
                testID="home-empty-one-time-split"
                accessibilityRole="button"
                style={{ marginTop: 16, color: theme.colors.onSurfaceVariant, fontSize: 15 }}
              >
                Split one bill
              </Text>
              {isGuest ? <GuestDeviceLine /> : null}
            </View>
          ) : (
            <>
              {peopleShell ? (
                <Text
                  variant="bodyLarge"
                  testID="groups-shell-subtitle"
                  style={[styles.shellSubtitle, { color: theme.colors.onSurfaceVariant }]}
                >
                  {PEOPLE_SHELL_GROUPS_SUBTITLE}
                </Text>
              ) : (
              <>
              <HomePositionView position={position} />
              <Button
                mode="contained-tonal"
                buttonColor={theme.colors.primaryContainer}
                textColor={theme.colors.onPrimaryContainer}
                onPress={() => {
                  setHomePlan(null);
                  setHomeSettlePay(null);
                  setHomeUpiBalance(null);
                  setHomeTickedKeys(new Set());
                  setHomeSettleOpen(true);
                }}
                testID="home-settle-pill"
                style={styles.settlePill}
                contentStyle={{ minHeight: 44 }}
                labelStyle={{ fontWeight: "700" }}
              >
                Settle up
              </Button>
              </>
              )}

              <View style={styles.denseList}>
                {openGroups.map((group) => renderDenseGroupCard(group))}

                {directRows.map((row) => {
                  const signed = row.tone === "owe"
                    ? -Math.abs(row.amount ?? 0)
                    : row.tone === "owed"
                      ? Math.abs(row.amount ?? 0)
                      : 0;
                  const words = row.tone === "mixed" || row.amount == null || !row.currency
                    ? "Mixed"
                    : groupListBalanceWords(
                      signed,
                      formatShareCurrency(Math.abs(row.amount), row.currency),
                    );
                  const subline = directRowSubline(row.tone);
                  const sublineText = row.subtitle || subline;
                  // Same cut-off as groupListBalanceWords, so the amount shows
                  // exactly when `words` carries one.
                  const hasAmount = row.tone !== "mixed"
                    && row.amount != null
                    && Boolean(row.currency)
                    && Math.abs(signed) > 0.01;
                  // Like the group cards: the right side is only the amount. With
                  // no amount (Even / Mixed) it stays empty when the subline
                  // already says so; otherwise the word shows in the muted colour.
                  const rightText = hasAmount
                    ? formatShareCurrency(Math.abs(row.amount ?? 0), row.currency as string)
                    : sublineText === subline ? "" : words;
                  // With an amount the subline must still say who owes whom in
                  // words, not by colour alone (WCAG 1.4.1). Activity sublines
                  // ("Dinner · 2d ago") get the direction first, so it survives
                  // the one-line tail ellipsis at 320 px.
                  // The subtitle can hold a user-typed note ("You owe me for
                  // cab"), so only an exact match skips the prefix (#745). No
                  // generated subtitle starts with the direction: they begin with
                  // the note or the actor, and rows without activity have a null
                  // subtitle, which falls back to the bare direction.
                  // #744: a short activity that fits ("You edited · now"),
                  // or none ("You're owed · now"), never "You e…". The
                  // accessibility label below keeps the full subtitle.
                  const visibleSubline = hasAmount
                    && row.subtitle
                    && row.subtitle !== subline
                    ? (() => {
                      const pieces = row.activityShort ?? splitDirectActivity(row.subtitle);
                      return fitDirectRowSubline({
                        direction: subline,
                        what: pieces?.what ?? null,
                        when: pieces?.when ?? null,
                        maxChars: directSublineMaxChars({
                          rowWidth: Platform.OS === "web" ? Math.min(windowWidth, WEB_MAX_WIDTH) : windowWidth,
                          fontScale,
                          amountText: rightText,
                          stacked: expandedText,
                        }),
                      });
                    })()
                    : sublineText;
                  const group = row.kind === "person"
                    ? groups.find((item) => item.id === row.groupIds[0])
                    : undefined;
                  const rightColor = hasAmount
                    ? balanceAmountColor(signed, theme.colors, { dark: theme.dark })
                    : theme.colors.onSurfaceVariant;
                  const person = fallbackDensePerson(
                    row.groupIds[0] || row.title,
                    row.name || row.title,
                  );
                  return (
                    <DenseListCard
                      key={row.kind === "grouped" ? "direct-grouped" : row.groupIds[0]}
                      testID={row.kind === "grouped" ? "direct-grouped-row" : `direct-row-${row.groupIds[0]}`}
                      onPress={() => {
                        if (group) handleGroupPress(group);
                        else if (peopleShell && onSettleUp) onSettleUp();
                        else openQuickSettle("home_header");
                      }}
                      accessibilityLabel={`${row.title}${row.subtitle ? `, ${row.subtitle}` : ""}, ${words}`}
                    >
                      <DenseAvatarSlot size={DENSE_AVATAR_SIZE}>
                        <PersonAvatar
                          name={person.name}
                          personKey={person.key}
                          size={DENSE_AVATAR_SIZE}
                        />
                      </DenseAvatarSlot>
                      {/*
                        Reads like the group cards above it (#717): the subline
                        carries the direction, the right side is only the bold
                        amount, and the title wraps to 2 lines. The name column
                        keeps the width the amount does not use (amount capped at
                        half the row), and at large text the amount moves below
                        the name instead of breaking a word.
                      */}
                      <View style={BALANCE_ROW_LAYOUT.rowMain}>
                        <View
                          testID={`direct-row-body-${row.groupIds[0]}`}
                          style={[BALANCE_ROW_LAYOUT.rowBody, expandedText ? BALANCE_ROW_LAYOUT.rowBodyStacked : null]}
                        >
                          <View style={[BALANCE_ROW_LAYOUT.rowText, styles.directRowText, expandedText ? BALANCE_ROW_LAYOUT.rowTextStacked : null]}>
                            <Text
                              variant="titleMedium"
                              testID={`direct-row-title-${row.groupIds[0]}`}
                              style={[styles.groupName, { color: theme.colors.onSurface }]}
                              numberOfLines={expandedText ? undefined : 2}
                              ellipsizeMode="tail"
                            >
                              {row.title}
                            </Text>
                            <Text
                              variant="bodySmall"
                              testID={`direct-row-subline-${row.groupIds[0]}`}
                              numberOfLines={1}
                              ellipsizeMode="tail"
                              style={{
                                color: theme.colors.onSurfaceVariant,
                                marginTop: DENSE_TITLE_SUBLINE_GAP,
                                lineHeight: DENSE_SUBLINE_LINE_HEIGHT,
                              }}
                            >
                              {visibleSubline}
                            </Text>
                          </View>
                          {rightText ? (
                            <View
                              testID={`direct-row-amounts-${row.groupIds[0]}`}
                              style={[BALANCE_ROW_LAYOUT.rowAmounts, expandedText ? BALANCE_ROW_LAYOUT.rowAmountsStacked : null]}
                            >
                              <Text
                                variant="titleSmall"
                                testID={`direct-row-amount-${row.groupIds[0]}`}
                                style={{ color: rightColor, fontWeight: "700", textAlign: expandedText ? "left" : "right" }}
                              >
                                {rightText}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>
                    </DenseListCard>
                  );
                })}
              </View>

              {settledGroups.length > 0 ? (
                <SettledFoldRow
                  count={settledGroups.length}
                  expanded={settledGroupsExpanded}
                  onPress={() => setSettledGroupsExpanded(!settledGroupsExpanded)}
                  style={{
                    marginTop: DENSE_SECTION_HEADER_PADDING_TOP,
                    marginBottom: DENSE_SECTION_HEADER_PADDING_BOTTOM,
                  }}
                />
              ) : null}
              {settledGroupsExpanded ? (
                <View style={styles.denseList}>
                  {settledGroups.map((group) => renderDenseGroupCard(group))}
                </View>
              ) : null}

              {oneTimeSummary ? (
                <TouchableOpacity
                  testID="one-time-bills-row"
                  style={[styles.textRow, { borderBottomColor: theme.colors.outlineVariant }]}
                  onPress={() => openSplitBill()}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={`One-time bills, ${oneTimeSummary.unsettled_count} open`}
                >
                  <Text style={[styles.textRowLabel, { color: theme.colors.onSurface }]}>
                    {`One-time bills · ${oneTimeSummary.unsettled_count} open`}
                  </Text>
                </TouchableOpacity>
              ) : null}

              {peopleShell ? (
                <>
                  <DenseListCard
                    testID="groups-new-group-card"
                    accessibilityLabel="New group. Add people first, then bills"
                    onPress={() => setShowCreateGroup(true)}
                    style={styles.shellCard}
                  >
                    <View style={[styles.shellIcon, { backgroundColor: theme.colors.primaryContainer }]}>
                      <Icon source="plus" size={24} color={theme.colors.onPrimaryContainer} />
                    </View>
                    <View style={styles.groupInfo}>
                      <Text variant="titleMedium" style={[styles.groupName, { color: theme.colors.primary }]}>
                        New group
                      </Text>
                      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                        Add people first, then bills
                      </Text>
                    </View>
                  </DenseListCard>

                  {formerGroups.length > 0 ? (
                    <View testID="former-groups-section">
                      <Text
                        variant="titleSmall"
                        accessibilityRole="header"
                        style={[styles.shellSectionTitle, { color: theme.colors.onSurfaceVariant }]}
                      >
                        {`Former groups · ${formerGroups.length}`}
                      </Text>
                      <DenseListCard
                        testID="former-groups-row"
                        accessibilityLabel={`Former groups: ${formerGroups.map((group) => group.name).join(", ")}. ${formerGroupsSubline(formerGroups.length)}`}
                        accessibilityHint={formerGroupsExpanded ? "Hides former groups" : "Shows former groups"}
                        accessibilityState={{ expanded: formerGroupsExpanded }}
                        onPress={() => setFormerGroupsExpanded(!formerGroupsExpanded)}
                        style={styles.shellFormerCard}
                      >
                        <View style={[styles.shellIcon, { backgroundColor: theme.colors.surfaceVariant }]}>
                          <Icon source="clock-outline" size={22} color={theme.colors.onSurfaceVariant} />
                        </View>
                        <View style={styles.groupInfo}>
                          <Text
                            variant="titleMedium"
                            numberOfLines={expandedText ? undefined : 2}
                            style={[styles.groupName, { color: theme.colors.onSurface }]}
                          >
                            {formerGroups.map((group) => group.name).join(", ")}
                          </Text>
                          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                            {formerGroupsSubline(formerGroups.length)}
                          </Text>
                        </View>
                        <Icon
                          source={formerGroupsExpanded ? "chevron-up" : "chevron-right"}
                          size={22}
                          color={theme.colors.onSurfaceVariant}
                        />
                      </DenseListCard>
                    </View>
                  ) : null}
                  {formerGroupsExpanded
                    ? formerGroups.map((group) => renderGroupItem(group, { nested: true }))
                    : null}

                  {archivedGroups.length > 0 ? (
                    <View style={styles.footerLine} testID="groups-footer-line">
                      <Text
                        onPress={() => setArchivedGroupsExpanded(!archivedGroupsExpanded)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: archivedGroupsExpanded }}
                        testID="archived-groups-accordion"
                        style={[styles.footerText, styles.shellFooterHit, { color: theme.colors.onSurfaceVariant }]}
                      >
                        {`Archived ${archivedGroups.length}`}
                      </Text>
                    </View>
                  ) : null}
                  {archivedGroupsExpanded
                    ? archivedGroups.map((group) => renderGroupItem(group, { nested: true }))
                    : null}
                </>
              ) : (
              <>
              <View style={styles.footerLine} testID="groups-footer-line">
                <View style={styles.footerLinks}>
                  {archivedGroups.length > 0 ? (
                    <Text
                      onPress={() => setArchivedGroupsExpanded(!archivedGroupsExpanded)}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: archivedGroupsExpanded }}
                      testID="archived-groups-accordion"
                      style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}
                    >
                      {`Archived ${archivedGroups.length}`}
                    </Text>
                  ) : null}
                  {archivedGroups.length > 0 && formerGroups.length > 0 ? (
                    <Text style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}>·</Text>
                  ) : null}
                  {formerGroups.length > 0 ? (
                    <Text
                      onPress={() => setFormerGroupsExpanded(!formerGroupsExpanded)}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: formerGroupsExpanded }}
                      testID="former-groups-accordion"
                      style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}
                    >
                      {`Former ${formerGroups.length}`}
                    </Text>
                  ) : null}
                </View>
                <Text
                  onPress={() => setShowCreateGroup(true)}
                  accessibilityRole="button"
                  accessibilityLabel="New group"
                  testID="new-group-action"
                  style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}
                >
                  New group
                </Text>
              </View>

              {archivedGroupsExpanded
                ? archivedGroups.map((group) => renderGroupItem(group, { nested: true }))
                : null}
              {formerGroupsExpanded
                ? formerGroups.map((group) => renderGroupItem(group, { nested: true }))
                : null}
              </>
              )}

              {notificationsEnabled && shouldShowNotificationPrimer({
                platform: Platform.OS,
                activeGroupCount: activeGroups.length,
                preference: notifications.data?.preference,
              }) ? (
                <View testID="notifications-primer" style={styles.primerRow}>
                  <Text style={[styles.textRowLabel, { color: theme.colors.onSurfaceVariant, flex: 1 }]}>
                    Know when an expense affects you
                  </Text>
                  <Text
                    onPress={() => {
                      if (enablingPush) return;
                      setEnablingPush(true);
                      setPushError(null);
                      void enablePushNotifications()
                        .then((preference) => {
                          if (user?.id) {
                            setCachedNotificationPreference(queryClient, user.id, preference);
                          }
                        })
                        .catch((enableError) => {
                          logError(enableError, {
                            context: "enable push notifications",
                            platform: Platform.OS,
                            surface: "groups primer",
                          });
                          setPushError("We couldn’t turn on notifications. You can try again in Profile.");
                        })
                        .finally(() => setEnablingPush(false));
                    }}
                    accessibilityRole="button"
                    testID="notifications-primer-turn-on"
                    style={[styles.footerText, { color: theme.colors.primary }]}
                  >
                    {enablingPush ? "Turning on…" : "Turn on"}
                  </Text>
                  <Text
                    onPress={() => preferenceMutation.mutate({ action: "dismiss_nudge" })}
                    accessibilityRole="button"
                    testID="notifications-primer-dismiss"
                    style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}
                  >
                    Not now
                  </Text>
                  {pushError ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.error, width: "100%" }}>{pushError}</Text>
                  ) : null}
                </View>
              ) : null}
            </>
          )}

          {/* Bottom padding so Archived / Former never sit under chrome. */}
          <View testID="home-list-clearance" style={{ height: listBottomPadding }} />
        </ScrollView>
      )}
      {guestDeviceSnack ? (
        peopleShell ? (
          // The shell's nav floats over this screen: lift the one-time warning
          // above it (measured nav height) so it and "Sign in" stay visible.
          <View
            testID="guest-snackbar-shell-slot"
            pointerEvents="box-none"
            style={{ marginBottom: listBottomPadding - FLOATING_NAV_LIST_GAP }}
          >
            <GuestSnackbar
              message="Saved on this phone only"
              actionLabel="Sign in"
              onAction={openGuestSave}
            />
          </View>
        ) : (
          <GuestSnackbar
            message="Saved on this phone only"
            actionLabel="Sign in"
            onAction={openGuestSave}
          />
        )
      ) : null}

      {showSplitBill ? (
        <SplitBillScreen
          key={splitBillToken ?? "new-bill"}
          token={splitBillToken}
          onDismiss={() => {
            setShowSplitBill(false);
            setSplitBillToken(undefined);
          }}
        />
      ) : null}
      <CreateGroupScreen
        visible={showCreateGroup}
        onCreateGroup={async (groupData) => {
          await onCreateGroup(groupData);
          setShowCreateGroup(false);
        }}
        onDismiss={() => setShowCreateGroup(false)}
      />
      <QuickSettleSheet
        visible={quickSettleOpen}
        source={quickSettleSource}
        onDismiss={() => setQuickSettleOpen(false)}
        onViewGroup={(groupId) => {
          const group = groups.find((item) => item.id === groupId);
          if (group) handleGroupPress(group);
        }}
      />
      <Modal
        visible={homeSettleOpen && !homeUpiBalance}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          if (homeSettlePay) {
            setHomeSettlePay(null);
            return;
          }
          if (homePlan) {
            setHomePlan(null);
            return;
          }
          closeHomeSettle();
        }}
      >
        {homeSettlePay ? (
          <SettlePayStep
            payment={homeSettlePay}
            viewerUserId={user?.id}
            busy={homeRecordingKey === homeSettlePay.key}
            onBack={() => setHomeSettlePay(null)}
            onChoose={handleHomePayMethod}
          />
        ) : homePlan ? (
          <SettleUpPlan
            groupName={homePlan.groupName}
            payments={homePlan.payments}
            currentUserId={user?.id}
            tickedKeys={homeTickedKeys}
            recordingKey={homeRecordingKey}
            onBack={() => setHomePlan(null)}
            onAction={handleHomePlanAction}
          />
        ) : (
          <HomeSettleUpList
            rows={homeSettleRows}
            viewerUserId={user?.id}
            onBack={closeHomeSettle}
            onOpenGroup={(groupId) => {
              const row = homeSettleRows.find((item) => item.groupId === groupId);
              if (!row) return;
              setHomePlan(row);
              setHomeTickedKeys(new Set());
              setHomeSettlePay(null);
            }}
          />
        )}
      </Modal>
      {homePlan ? (
        <SettlementFormScreen
          visible={!!homeUpiBalance}
          balance={homeUpiBalance}
          groupMembers={[]}
          participants={participantsFromBalances(
            homePlan.groupId,
            balancesData?.group_balances?.find((entry) => entry.group_id === homePlan.groupId)?.balances ?? [],
          )}
          currentUserId={user?.id || ""}
          groupId={homePlan.groupId}
          groupName={homePlan.groupName}
          defaultCurrency={getDefaultCurrency()}
          onSave={async (data) => {
            await createSettlement.mutate(data);
            if (homeSettlePay) {
              setHomeTickedKeys((current) => new Set(current).add(homeSettlePay.key));
              setHomeSettlePay(null);
            }
            setHomeUpiBalance(null);
          }}
          onDismiss={() => setHomeUpiBalance(null)}
        />
      ) : null}
    </View>
  );
};

/** Shared by the groups query and the auth/profile bootstrap gate. */
export function GroupsHomeSkeleton() {
  const theme = useTheme();
  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ShellHeader title="Groups" backgroundColor={theme.colors.background} titleColor={theme.colors.onSurface} />
      <View style={styles.scrollContent} testID="groups-loading-placeholders">
        <View testID="home-position-placeholder" style={styles.positionBlock}>
          <View style={[styles.numberPlaceholder, { backgroundColor: theme.colors.surfaceVariant }]} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  positionBlock: {
    gap: DENSE_HOME_HEADER_LINE_GAP,
    marginBottom: DENSE_HOME_HEADER_BOTTOM,
  },
  positionNumber: {
    fontSize: 40,
    lineHeight: 48,
    fontWeight: "700",
    letterSpacing: -0.8,
  },
  numberPlaceholder: {
    width: 148,
    height: 40,
    borderRadius: 8,
    marginTop: 8,
  },
  textRow: {
    minHeight: 44,
    justifyContent: "center",
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "transparent",
  },
  textRowLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "500",
  },
  footerLine: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginTop: 8,
  },
  footerLinks: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: 8,
  },
  footerText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
  },
  // people_home shell: 20 pt line + 12 + 12 = a 44 pt tap target.
  shellFooterHit: {
    minHeight: 44,
    minWidth: 44,
    paddingVertical: 12,
  },
  primerRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 8,
  },
  emptyContainer: {
    paddingVertical: 64,
    alignItems: "center",
    justifyContent: "center",
  },
  settlePill: {
    alignSelf: "flex-start",
    marginTop: 0,
    marginBottom: DENSE_CARD_GAP,
    borderRadius: 20,
  },
  denseList: {
    gap: DENSE_CARD_GAP,
    marginTop: 0,
  },
  emptyCreateGroup: {
    alignSelf: "stretch",
    maxWidth: 320,
  },
  groupItem: {
    borderRadius: 14,
    overflow: "hidden",
  },
  groupTouchable: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 16,
    paddingHorizontal: 14,
    gap: 12,
  },
  groupContent: {
    flex: 1,
    justifyContent: "center",
  },
  groupNameRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  groupName: {
    fontWeight: "700",
    flexShrink: 1,
    letterSpacing: -0.2,
    lineHeight: DENSE_TITLE_LINE_HEIGHT,
  },
  newBadgeText: {
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  activityDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  groupSubtitle: {
    marginTop: DENSE_TITLE_SUBLINE_GAP,
    lineHeight: DENSE_SUBLINE_LINE_HEIGHT,
  },
  groupMainContent: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  groupInfo: {
    flex: 1,
    paddingRight: 8,
    minWidth: 0,
  },
  // Direct rows: title-to-subline spacing comes from the subline margin only,
  // same as the group cards.
  directRowText: {
    gap: 0,
  },
  // Give enlarged text the row width instead of competing with the balance.
  groupTouchableExpanded: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  groupMainContentExpanded: {
    flex: 0,
    width: "100%",
  },
  balanceBadgeExpanded: {
    alignSelf: "flex-start",
    marginTop: 12,
    maxWidth: "100%",
  },
  // people_home shell (13-groups).
  shellSubtitle: {
    marginBottom: 16,
  },
  shellCard: {
    marginTop: 12,
  },
  shellFormerCard: {
    marginBottom: 8,
  },
  shellSectionTitle: {
    marginTop: 24,
    marginBottom: 8,
  },
  shellIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  // Expanded Archived / Former rows stay open hairlines, not cards.
  nestedGroupRow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  nestedGroupTouchable: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 8,
  },
  nestedGroupName: {
    fontWeight: "600",
    flexShrink: 1,
    letterSpacing: -0.2,
  },
});
