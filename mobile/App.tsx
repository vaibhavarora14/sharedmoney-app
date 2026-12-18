import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Sentry from "@sentry/react-native";
import { Session } from "@supabase/supabase-js";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import * as Linking from "expo-linking";
import { getInstallReferrerAsync } from "expo-application";
import Constants from "expo-constants";
import * as Device from "expo-device";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useMemo, useState } from "react";
import { ErrorBoundary } from "react-error-boundary";
import {
  AppState,
  Platform,
  LogBox,
  Text as RNText,
  StyleSheet,
  useColorScheme,
  useWindowDimensions,
  View,
} from "react-native";
import {
  ActivityIndicator,
  Button,
  Provider as PaperProvider,
  useTheme,
} from "react-native-paper";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { BottomNavBar } from "./components/BottomNavBar";
import {
  FLOATING_NAV_HEIGHT,
  FloatingNavBar,
  floatingNavListClearance,
  type PeopleShellTab,
} from "./components/FloatingNavBar";
import { ProfileAvatarButton } from "./components/ProfileAvatarButton";
import { CrashErrorFallback } from "./components/CrashErrorFallback";
import {
  resolveDevPreview,
  type DevPreviewKind,
} from "./utils/devPreview";
import { requestGuestSignIn } from "./utils/guestGate";
import { guestSignInCopy, isGuestUser } from "./utils/guestMode";
import { readStashedGuestUpgrade } from "./utils/guestUpgrade";
import { ExpenseFormOverlay } from "./components/ExpenseFormOverlay";
import { ForceUpdateModal } from "./components/ForceUpdateModal";
import { BannerNotice, InAppBanner } from "./components/InAppBanner";
import { NotificationsPanel } from "./components/NotificationsPanel";
import { AUTH_TIMEOUTS } from "./constants/auth";
import {
  isAuthDesktopWebViewport,
  isDesktopWebViewport,
  WEB_MAX_WIDTH,
} from "./constants/layout";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { scheduleIdleTask } from "./hooks/useDeferUntilIdle";
import {
  ThemePreferenceProvider,
  useThemePreference,
} from "./contexts/ThemePreferenceContext";
import { UpgradeProvider, useUpgrade } from "./contexts/UpgradeContext";
import { inviteClaimedQueryKeys, queryKeys } from "./hooks/queryKeys";
import {
  clearNotificationLocalState,
  refreshNotificationReads,
  useNotifications,
} from "./hooks/useNotifications";
import { fetchBalances } from "./hooks/useBalances";
import { fetchParticipants } from "./hooks/useParticipants";
import { fetchSettlements } from "./hooks/useSettlements";
import {
  clearSavedGroupMoney,
  hydrateGroupOpenCache,
  seedAllBalancesQuery,
  seedGroupOpenQueries,
} from "./utils/groupOpenCache";
import {
  hydrateGroupsListCache,
  seedGroupsListQuery,
} from "./utils/groupsListCache";
import {
  claimInviteParticipantRPC,
  fetchInvitationsForEmail,
  getInviteClaimPreviewRPC,
  redeemGroupInviteLinkRPC,
} from "./hooks/useGroupInvitations";
import { supabase } from "./supabase";
import {
  useAddMember,
  useCreateGroup,
  useRemoveMember,
} from "./hooks/useGroupMutations";
import { useDeferUntilIdle } from "./hooks/useDeferUntilIdle";
import { fetchGroupDetails, useGroupDetails, useGroups } from "./hooks/useGroups";
import { useProfile } from "./hooks/useProfile";
import {
  fetchTransactionsPage,
  getGroupFormDefaultCurrency,
  TransactionsCursor,
  TransactionsPageResponse,
  useCreateTransaction,
  useDeleteTransaction,
  useUpdateTransaction,
} from "./hooks/useTransactions";
import { usePeopleSettlements } from "./hooks/usePeopleSettlements";
import { AddMemberScreen } from "./screens/AddMemberScreen";
import { AllSettlementsScreen } from "./screens/AllSettlementsScreen";
import { AuthScreen } from "./screens/AuthScreen";
import { CreateGroupScreen } from "./screens/CreateGroupScreen";
import { GroupDetailsScreen } from "./screens/GroupDetailsScreen";
import { GroupStatsMode, GroupStatsScreen } from "./screens/GroupStatsScreen";
import { GroupsHomeSkeleton, GroupsListScreen } from "./screens/GroupsListScreen";
import { PeopleActivityScreen } from "./screens/PeopleActivityScreen";
import { hasActivePeopleGroups, PeopleHomeScreen } from "./screens/PeopleHomeScreen";
import { PersonScreen } from "./screens/PersonScreen";
import {
  type FastPathPrefill,
  type FastPathSavedResult,
  SplitFastPathScreen,
} from "./screens/SplitFastPathScreen";
import { FastPathSavedNotice } from "./components/SplitFastPath";
import { createOrGetDirectGroup } from "./utils/directGroup";
import { createOneoffGroup, promoteErrorMessage, promoteOneoffGroup } from "./utils/oneoffGroup";
import {
  clearAllFastPathDrafts,
  type FastPathDraft,
  openFastPathLedger,
  saveFastPathFallback,
} from "./utils/splitFastPathDraft";
import { peopleBalancesByCurrency } from "./utils/peopleBalances";
import { peopleTabBadgeCount } from "./utils/peopleHome";
import { NotificationBell } from "./components/NotificationBell";
import { useRemoteFlag, useRemoteFlagState, useRemoteFlagsBoot } from "./hooks/useRemoteFlag";
import { SplitBillScreen } from "./screens/SplitBillScreen";
import {
  GroupsPhase1PreviewScreen,
  readGroupsPhase1Shot,
} from "./screens/GroupsPhase1PreviewScreen";
import {
  GroupsPhase2PreviewScreen,
  readGroupsPhase2Shot,
} from "./screens/GroupsPhase2PreviewScreen";
import {
  GroupsPhase3PreviewScreen,
  readGroupsPhase3Shot,
} from "./screens/GroupsPhase3PreviewScreen";
import {
  QuickSettlePreviewScreen,
  readQuickSettleShot,
} from "./screens/QuickSettlePreviewScreen";
import {
  DefaultSplitPreviewScreen,
  readDefaultSplitShot,
} from "./screens/DefaultSplitPreviewScreen";
import { FirstRunPreviewScreen } from "./screens/FirstRunPreviewScreen";
import {
  MultiPayerPreviewScreen,
  readMultiPayerShot,
} from "./screens/MultiPayerPreviewScreen";
import {
  GroupExportPreviewScreen,
  readGroupExportShot,
} from "./screens/GroupExportPreviewScreen";
import { extractBillSplitToken } from "./utils/billSplit";
import { NotificationDetailScreen } from "./screens/NotificationDetailScreen";
import { NotificationsScreen } from "./screens/NotificationsScreen";
import { CurrencyMergePreviewScreen } from "./screens/CurrencyMergePreviewScreen";
import { HomePolishPreviewScreen } from "./screens/HomePolishPreviewScreen";
import {
  DenseCardsPreviewScreen,
  readDenseCardsFrame,
} from "./screens/DenseCardsPreviewScreen";
import {
  SettleUpPreviewScreen,
  readSettleUpFrame,
} from "./screens/SettleUpPreviewScreen";
import {
  BalanceBreakdownPreviewScreen,
  readBalanceBreakdownShot,
} from "./screens/BalanceBreakdownPreviewScreen";
import { ProfileBootSkeleton, ProfileSetupScreen } from "./screens/ProfileSetupScreen";
import { SplitwiseImportScreen } from "./screens/SplitwiseImportScreen";
import { GuestSessionHost } from "./components/guest/GuestSessionHost";
import { InvitePromptHost } from "./components/InvitePromptHost";
import { InviteClaimHost } from "./components/InviteClaimScreen";
import { TermsAcceptanceScreen } from "./screens/TermsAcceptanceScreen";
import { GuestNameScreen } from "./screens/GuestNameScreen";
import { GuestModePreviewScreen } from "./screens/GuestModePreviewScreen";
import { InvitePromptPreviewScreen } from "./screens/InvitePromptPreviewScreen";
import { TodayRefinedPreviewScreen } from "./screens/TodayRefinedPreviewScreen";
import { TransactionFormScreen } from "./screens/TransactionFormScreen";
import type { ExpenseSaveSummary } from "./utils/expenseSaveSummary";
import {
  getLastNotificationResponseData,
  syncEnabledPushRegistration,
  subscribeToNotificationResponses,
  subscribeToPushTokenChanges,
  subscribeToReceivedNotifications,
} from "./services/pushNotifications";
import { darkTheme, lightTheme } from "./theme";
import { Group, GroupWithMembers, MyActivityKind } from "./types";
import { getDefaultCurrency } from "./utils/currency";
import { isTransactionNotificationsEnabled } from "./utils/featureFlags";
import {
  isTransactionFormCoveringGroupDetails,
  shouldKeepGroupDetailsMounted,
} from "./utils/groupDetailsPersistence";
import {
  extractGroupDeepLinkId,
  extractInviteToken,
  getConfiguredWebAppPath,
  isProfileDeepLink,
} from "./utils/inviteLinks";
import {
  initialRouteFromLocation,
  resolveAppStartupChrome,
  routeAfterSessionChange,
  webHistoryPathForRoute,
} from "./utils/profileLink";
import { createInviteHandoff, PENDING_INVITE_TOKEN_KEY } from "./utils/inviteHandoff";
import {
  inviteClaimedMessage,
  inviteClaimRefusal,
  inviteClaimViewModel,
  INVITE_LINK_UNUSABLE,
} from "./utils/inviteClaim";
import { inviteClaimPrompt } from "./utils/inviteClaimPrompt";
import { log, logError } from "./utils/logger";
import { isBenignConnectivityError } from "./utils/networkErrors";
import { needsTermsAcceptance } from "./utils/onboardingFlow";
import {
  firstRunOnboardingCompletedProperties,
  firstRunOnboardingSeenKey,
  firstRunOnboardingShownProperties,
  firstRunOnboardingSkippedProperties,
  isDevForceFirstRunEnabled,
  readFirstRunOpen,
  shouldStartFirstRunOnboarding,
  watchFirstRunCheck,
  type FirstRunPhase,
  type FirstRunStep,
} from "./utils/firstRunOnboarding";
import {
  NotificationGroupReference,
  openNotificationGroupImmediately,
} from "./utils/notificationGroupNavigation";
import { resolveNotificationRoute } from "./utils/notificationRouting";
import {
  buildGroupJoinedProperties,
  selectRecentEmailInviteJoins,
  shouldCaptureGroupJoinedFromRedeem,
} from "./utils/groupJoinedAnalytics";
import { bindInviteLandingAnalytics } from "./utils/inviteLandingAnalytics";
import {
  captureAnalyticsEvent,
  captureIdentifiedAnalyticsEvent,
  captureScreenView,
  initializePostHog,
} from "./utils/posthogAnalytics";
import { isExpectedAuthErrorEvent } from "./utils/expectedAuthErrors";
import { enableSpeedInsights } from "./utils/speedInsights";
import { dismissWebAuthShell } from "./utils/webAuthShell";
import { dismissWebJoinShell, isWebJoinShellActive } from "./utils/webJoinShell";
import { dismissWebProfileShell, isWebProfileShellActive } from "./utils/webProfileShell";
import { ANALYTICS_EVENTS } from "./utils/posthogEvents";
import {
  createGroupsHomeLoadClock,
  updateGroupsHomeLoadClock,
} from "./utils/groupsHomeLoadedTelemetry";
import {
  getSentryRuntimeTags,
  isSentryDiagnosticUrl,
} from "./utils/sentryDiagnostics";
import { SentryScreenLoadProbe } from "./components/SentryScreenLoadProbe";
import {
  applySentryDeviceTriageContext,
  setSentryAppStateTag,
  setSentryRouteTag,
} from "./utils/sentryTelemetry";
import { recordSentryRouteNavigation } from "./utils/sentryTracing";
import {
  resolveSentryTracePropagationTargets,
  resolveSentryTracesSampleRate,
  scrubSentryBreadcrumb,
  scrubSentryErrorEvent,
  scrubSentryTransaction,
} from "./utils/sentryTracingPolicy";
import { resolveSentryReplaySampleRates } from "./utils/sentryTriagePolicy";

const SENTRY_DIAGNOSTICS_ENABLED =
  process.env.EXPO_PUBLIC_ENABLE_SENTRY_DIAGNOSTICS === "true";

function captureSentrySourceMapDiagnostic(): void {
  try {
    throw new Error("SharedMoney internal Sentry source-map diagnostic");
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        diagnostic: "source_map",
      },
    });
  }
}

const inviteHandoff = createInviteHandoff(AsyncStorage);
const REPORTED_EMAIL_INVITE_JOINS_KEY = "reported_email_invite_group_joins";
const PENDING_GROUP_DEEP_LINK_KEY = "pending_group_deep_link";
const PENDING_PROFILE_DEEP_LINK_KEY = "pending_profile_deep_link";

function readInitialRoute(): string {
  if (Platform.OS !== "web" || typeof window === "undefined") return "groups";
  return initialRouteFromLocation(window.location.href);
}

if (Platform.OS === "web") {
  const ignoredWebWarning =
    "Animated: `useNativeDriver` is not supported because the native animated module is missing.";

  LogBox.ignoreLogs([
    ignoredWebWarning,
  ]);

  if (typeof console !== "undefined") {
    const originalWarn = console.warn;
    console.warn = (...args) => {
      if (
        typeof args[0] === "string" &&
        args[0].startsWith(ignoredWebWarning)
      ) {
        return;
      }

      originalWarn(...args);
    };
  }
}

/** Removes the invite token path from the web URL after handling it. */
function clearJoinPathFromWebUrl() {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    window.history.replaceState({}, "", getConfiguredWebAppPath() || "/");
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: Platform.OS === "web",
      refetchOnReconnect: true,
    },
  },
});

const DEV_CRASH_PREVIEW_ID = "SM-7K3Q-92";

/** Module-level so remounts during auth bootstrap don't drop the QA deep link. */
let pendingDevBillPreview: "dead" | "offline" | null = null;
let pendingDevGroupsPhase1 = false;
let pendingDevGroupsPhase2 = false;
let pendingDevGroupsPhase3 = false;
let pendingDevDefaultSplit = false;
let pendingDevFirstRun: FirstRunStep | null = null;
let pendingDevCrashPreview: "first" | "repeat" | "copied" | null = null;
let pendingDevForceCrash = false;

/** __DEV__ only — no-ops in production so preview query params cannot hijack deep links. */
function applyDevPreview(kind: DevPreviewKind): boolean {
  if (!__DEV__ || !kind) return false;
  if (kind === "crash") {
    pendingDevForceCrash = true;
    return true;
  }
  if (kind === "crash-first") {
    pendingDevCrashPreview = "first";
    return true;
  }
  if (kind === "crash-repeat") {
    pendingDevCrashPreview = "repeat";
    return true;
  }
  if (kind === "crash-copied") {
    pendingDevCrashPreview = "copied";
    return true;
  }
  if (kind === "bill-dead") {
    pendingDevBillPreview = "dead";
    return true;
  }
  if (kind === "bill-offline") {
    pendingDevBillPreview = "offline";
    return true;
  }
  if (kind === "groups-phase1") {
    pendingDevGroupsPhase1 = true;
    return true;
  }
  if (kind === "groups-phase2") {
    pendingDevGroupsPhase2 = true;
    return true;
  }
  if (kind === "groups-phase3") {
    pendingDevGroupsPhase3 = true;
    return true;
  }
  if (kind === "default-split") {
    pendingDevDefaultSplit = true;
    return true;
  }
  if (kind === "first-run") {
    pendingDevFirstRun = "group";
    return true;
  }
  if (kind === "first-run-expense") {
    pendingDevFirstRun = "expense";
    return true;
  }
  return false;
}

function AppContent() {
  const [billSplitToken, setBillSplitToken] = useState<string | null>(() =>
    Platform.OS === "web" && typeof window !== "undefined"
      ? extractBillSplitToken(window.location.href) : null
  );
  // __DEV__ only: flipped by sharedmoney://dev/* / ?preview=* deep links.
  const [devForceCrash, setDevForceCrash] = useState(pendingDevForceCrash);
  const [devBillPreview, setDevBillPreview] = useState<"dead" | "offline" | null>(
    pendingDevBillPreview,
  );
  const [devGroupsPhase1, setDevGroupsPhase1] = useState(pendingDevGroupsPhase1);
  const [devGroupsPhase2, setDevGroupsPhase2] = useState(pendingDevGroupsPhase2);
  const [devGroupsPhase3, setDevGroupsPhase3] = useState(pendingDevGroupsPhase3);
  const [devDefaultSplit, setDevDefaultSplit] = useState(pendingDevDefaultSplit);
  const [devFirstRun, setDevFirstRun] = useState(pendingDevFirstRun);
  const [devCrashPreview, setDevCrashPreview] = useState<
    null | "first" | "repeat" | "copied"
  >(pendingDevCrashPreview);
  const { session, loading, signOut, user } = useAuth();
  const theme = useTheme();
  const dimensions = useWindowDimensions();
  const usesDesktopNotificationPanel = isDesktopWebViewport(Platform.OS, dimensions.width);
  const queryClientInstance = useQueryClient();
  const {
    data: profile,
    isLoading: profileLoading,
    error: profileError,
    refetch: refetchProfile,
  } = useProfile();
  const initialRouteRef = React.useRef(readInitialRoute());
  const [currentRoute, setCurrentRoute] = useState<string>(initialRouteRef.current);
  // People-first shell (people_home flag). Off means today's navigation, untouched.
  const peopleHome = useRemoteFlag("people_home");
  // Startup waits until this account's flags are decided (saved answer at
  // once, else PostHog or a short wait), so the old shell never flashes first.
  const flagsBoot = useRemoteFlagsBoot(session?.user?.id ?? null);
  // Invite claims a name (slice 9). Off means today's invite redeem, untouched.
  // A join link waits for this setting to load (a few seconds at most).
  const inviteClaimSetting = useRemoteFlagState("invite_claim");
  const inviteClaim = inviteClaimSetting.enabled;
  const inviteClaimSettingPending = !inviteClaimSetting.resolved;
  // Names from the last "Is that you?" step, for the confirmation banner only.
  const inviteClaimNamesRef = React.useRef<{ person: string | null; group: string } | null>(null);
  // A claim that needs a real account already asked the guest to sign in.
  const inviteClaimSignInRef = React.useRef(false);
  const [peopleTab, setPeopleTab] = useState<PeopleShellTab>("people");
  // Person screen (slice 5): the person a People row opened, by selector key.
  const [personRoute, setPersonRoute] = useState<{ key: string; name: string } | null>(null);
  // Activity tab filter and scroll survive opening a group and coming back.
  const [activityKind, setActivityKind] = useState<MyActivityKind>("all");
  const activityScrollOffsetRef = React.useRef(0);
  const [globalExpenseOpen, setGlobalExpenseOpen] = useState(false);
  // One-off bill fast path (split_fast_path, only with people_home): Split opens
  // Who's in → The bill instead of the expense form. Off means the form, untouched.
  const splitFastPath = useRemoteFlag("split_fast_path");
  const [globalExpenseMode, setGlobalExpenseMode] = useState<"form" | "fast">("form");
  // "Pick a group instead": the fast path's bill carried into the expense form.
  const [fastPathFallback, setFastPathFallback] = useState<FastPathPrefill | null>(null);
  const [fastPathSaved, setFastPathSaved] = useState<FastPathSavedResult | null>(null);
  // Measured floating nav height; the shell tabs pad their lists by it + 16.
  const [peopleNavHeight, setPeopleNavHeight] = useState(FLOATING_NAV_HEIGHT);
  // The Split form lives on shell routes; leaving them (deep link, notification) closes it.
  useEffect(() => {
    if (globalExpenseOpen && !["groups", "settlements", "profile"].includes(currentRoute)) {
      setGlobalExpenseOpen(false);
    }
  }, [globalExpenseOpen, currentRoute]);
  const globalExpenseResultRef = React.useRef<{
    groupId: string;
    summary: ExpenseSaveSummary | null;
  } | null>(null);
  // "Pick a group instead" found the bill already saved by the fast path.
  const fastPathAlreadySavedRef = React.useRef<FastPathSavedResult | null>(null);
  // Groups, rates, and the notification inbox wait until Profile has painted.
  const profileHomeReleased = useDeferUntilIdle(
    Platform.OS === "web" && currentRoute === "profile",
  );
  const profileQueriesEnabled =
    currentRoute !== "profile" || profileHomeReleased;
  const notificationInbox = useNotifications({ enabled: profileQueriesEnabled });
  const notificationFeatureResolved =
    notificationInbox.data?.feature_enabled !== undefined;
  const notificationFeatureEnabled =
    isTransactionNotificationsEnabled(notificationInbox.data);
  const hasAcceptedCurrentTerms =
    !!profile && !needsTermsAcceptance(profile);
  const [isSignUp, setIsSignUp] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<Group | null>(null);
  const [showAddMember, setShowAddMember] = useState(false);
  /** Defer global /balances until groups list can paint first. */
  const {
    data: homeGroups,
    isLoading: homeGroupsLoading,
    isFetching: homeGroupsFetching,
    isSuccess: homeGroupsSuccess,
  } = useGroups({
    enabled: profileQueriesEnabled,
  });
  const currentUserId = session?.user?.id ?? null;
  const [initialUrlProcessed, setInitialUrlProcessed] = useState(false);
  // First-run onboarding (SP-22). Stored with its user so switching accounts
  // drops the previous user's step in the same render.
  const [firstRun, setFirstRun] = useState<{
    userId: string;
    phase: FirstRunPhase;
  } | null>(null);
  const firstRunPhase =
    firstRun && firstRun.userId === currentUserId ? firstRun.phase : null;
  /** Always-current phase for work that finishes after an await. */
  const firstRunPhaseRef = React.useRef(firstRunPhase);
  firstRunPhaseRef.current = firstRunPhase;
  const devForceFirstRun = isDevForceFirstRunEnabled(__DEV__);
  // Stamp groups_home_loaded when the wait begins. The list screen often
  // mounts with a warm cache; stamping Date.now() in its ready effect logged 0.
  const homeLoadClockRef = React.useRef(
    createGroupsHomeLoadClock(Date.now(), currentRoute),
  );
  const sawHomeInitialLoadingRef = React.useRef(false);
  const nextHomeLoadClock = updateGroupsHomeLoadClock(homeLoadClockRef.current, {
    nowMs: Date.now(),
    userId: session?.user?.id ?? null,
    authLoading: loading,
    route: currentRoute,
    // Time spent on first-run step 1 is not time spent waiting for Home.
    termsBlocking:
      (!!profile && needsTermsAcceptance(profile)) || firstRunPhase === "group",
  });
  if (nextHomeLoadClock.startedAtMs !== homeLoadClockRef.current.startedAtMs) {
    sawHomeInitialLoadingRef.current = false;
  }
  homeLoadClockRef.current = nextHomeLoadClock;
  if (homeGroupsLoading && homeGroups.length === 0) {
    sawHomeInitialLoadingRef.current = true;
  }
  const [homeBalancesEnabled, setHomeBalancesEnabled] = useState(false);
  useEffect(() => {
    if (!session?.user?.id || currentRoute === "profile") {
      setHomeBalancesEnabled(false);
      return;
    }
    // Wait for groups request to finish (or warm cache) before all-balances.
    if (homeGroupsLoading && homeGroups.length === 0) return;
    return scheduleIdleTask(() => {
      setHomeBalancesEnabled(true);
    });
  }, [session?.user?.id, homeGroupsLoading, homeGroups.length, currentRoute]);
  const peopleSettlements = usePeopleSettlements({
    enabled: homeBalancesEnabled || currentRoute === "settlements",
  });
  // The shell's People tab badge: the same "Needs you" count People home shows,
  // over the same rows (peopleTabBadgeCount reads peopleHomeSections).
  const peopleTabBadge = useMemo(
    () => (peopleHome
      ? peopleTabBadgeCount(peopleBalancesByCurrency(peopleSettlements.people, { groups: homeGroups }))
      : 0),
    [peopleHome, peopleSettlements.people, homeGroups],
  );
  const [selectedNotificationId, setSelectedNotificationId] = useState<string | null>(null);
  const [pendingSettleGroupId, setPendingSettleGroupId] = useState<string | null>(null);
  const [groupInitialListMode, setGroupInitialListMode] = useState<"transactions" | "activity">("transactions");
  // Set only when the people_home Activity tab opens a group: History is titled with the group name.
  const [groupHistoryTitleShowsGroup, setGroupHistoryTitleShowsGroup] = useState(false);
  const [highlightedTransactionId, setHighlightedTransactionId] = useState<number | null>(null);
  /** Wall-clock start for group_details_ready (set at tap / deep-link intent). */
  const [groupDetailsOpenStartedAtMs, setGroupDetailsOpenStartedAtMs] = useState<
    number | null
  >(null);
  const [desktopNotificationRoute, setDesktopNotificationRoute] = useState<"closed" | "list" | "detail">("closed");
  const [invitationsRefreshTrigger, setInvitationsRefreshTrigger] =
    useState<number>(0);
  const [groupRefreshTrigger, setGroupRefreshTrigger] = useState<number>(0);
  const [editingTransaction, setEditingTransaction] = useState<any>(null);
  const [transactionReturnRoute, setTransactionReturnRoute] = useState<string>("group-details");
  const [expenseSavedFeedback, setExpenseSavedFeedback] = useState<{
    groupId: string; summary: ExpenseSaveSummary;
  } | null>(null);
  useEffect(() => {
    if (currentRoute !== "group-details" || expenseSavedFeedback?.groupId !== selectedGroup?.id) {
      setExpenseSavedFeedback(null);
    }
  }, [currentRoute, selectedGroup?.id, expenseSavedFeedback]);
  const [transactionFormDefaultCurrency, setTransactionFormDefaultCurrency] =
    useState(() => getDefaultCurrency());
  const [banner, setBanner] = useState<BannerNotice | null>(null);
  const dismissBanner = React.useCallback(() => setBanner(null), []);
  const [statsContext, setStatsContext] = useState<{
    groupId: string;
    mode: GroupStatsMode;
  } | null>(null);
  const prevSessionRef = React.useRef<Session | null>(null);
  const groupsListRefetchRef = React.useRef<(() => void) | null>(null);
  const lastLoggedStateRef = React.useRef<string | null>(null);
  const stuckTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialUrlHandledRef = React.useRef(false);
  const initialNotificationHandledRef = React.useRef(false);
  const pushRegistrationSyncedUserRef = React.useRef<string | null>(null);
  const [inviteRevision, setInviteRevision] = useState(0);
  const inviteAuthRef = React.useRef(user);
  inviteAuthRef.current = user;
  const inviteMountedRef = React.useRef(true);
  useEffect(() => {
    inviteMountedRef.current = true;
    return () => { inviteMountedRef.current = false; };
  }, []);
  const openingGroupDeepLinkRef = React.useRef<string | null>(null);
  const openingNotificationGroupRef = React.useRef(false);
  const emailInviteJoinsReportedForUserRef = React.useRef<string | null>(null);
  /** Always-current auth user id for async redeem / invite analytics (avoids stale closure). */
  const authUserIdRef = React.useRef<string | null>(session?.user?.id ?? user?.id ?? null);
  authUserIdRef.current = session?.user?.id ?? user?.id ?? null;

  const resolveAnalyticsUserId = React.useCallback(async (): Promise<string | null> => {
    if (authUserIdRef.current) return authUserIdRef.current;
    try {
      const { data } = await supabase.auth.getSession();
      const id = data.session?.user?.id ?? null;
      if (id) authUserIdRef.current = id;
      return id;
    } catch {
      return null;
    }
  }, []);

  /** Ends first-run for this sign-in. Links and notifications call it before navigating. */
  const closeFirstRun = React.useCallback(() => {
    const userId = authUserIdRef.current;
    if (!userId) return;
    // Set now, not on the next render, so a start or skip in the same tick sees it.
    firstRunPhaseRef.current = "closed";
    setFirstRun({ userId, phase: "closed" });
  }, []);

  const prefetchGroupData = React.useCallback(
    async (groupId: string) => {
      await Promise.all([
        queryClientInstance.prefetchQuery({
          queryKey: queryKeys.balances(groupId),
          queryFn: () => fetchBalances(groupId, false),
        }),
        queryClientInstance.prefetchQuery({
          queryKey: queryKeys.group(groupId),
          queryFn: () => fetchGroupDetails(groupId),
        }),
        queryClientInstance.prefetchInfiniteQuery({
          queryKey: queryKeys.transactionsFeed(groupId),
          queryFn: ({ pageParam }) =>
            fetchTransactionsPage({ groupId, cursor: pageParam ?? null }),
          initialPageParam: null as TransactionsCursor | null,
          getNextPageParam: (lastPage: TransactionsPageResponse) =>
            lastPage.has_more ? lastPage.next_cursor : null,
        }),
        queryClientInstance.prefetchQuery({
          queryKey: queryKeys.settlements(groupId),
          queryFn: () => fetchSettlements(groupId),
        }),
        queryClientInstance.prefetchQuery({
          queryKey: queryKeys.participants(groupId),
          queryFn: () => fetchParticipants(groupId),
        }),
      ]);
    },
    [queryClientInstance]
  );

  const signedInUserIdRef = React.useRef<string | null>(session?.user?.id ?? null);
  // Clear memory and the saved balances / ledger pages on sign-out.
  useEffect(() => {
    const userId = session?.user?.id ?? null;
    if (userId) {
      if (signedInUserIdRef.current && signedInUserIdRef.current !== userId) {
        // The groups key is not per user. A guest's empty list must not make the
        // account they just signed in to look like a new user.
        queryClientInstance.removeQueries({ queryKey: queryKeys.groups });
      }
      signedInUserIdRef.current = userId;
      void hydrateGroupOpenCache(userId, AsyncStorage).then(() => {
        seedAllBalancesQuery(queryClientInstance, userId);
      });
      void hydrateGroupsListCache(userId, AsyncStorage).then(() => {
        seedGroupsListQuery(queryClientInstance, userId);
      });
      return;
    }
    queryClientInstance.clear();
    const previousUserId = signedInUserIdRef.current;
    if (!previousUserId) return;
    signedInUserIdRef.current = null;
    void clearSavedGroupMoney(previousUserId, AsyncStorage);
    // Unsaved Split bills hold other people's names and contacts.
    void clearAllFastPathDrafts(AsyncStorage).catch(() => {});
  }, [queryClientInstance, session?.user?.id]);

  // Ask storage once per sign-in, after the cold-start URL has been saved or
  // handled. A link that is handled first closes the phase, and that wins.
  useEffect(() => {
    if (!currentUserId) {
      setFirstRun(null);
      return;
    }
    return watchFirstRunCheck(
      initialUrlProcessed
        ? readFirstRunOpen({
            userId: currentUserId,
            getItem: (key) => AsyncStorage.getItem(key),
            pendingLinkKeys: [
              PENDING_INVITE_TOKEN_KEY,
              PENDING_GROUP_DEEP_LINK_KEY,
              PENDING_PROFILE_DEEP_LINK_KEY,
            ],
            // A guest's own saved upgrade is not a merge waiting to happen.
            hasPendingGuestUpgrade: async () =>
              !isGuestUser(user) && (await readStashedGuestUpgrade()) !== null,
            ignoreSeen: devForceFirstRun,
          })
        : null,
      (open) =>
        setFirstRun((prev) =>
          prev?.userId === currentUserId
            ? prev
            : { userId: currentUserId, phase: open ? "open" : "closed" },
        ),
    );
    // `user` changes on every token refresh; only its identity matters here.
  }, [currentUserId, initialUrlProcessed, devForceFirstRun]);

  const openGroupDeepLink = React.useCallback(async (
    groupId: string,
    initialMode: "transactions" | "activity" = "transactions",
    transactionId: number | null = null,
    canOpen: () => boolean = () => true,
  ) => {
    if (openingGroupDeepLinkRef.current === groupId) return;
    openingGroupDeepLinkRef.current = groupId;
    closeFirstRun();

    try {
      const group = await queryClientInstance.fetchQuery({
        queryKey: queryKeys.group(groupId),
        queryFn: () => fetchGroupDetails(groupId),
        staleTime: 60_000,
      });

      if (!canOpen()) return false;
      setBanner(null);
      setShowAddMember(false);
      setEditingTransaction(null);
      setStatsContext(null);
      setGroupInitialListMode(initialMode);
      setGroupHistoryTitleShowsGroup(false);
      setHighlightedTransactionId(initialMode === "transactions" ? transactionId : null);
      setGroupDetailsOpenStartedAtMs(Date.now());
      setSelectedGroup(group);
      setCurrentRoute("group-details");
      return true;
    } catch (err) {
      if (!canOpen()) return false;
      logError(err, { context: "openGroupDeepLink", groupId });
      setSelectedGroup(null);
      setHighlightedTransactionId(null);
      setStatsContext(null);
      setCurrentRoute("groups");
      setBanner({
        type: "error",
        message: "This invite link isn't working anymore. Ask whoever invited you to send a new one.",
      });
      return false;
    } finally {
      await AsyncStorage.removeItem(PENDING_GROUP_DEEP_LINK_KEY).catch(
        () => {}
      );
      openingGroupDeepLinkRef.current = null;
    }
  }, [closeFirstRun, queryClientInstance]);

  const openNotificationGroup = React.useCallback((
    groupReference: NotificationGroupReference,
    initialMode: "transactions" | "activity",
    transactionId: number | null,
  ): boolean => {
    const isAlreadyOpening = openingNotificationGroupRef.current;
    if (!isAlreadyOpening) openingNotificationGroupRef.current = true;

    const started = openNotificationGroupImmediately({
      reference: groupReference,
      cachedDetails: queryClientInstance.getQueryData<GroupWithMembers>(
        queryKeys.group(groupReference.id),
      ),
      cachedGroups: queryClientInstance.getQueryData<Group[]>(queryKeys.groups),
      isAlreadyOpening,
      navigate: (group) => {
        setBanner(null);
        setShowAddMember(false);
        setEditingTransaction(null);
        setStatsContext(null);
        setGroupInitialListMode(initialMode);
        setGroupHistoryTitleShowsGroup(false);
        setHighlightedTransactionId(initialMode === "transactions" ? transactionId : null);
        setGroupDetailsOpenStartedAtMs(Date.now());
        setSelectedGroup(group);
        setCurrentRoute("group-details");
      },
      refresh: async () => {
        await queryClientInstance.fetchQuery({
          queryKey: queryKeys.group(groupReference.id),
          queryFn: () => fetchGroupDetails(groupReference.id),
          staleTime: 0,
        });
      },
      onRefreshError: (error) => {
        logError(error, {
          context: "refresh notification group",
          groupId: groupReference.id,
        });
      },
    });

    if (started) openingNotificationGroupRef.current = false;
    return started;
  }, [queryClientInstance]);

  const openNotifications = React.useCallback(() => {
    if (!notificationFeatureEnabled) return;
    setSelectedNotificationId(null);
    if (usesDesktopNotificationPanel) {
      setDesktopNotificationRoute("list");
    } else {
      setCurrentRoute("notifications");
    }
  }, [notificationFeatureEnabled, usesDesktopNotificationPanel]);

  const handleTransactionHighlightShown = React.useCallback((transactionId: number) => {
    setHighlightedTransactionId((current) =>
      current === transactionId ? null : current
    );
  }, []);

  useEffect(() => {
    if (usesDesktopNotificationPanel || desktopNotificationRoute === "closed") return;
    const route = desktopNotificationRoute;
    setDesktopNotificationRoute("closed");
    setCurrentRoute(route === "detail" ? "notification-detail" : "notifications");
  }, [desktopNotificationRoute, usesDesktopNotificationPanel]);

  const handleNotificationResponse = React.useCallback((data: Record<string, unknown>) => {
    const destination = resolveNotificationRoute(data);
    if (!destination) return;
    if (destination.screen === "settle") {
      setPendingSettleGroupId(destination.groupId);
      void openGroupDeepLink(destination.groupId);
      return;
    }
    if (!notificationFeatureEnabled) return;
    closeFirstRun();
    setSelectedGroup(null);
    if (destination.screen === "notification-detail") {
      setSelectedNotificationId(destination.notificationId);
      setCurrentRoute("notification-detail");
    } else {
      setSelectedNotificationId(null);
      setCurrentRoute("notifications");
    }
  }, [closeFirstRun, notificationFeatureEnabled, openGroupDeepLink]);

  useEffect(() => {
    if (!session?.user?.id || !hasAcceptedCurrentTerms || !notificationFeatureResolved) {
      initialNotificationHandledRef.current = false;
      return;
    }
    const unsubscribe = subscribeToNotificationResponses(handleNotificationResponse);
    if (!initialNotificationHandledRef.current) {
      initialNotificationHandledRef.current = true;
      getLastNotificationResponseData()
        .then((data) => {
          if (data) handleNotificationResponse(data);
        })
        .catch((error) => logError(error, { context: "initial notification response" }));
    }
    return unsubscribe;
  }, [
    session?.user?.id,
    hasAcceptedCurrentTerms,
    notificationFeatureResolved,
    handleNotificationResponse,
  ]);

  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId || !notificationFeatureEnabled) {
      pushRegistrationSyncedUserRef.current = null;
      return;
    }
    if (
      notificationInbox.data?.preference.push_enabled &&
      notificationInbox.data.preference.permission_status === "granted" &&
      pushRegistrationSyncedUserRef.current !== userId
    ) {
      pushRegistrationSyncedUserRef.current = userId;
      syncEnabledPushRegistration().catch((error) => {
        pushRegistrationSyncedUserRef.current = null;
        if (isBenignConnectivityError(error)) {
          log(
            "sync push registration skipped (offline)",
            { context: "sync push registration" },
            "warn",
          );
        } else {
          logError(error, { context: "sync push registration" });
        }
      });
    }
  }, [
    session?.user?.id,
    notificationFeatureEnabled,
    notificationInbox.data?.preference,
  ]);

  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId || !hasAcceptedCurrentTerms || !notificationFeatureEnabled) return;

    const refreshInbox = () => {
      void queryClientInstance.invalidateQueries({ queryKey: queryKeys.notificationRoot });
    };
    const unsubscribeReceived = subscribeToReceivedNotifications(refreshInbox);
    const unsubscribeToken = notificationInbox.data?.preference.push_enabled
      ? subscribeToPushTokenChanges(refreshInbox, (error) => {
        if (isBenignConnectivityError(error)) {
          log(
            "push token rotation skipped (offline)",
            { context: "push token rotation" },
            "warn",
          );
        } else {
          logError(error, { context: "push token rotation" });
        }
      })
      : () => {};
    const appStateSubscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;
      void queryClientInstance.invalidateQueries({
        predicate: (query) => query.isStale(),
      });
      refreshNotificationReads(userId)
        .catch((error) => logError(error, { context: "flush notification reads on foreground" }))
        .finally(refreshInbox);
    });

    return () => {
      unsubscribeReceived();
      unsubscribeToken();
      appStateSubscription.remove();
    };
  }, [
    hasAcceptedCurrentTerms,
    notificationFeatureEnabled,
    notificationInbox.data?.preference.push_enabled,
    queryClientInstance,
    session?.user?.id,
  ]);

  useEffect(() => {
    if (!notificationFeatureResolved || notificationFeatureEnabled) return;
    if (currentRoute === "notifications" || currentRoute === "notification-detail") {
      setCurrentRoute("groups");
      setSelectedNotificationId(null);
    }
    if (desktopNotificationRoute !== "closed") {
      setDesktopNotificationRoute("closed");
    }
  }, [
    currentRoute,
    desktopNotificationRoute,
    notificationFeatureEnabled,
    notificationFeatureResolved,
  ]);

  // Handle deep links: initial URL (cold start / web navigation) + url events.
  useEffect(() => {
    const handleUrl = async (url: string | null) => {
      if (__DEV__ && url) {
        log("dev deep link received", { url }, "debug");
      }
      // resolveDevPreview / applyDevPreview are __DEV__-gated: production web and
      // release builds ignore ?preview=crash-first (and siblings) entirely.
      const devPreview = resolveDevPreview(url, __DEV__);
      if (applyDevPreview(devPreview)) {
        log("dev preview applied", { devPreview }, "debug");
        if (devPreview === "crash") setDevForceCrash(true);
        if (devPreview === "crash-first") setDevCrashPreview("first");
        if (devPreview === "crash-repeat") setDevCrashPreview("repeat");
        if (devPreview === "crash-copied") setDevCrashPreview("copied");
        if (devPreview === "bill-dead") setDevBillPreview("dead");
        if (devPreview === "bill-offline") setDevBillPreview("offline");
        if (devPreview === "groups-phase1") setDevGroupsPhase1(true);
        if (devPreview === "groups-phase2") setDevGroupsPhase2(true);
        if (devPreview === "groups-phase3") setDevGroupsPhase3(true);
        if (devPreview === "default-split") setDevDefaultSplit(true);
        if (devPreview === "first-run") setDevFirstRun("group");
        if (devPreview === "first-run-expense") setDevFirstRun("expense");
        return;
      }
      const billToken = extractBillSplitToken(url);
      if (billToken) {
        closeFirstRun();
        setBillSplitToken(billToken);
        return;
      }
      if (isSentryDiagnosticUrl(url, SENTRY_DIAGNOSTICS_ENABLED)) {
        captureSentrySourceMapDiagnostic();
        return;
      }

      const token = extractInviteToken(url);
      if (token) {
        closeFirstRun();
        // Persist first, including for signed-in guests. The consumer reads the
        // latest auth state after cold-start capture and onboarding finish.
        const saved = await inviteHandoff.save(token);
        if (saved || isWebJoinShellActive()) captureAnalyticsEvent(ANALYTICS_EVENTS.INVITE_LINK_OPENED, {
          source: Platform.OS === "web" ? "web" : "deep_link",
        });
        setInviteRevision((revision) => revision + 1);
        // Keep the landing URL reloadable while the visitor installs the app.
        if (!isWebJoinShellActive()) clearJoinPathFromWebUrl();
        return;
      }

      if (isProfileDeepLink(url)) {
        if (session?.user?.id && hasAcceptedCurrentTerms) {
          closeFirstRun();
          setSelectedGroup(null);
          setStatsContext(null);
          setCurrentRoute("profile");
        } else if (!session?.user?.id) {
          await AsyncStorage.setItem(PENDING_PROFILE_DEEP_LINK_KEY, "1").catch(
            () => {}
          );
        }
        return;
      }

      const groupId = extractGroupDeepLinkId(url);
      if (!groupId) return;

      if (session?.user?.id && hasAcceptedCurrentTerms) {
        await openGroupDeepLink(groupId);
      } else {
        closeFirstRun();
        await AsyncStorage.setItem(PENDING_GROUP_DEEP_LINK_KEY, groupId).catch(
          () => {}
        );
      }
    };

    const subscription = Linking.addEventListener("url", (event) =>
      handleUrl(event.url).catch(() => {
        setBanner({ type: "error", message: "Couldn't save your invite. Open the invite link again to retry." });
      })
    );

    if (!initialUrlHandledRef.current) {
      initialUrlHandledRef.current = true;
      (async () => {
        try {
          let url = await Linking.getInitialURL();
          if (
            !url &&
            Platform.OS === "web" &&
            typeof window !== "undefined"
          ) {
            url = window.location.href;
          }
          await handleUrl(url);
          if (Platform.OS === "android") {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const restored = await inviteHandoff.restoreInstallReferrer(() =>
              Promise.race([
                getInstallReferrerAsync(),
                new Promise<string>((_, reject) => {
                  timer = setTimeout(() => reject(new Error("referrer timeout")), 3000);
                }),
              ]).finally(() => clearTimeout(timer)),
            );
            if (restored) {
              closeFirstRun();
              captureAnalyticsEvent(ANALYTICS_EVENTS.INVITE_LINK_OPENED, { source: "play_referrer" });
              setInviteRevision((revision) => revision + 1);
            }
          }
        } catch (err) {
          logError(err, { context: "deep link initial URL" });
        } finally {
          setInitialUrlProcessed(true);
        }
      })();
    }

    return () => subscription.remove();
  }, [
    session?.user?.id,
    hasAcceptedCurrentTerms,
    openGroupDeepLink,
    closeFirstRun,
  ]);

  // Provider-independent: Google, Apple, email, and same-id guest upgrades all
  // resume this intent. Wait for initial URL/referrer persistence before reading.
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId || !hasAcceptedCurrentTerms || !initialUrlProcessed) return;
    // URL updates can replace this effect while an RPC is in flight. Only an
    // identity change/unmount invalidates the result, not a duplicate URL event.
    const isCurrent = () => inviteMountedRef.current && inviteAuthRef.current?.id === userId
      && inviteAuthRef.current?.is_anonymous === user?.is_anonymous;
    // invite_claim on: the "Is that you?" step for a link made for one person.
    // Off: none of these are passed and the invite is redeemed as before.
    const claimStep = inviteClaim
      ? {
        claimEnabled: true,
        getClaimPreview: getInviteClaimPreviewRPC,
        askClaim: async (preview: Parameters<typeof inviteClaimViewModel>[0]) => {
          inviteClaimNamesRef.current = { person: preview.person_name, group: preview.group_name };
          captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_CLAIM_SHOWN, {});
          const answer = await inviteClaimPrompt.ask(inviteClaimViewModel(preview));
          if (isCurrent()) {
            if (answer === "not_me") captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_CLAIM_NOT_ME, {});
            if (answer === "later") captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_CLAIM_LATER, {});
          }
          return answer;
        },
        claim: async (token: string) => {
          try {
            return await claimInviteParticipantRPC(token);
          } catch (error) {
            if (inviteClaimRefusal(error).kind === "sign_in") {
              inviteClaimSignInRef.current = true;
              requestGuestSignIn(guestSignInCopy("join"));
            }
            throw error;
          }
        },
        onClaimed: (groupId: string) => {
          inviteClaimPrompt.settle();
          closeFirstRun();
          groupsListRefetchRef.current?.();
          setGroupRefreshTrigger((prev) => prev + 1);
          // Status chip, members list and People home all read from these.
          for (const queryKey of inviteClaimedQueryKeys(groupId)) {
            void queryClientInstance.invalidateQueries({ queryKey });
          }
          const names = inviteClaimNamesRef.current;
          setBanner({ type: "success", message: inviteClaimedMessage(names?.person, names?.group) });
          captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_CLAIMED, { group_id: groupId });
          captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.GROUP_JOINED,
            buildGroupJoinedProperties({ groupId, joinMethod: "invite_link" }));
          clearJoinPathFromWebUrl();
        },
      }
      : {};
    void inviteHandoff.consume({
      ...claimStep,
      // Wait for the feature setting before opening a join link. Nothing
      // waits when no invite is saved.
      claimSettingPending: inviteClaimSettingPending,
      ready: true,
      isGuest: user?.is_anonymous === true,
      isCurrent,
      requestSignIn: () => requestGuestSignIn(guestSignInCopy("join")),
      redeem: redeemGroupInviteLinkRPC,
      openGroup: async (groupId) => {
        const opened = await openGroupDeepLink(groupId, "transactions", null, isCurrent);
        if (!opened) throw new Error("Group unavailable");
      },
      onJoined: (status, groupId) => {
        if (inviteClaim) inviteClaimPrompt.settle();
        closeFirstRun();
        groupsListRefetchRef.current?.();
        setGroupRefreshTrigger((prev) => prev + 1);
        captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_AUTO_JOINED, {
          already_member: status === "already_member",
        });
        if (shouldCaptureGroupJoinedFromRedeem(status)) {
          captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.GROUP_JOINED,
            buildGroupJoinedProperties({ groupId, joinMethod: "invite_link" }));
        }
        clearJoinPathFromWebUrl();
      },
      onFailure: (failure) => {
        if (inviteClaim) {
          inviteClaimPrompt.settle();
          if (inviteClaimSignInRef.current) {
            // The sign-in prompt is already up; the invite stays saved.
            inviteClaimSignInRef.current = false;
            captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_JOIN_FAILED, {
              reason: failure.reason,
            });
            return;
          }
        }
        closeFirstRun();
        setSelectedGroup(null);
        setStatsContext(null);
        setCurrentRoute("groups");
        if (inviteClaim && (failure.reason === "expired" || failure.reason === "invalid")) {
          // One generic screen: expired, used, cancelled and unknown links look the same.
          inviteClaimPrompt.notice(INVITE_LINK_UNUSABLE);
        } else if (inviteClaim && failure.reason === "not_claimable") {
          inviteClaimPrompt.notice(inviteClaimRefusal("not_claimable"));
        } else if (inviteClaim && failure.reason === "already_member") {
          setBanner({ type: "error", message: inviteClaimRefusal("already_member").title });
        } else {
          setBanner({ type: "error", message: failure.message });
        }
        captureIdentifiedAnalyticsEvent(userId, ANALYTICS_EVENTS.INVITE_JOIN_FAILED, {
          reason: failure.reason,
        });
        if (failure.terminal) clearJoinPathFromWebUrl();
      },
    }).catch(() => {
      if (!isCurrent()) return;
      // Storage failures contain no safe analytics payload. Keep the URL/intent.
      setBanner({ type: "error", message: "Couldn't save your invite. Open the invite link again to retry." });
    }).finally(() => {
      if (inviteClaim) inviteClaimPrompt.settle();
    });
  }, [session?.user?.id, user?.is_anonymous, hasAcceptedCurrentTerms,
    initialUrlProcessed, inviteRevision, openGroupDeepLink, closeFirstRun, inviteClaim,
    inviteClaimSettingPending]);

  // A new account or signing out never inherits an open "Is that you?" step.
  useEffect(() => () => {
    inviteClaimPrompt.close();
  }, [session?.user?.id]);

  // Email invites are accepted server-side in handle_new_user() with no client
  // callback. After auth, attribute recent accepted email invitations once.
  useEffect(() => {
    const userId = session?.user?.id;
    const userEmail = session?.user?.email ?? user?.email;
    if (!userId || !userEmail || !hasAcceptedCurrentTerms) return;
    // Profile's first paint should not wait on the invitation scan.
    if (currentRoute === "profile" && !profileHomeReleased) return;
    if (emailInviteJoinsReportedForUserRef.current === userId) return;

    let cancelled = false;
    emailInviteJoinsReportedForUserRef.current = userId;

    (async () => {
      try {
        const [invitations, reportedRaw] = await Promise.all([
          fetchInvitationsForEmail(userEmail),
          AsyncStorage.getItem(REPORTED_EMAIL_INVITE_JOINS_KEY).catch(() => null),
        ]);
        if (cancelled) return;

        let reportedIds = new Set<string>();
        if (reportedRaw) {
          try {
            const parsed = JSON.parse(reportedRaw) as unknown;
            if (Array.isArray(parsed)) {
              reportedIds = new Set(
                parsed.filter((id): id is string => typeof id === "string"),
              );
            }
          } catch {
            reportedIds = new Set();
          }
        }

        const joins = selectRecentEmailInviteJoins(invitations, {
          userEmail,
          alreadyReportedIds: reportedIds,
        });
        if (joins.length === 0) return;

        const analyticsUserId = await resolveAnalyticsUserId();
        if (cancelled || !analyticsUserId) return;

        for (const invitation of joins) {
          captureIdentifiedAnalyticsEvent(
            analyticsUserId,
            ANALYTICS_EVENTS.GROUP_JOINED,
            buildGroupJoinedProperties({
              groupId: invitation.group_id,
              joinMethod: "email_invite",
            }),
          );
          reportedIds.add(invitation.id);
        }

        // Cap stored ids so the key cannot grow without bound across years.
        const trimmed = Array.from(reportedIds).slice(-100);
        await AsyncStorage.setItem(
          REPORTED_EMAIL_INVITE_JOINS_KEY,
          JSON.stringify(trimmed),
        ).catch(() => {});
      } catch (err) {
        // Allow a retry on the next mount if this pass failed.
        if (emailInviteJoinsReportedForUserRef.current === userId) {
          emailInviteJoinsReportedForUserRef.current = null;
        }
        logError(err, { context: "email invite group_joined attribution" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    session?.user?.id,
    session?.user?.email,
    user?.email,
    hasAcceptedCurrentTerms,
    currentRoute,
    profileHomeReleased,
    resolveAnalyticsUserId,
  ]);

  // After authentication and onboarding, open a profile link saved while logged out.
  useEffect(() => {
    if (!session?.user?.id || !hasAcceptedCurrentTerms) return;

    let cancelled = false;
    (async () => {
      try {
        const pending = await AsyncStorage.getItem(PENDING_PROFILE_DEEP_LINK_KEY);
        if (!pending || cancelled) return;
        await AsyncStorage.removeItem(PENDING_PROFILE_DEEP_LINK_KEY).catch(() => {});
        if (cancelled) return;
        closeFirstRun();
        setSelectedGroup(null);
        setStatsContext(null);
        setCurrentRoute("profile");
      } catch (err) {
        logError(err, { context: "pending profile deep link processing" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [session?.user?.id, hasAcceptedCurrentTerms, closeFirstRun]);

  // After authentication and onboarding, open any saved group deep link.
  useEffect(() => {
    if (!session?.user?.id || !hasAcceptedCurrentTerms) return;

    let cancelled = false;
    (async () => {
      try {
        const groupId = await AsyncStorage.getItem(PENDING_GROUP_DEEP_LINK_KEY);
        if (!groupId || cancelled) return;
        await openGroupDeepLink(groupId);
      } catch (err) {
        logError(err, { context: "pending group deep link processing" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [session?.user?.id, hasAcceptedCurrentTerms, openGroupDeepLink]);

  useEffect(() => {
    if (session) dismissWebAuthShell();
  }, [session]);

  useEffect(() => {
    if (session) dismissWebJoinShell();
  }, [session]);

  // The profile hero is the logged-in LCP element. Keep it while Profile is
  // the route; drop it when this visit is groups, signed out, or blocked.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (currentRoute !== "profile") {
      dismissWebProfileShell();
      return;
    }
    if (!loading && !session) {
      dismissWebProfileShell();
      return;
    }
    // A missing profile before the query settles is not a reason to remove the
    // hero. Doing that on the session-restore render hands LCP back to React.
    if (!session || profileLoading) return;
    if (profileError || (profile && needsTermsAcceptance(profile))) {
      dismissWebProfileShell();
    }
  }, [currentRoute, loading, session, profileLoading, profile, profileError]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const nextPath = webHistoryPathForRoute({
      route: currentRoute,
      appBase: getConfiguredWebAppPath() || "/app",
      pathname: window.location.pathname,
      search: window.location.search,
      hash: window.location.hash,
    });
    if (!nextPath) return;
    const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextPath === currentPath) return;
    window.history.replaceState({}, "", nextPath);
  }, [currentRoute]);

  // Debug routing / loading state to track "stuck on spinner" issues.
  // To avoid noisy duplicate breadcrumbs, only log when the state snapshot changes.
  useEffect(() => {
    const snapshot = JSON.stringify({
      currentRoute,
      hasSession: !!session,
      authLoading: loading,
      profileLoading,
      hasProfile: !!profile,
    });

    if (snapshot === lastLoggedStateRef.current) {
      return;
    }

    lastLoggedStateRef.current = snapshot;

    // Use debug level so these show up as low-priority breadcrumbs.
    log("[AppContent] State", JSON.parse(snapshot), "debug");
    setSentryRouteTag(currentRoute);
  }, [currentRoute, session, loading, profileLoading, profile]);

  // Custom router (no React Navigation): open an idle navigation transaction
  // so app-start, TTID, frames and fetch spans attach to a real screen span.
  useEffect(() => {
    recordSentryRouteNavigation(currentRoute);
  }, [currentRoute]);

  // Persist AppState transitions for next-launch WatchdogTermination triage.
  useEffect(() => {
    setSentryAppStateTag(AppState.currentState);
    const subscription = AppState.addEventListener("change", (nextState) => {
      setSentryAppStateTag(nextState);
      if (nextState === "active") {
        applySentryDeviceTriageContext();
      }
    });
    return () => subscription.remove();
  }, []);

  // Detect if auth is stuck in loading state for 15+ seconds
  useEffect(() => {
    // Clear any existing timeout
    if (stuckTimeoutRef.current) {
      clearTimeout(stuckTimeoutRef.current);
    }

    stuckTimeoutRef.current = setTimeout(() => {
      if (loading) {
        Sentry.captureMessage("Auth stuck in loading state for 15+ seconds", {
          level: "warning",
          tags: {
            issue: "auth_loading_stuck",
          },
          extra: {
            hasSession: !!session,
            hasUser: !!user,
            profileLoading,
            hasProfile: !!profile,
          },
        });
      }
    }, AUTH_TIMEOUTS.STUCK_LOADING_DETECTION);

    return () => {
      if (stuckTimeoutRef.current) {
        clearTimeout(stuckTimeoutRef.current);
      }
    };
  }, [loading, session, user, profileLoading, profile]);

  // Fetch selected group details via query when selectedGroup changes
  const { data: selectedGroupDetails, refetch: refetchSelectedGroup } =
    useGroupDetails(selectedGroup?.id ?? null);

  // Mutations (declare in the scope where used)
  const createGroupMutation = useCreateGroup(refetchSelectedGroup);
  const addMemberMutation = useAddMember(refetchSelectedGroup);
  const removeMemberMutation = useRemoveMember(refetchSelectedGroup);

  // Transaction mutations
  const onTransactionSuccess = () => {
    setCurrentRoute(transactionReturnRoute || "group-details");
    setEditingTransaction(null);
  };

  const createTx = useCreateTransaction();
  const updateTx = useUpdateTransaction();
  const deleteTx = useDeleteTransaction(onTransactionSuccess);

  // Reset navigation on logout, and on a login that did not open Profile.
  // A signed-in reload of /app/profile restores the session from null and must
  // stay on Profile. Sending that restore to Groups rewrites the URL to /app
  // and paints the Groups skeleton before the pending profile link returns.
  useEffect(() => {
    const hadSession = prevSessionRef.current !== null;
    const hasSession = session !== null;
    const previousUserId = prevSessionRef.current?.user.id;
    const currentUserId = session?.user.id;

    if (previousUserId && previousUserId !== currentUserId) {
      clearNotificationLocalState(previousUserId).catch((error) => {
        logError(error, { context: "clear notification state on logout" });
      });
    }

    if (
      routeAfterSessionChange({
        hadSession,
        hasSession,
        initialRoute: initialRouteRef.current,
      }) === "groups"
    ) {
      setCurrentRoute("groups");
      setSelectedGroup(null);
      setShowAddMember(false);
      setEditingTransaction(null);
    }

    prevSessionRef.current = session;
  }, [session]);

  // Lightweight screen analytics for the custom (non-React-Navigation) router.
  useEffect(() => {
    captureScreenView(currentRoute);
  }, [currentRoute]);

  const firstRunStartsNow = shouldStartFirstRunOnboarding({
    forceDevOverride: devForceFirstRun,
    phase: firstRunPhase,
    authLoading: loading,
    profileLoading,
    profileError: !!profileError,
    hasProfile: !!profile,
    needsTerms: !!profile && needsTermsAcceptance(profile),
    guestNameMissing: isGuestUser(user) && !profile?.full_name?.trim(),
    route: currentRoute,
    hasSelectedGroup: !!selectedGroup,
    hasBillSplitToken: !!billSplitToken,
    groupsLoaded: homeGroupsSuccess,
    groupsFetching: homeGroupsFetching,
    groupCount: homeGroups.length,
  });
  const hasExistingGroups =
    !devForceFirstRun && homeGroupsSuccess && homeGroups.length > 0;

  useEffect(() => {
    if (!currentUserId || firstRunPhaseRef.current !== "open") return;
    if (!firstRunStartsNow && !hasExistingGroups) return;

    // Saved before the user acts, so a crash cannot show the flow twice. Saved
    // for existing users too, so leaving every group later does not start it.
    void AsyncStorage.setItem(
      firstRunOnboardingSeenKey(currentUserId),
      "1",
    ).catch(() => {});
    if (!firstRunStartsNow) {
      closeFirstRun();
      return;
    }

    firstRunPhaseRef.current = "group";
    setFirstRun({ userId: currentUserId, phase: "group" });
    captureIdentifiedAnalyticsEvent(
      currentUserId,
      ANALYTICS_EVENTS.ONBOARDING_STEP_VIEWED,
      { step: "group" },
    );
    captureIdentifiedAnalyticsEvent(
      currentUserId,
      ANALYTICS_EVENTS.FIRST_RUN_ONBOARDING_SHOWN,
      firstRunOnboardingShownProperties({
        platform: Platform.OS,
        isGuest: isGuestUser(user),
      }),
    );
  }, [
    closeFirstRun,
    currentUserId,
    firstRunPhase,
    firstRunStartsNow,
    hasExistingGroups,
    user,
  ]);

  const handleFirstRunCreateGroup = async (groupData: {
    name: string;
    description?: string;
  }) => {
    const createdGroup = await createGroupMutation.mutate({
      ...groupData,
      analytics: { source: "first_run" },
    });

    // Skip, a link, or sign-out ended the flow while the request was in flight.
    // The group exists and shows up on Home; do not pull the user into it.
    if (authUserIdRef.current !== currentUserId || firstRunPhaseRef.current !== "group") return;
    if (!currentUserId || !createdGroup?.id) {
      closeFirstRun();
      return;
    }

    void prefetchGroupData(createdGroup.id).catch((err) =>
      logError(err, { context: "prefetchFirstRunGroupData", groupId: createdGroup.id }),
    );
    firstRunPhaseRef.current = "expense";
    setFirstRun({ userId: currentUserId, phase: "expense" });
    setSelectedGroup(createdGroup);
    setGroupInitialListMode("transactions");
    setGroupHistoryTitleShowsGroup(false);
    setHighlightedTransactionId(null);
    setStatsContext(null);
    setEditingTransaction(null);
    setTransactionReturnRoute("group-details");
    setTransactionFormDefaultCurrency(
      getGroupFormDefaultCurrency(queryClientInstance, createdGroup.id),
    );
    setCurrentRoute("transaction-form");
    captureIdentifiedAnalyticsEvent(
      currentUserId,
      ANALYTICS_EVENTS.ONBOARDING_STEP_COMPLETED,
      { step: "group" },
    );
    captureIdentifiedAnalyticsEvent(
      currentUserId,
      ANALYTICS_EVENTS.ONBOARDING_STEP_VIEWED,
      { step: "expense" },
    );
  };

  const skipFirstRun = (step: FirstRunStep) => {
    if (firstRunPhaseRef.current !== step) return;
    captureIdentifiedAnalyticsEvent(
      currentUserId,
      ANALYTICS_EVENTS.FIRST_RUN_ONBOARDING_SKIPPED,
      firstRunOnboardingSkippedProperties({ step, platform: Platform.OS }),
    );
    closeFirstRun();
  };

  const handleFirstRunSkipExpense = (via: "skip" | "back") => {
    skipFirstRun("expense");
    if (via === "skip") {
      goToGroups();
    } else {
      setCurrentRoute("group-details");
    }
  };

  const handleCreateGroup = async (groupData: {
    name: string;
    description?: string;
  }) => {
    const createdGroup = await createGroupMutation.mutate(groupData);
    // Refetch groups list to show the newly created group
    if (groupsListRefetchRef.current) {
      groupsListRefetchRef.current();
    }

    // After create, open the new group and Add people so the create flow
    // continues into inviting/adding members (#267).
    // Defer navigation so CreateGroupScreen can dismiss cleanly first.
    if (createdGroup?.id) {
      setTimeout(() => {
        setSelectedGroup(createdGroup);
        setGroupInitialListMode("transactions");
        setGroupHistoryTitleShowsGroup(false);
        setHighlightedTransactionId(null);
        setStatsContext(null);
        setCurrentRoute("group-details");
        setShowAddMember(true);
      }, 0);
    }
  };

  const handleGroupUpdated = React.useCallback(
    (updatedGroup: Group) => {
      setSelectedGroup((prev) => {
        if (prev && prev.id === updatedGroup.id) {
          return {
            ...prev,
            name: updatedGroup.name,
            description: updatedGroup.description,
            default_split_mode: updatedGroup.default_split_mode ?? prev.default_split_mode,
            default_split_weights: updatedGroup.default_split_weights ?? prev.default_split_weights,
          };
        }
        return prev;
      });
      if (groupsListRefetchRef.current) {
        groupsListRefetchRef.current();
      }
      void refetchSelectedGroup();
    },
    [refetchSelectedGroup],
  );

  const handleAddMember = async (person: {
    fullName?: string;
    email?: string | null;
    phone?: string | null;
    countryCode?: string | null;
    sourceParticipantId?: string;
  }) => {
    if (!selectedGroup) {
      throw new Error("Invalid request");
    }

    const result = await addMemberMutation.mutate({
      groupId: selectedGroup.id,
      fullName: person.fullName,
      email: person.email || null,
      phone: person.phone || null,
      countryCode: person.countryCode || null,
      sourceParticipantId: person.sourceParticipantId,
    });

    // Always trigger invitations refresh after adding a member
    // This handles both cases:
    // 1. Invitation was created (need to show it)
    // 2. Member was added directly (need to remove any pending invitation for that user)
    setInvitationsRefreshTrigger((prev) => prev + 1);
    // Trigger group refresh to update members list
    setGroupRefreshTrigger((prev) => prev + 1);
    return result;
  };

  const handleRemoveMember = async (userId: string) => {
    if (!selectedGroup) {
      throw new Error("Invalid request");
    }
    await removeMemberMutation.mutate({
      groupId: selectedGroup.id,
      userId,
    });
  };

  const handleGroupPress = (group: Group) => {
    setGroupDetailsOpenStartedAtMs(Date.now());
    const userId = session?.user?.id;
    if (userId) seedGroupOpenQueries(queryClientInstance, userId, group.id);
    prefetchGroupData(group.id).catch((err) =>
      logError(err, { context: "prefetchGroupData", groupId: group.id })
    );
    setSelectedGroup(group);
    setGroupInitialListMode("transactions");
    setGroupHistoryTitleShowsGroup(false);
    setHighlightedTransactionId(null);
    setCurrentRoute("group-details");
    setStatsContext(null);
    // Group details will be fetched via useGroupDetails hook
  };

  // people_home Groups tab (Design Q5): "Add the first bill" opens the group's
  // own add-expense form; back or save returns to the group.
  const openFirstBillForGroup = (group: Group) => {
    handleGroupPress(group);
    setEditingTransaction(null);
    setTransactionReturnRoute("group-details");
    setTransactionFormDefaultCurrency(
      getGroupFormDefaultCurrency(queryClientInstance, group.id),
    );
    setCurrentRoute("transaction-form");
  };

  const goToGroups = () => {
    setSelectedGroup(null);
    setStatsContext(null);
    setCurrentRoute("groups");
    setGroupRefreshTrigger((prev) => prev + 1);
  };

  const goToSettlements = () => {
    setSelectedGroup(null);
    setStatsContext(null);
    setCurrentRoute("settlements");
  };

  const handleSaveTransaction = async (transactionData: any) => {
    if (!selectedGroup) return;

    if (editingTransaction) {
      return updateTx.mutate({
        ...transactionData,
        id: editingTransaction.id,
        group_id: selectedGroup.id,
        currency: transactionData.currency || getDefaultCurrency(),
      });
    }

    const isFirstRunExpense = firstRunPhase === "expense";
    const createAnalytics =
      transactionData.analytics || isFirstRunExpense
        ? {
            ...transactionData.analytics,
            ...(isFirstRunExpense ? { source: "first_run" } : {}),
          }
        : undefined;
    const saved = await createTx.mutate({
      ...transactionData,
      group_id: selectedGroup.id,
      currency: transactionData.currency || getDefaultCurrency(),
      ...(createAnalytics ? { analytics: createAnalytics } : {}),
    });

    // Going Back during the save already reported a skip.
    if (
      isFirstRunExpense &&
      authUserIdRef.current === currentUserId &&
      firstRunPhaseRef.current === "expense"
    ) {
      closeFirstRun();
      captureIdentifiedAnalyticsEvent(
        currentUserId,
        ANALYTICS_EVENTS.ONBOARDING_STEP_COMPLETED,
        { step: "expense" },
      );
      captureIdentifiedAnalyticsEvent(
        currentUserId,
        ANALYTICS_EVENTS.FIRST_RUN_ONBOARDING_COMPLETED,
        firstRunOnboardingCompletedProperties({
          platform: Platform.OS,
          isGuest: isGuestUser(user),
        }),
      );
    }

    return saved;
  };

  // people_home Split: the existing expense form in its "pick a group" mode.
  const openGlobalExpense = () => {
    globalExpenseResultRef.current = null;
    fastPathAlreadySavedRef.current = null;
    setFastPathFallback(null);
    setFastPathSaved(null);
    setGlobalExpenseMode(peopleHome && splitFastPath ? "fast" : "form");
    setGlobalExpenseOpen(true);
  };

  const handleSaveGlobalTransaction = async (transactionData: any) => {
    if (!transactionData.group_id) return;
    const payload = {
      ...transactionData,
      currency: transactionData.currency || getDefaultCurrency(),
    };
    if (!fastPathFallback) {
      const saved = await createTx.mutate(payload);
      globalExpenseResultRef.current = { groupId: transactionData.group_id, summary: null };
      return saved;
    }
    // A failed fast-path bill: the same client_request_id, so a bill the
    // server already saved comes back instead of being saved twice.
    const { saved, alreadySaved } = await saveFastPathFallback(
      payload,
      fastPathFallback.clientRequestId,
      { storage: AsyncStorage, createExpense: (body) => createTx.mutate(body as any) },
    );
    if (alreadySaved) {
      globalExpenseResultRef.current = null;
      fastPathAlreadySavedRef.current = fastPathFallback.ifAlreadySaved ?? null;
      void queryClientInstance.invalidateQueries({ queryKey: queryKeys.groups });
    } else {
      globalExpenseResultRef.current = { groupId: transactionData.group_id, summary: null };
    }
    return saved;
  };

  const openFastPathLedgerForDraft = (draft: FastPathDraft) =>
    openFastPathLedger(draft.others, {
      viewerUserId: currentUserId ?? "",
      openDirect: createOrGetDirectGroup,
      openOneoff: (people) => createOneoffGroup(supabase, people),
      fetchParticipants,
    });

  const handleFastPathSaved = (result: FastPathSavedResult) => {
    setGlobalExpenseOpen(false);
    setGlobalExpenseMode("form");
    setFastPathSaved(result);
    void queryClientInstance.invalidateQueries({ queryKey: queryKeys.groups });
  };

  const keepFastPathAsGroup = async (groupId: string, name: string) => {
    try {
      await promoteOneoffGroup(supabase, groupId, name);
    } catch (error) {
      throw new Error(promoteErrorMessage(error));
    }
    void queryClientInstance.invalidateQueries({ queryKey: queryKeys.groups });
  };

  const closeGlobalExpense = () => {
    setGlobalExpenseOpen(false);
    const alreadySaved = fastPathAlreadySavedRef.current;
    fastPathAlreadySavedRef.current = null;
    // Only the people_home Split fast path sets this.
    if (peopleHome && alreadySaved) {
      handleFastPathSaved(alreadySaved);
      selectPeopleTab("people");
      return;
    }
    const result = globalExpenseResultRef.current;
    globalExpenseResultRef.current = null;
    if (!result) return;
    // Save returns to the group with the short "who owes whom" message.
    const group = homeGroups.find((item) => item.id === result.groupId);
    if (!group) return;
    handleGroupPress(group);
    if (result.summary) {
      setExpenseSavedFeedback({ groupId: group.id, summary: result.summary });
    }
  };

  const selectPeopleTab = (tab: PeopleShellTab) => {
    setPeopleTab(tab);
    goToGroups();
  };

  const peopleShellHeaderRight = (
    <ProfileAvatarButton onPress={() => setCurrentRoute("profile")} />
  );

  const renderPeopleShellNav = (
    activeTab: PeopleShellTab | null,
    options: { split?: boolean; disabled?: boolean; overlay?: boolean } = {},
  ) => {
    const peopleBadge = peopleTabBadge;
    return (
      <FloatingNavBar
        activeTab={activeTab}
        onTabPress={selectPeopleTab}
        onSplitPress={options.split === false ? undefined : openGlobalExpense}
        disabled={options.disabled}
        overlay={options.overlay}
        onHeightChange={options.overlay ? setPeopleNavHeight : undefined}
        badges={peopleBadge > 0 ? { people: peopleBadge } : undefined}
      />
    );
  };

  const peopleShellExpenseForm = globalExpenseOpen ? (
    <ExpenseFormOverlay backgroundColor={theme.colors.background}>
      {globalExpenseMode === "fast" && currentUserId ? (
        <SplitFastPathScreen
          viewerUserId={currentUserId}
          defaultCurrency={getDefaultCurrency()}
          storage={AsyncStorage}
          openLedger={openFastPathLedgerForDraft}
          createExpense={(payload) => createTx.mutate(payload as any)}
          onClose={closeGlobalExpense}
          onSaved={(result) => {
            handleFastPathSaved(result);
            selectPeopleTab("people");
          }}
          onPickGroup={(prefill) => {
            setFastPathFallback(prefill);
            setGlobalExpenseMode("form");
          }}
        />
      ) : (
        <TransactionFormScreen
          onSave={handleSaveGlobalTransaction}
          onExpenseSaved={(summary) => {
            if (globalExpenseResultRef.current) {
              globalExpenseResultRef.current.summary = summary;
            }
          }}
          onDismiss={closeGlobalExpense}
          initialDraft={fastPathFallback ?? undefined}
        />
      )}
    </ExpenseFormOverlay>
  ) : null;

  const handleDeleteTransaction = async () => {
    if (!editingTransaction || !selectedGroup) return;
    await deleteTx.mutate({
      id: editingTransaction.id,
      group_id: selectedGroup.id,
    });
  };

  const desktopNotificationPanel = usesDesktopNotificationPanel && notificationFeatureEnabled ? (
    <NotificationsPanel
      visible={desktopNotificationRoute !== "closed"}
      onDismiss={() => setDesktopNotificationRoute("closed")}
    >
      {desktopNotificationRoute === "detail" && selectedNotificationId ? (
        <NotificationDetailScreen
          notificationId={selectedNotificationId}
          onBack={() => setDesktopNotificationRoute("list")}
          onViewGroup={(group, showActivity, transactionId) => {
            setDesktopNotificationRoute("closed");
            return openNotificationGroup(
              group,
              showActivity ? "activity" : "transactions",
              showActivity ? null : transactionId,
            );
          }}
        />
      ) : (
        <NotificationsScreen
          onBack={() => setDesktopNotificationRoute("closed")}
          isActive={desktopNotificationRoute === "list"}
          onOpenNotification={(notification) => {
            setSelectedNotificationId(notification.id);
            setDesktopNotificationRoute("detail");
          }}
          onViewGroups={() => {
            setDesktopNotificationRoute("closed");
            setSelectedGroup(null);
            setCurrentRoute("groups");
          }}
        />
      )}
    </NotificationsPanel>
  ) : null;

  const previewParam =
    Platform.OS === "web" && typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("preview")
      : null;
  const showCurrencyMergePreview = previewParam === "currency-merge";
  const showPeopleSettlementsPreview = previewParam === "people-settlements";
  const showTodayRefinedPreview = previewParam === "today-refined";
  const showHomePolishPreview = previewParam === "home-polish";
  const showDenseCardsPreview = previewParam === "dense-cards";
  const showSettleUpPreview = previewParam === "settle-up";
  const showBalanceBreakdownPreview = previewParam === "balance-breakdown";
  const showMultiPayerPreview = previewParam === "multi-payer";

  if (showCurrencyMergePreview) {
    return (
      <>
        <CurrencyMergePreviewScreen onBack={() => setCurrentRoute("groups")} />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (showPeopleSettlementsPreview) {
    return (
      <>
        <AllSettlementsScreen preview />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (showTodayRefinedPreview) {
    return (
      <>
        <TodayRefinedPreviewScreen />
        <StatusBar style="dark" />
      </>
    );
  }

  if (showHomePolishPreview) {
    return (
      <>
        <HomePolishPreviewScreen />
        <StatusBar style="dark" />
      </>
    );
  }

  if (showDenseCardsPreview) {
    const href = Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : "";
    const dark = /(?:colorScheme|theme)=dark/i.test(href);
    return (
      <>
        <DenseCardsPreviewScreen frame={readDenseCardsFrame(href)} />
        <StatusBar style={dark ? "light" : "dark"} />
      </>
    );
  }

  if (showSettleUpPreview) {
    const href = Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : "";
    const dark = /(?:colorScheme|theme)=dark/i.test(href);
    return (
      <>
        <SettleUpPreviewScreen frame={readSettleUpFrame(href)} />
        <StatusBar style={dark ? "light" : "dark"} />
      </>
    );
  }

  if (__DEV__ && showMultiPayerPreview) {
    const href = Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : "";
    const dark = /(?:colorScheme|theme)=dark/i.test(href);
    return (
      <>
        <MultiPayerPreviewScreen shot={readMultiPayerShot(href)} />
        <StatusBar style={dark ? "light" : "dark"} />
      </>
    );
  }

  if (showBalanceBreakdownPreview) {
    const href = Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : "";
    const dark = /[?&]theme=dark/.test(href);
    return (
      <>
        <BalanceBreakdownPreviewScreen
          shot={readBalanceBreakdownShot(href)}
          dark={dark}
        />
        <StatusBar style={dark ? "light" : "dark"} />
      </>
    );
  }

  if (__DEV__ && previewParam === "invite-prompt") {
    return <InvitePromptPreviewScreen />;
  }

  if (__DEV__ && previewParam === "quick-settle") {
    const href = Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : "";
    return (
      <QuickSettlePreviewScreen
        shot={readQuickSettleShot(href)}
        dark={/[?&]theme=dark/.test(href)}
      />
    );
  }

  if (
    previewParam === "guest-mode"
    && (__DEV__ || process.env.EXPO_PUBLIC_GUEST_MODE === "true")
  ) {
    const frame = Platform.OS === "web" && typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("frame")
      : null;
    return <GuestModePreviewScreen frame={frame} />;
  }

  if (__DEV__ && previewParam === "groups-phase3") {
    return (
      <GroupsPhase3PreviewScreen
        shot={readGroupsPhase3Shot(
          Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
        )}
      />
    );
  }

  if (__DEV__ && previewParam === "groups-phase2") {
    return (
      <GroupsPhase2PreviewScreen
        shot={readGroupsPhase2Shot(
          Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
        )}
      />
    );
  }

  if (__DEV__ && previewParam === "group-export") {
    const shot = readGroupExportShot(
      Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
    );
    return <GroupExportPreviewScreen key={`group-export-${shot}`} shot={shot} />;
  }

  if (
    __DEV__ &&
    (devFirstRun || previewParam === "first-run" || previewParam === "first-run-expense")
  ) {
    const step =
      devFirstRun ?? (previewParam === "first-run-expense" ? "expense" : "group");
    return (
      <>
        <FirstRunPreviewScreen key={`first-run-${step}`} step={step} />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (__DEV__ && (previewParam === "default-split" || devDefaultSplit)) {
    const shot = readDefaultSplitShot(
      Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
    );
    return (
      <DefaultSplitPreviewScreen key={`default-split-${shot}`} shot={shot} />
    );
  }

  if (__DEV__ && previewParam === "groups-phase1") {
    return (
      <GroupsPhase1PreviewScreen
        shot={readGroupsPhase1Shot(
          Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
        )}
      />
    );
  }

  // Render-time throw so the root ErrorBoundary paints CrashErrorFallback.
  // Stripped from production builds via the __DEV__ gate (never ships).
  if (__DEV__ && devForceCrash) {
    throw new Error("SharedMoney __DEV__ crash trigger");
  }

  // __DEV__ crash-screen previews for simulator screenshots (no throw needed).
  if (__DEV__ && devCrashPreview) {
    const preview =
      devCrashPreview === "first"
        ? { supportReferenceId: null as string | null }
        : {
            supportReferenceId: DEV_CRASH_PREVIEW_ID,
            copiedVisible: devCrashPreview === "copied",
          };
    return (
      <CrashErrorFallback
        error={new Error("SharedMoney __DEV__ crash preview")}
        resetErrorBoundary={() => setDevCrashPreview(null)}
        preview={preview}
      />
    );
  }

  const dismissBillLinkToHome = () => {
    // Cold-start deep links have no in-app back stack — always land on Home
    // (groups) or sign-in when logged out, never a blank stack / app exit.
    setBillSplitToken(null);
    setDevBillPreview(null);
    setCurrentRoute("groups");
    setSelectedGroup(null);
    clearJoinPathFromWebUrl();
  };

  if (__DEV__ && devGroupsPhase3) {
    const shot = readGroupsPhase3Shot(
      Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
    );
    return (
      <GroupsPhase3PreviewScreen key={`groups-phase3-${shot}`} shot={shot} />
    );
  }

  if (__DEV__ && devGroupsPhase2) {
    const shot = readGroupsPhase2Shot(
      Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
    );
    return (
      <GroupsPhase2PreviewScreen key={`groups-phase2-${shot}`} shot={shot} />
    );
  }

  if (__DEV__ && devGroupsPhase1) {
    const shot = readGroupsPhase1Shot(
      Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null,
    );
    return (
      <GroupsPhase1PreviewScreen key={`groups-phase1-${shot}`} shot={shot} />
    );
  }

  // __DEV__ bill-link empty states for simulator screenshots (no network needed).
  if (__DEV__ && devBillPreview) {
    return (
      <SplitBillScreen
        key={`dev-bill-${devBillPreview}`}
        token={"f".repeat(64)}
        forceStatus={devBillPreview}
        presentation="root"
        onDismiss={dismissBillLinkToHome}
      />
    );
  }

  // Bill links are session acknowledgements, independent of group/auth gates.
  // presentation="root": cold-start / deep-link entry — Back goes Home, not Modal-pop.
  if (billSplitToken) {
    return (
      <SplitBillScreen
        key={billSplitToken}
        token={billSplitToken}
        presentation="root"
        onDismiss={dismissBillLinkToHome}
      />
    );
  }

  // Groups keeps its skeleton through auth. A signed-in Profile URL paints the
  // real screen instead, so the settings rows are not waiting on /groups.
  const startupChrome = resolveAppStartupChrome({
    route: currentRoute,
    authLoading: loading,
    hasSession: !!session,
    profileLoading,
    profileShellActive: Platform.OS === "web" && isWebProfileShellActive(),
    profileFailed: !!profileError,
    needsTerms: !!profile && needsTermsAcceptance(profile),
    hasProfile: !!profile,
    flagsPending: !!session && !flagsBoot.ready,
    peopleShell: session && flagsBoot.ready ? peopleHome : flagsBoot.predictedPeopleHome,
  });
  if (
    startupChrome === "groups-skeleton" ||
    startupChrome === "profile-skeleton" ||
    startupChrome === "spinner"
  ) {
    if (startupChrome === "groups-skeleton") {
      return (
        <>
          <GroupsHomeSkeleton />
          <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <BottomNavBar currentRoute="groups" onGroupsPress={() => {}}
              onSettlementsPress={() => {}} onProfilePress={() => {}} onLogoutPress={() => {}} />
          </View>
          <StatusBar style={theme.dark ? "light" : "dark"} />
        </>
      );
    }
    if (startupChrome === "profile-skeleton") {
      return (
        <>
          <ProfileBootSkeleton />
          <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <BottomNavBar currentRoute="profile" onGroupsPress={() => {}}
              onSettlementsPress={() => {}} onProfilePress={() => {}} onLogoutPress={() => {}} />
          </View>
          <StatusBar style={theme.dark ? "light" : "dark"} />
        </>
      );
    }
    return (
      <View
        style={[
          styles.centerContainer,
          { backgroundColor: theme.colors.background },
        ]}
      >
        <ActivityIndicator size="large" />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </View>
    );
  }

  if (startupChrome === "auth") {
    // Join links land here directly: the token is already stashed and will
    // be redeemed right after sign-in/sign-up (no preview step).
    return (
      <>
        <AuthScreen
          isSignUp={isSignUp}
          onToggleMode={() => setIsSignUp(!isSignUp)}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (startupChrome === "account-error") {
    return (
      <View
        style={[
          styles.centerContainer,
          { backgroundColor: theme.colors.background },
        ]}
      >
        <RNText style={{ color: theme.colors.onBackground }}>
          We couldn't load your account setup.
        </RNText>
        <Button onPress={() => void refetchProfile()}>Try again</Button>
        <Button mode="text" onPress={() => void signOut()}>
          Sign out
        </Button>
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </View>
    );
  }

  if (
    isGuestUser(user)
    && profile
    && (!profile.full_name?.trim() || needsTermsAcceptance(profile))
  ) {
    return (
      <>
        <GuestNameScreen />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (startupChrome === "terms") {
    return (
      <>
        <TermsAcceptanceScreen />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (currentRoute === "notifications" && notificationFeatureEnabled) {
    return (
      <>
        <NotificationsScreen
          onBack={() => setCurrentRoute("groups")}
          onOpenNotification={(notification) => {
            setSelectedNotificationId(notification.id);
            setCurrentRoute("notification-detail");
          }}
          onViewGroups={() => {
            setSelectedGroup(null);
            setCurrentRoute("groups");
          }}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (
    currentRoute === "notification-detail" &&
    selectedNotificationId &&
    notificationFeatureEnabled
  ) {
    return (
      <>
        <NotificationDetailScreen
          notificationId={selectedNotificationId}
          onBack={() => setCurrentRoute("notifications")}
          onViewGroup={(group, showActivity, transactionId) => {
            return openNotificationGroup(
              group,
              showActivity ? "activity" : "transactions",
              showActivity ? null : transactionId,
            );
          }}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  // Show profile screen
  if (currentRoute === "currency-merge-preview") {
    return (
      <>
        <CurrencyMergePreviewScreen
          onBack={() => setCurrentRoute("profile")}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (currentRoute === "settlements" && peopleHome) {
    return (
      <View style={styles.container}>
        {/* Pushed screen with a back arrow: no floating nav or Split (Design Q3). */}
        <AllSettlementsScreen onOpenGroup={handleGroupPress} onBack={goToGroups} />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </View>
    );
  }

  if (currentRoute === "person" && peopleHome && personRoute) {
    const openPersonGroup = (groupId: string) => {
      const group = homeGroups.find((item) => item.id === groupId);
      // A stale list falls back to the Groups tab instead of a dead tap.
      if (group) handleGroupPress(group);
      else selectPeopleTab("groups");
    };
    return (
      <View style={styles.container}>
        <PersonScreen
          key={personRoute.key}
          personKey={personRoute.key}
          fallbackName={personRoute.name}
          onBack={goToGroups}
          onOpenGroup={openPersonGroup}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </View>
    );
  }

  if (currentRoute === "settlements") {
    return (
      <>
        <AllSettlementsScreen onOpenGroup={handleGroupPress} />
        <BottomNavBar
          currentRoute={currentRoute}
          onGroupsPress={goToGroups}
          onSettlementsPress={goToSettlements}
          onProfilePress={() => setCurrentRoute("profile")}
          onLogoutPress={signOut}
          settlementsCount={peopleSettlements.summary.personCount}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (currentRoute === "profile" && peopleHome) {
    return (
      <View style={styles.container}>
        <ProfileSetupScreen
          onComplete={() => {
            refetchProfile();
            setCurrentRoute("groups");
            setGroupRefreshTrigger((prev) => prev + 1);
          }}
          onOpenCurrencyPreview={() => setCurrentRoute("currency-merge-preview")}
        />
        {renderPeopleShellNav(null)}
        {peopleShellExpenseForm}
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </View>
    );
  }

  if (currentRoute === "profile") {
    return (
      <>
        <ProfileSetupScreen
          onComplete={() => {
            refetchProfile();
            setCurrentRoute("groups");
            setGroupRefreshTrigger((prev) => prev + 1);
          }}
          onOpenCurrencyPreview={() => setCurrentRoute("currency-merge-preview")}
        />
        <BottomNavBar
          currentRoute={currentRoute}
          onGroupsPress={goToGroups}
          onSettlementsPress={goToSettlements}
          onProfilePress={() => {
            setCurrentRoute("profile");
          }}
          onLogoutPress={signOut}
          settlementsCount={peopleSettlements.summary.personCount}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  // Show Splitwise import screen
  if (currentRoute === "splitwise-import" && selectedGroup) {
    return (
      <>
        <SplitwiseImportScreen
          groupId={selectedGroup.id}
          groupName={selectedGroup.name}
          onBack={() => setCurrentRoute("group-details")}
          onDone={() => setCurrentRoute("group-details")}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (currentRoute === "group-stats" && statsContext) {
    return (
      <>
        <GroupStatsScreen
          groupId={statsContext.groupId}
          mode={statsContext.mode}
          onBack={() => {
            setStatsContext(null);
            setCurrentRoute(selectedGroup ? "group-details" : "groups");
          }}
          onEditTransaction={(transaction) => {
            setEditingTransaction(transaction);
            setTransactionReturnRoute("group-stats");
            setCurrentRoute("transaction-form");
          }}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  // Show group details. Keep the screen mounted while a transaction is open so
  // going back lands on the same row instead of the top of the group.
  if (selectedGroup && shouldKeepGroupDetailsMounted(currentRoute)) {
    // Use fetched group details if available, otherwise use selectedGroup as initial data
    // GroupDetailsScreen will handle loading state while fetching full details
    // Missing members means unknown; a real empty array means known zero.
    const groupToDisplay: GroupWithMembers = selectedGroupDetails || selectedGroup;
    const transactionFormVisible = isTransactionFormCoveringGroupDetails(currentRoute);

    return (
      <>
        <View style={styles.container} collapsable={false}>
          <View
            style={styles.container}
            pointerEvents={transactionFormVisible ? "none" : "auto"}
            accessibilityElementsHidden={transactionFormVisible}
            importantForAccessibility={
              transactionFormVisible ? "no-hide-descendants" : "auto"
            }
            collapsable={false}
          >
            <GroupDetailsScreen
              group={groupToDisplay}
              openStartedAtMs={groupDetailsOpenStartedAtMs ?? undefined}
              openSettleOnMount={pendingSettleGroupId === groupToDisplay.id}
              onSettleOpened={() => setPendingSettleGroupId(null)}
              refreshTrigger={invitationsRefreshTrigger}
              groupRefreshTrigger={groupRefreshTrigger}
              captureHardwareBack={!transactionFormVisible}
              expenseSavedSummary={!transactionFormVisible && expenseSavedFeedback?.groupId === groupToDisplay.id
                ? expenseSavedFeedback.summary : null}
              onExpenseSavedDismiss={() => setExpenseSavedFeedback(null)}
              onBack={() => {
                setSelectedGroup(null);
                setCurrentRoute("groups");
                setStatsContext(null);
                setGroupRefreshTrigger((prev) => prev + 1);
              }}
              onAddMember={() => setShowAddMember(true)}
              onRemoveMember={async (userId: string) => {
                await handleRemoveMember(userId);
              }}
              onLeaveGroup={() => {
                setSelectedGroup(null);
                setCurrentRoute("groups");
                setStatsContext(null);
                setGroupRefreshTrigger((prev) => prev + 1);
              }}
              onGroupUpdated={handleGroupUpdated}
              onAddTransaction={() => {
                setEditingTransaction(null);
                setTransactionReturnRoute("group-details");
                if (groupToDisplay.id) {
                  setTransactionFormDefaultCurrency(
                    getGroupFormDefaultCurrency(queryClientInstance, groupToDisplay.id)
                  );
                } else {
                  setTransactionFormDefaultCurrency(getDefaultCurrency());
                }
                setCurrentRoute("transaction-form");
              }}
              onEditTransaction={(transaction) => {
                setEditingTransaction(transaction);
                setTransactionReturnRoute("group-details");
                setCurrentRoute("transaction-form");
              }}
              onImportSplitwise={() => {
                setCurrentRoute("splitwise-import");
              }}
              onStatsPress={(mode) => {
                if (!groupToDisplay.id) return;
                setStatsContext({ groupId: groupToDisplay.id, mode });
                setCurrentRoute("group-stats");
              }}
              initialListMode={groupInitialListMode}
              historyTitleShowsGroup={groupHistoryTitleShowsGroup}
              highlightedTransactionId={highlightedTransactionId}
              onHighlightedTransactionShown={handleTransactionHighlightShown}
            />
            {peopleHome ? (
              // Pushed screen with a back arrow: no floating nav or Split (Design Q3).
              null
            ) : (
              <BottomNavBar
                currentRoute="group-details"
                onGroupsPress={goToGroups}
                onSettlementsPress={goToSettlements}
                onLogoutPress={signOut}
                onProfilePress={() => setCurrentRoute("profile")}
                settlementsCount={peopleSettlements.summary.personCount}
              />
            )}
            {showAddMember && selectedGroup && (
              <AddMemberScreen
                visible={showAddMember}
                groupId={selectedGroup.id}
                groupName={selectedGroup.name}
                onAddMember={async (person) => {
                  const result = await handleAddMember(person);
                  // Don't close modal automatically - let AddMemberScreen handle it
                  return result;
                }}
                onDismiss={() => {
                  setShowAddMember(false);
                }}
              />
            )}
            {desktopNotificationPanel}
          </View>
          {transactionFormVisible && (
            <ExpenseFormOverlay backgroundColor={theme.colors.background}>
              <TransactionFormScreen
                transaction={editingTransaction}
                onSave={handleSaveTransaction}
                onExpenseSaved={(summary) => {
                  if ((transactionReturnRoute || "group-details") === "group-details") {
                    setExpenseSavedFeedback({ groupId: selectedGroup.id, summary });
                  }
                }}
                onDismiss={() => {
                  setCurrentRoute(transactionReturnRoute || "group-details");
                  setEditingTransaction(null);
                }}
                onDelete={editingTransaction ? handleDeleteTransaction : undefined}
                defaultCurrency={transactionFormDefaultCurrency}
                groupId={selectedGroup.id}
                groupName={selectedGroup.name}
                onSkipFirstRun={
                  firstRunPhase === "expense" ? handleFirstRunSkipExpense : undefined
                }
              />
            </ExpenseFormOverlay>
          )}
        </View>
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  // firstRunStartsNow covers the commit before the phase is stored, so the empty
  // Home never paints in between.
  if (firstRunPhase === "group" || firstRunStartsNow) {
    return (
      <>
        <CreateGroupScreen
          visible
          firstRun
          onCreateGroup={handleFirstRunCreateGroup}
          onDismiss={() => skipFirstRun("group")}
        />
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  // A user with no groups waits for the storage answer instead of seeing the
  // empty Home flash first. watchFirstRunCheck bounds the wait.
  const holdingHomeForFirstRunCheck =
    firstRunPhase === null &&
    currentRoute === "groups" &&
    homeGroupsSuccess &&
    !homeGroupsFetching &&
    homeGroups.length === 0;

  if (holdingHomeForFirstRunCheck) {
    return (
      <>
        <GroupsHomeSkeleton />
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {peopleHome ? (
            renderPeopleShellNav(peopleTab, { split: false, disabled: true })
          ) : (
            <BottomNavBar
              currentRoute="groups"
              onGroupsPress={() => {}}
              onSettlementsPress={() => {}}
              onProfilePress={() => {}}
              onLogoutPress={() => {}}
            />
          )}
        </View>
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </>
    );
  }

  if (peopleHome) {
    const notificationsInHeader = notificationFeatureEnabled && !isGuestUser(user);
    // The nav floats over these tabs; each list pads by nav height + 16.
    const shellListPadding = floatingNavListClearance(peopleNavHeight);
    const peopleHeaderRight = (
      <>
        {notificationsInHeader ? (
          <NotificationBell
            unreadCount={notificationInbox.data?.unread_count ?? 0}
            onPress={openNotifications}
          />
        ) : null}
        {peopleShellHeaderRight}
      </>
    );
    return (
      <View style={styles.container}>
        {peopleTab === "people" ? (
          <PeopleHomeScreen
            headerRight={peopleHeaderRight}
            listBottomPadding={shellListPadding}
            onSettleUp={goToSettlements}
            onSplitPress={openGlobalExpense}
            onCreateGroup={handleCreateGroup}
            onOpenGroup={(groupId) => {
              const group = homeGroups.find((item) => item.id === groupId);
              // A stale list falls back to the Groups tab instead of a dead tap.
              if (group) handleGroupPress(group);
              else selectPeopleTab("groups");
            }}
            onOpenPerson={(person) => {
              setPersonRoute({ key: person.key, name: person.displayName });
              setCurrentRoute("person");
            }}
          />
        ) : peopleTab === "activity" ? (
          <PeopleActivityScreen
            headerRight={peopleHeaderRight}
            listBottomPadding={shellListPadding}
            kind={activityKind}
            onKindChange={(kind) => {
              activityScrollOffsetRef.current = 0;
              setActivityKind(kind);
            }}
            initialScrollOffset={activityScrollOffsetRef.current}
            onScrollOffsetChange={(offset) => {
              activityScrollOffsetRef.current = offset;
            }}
            onSplitPress={openGlobalExpense}
            onOpenGroupActivity={(groupId) => {
              const group = homeGroups.find((item) => item.id === groupId);
              // A stale list falls back to the Groups tab instead of a dead tap.
              if (!group) {
                selectPeopleTab("groups");
                return;
              }
              handleGroupPress(group);
              setGroupInitialListMode("activity");
              setGroupHistoryTitleShowsGroup(true);
            }}
          />
        ) : (
          <GroupsListScreen
            onGroupPress={handleGroupPress}
            onCreateGroup={handleCreateGroup}
            onRefetchReady={(refetch: () => Promise<void>) => {
              groupsListRefetchRef.current = refetch;
            }}
            refetchTrigger={groupRefreshTrigger}
            onNotificationsPress={openNotifications}
            homeLoadStartedAtMs={homeLoadClockRef.current.startedAtMs}
            homeSawInitialLoading={sawHomeInitialLoadingRef.current}
            headerAccessory={peopleShellHeaderRight}
            peopleShell
            listBottomPadding={shellListPadding}
            onSettleUp={goToSettlements}
            onAddFirstBill={openFirstBillForGroup}
          />
        )}
        <InAppBanner notice={banner} onDismiss={dismissBanner} />
        {desktopNotificationPanel}
        {/* The empty People screen has its own Split button (02-people-empty). */}
        {renderPeopleShellNav(peopleTab, {
          split: !(peopleTab === "people" && homeGroupsSuccess && !hasActivePeopleGroups(homeGroups)),
          overlay: true,
        })}
        {peopleShellExpenseForm}
        {fastPathSaved && peopleTab === "people" ? (
          <FastPathSavedNotice
            message={fastPathSaved.message}
            ledgerKind={fastPathSaved.ledger.kind}
            autoName={fastPathSaved.autoName}
            onKeep={(name) => keepFastPathAsGroup(fastPathSaved.ledger.groupId, name)}
            onDismiss={() => setFastPathSaved(null)}
            bottomInset={shellListPadding}
          />
        ) : null}
        <StatusBar style={theme.dark ? "light" : "dark"} />
      </View>
    );
  }

  // Show groups list (with bottom nav)
  return (
    <>
      <GroupsListScreen
        onGroupPress={handleGroupPress}
        onCreateGroup={handleCreateGroup}
        onRefetchReady={(refetch: () => Promise<void>) => {
          groupsListRefetchRef.current = refetch;
        }}
        refetchTrigger={groupRefreshTrigger}
        onNotificationsPress={openNotifications}
        homeLoadStartedAtMs={homeLoadClockRef.current.startedAtMs}
        homeSawInitialLoading={sawHomeInitialLoadingRef.current}
      />
      <InAppBanner notice={banner} onDismiss={dismissBanner} />
      {desktopNotificationPanel}
      <BottomNavBar
        currentRoute={currentRoute}
        onGroupsPress={goToGroups}
        onSettlementsPress={goToSettlements}
        onProfilePress={() => setCurrentRoute("profile")}
        onLogoutPress={signOut}
        settlementsCount={peopleSettlements.summary.personCount}
      />
      <StatusBar style={theme.dark ? "light" : "dark"} />
    </>
  );
}

// Cleared crash UI — never show raw errors/stacks to users (Sentry still gets them).
function ErrorFallback({
  error,
  resetErrorBoundary,
}: {
  error: unknown;
  resetErrorBoundary: () => void;
}) {
  return (
    <CrashErrorFallback
      error={error}
      resetErrorBoundary={resetErrorBoundary}
    />
  );
}

// Initialize Sentry once at app startup. Guard against missing DSN so we
// fail safely in development and avoid noisy misconfiguration in production.
if (!process.env.EXPO_PUBLIC_SENTRY_DSN) {
  if (__DEV__) {
    // eslint-disable-next-line no-console
    console.warn(
      "[Sentry] EXPO_PUBLIC_SENTRY_DSN is not set; Sentry will not be initialized."
    );
  }
} else {
  const replayRates = resolveSentryReplaySampleRates({
    platform: Platform.OS,
  });

  Sentry.init({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,

    // Explicit environment so dev vs prod are separated in Sentry
    environment:
      process.env.EXPO_PUBLIC_SENTRY_ENV ||
      (__DEV__ ? "development" : "production"),

    // Errors & sessions
    enableAutoSessionTracking: true,
    enableNative: true,
    enableNativeCrashHandling: true,
    // Explicit: Cocoa persists breadcrumbs for next-launch watchdog reports.
    // Volatile free-memory native contexts are still omitted by the SDK by design.
    enableWatchdogTerminationTracking: true,

    // Performance — already compiled into the installed @sentry/react-native
    // native module; JS/OTA can enable and sample without a store rebuild.
    enableAutoPerformanceTracing: true,
    enableAppStartTracking: true,
    enableNativeFramesTracking: true,
    enableStallTracking: true,
    // 1.0 while traffic is tiny; override via EXPO_PUBLIC_SENTRY_TRACES_SAMPLE_RATE.
    tracesSampleRate: resolveSentryTracesSampleRate(),
    // Propagate to Supabase REST + edge functions for linked fetch spans.
    tracePropagationTargets: resolveSentryTracePropagationTargets(),
    // Keep URLs; strip Authorization / tokens from span + breadcrumb payloads.
    beforeSend(event) {
      // supabaseIntegration can capture auth errors before our call sites see them.
      if (isExpectedAuthErrorEvent(event)) return null;
      return scrubSentryErrorEvent(event);
    },
    beforeSendTransaction(event) {
      return scrubSentryTransaction(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubSentryBreadcrumb(breadcrumb);
    },
    integrations: [
      // Cast through `any` to avoid TypeScript issues with the
      // experimental mobile replay API typings.
      Sentry.mobileReplayIntegration({
        maskAllText: true,
        maskAllImages: true,
      }) as any,
      // Instrument the shared Supabase JS client (REST / auth / functions).
      Sentry.supabaseIntegration({ supabaseClient: supabase }),
    ],

    // Session Replay — keep 100% of error sessions; lower always-on sampling
    // (especially iOS) to reduce RAM / quota pressure vs the prior 10% default.
    replaysSessionSampleRate: replayRates.replaysSessionSampleRate,
    replaysOnErrorSampleRate: replayRates.replaysOnErrorSampleRate,
  });

  const buildNumber =
    Platform.OS === "ios"
      ? Constants.expoConfig?.ios?.buildNumber
      : Constants.expoConfig?.android?.versionCode?.toString();

  Sentry.setTags(
    getSentryRuntimeTags({
      isDevice: Device.isDevice,
      buildProfile: Constants.expoConfig?.extra?.buildProfile,
      release: Constants.expoConfig?.version,
      buildNumber,
      platform: Platform.OS,
    }),
  );

  applySentryDeviceTriageContext();
  setSentryAppStateTag(AppState.currentState);
}

// Initialize PostHog once at startup. Guard against a missing project key so
// local/dev builds stay quiet when SharedMoney Production analytics is unset.
initializePostHog();
bindInviteLandingAnalytics(captureAnalyticsEvent);
// Browser web vitals for the /app export. Native builds no-op.
enableSpeedInsights();

function App() {
  const colorScheme = useColorScheme();

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <ThemePreferenceProvider systemColorScheme={colorScheme}>
          <ThemedAppShell />
        </ThemePreferenceProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

// Wrap so app-start ends on first React mount (not JS init). Safe OTA change
// against the already-linked @sentry/react-native native module.
export default Sentry.wrap(App);

function ThemedAppShell() {
  const { resolvedTheme } = useThemePreference();
  const theme = resolvedTheme === "dark" ? darkTheme : lightTheme;

  return (
    <PaperProvider theme={theme}>
      {/*
        ErrorBoundary sits under PaperProvider so the crash screen inherits
        light/dark theme, and above Auth so a render crash still clears chrome.
      */}
      <ErrorBoundary
        FallbackComponent={ErrorFallback}
        onError={() => {
          // Reporting (with support reference ID on repeat crashes) happens in
          // CrashErrorFallback so the ID is attached to the same Sentry event.
        }}
        onReset={() => {
          // Crash session counter intentionally persists across Reload.
        }}
      >
        <View
          style={[
            styles.mainContainer,
            { backgroundColor: theme.colors.background },
          ]}
        >
          <UpgradeProvider>
            <AuthProvider>
              <SentryScreenLoadProbe />
              <GuestSessionHost />
              <InvitePromptHost />
              <InviteClaimHost />
              <AppFrame />
            </AuthProvider>
          </UpgradeProvider>
        </View>
      </ErrorBoundary>
    </PaperProvider>
  );
}

function AppFrame() {
  const { loading, session } = useAuth();
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const isAuthFrame = !loading && !session;
  const usesDesktopAuthLayout =
    isAuthFrame && isAuthDesktopWebViewport(Platform.OS, width);

  return (
    <View
      style={[
        styles.appWrapper,
        isAuthFrame && styles.authAppWrapper,
        usesDesktopAuthLayout && styles.desktopAuthAppWrapper,
        {
          backgroundColor: isAuthFrame
            ? theme.colors.background
            : theme.colors.surface,
          borderColor: theme.colors.outlineVariant,
        },
      ]}
    >
      <AppContent />
      <ForceUpdateOverlay />
    </View>
  );
}

// Force Update Overlay - shows modal when upgrade is required
function ForceUpdateOverlay() {
  const { isUpgradeRequired, upgradeMessage, upgradeDetails } = useUpgrade();

  return (
    <ForceUpdateModal
      visible={isUpgradeRequired}
      message={upgradeMessage || undefined}
      storeUrlIos={upgradeDetails?.storeUrlIos}
      storeUrlAndroid={upgradeDetails?.storeUrlAndroid}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  mainContainer: {
    flex: 1,
    width: "100%",
  },
  appWrapper: {
    flex: 1,
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
    zIndex: 1,
    // Border and shadow only on web for premium desktop experience
    ...(Platform.OS === "web" && {
      borderWidth: 1,
      shadowColor: "#000",
      shadowOffset: {
        width: 0,
        height: 4,
      },
      shadowOpacity: 0.1,
      shadowRadius: 12,
      elevation: 5,
    }),
  },
  authAppWrapper: {
    ...(Platform.OS === "web" && {
      maxWidth: 480,
      borderWidth: 0,
      shadowOpacity: 0,
      elevation: 0,
    }),
  },
  desktopAuthAppWrapper: {
    maxWidth: "100%",
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
});
