import { useQuery, useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  View,
} from "react-native";
import {
  Appbar,
  Button,
  Icon,
  Portal,
  Surface,
  Text,
  useTheme,
} from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { Skeleton, SkeletonGroup } from "../components/Skeleton";
import { StatusPanel, useKeyboardRing } from "../components/StatusPanel";
import { layout } from "../themeTokens";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { useAuth } from "../contexts/AuthContext";
import {
  BillSplitNetworkError,
  confirmBillSplit,
  readBillSplit,
} from "../hooks/useBillSplit";
import { isBenignConnectivityError } from "../utils/networkErrors";
import { billSplitUrl } from "../utils/billSplit";
import { formatCurrency } from "../utils/currency";
import {
  formatRecentBillAmount,
  listRecentBillSplits,
  RECENT_BILLS_PREVIEW_COUNT,
  relativeBillDate,
  rememberRecentBillSplit,
  settlementFromBillSession,
  updateRecentBillSettlement,
  type RecentBillSplit,
} from "../utils/recentBillSplits";

function BillDetailsSkeleton() {
  return (
    <SkeletonGroup style={{ gap: 16 }} testID="split-bill-details-skeleton" accessibilityLabel="Loading bill">
      <Skeleton width="28%" height={12} />
      <Skeleton width="48%" height={36} />
      <Skeleton width="90%" height={14} />
      {[0, 1, 2].map((key) => (
        <View key={key} style={styles.personSkeleton}>
          <Skeleton width="42%" height={18} />
          <Skeleton width="28%" height={16} />
          <Skeleton width="55%" height={40} borderRadius={8} />
        </View>
      ))}
      <Skeleton width="100%" height={44} borderRadius={22} />
      <Skeleton width="70%" height={14} />
    </SkeletonGroup>
  );
}

function formatSplitAmount(minor: number, currency: string): string {
  return formatCurrency(minor / 100, currency);
}

/** Native dead-link CTA; web keeps the #376 “Go to SharedMoney” label. */
export function billLinkGoHomeLabel(platform: string = Platform.OS): string {
  return platform === "web" ? "Go to SharedMoney" : "Go to Home";
}

/** Dead / expired one-time bill link — no Retry. */
export function BillLinkUnavailable({
  onGoHome,
}: {
  onGoHome: () => void;
}) {
  return (
    <StatusPanel
      testID="bill-link-unavailable"
      icon="link-variant-off"
      title="This bill link isn’t working"
      detail="It may have expired or been removed. Ask whoever sent it for a new link."
      action={{ label: billLinkGoHomeLabel(), onPress: onGoHome, testID: "bill-link-go-home" }}
    />
  );
}

/**
 * Load failure for a bill link — Retry, not the dead-link copy.
 * When `offline` is true, use the locked “You’re offline” copy.
 */
export function BillLinkOffline({
  onRetry,
  offline = true,
}: {
  onRetry: () => void | Promise<unknown>;
  offline?: boolean;
}) {
  const inFlight = useRef(false);
  const [retrying, setRetrying] = useState(false);

  const handleRetry = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      inFlight.current = false;
      setRetrying(false);
    }
  };

  return (
    <StatusPanel
      testID={offline ? "bill-link-offline" : "bill-link-load-error"}
      icon={offline ? "wifi-off" : "alert-circle-outline"}
      title={offline ? "You’re offline" : "Couldn’t load this bill"}
      detail={offline
        ? "Check your connection and try again."
        : "Something went wrong loading this link. Try again."}
      action={{
        label: "Retry",
        onPress: handleRetry,
        keepWebFocusWhileBusy: true,
        busyLabel: retrying ? "Retrying" : undefined,
        testID: "bill-link-retry",
      }}
    />
  );
}

function isBillSplitOfflineError(error: unknown): boolean {
  if (error instanceof BillSplitNetworkError) return true;
  if (
    error &&
    typeof error === "object" &&
    "name" in error &&
    (error as { name?: string }).name === "BillSplitNetworkError"
  ) {
    return true;
  }
  return isBenignConnectivityError(error);
}

function RecentBillsBlock({
  bills,
  showAll,
  onShowAll,
  onOpen,
}: {
  bills: RecentBillSplit[];
  showAll: boolean;
  onShowAll: () => void;
  onOpen: (token: string) => void;
}) {
  const theme = useTheme();
  if (bills.length === 0) return null;
  const visible = showAll ? bills : bills.slice(0, RECENT_BILLS_PREVIEW_COUNT);
  return (
    <View style={styles.recentBills} testID="recent-bills-row">
      <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant, fontWeight: "700" }}>
        Recent bills
      </Text>
      {visible.map((bill) => {
        const amount = formatRecentBillAmount(bill.amount_minor, bill.currency);
        const people = bill.people_count === 1 ? "1 person" : `${bill.people_count} people`;
        const when = relativeBillDate(bill.remembered_at);
        return (
          <Pressable
            key={bill.token}
            testID={`recent-bill-${bill.token.slice(0, 8)}`}
            onPress={() => onOpen(bill.token)}
            accessibilityRole="button"
            accessibilityLabel={`Open recent bill ${bill.identity}, ${amount}, ${people}${when ? `, ${when}` : ""}`}
            style={[styles.recentBillRow, { borderBottomColor: theme.colors.outlineVariant }]}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text variant="bodyLarge" numberOfLines={1} style={{ fontWeight: "600" }}>
                {bill.identity}
              </Text>
              <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
                {amount} · {people}{when ? ` · ${when}` : ""}
              </Text>
            </View>
            <Icon source="chevron-right" size={20} color={theme.colors.onSurfaceVariant} />
          </Pressable>
        );
      })}
      {!showAll && bills.length > RECENT_BILLS_PREVIEW_COUNT ? (
        <Button mode="text" compact testID="recent-bills-see-all" onPress={onShowAll} style={{ alignSelf: "flex-start" }}>
          See all
        </Button>
      ) : null}
    </View>
  );
}

function RecentOnly({onOpen}:{onOpen:(token:string)=>void}) {
  const {user}=useAuth();
  const [bills,setBills]=useState<RecentBillSplit[]>([]);
  useEffect(()=>{
    let active=true;
    if(user?.id) void listRecentBillSplits(user.id).then(rows=>{if(active)setBills(rows);});
    return ()=>{active=false;};
  },[user?.id]);
  return bills.length ? <RecentBillsBlock bills={bills} showAll onShowAll={()=>{}} onOpen={onOpen}/>
    : <Text>No recent bills</Text>;
}

function BillSplitDetails({
  token,
  onGoHome,
  onStatusChrome,
}: {
  token: string;
  onGoHome: () => void;
  /** Tell the parent to use the “One-time bill” header on dead/offline states. */
  onStatusChrome?: (active: boolean) => void;
}) {
  const theme = useTheme();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const key = ["bill-split-session", token];
  const [busy, setBusy] = useState(false);
  // An offline first read or explicit retry must settle instead of pausing
  // behind the loading screen. Keep ordinary polling paused for a loaded bill.
  const loaded = queryClient.getQueryState(key)?.status === "success";
  const session = useQuery({
    queryKey: key,
    queryFn: () => readBillSplit(token),
    enabled: !busy,
    refetchInterval: busy ? false : 15_000,
    retry: false,
    networkMode: loaded ? "online" : "offlineFirst",
  });
  const [message, setMessage] = useState("");
  const confirming = useRef(false);
  const url = billSplitUrl(token);
  const remembered = useRef(false);

  // A refetch with no cached data goes back to pending and clears the error.
  // Keep the retry control mounted (and focused) until a result replaces it.
  const [retryOffline, setRetryOffline] = useState<boolean | null>(null);
  const showStatusChrome = session.isError || retryOffline !== null || (!session.isPending && !session.data);
  React.useEffect(() => {
    onStatusChrome?.(showStatusChrome);
    return () => onStatusChrome?.(false);
  }, [showStatusChrome, onStatusChrome]);

  React.useEffect(() => {
    if (!user?.id) return;
    if (!session.data) {
      if (session.data===null && !session.isPending && !session.isError)
        void updateRecentBillSettlement(user.id,token,{settled:true,your_net_minor:0});
      return;
    }
    const settlement = settlementFromBillSession(session.data);
    if (!remembered.current) {
      remembered.current = true;
      void rememberRecentBillSplit(user.id, {
        token,
        amount_minor: session.data.amount_minor,
        currency: session.data.currency,
        mode: session.data.mode,
        people_count: session.data.participants.length,
        creatorName: session.data.participants[0]?.display_name,
        firstPayeeName: session.data.participants[1]?.display_name,
        settled: settlement.settled,
        your_net_minor: settlement.your_net_minor,
      });
      return;
    }
    void updateRecentBillSettlement(user.id, token, settlement);
  }, [session.data, token, user?.id]);

  const confirm = async (id: string) => {
    if (confirming.current) return;
    confirming.current = true;
    setBusy(true);
    setMessage("");
    try {
      // Cancel older reads so a stale poll cannot overwrite acknowledgement.
      await queryClient.cancelQueries({ queryKey: key });
      const result = await confirmBillSplit(token, id);
      queryClient.setQueryData(key, result);
      if (result && user?.id) {
        const settlement = settlementFromBillSession(result);
        void updateRecentBillSettlement(user.id, token, settlement);
      }
      if (result) setMessage("Your share is confirmed. No money has moved.");
    } catch (err) { setMessage((err as Error).message); }
    finally { confirming.current = false; setBusy(false); }
  };
  const share = async () => {
    try {
      if (Platform.OS === "web") {
        if (navigator.share) await navigator.share({ title: "Split a bill", text: "See and confirm your share on SharedMoney.", url });
        else if (navigator.clipboard) { await navigator.clipboard.writeText(url); setMessage("Link copied."); }
        else setMessage("Select and copy the link below.");
      } else await Share.share({ message: `See and confirm your share on SharedMoney: ${url}`, url });
    } catch (err) {
      if ((err as Error).name !== "AbortError") setMessage("Couldn’t share. You can copy the link below.");
    }
  };

  if (session.isError || retryOffline !== null) {
    const offline = retryOffline ?? isBillSplitOfflineError(session.error);
    return (
      <BillLinkOffline
        offline={offline}
        onRetry={async () => {
          setRetryOffline(offline);
          try {
            await session.refetch();
          } finally {
            setRetryOffline(null);
          }
        }}
      />
    );
  }
  if (session.isPending) return <BillDetailsSkeleton />;
  if (!session.data) return <BillLinkUnavailable onGoHome={onGoHome} />;
  const modeLabel = session.data.mode === "unequal"
    ? "Exact amounts"
    : session.data.mode === "shares"
      ? "Shares"
      : "Equal split";
  return <>
    <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>Total</Text>
    <Text variant="headlineLarge">{formatSplitAmount(session.data.amount_minor, session.data.currency)}</Text>
    <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{modeLabel}</Text>
    <Text>Choose your name to confirm your share. This is an acknowledgement only; no money moves.</Text>
    {session.data.participants.map((person) => <Surface key={person.id} elevation={0}
      style={[styles.person, { backgroundColor: theme.colors.surfaceVariant }]}>
      <Text variant="titleMedium">{person.display_name}</Text>
      <Text variant="bodyLarge">{formatSplitAmount(person.amount_minor, session.data!.currency)}</Text>
      <Button testID="split-bill-confirm" mode={person.confirmed ? "text" : "outlined"}
        disabled={busy || person.confirmed} accessibilityLabel={person.confirmed ? `${person.display_name}, confirmed` : `Confirm my share as ${person.display_name}`}
        onPress={() => void confirm(person.id)}>{person.confirmed ? "Confirmed" : "I’ll cover my share"}</Button>
    </Surface>)}
    <Text accessibilityLiveRegion="polite">{message}</Text>
    <Button mode="contained" icon="share-variant" onPress={() => void share()}>Share link</Button>
    <Text selectable testID="split-bill-share-link" style={{ color: theme.colors.primary }}>{url}</Text>
    <Text variant="bodySmall">Anyone with this link can see and acknowledge a share. Keep the link to return to this bill; it expires after 30 days.</Text>
    <Button onPress={() => void session.refetch()} disabled={busy}>Refresh confirmations</Button>
  </>;
}

export function SplitBillScreen({
  token: initialToken,
  onDismiss,
  /** __DEV__ screenshot helper — skips the network and paints locked empty states. */
  forceStatus,
  /**
   * `root` = app opened on this screen (cold-start deep link). Avoids a Modal
   * with an empty back stack; Back / Go to Home call onDismiss → Home/sign-in.
   * `modal` = opened over an existing in-app surface.
   */
  presentation = "modal",
}: {
  token?: string;
  onDismiss: () => void;
  forceStatus?: "dead" | "offline";
  presentation?: "modal" | "root";
}) {
  const theme = useTheme();
  const [token, setToken] = useState(initialToken);
  const [statusChrome, setStatusChrome] = useState(Boolean(forceStatus));
  // Dead/offline screens use the singular “One-time bill” header (Design #387).
  const isStatus = Boolean(forceStatus || statusChrome);
  const backFocus = useKeyboardRing(theme.colors.primary, -2);
  const headerTitle = isStatus ? (
    <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit style={styles.statusHeader}>
      One-time bill
    </Text>
  ) : token ? "One-time bill" : "Recent bills";

  const body = (
    <Portal.Host>
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.background }]}>
        <Appbar.Header
          elevated={!isStatus}
          style={{ backgroundColor: isStatus ? theme.colors.background : theme.colors.surface }}
        >
          <Appbar.BackAction
            onPress={onDismiss}
            accessibilityLabel="Go back"
            testID="split-bill-back"
            {...(isStatus ? backFocus.events : {})}
            style={isStatus ? [styles.statusBack, backFocus.ring] : undefined}
          />
          <Appbar.Content
            title={headerTitle}
            testID="split-bill-header-title"
          />
        </Appbar.Header>
        <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={isStatus ? styles.statusContent : styles.content}>
            {forceStatus === "dead" ? (
              <BillLinkUnavailable onGoHome={onDismiss} />
            ) : forceStatus === "offline" ? (
              <BillLinkOffline
                onRetry={async () => {
                  // Preview has nothing to refetch; keep spinner visible briefly.
                  await new Promise((resolve) => setTimeout(resolve, 400));
                }}
                offline
              />
            ) : token ? (
              <BillSplitDetails
                key={token}
                token={token}
                onGoHome={onDismiss}
                onStatusChrome={setStatusChrome}
              />
            ) : (
              <RecentOnly onOpen={setToken}/>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Portal.Host>
  );

  if (presentation === "root") {
    return body;
  }

  // Portal.Host keeps Paper menus (Portal) in this modal layer so they paint above the sheet on web.
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onDismiss}
    >
      {body}
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 20, paddingBottom: 40, gap: 16, width: "100%", maxWidth: WEB_MAX_WIDTH, alignSelf: "center" },
  statusContent: {
    flexGrow: 1, justifyContent: "center", padding: layout.screenMargin, paddingBottom: 64,
    width: "100%", maxWidth: WEB_MAX_WIDTH, alignSelf: "center",
  },
  statusBack: { width: layout.minTarget, height: layout.minTarget },
  statusHeader: { fontSize: 22, fontWeight: "600" },
  recentBills: { gap: 4, marginBottom: 4 },
  recentBillRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  person: { padding: 16, borderRadius: 12, gap: 8 },
  personSkeleton: { padding: 16, borderRadius: 12, gap: 8 },
  knownPeople: { gap: 4 },
  knownPeopleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
  },
  knownPersonPressable: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  addByNameRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  currencyButton: {
    alignSelf: "stretch",
  },
  currencyButtonContent: {
    minHeight: 48,
    justifyContent: "space-between",
    flexDirection: "row-reverse",
  },
  currencyPickerModal: {
    marginHorizontal: 24,
    borderRadius: 16,
    padding: 20,
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
    width: "100%",
  },
  currencyOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  createCta: {
    borderRadius: 24,
    borderWidth: 0,
    alignSelf: "stretch",
  },
  createCtaDimmed: {
    opacity: 0.45,
  },
  createCtaContent: {
    minHeight: 48,
    borderRadius: 24,
  },
  modeMenuPreview: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
});
