import { useIsOffline } from "../hooks/useIsOffline";
import { WEB_MAX_WIDTH } from "../constants/layout";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Appbar, Button, Dialog, Portal, Text, useTheme } from "react-native-paper";
import { PersonAvatar } from "../components/PersonAvatar";
import { SharedRow, SharedRowSkeletons } from "../components/SharedRow";
import { SendClaimLinkSheet, type SendClaimLinkTarget } from "../components/SendClaimLinkSheet";
import { useAuth } from "../contexts/AuthContext";
import { useGroupInvitations } from "../hooks/useGroupInvitations";
import { useBalances } from "../hooks/useBalances";
import { useGroups } from "../hooks/useGroups";
import { useParticipants } from "../hooks/useParticipants";
import { usePeopleSettlements } from "../hooks/usePeopleSettlements";
import { useSettlements } from "../hooks/useSettlements";
import { useTransactions } from "../hooks/useTransactions";
import { useServerSwitch } from "../hooks/useServerSwitch";
import { INVITE_CLAIM_SWITCH } from "../utils/serverSwitch";
import { isGuestUser } from "../utils/guestMode";
import { isHiddenLedger } from "../../shared/groupKind";
import {
  canSendClaimLink,
  claimedAsLine,
  claimLinkCopy,
  claimLinkPersonIsFormer,
} from "../utils/inviteClaim";
import { hasActiveSettlementMembership } from "../utils/settlementMembership";
import { showErrorAlert } from "../utils/errorHandling";
import { getGroupLinkUrl } from "../utils/inviteLinks";
import { openSettleRemind } from "../utils/openSettleRemind";
import { peopleBalancesByCurrency, type PersonBalances } from "../utils/peopleBalances";
import { formatPeopleAmount, peopleHomeSummary, personNameLayout, personTotals } from "../utils/peopleHome";
import type { GroupSettlementLine } from "../utils/peopleSettlements";
import type { Settlement, Transaction } from "../types";
import {
  type HistorySource,
  mergedPersonHistory,
  type PersonBalanceTab,
  personBalanceTabs,
  type PersonHistoryLine,
  personPayOption,
  personRemindMessage,
  personTabTitle,
  recentDate,
} from "../utils/personScreen";
import { accountUserId, personAccountStatus, personStatus } from "../utils/personStatus";
import { settleFirstName } from "../utils/settleShareMessage";
import {
  PeopleSettleForm,
  type SettlementSaveInput,
  usePayeeUpiId,
  usePeopleRecordSettlement,
} from "./PeopleSettleForm";

/** Reminders share directly after balance selection. Payments use the existing form. */
export type PersonSettleIntent = "record" | "remind" | "pay";

export type { SettlementSaveInput };

export type PersonHistoryState = {
  lines: PersonHistoryLine[];
  loading: boolean;
  failed: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onRetry: () => void;
  onLoadMore: () => void;
};

export type PersonViewProps = {
  /** null while loading, or once everything with them is settled. */
  person: PersonBalances | null;
  /** Name to show when `person` is null (last known name). */
  fallbackName: string;
  loading: boolean;
  /** Balances failed to load (never shown as "even"). */
  failed: boolean;
  offline?: boolean;
  onRetryBalances: () => void;
  refreshChoice?: (groupId?: string) => Promise<boolean>;
  tabs: PersonBalanceTab[];
  primaryCurrency?: string;
  history: PersonHistoryState;
  /** Payee UPI ID for a single debt: undefined = unknown, null = none. */
  payeeUpiId?: string | null;
  currentUserId: string | null;
  now?: Date;
  onBack: () => void;
  onOpenGroup: (groupId: string) => void;
  /** Opens a history row's bill or payment. Absent = rows are not pressable. */
  onOpenHistoryLine?: (line: PersonHistoryLine) => void;
  onRecordSettlement: (data: SettlementSaveInput) => Promise<void>;
  onRemind: (line: GroupSettlementLine) => void;
  /**
   * "Send <name> a link": only for a Name only or Invited
   * person without an account. Absent = hidden (guests, others).
   */
  sendLink?: {
    label: string;
    accessibilityLabel: string;
    hint: string;
    onPress: () => void;
  } | null;
  /**
   * "Joined as Ravi · 18 Dec" when this person claimed a
   * named person in the group with a link. Absent = hidden.
   */
  claimedAs?: string | null;
};

function HistoryRow({ line, onPress, now }: {
  line: PersonHistoryLine;
  onPress?: (line: PersonHistoryLine) => void;
  now: Date;
}) {
  const amount = line.kind === "bill" ? line.share ?? "" : line.amount;
  const date = recentDate(line.date, now);
  return (
    <SharedRow
      adaptive
      keepDetail
      title={line.title}
      icon={line.kind === "bill" ? "receipt" : "cash"}
      testID={`person-history-${line.id}`}
      label={line.accessibilityLabel + ", " + date}
      disabled={!onPress}
      hint={line.kind === "bill" ? "Opens the bill" : "Opens the payment"}
      detail={line.kind === "bill" ? line.detail.replace(/ · [0-9]+ ways$/, "") : line.recordedBy}
      addition={date}
      amount={amount}
      spokenAmount={amount}
      direction={line.kind === "bill" && amount ? line.tone : "settled"}
      onPress={() => onPress?.(line)}
    />
  );
}

function BalanceRow({ tab, onPress }: { tab: PersonBalanceTab; onPress: () => void }) {
  const amount = formatPeopleAmount(tab.amount, tab.currency);
  return (
    <SharedRow
      adaptive
      icon="account-group-outline"
      title={personTabTitle(tab)}
      amount={amount}
      spokenAmount={amount}
      detail=""
      direction={tab.direction}
      compact
      testID={"person-balance-" + tab.id}
      onPress={onPress}
    />
  );
}

/** Presentational Person screen; `PersonScreen` below feeds it live data. */
export function PersonView({
  person,
  fallbackName,
  loading,
  failed,
  offline = false,
  onRetryBalances,
  refreshChoice,
  tabs,
  primaryCurrency,
  history,
  payeeUpiId,
  currentUserId,
  now,
  onBack,
  onOpenGroup,
  onOpenHistoryLine,
  onRecordSettlement,
  onRemind,
  sendLink,
  claimedAs,
}: PersonViewProps) {
  const theme = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const stacked = fontScale > 1 || width < 360;
  const [settle, setSettle] = useState<{ intent: PersonSettleIntent; tab: PersonBalanceTab } | null>(null);
  const name = person?.displayName || fallbackName;
  const nameLayout = personNameLayout(name);
  const first = settleFirstName(name);
  const tab = tabs[0];
  const status = person ? personStatus(person) : null;
  const [picker, setPicker] = useState<"record" | "remind" | null>(null);
  const refresh = useRef(refreshChoice);
  refresh.current = refreshChoice;
  const [verification, setVerification] = useState("");
  const checking = useRef(false);
  const selection = useRef(0);
  const dismissPicker = () => {
    selection.current++;
    checking.current = false;
    setVerification("");
    setPicker(null);
  };
  useEffect(() => {
    if (!picker || !refresh.current) return;
    const sync = () => {
      if (!checking.current) void refresh.current?.();
    };
    sync();
    const timer = setInterval(sync, 5000);
    return () => {
      clearInterval(timer);
      selection.current++;
      checking.current = false;
    };
  }, [picker]);
  const receivable = tabs.filter((t) => t.direction === "receive");
  const choices = picker === "remind" ? receivable : tabs;
  useEffect(() => {
    if (picker && !choices.length) dismissPicker();
  }, [picker, choices.length]);
  useEffect(() => {
    if (!picker || Platform.OS !== "web" || typeof document === "undefined") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismissPicker();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [picker]);
  const choose = (intent: PersonSettleIntent, entry: PersonBalanceTab) => {
    dismissPicker();
    if (intent === "remind") onRemind(entry.line);
    else setSettle({ intent, tab: entry });
  };
  const selectChoice = async (intent: PersonSettleIntent, entry: PersonBalanceTab) => {
    if (checking.current) return;
    if (refreshChoice) {
      checking.current = true;
      const version = ++selection.current;
      setVerification("Checking balance…");
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const valid = await Promise.race([
        refreshChoice(entry.groupId).catch(() => false),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), 10000);
        }),
      ]).finally(() => clearTimeout(timeout));
      if (selection.current !== version) return;
      checking.current = false;
      if (!valid) {
        setVerification("Couldn’t confirm this balance. Check the list and tap a balance to try again.");
        return;
      }
    }
    choose(intent, entry);
  };
  const start = (intent: PersonSettleIntent) => {
    if (intent !== "pay" && tabs.length > 1) setPicker(intent);
    else if (tab) choose(intent, tab);
  };
  const totals = person && personTotals(person, primaryCurrency);
  const primary = totals?.primary;
  const others = totals?.other ?? [];
  const extra = others[0];
  const also = primary?.amount ? " also" : "";
  const detail = others.length > 1
    ? others.length + " more currencies, kept separate"
    : extra
    ? (extra.direction === "pay" ? "You" + also + " owe " + first : first + also + " owes you") +
      " " + formatPeopleAmount(extra.amount, extra.currency) + ", kept in " + extra.currency
    : "";
  const option = tabs.length === 1 && tab.direction === "pay" ? personPayOption(tab, payeeUpiId) : null;
  const pay = settle ? settle.intent === "pay" : option?.upi;
  const hint = pay
    ? "Opens your UPI app. When you come back, we ask if it went through."
    : option && !option.upi && option.reason === "not_inr"
    ? "UPI works in rupees only."
    : option && !option.upi && option.reason === "no_upi_id"
    ? first + " hasn't added a UPI ID."
    : "";

  let body: React.ReactNode;
  if (loading && !person) {
    body = (
      <View testID="person-loading" style={styles.loading}>
        <View style={[styles.loadingCard, { backgroundColor: theme.colors.surfaceVariant }]} />
        <SharedRowSkeletons />
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>Loading balances…</Text>
      </View>
    );
  } else if (!tab && failed) {
    body = (
      <View testID="person-balances-error" style={styles.settled}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface, textAlign: "center" }}>
          Couldn’t load balances
        </Text>
        <Text style={{ textAlign: "center" }}>Check your connection and try again.</Text>
        <Button
          mode="contained"
          testID="person-balances-retry"
          accessibilityLabel="Retry loading balances"
          onPress={onRetryBalances}
          contentStyle={styles.actionContent}
          style={styles.action}
        >
          Retry
        </Button>
      </View>
    );
  } else if (!tab) {
    body = (
      <View testID="person-settled" style={styles.settled}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface, textAlign: "center" }}>
          {`You're even with ${first}`}
        </Text>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: "center" }}>
          Nothing is open with them in your active groups.
        </Text>
      </View>
    );
  } else {
    body = (
      <>
        {failed
          ? (
            <View style={styles.inlineRow}>
              <Text>Couldn’t refresh. Showing the last balances ·</Text>
              <Button onPress={onRetryBalances}>Retry</Button>
            </View>
          )
          : null}
        {primary
          ? (
            <View testID="person-hero" style={styles.hero}>
              <Text variant="bodyLarge">
                {primary.amount > 0
                  ? first + " owes you"
                  : primary.amount < 0
                  ? "You owe " + first
                  : "You and " + first + " are even " + (others.length ? "in " + primary.currency : "overall")}
              </Text>
              <Text
                testID="person-hero-amount"
                style={{ fontSize: 40, lineHeight: 48, letterSpacing: -0.6, fontWeight: "600" }}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {formatPeopleAmount(primary.amount, primary.currency)}
              </Text>
              {detail ? <Text>{detail}</Text> : null}
              <Button
                testID={pay ? "person-pay" : "person-record"}
                mode="contained"
                style={{ marginTop: 16, borderRadius: 26 }}
                labelStyle={{ fontSize: 17 }}
                contentStyle={{ minHeight: 52 }}
                onPress={() => start(pay ? "pay" : "record")}
              >
                {pay ? "Pay " + first : "Record payment"}
              </Button>
              {option && (hint || (!option.upi && option.reason === "unknown"))
                ? (
                  <Text
                    variant="bodySmall"
                    testID="person-pay-hint"
                    style={{ minHeight: 32, textAlign: "center", color: theme.colors.onSurfaceVariant }}
                  >
                    {hint}
                  </Text>
                )
                : null}
              {receivable.length
                ? (
                  <Button
                    icon="bell-outline"
                    contentStyle={{ minHeight: 44 }}
                    testID="person-remind"
                    onPress={() => start("remind")}
                  >
                    {"Remind " + first}
                  </Button>
                )
                : null}
              {sendLink
                ? (
                  <Button
                    style={styles.actionContent}
                    contentStyle={styles.actionContent}
                    testID="person-send-link"
                    accessibilityLabel={sendLink.accessibilityLabel}
                    accessibilityHint={sendLink.hint}
                    onPress={sendLink.onPress}
                  >
                    {sendLink.label}
                  </Button>
                )
                : null}
            </View>
          )
          : null}
        <Text variant="titleSmall" style={styles.sectionTitle}>Groups</Text>
        <View style={styles.list}>
          {tabs.map((entry) => (
            <BalanceRow
              key={entry.id}
              tab={entry}
              onPress={() => onOpenGroup(entry.groupId)}
            />
          ))}
        </View>
        <Text variant="titleSmall" style={styles.sectionTitle}>Recent</Text>
        {!offline && history.loading && history.lines.length === 0
          ? (
            <Text
              testID="person-history-loading"
              variant="bodySmall"
              style={{ color: theme.colors.onSurfaceVariant }}
            >
              Loading history…
            </Text>
          )
          : null}
        {offline || history.failed
          ? (
            <View style={styles.inlineRow}>
              <Text
                testID="person-history-error"
                variant="bodySmall"
                style={{ color: theme.colors.onSurfaceVariant, flexShrink: 1 }}
              >
                {history.lines.length ? "Some history couldn’t load ·" : "Couldn’t load the history."}
              </Text>
              <Button
                mode="text"
                testID="person-history-retry"
                accessibilityLabel="Retry loading history"
                onPress={history.onRetry}
                contentStyle={styles.actionContent}
              >
                Retry
              </Button>
            </View>
          )
          : null}
        {!offline && !history.loading && !history.failed && history.lines.length === 0
          ? (
            <Text
              testID="person-history-empty"
              variant="bodyMedium"
              style={{ color: theme.colors.onSurfaceVariant }}
            >
              {history.hasMore
                ? "No bills with them in the latest activity."
                : "No bills or payments with them here yet."}
            </Text>
          )
          : null}
        <View style={styles.list}>
          {history.lines.map((line) => (
            <HistoryRow key={line.id} line={line} now={now ?? new Date()} onPress={onOpenHistoryLine} />
          ))}
        </View>
        {history.hasMore
          ? (
            <Button
              mode="text"
              testID="person-history-more"
              accessibilityLabel="Show older activity"
              loading={history.loadingMore}
              disabled={history.loadingMore}
              onPress={history.onLoadMore}
              contentStyle={styles.actionContent}
            >
              Show older
            </Button>
          )
          : null}
      </>
    );
  }

  const line = settle && tabs.find((entry) =>
    entry.id === settle.tab.id &&
    entry.direction === settle.tab.direction && entry.amount === settle.tab.amount &&
    entry.line.other.participant_id === settle.tab.line.other.participant_id
  )?.line;
  useEffect(() => {
    if (settle && !line) setSettle(null);
  }, [line, settle]);

  return (
    <View testID="person-screen" style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Appbar.Header style={{ backgroundColor: theme.colors.background }}>
        <Appbar.BackAction onPress={onBack} accessibilityLabel="Back to People" testID="person-back" />
        <Appbar.Content title="" />
      </Appbar.Header>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.identity, stacked ? styles.identityStacked : null]}>
          <PersonAvatar
            name={name}
            uri={person?.avatarUrl ?? null}
            personKey={person?.key ?? name}
            size={56}
          />
          <View
            testID="person-identity-text"
            style={[styles.identityText, stacked ? styles.identityTextStacked : null]}
          >
            <Text
              testID="person-name"
              variant="headlineSmall"
              accessibilityRole="header"
              accessibilityLabel={name}
              numberOfLines={nameLayout.singleLine ? 1 : undefined}
              ellipsizeMode="tail"
              style={[styles.bold, styles.personName, { color: theme.colors.onSurface }]}
            >
              {nameLayout.text}
            </Text>
            {status && status.status !== "joined"
              ? (
                <Text testID="person-status">
                  {status.status === "invited" ? "Invited, hasn't joined yet" : "Not on SharedMoney"}
                </Text>
              )
              : null}
            {claimedAs
              ? (
                <Text
                  testID="person-claimed-as"
                  variant="bodySmall"
                  style={[styles.claimedAs, { color: theme.colors.onSurfaceVariant }]}
                >
                  {claimedAs}
                </Text>
              )
              : null}
          </View>
        </View>
        {body}
        <View style={styles.clearance} />
      </ScrollView>
      {picker && choices.length
        ? (
          <Portal>
            <Dialog
              visible
              onDismiss={dismissPicker}
              style={{ maxHeight: "85%" }}
            >
              <Dialog.Title>Which balance?</Dialog.Title>
              {verification ? <Dialog.Content><Text>{verification}</Text></Dialog.Content> : null}
              <Dialog.ScrollArea>
                <ScrollView>
                  {choices.map((entry) => (
                    <BalanceRow
                      key={entry.id}
                      tab={entry}
                      onPress={() => selectChoice(picker, entry)}
                    />
                  ))}
                </ScrollView>
              </Dialog.ScrollArea>
              <Dialog.Actions>
                <Button
                  onPress={dismissPicker}
                >
                  Cancel
                </Button>
              </Dialog.Actions>
            </Dialog>
          </Portal>
        )
        : null}
      {settle && line && currentUserId
        ? (
          <PeopleSettleForm
            line={line}
            name={name}
            currentUserId={currentUserId}
            onRecordSettlement={onRecordSettlement}
            onRemind={onRemind}
            onClose={() => setSettle(null)}
          />
        )
        : null}
    </View>
  );
}

export type PersonScreenProps = {
  personKey: string;
  /** Name from the row that opened the screen, kept if the person settles up. */
  fallbackName?: string;
  onBack: () => void;
  onOpenGroup: (groupId: string) => void;
  /** Opens a bill or payment from the history; back returns here. */
  onOpenBill?: (groupId: string, detail: PersonOpenBill) => void;
};

/** What a history row opens; the row's object rides along as a snapshot. */
export type PersonOpenBill =
  | { kind: "expense"; id: number; snapshot: Transaction | null }
  | { kind: "payment"; id: string; snapshot: Settlement | null };

/** Maps a history row (`bill:<id>` / `payment:<id>`) to the bill or payment it shows. */
export function personHistoryOpenTarget(
  line: Pick<PersonHistoryLine, "kind" | "id">,
  transactions: readonly Transaction[],
  settlements: readonly Settlement[],
): PersonOpenBill | null {
  if (line.kind === "bill") {
    const id = Number(line.id.slice("bill:".length));
    if (!Number.isFinite(id)) return null;
    return { kind: "expense", id, snapshot: transactions.find((tx) => tx.id === id) ?? null };
  }
  const id = line.id.slice("payment:".length);
  if (!id) return null;
  return { kind: "payment", id, snapshot: settlements.find((settlement) => settlement.id === id) ?? null };
}

type Feed = HistorySource & {
  owner?: string;
  loadingMore: boolean;
  retry: () => void;
  next: () => void;
};

// One observer per group, even when more than one currency is open.
// Reuse the existing paginated queries so edits invalidate both screens.
function GroupFeed({ id, owner, publish }: {
  id: string;
  owner?: string;
  publish: (id: string, feed: Feed | null) => void;
}) {
  const retryOwner = useRef<{ owner?: string } | null>(null);
  const tx = useTransactions(id);
  const payments = useSettlements(id);
  const { data, isLoading, error, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = tx;
  const { data: paid, isLoading: pending, error: failed, refetch: retryPayments } = payments;
  useEffect(() => {
    if (!isLoading && !pending && !error && !failed) retryOwner.current = null;
    publish(id, {
      owner,
      transactions: data,
      settlements: paid.settlements,
      loading: isLoading || pending,
      retrying: retryOwner.current !== null && retryOwner.current.owner === owner,
      failed: Boolean(error || failed),
      more: Boolean(hasNextPage),
      loadingMore: isFetchingNextPage,
      retry: () => {
        retryOwner.current = { owner };
        void refetch();
        void retryPayments();
      },
      next: () => void fetchNextPage(),
    });
    return () => publish(id, null);
  }, [
    id,
    owner,
    publish,
    data,
    paid,
    isLoading,
    pending,
    error,
    failed,
    hasNextPage,
    isFetchingNextPage,
    refetch,
    retryPayments,
    fetchNextPage,
  ]);
  return null;
}

export function PersonScreen(
  { personKey, fallbackName, onBack, onOpenGroup, onOpenBill }: PersonScreenProps,
) {
  const { user, signOut } = useAuth();
  const offline = useIsOffline();
  const settlements = usePeopleSettlements();
  // Observe the same global cache without a second mount fetch. Refresh only
  // while choosing, and require a new tap if the selected group's data changed.
  const balances = useBalances(undefined, { enabled: false });
  const refreshChoice = async (groupId?: string) => {
    const before = balances.data.group_balances.find((g) => g.group_id === groupId);
    const result = await balances.refetch({ cancelRefetch: !!groupId });
    if (!result.isSuccess || result.isPaused) return false;
    if (!groupId) return true;
    const after = result.data.group_balances.find((g) => g.group_id === groupId);
    return !!before && !!after && JSON.stringify(before) === JSON.stringify(after);
  };
  const { data: groups } = useGroups();
  const recordSettlement = usePeopleRecordSettlement();
  const people = useMemo(
    () => peopleBalancesByCurrency(settlements.people, { groups }),
    [settlements.people, groups],
  );
  const person = people.find((entry) => entry.key === personKey) ?? null;
  const lastName = useRef(fallbackName ?? "");
  if (person) lastName.current = person.displayName;
  const tabs = useMemo(() => personBalanceTabs(person, { groups }), [person, groups]);
  const tab = tabs.find((entry) => !isHiddenLedger(entry.kind) && entry.line.other.participant_id) ??
    tabs[0] ?? null;

  // "Send <name> a link" only while the `invite_claim` server switch is on.
  const inviteClaimOn = useServerSwitch(INVITE_CLAIM_SWITCH);
  const [linkTarget, setLinkTarget] = useState<SendClaimLinkTarget | null>(null);
  const sendLinkParticipantId = tab?.line.other.participant_id ?? "";
  // Fetched only with the switch on: a former member never gets the entry point.
  const sendLinkGroupId = inviteClaimOn && tab && sendLinkParticipantId ? tab.groupId : null;
  const sendLinkParticipants = useParticipants(sendLinkGroupId, { enabled: sendLinkGroupId !== null });
  const sendLinkTarget: SendClaimLinkTarget | null =
    tab && person && sendLinkParticipantId && canSendClaimLink({
        enabled: inviteClaimOn,
        viewerIsGuest: isGuestUser(user),
        viewerIsActiveMember: (groups ?? []).some((group) =>
          group.id === tab.groupId && hasActiveSettlementMembership(group)
        ),
        status: personAccountStatus(person),
        hasAccount: accountUserId(tab.line.other) !== null,
        isFormer: claimLinkPersonIsFormer(sendLinkParticipants.data, sendLinkParticipantId),
        groupKind: tab.kind ?? null,
      })
      ? {
        participantId: sendLinkParticipantId,
        personName: person.displayName,
        groupId: tab.groupId,
        groupName: personTabTitle(tab),
      }
      : null;
  const sendLinkCopy = sendLinkTarget
    ? claimLinkCopy(sendLinkTarget.personName, sendLinkTarget.groupName)
    : null;

  // "Joined as <name>": only for a person with an account, and only for
  // viewers who already see the group's invitations list.
  const claimedAsGroupId = tab &&
      sendLinkParticipantId &&
      accountUserId(tab.line.other) !== null &&
      !isGuestUser(user) &&
      !isHiddenLedger(tab.kind ?? null) &&
      (groups ?? []).some((group) => group.id === tab.groupId && hasActiveSettlementMembership(group))
    ? tab.groupId
    : null;
  const claimedAsInvitations = useGroupInvitations(claimedAsGroupId, { enabled: claimedAsGroupId !== null });
  const claimedAs = claimedAsGroupId ? claimedAsLine(claimedAsInvitations.data, sendLinkParticipantId) : null;

  const payeeUpiId = usePayeeUpiId(tabs.length === 1 ? tab : null);
  const primaryCurrency = peopleHomeSummary(people, settlements.preferredCurrency).primary?.currency;
  const groupIds = [...new Set(tabs.map((entry) => entry.groupId))];
  const [feeds, setFeeds] = useState<Map<string, Feed>>(() => new Map());
  const publish = useMemo(() => (id: string, feed: Feed | null) => {
    setFeeds((previous) => {
      const next = new Map(previous);
      if (feed) next.set(id, feed);
      else next.delete(id);
      return next;
    });
  }, []);
  const active = new Map<string, Feed>();
  for (const id of groupIds) {
    const feed = feeds.get(id);
    if (feed && feed.owner === user?.id) active.set(id, feed);
  }
  const sources = [...active.values()];
  const entries = mergedPersonHistory(tabs, active, user?.id ?? null, person?.displayName ?? "");

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [onBack]);

  return (
    <>
      {groupIds.map((id) => <GroupFeed key={id} id={id} owner={user?.id} publish={publish} />)}
      <PersonView
        person={person}
        fallbackName={lastName.current || "Someone"}
        loading={!offline && settlements.isLoading}
        offline={offline}
        failed={offline || Boolean(settlements.error)}
        onRetryBalances={() => {
          void settlements.refetch();
        }}
        refreshChoice={refreshChoice}
        tabs={tabs}
        primaryCurrency={primaryCurrency}
        history={{
          lines: entries.map((e) => e.line),
          loading: active.size < groupIds.length || sources.some((f) => f.loading),
          failed: sources.some((f) => f.failed),
          hasMore: sources.some((f) => f.more),
          loadingMore: sources.some((f) => f.loadingMore),
          onRetry: () => sources.filter((f) => offline || f.failed).forEach((f) => f.retry()),
          onLoadMore: () => sources.filter((f) => f.more && !f.loadingMore).forEach((f) => f.next()),
        }}
        payeeUpiId={payeeUpiId}
        currentUserId={user?.id ?? null}
        onBack={onBack}
        onOpenGroup={onOpenGroup}
        onOpenHistoryLine={onOpenBill
          ? (line) => {
            const entry = entries.find((e) => e.line === line);
            const source = entry && active.get(entry.groupId);
            if (!source || !entry) return;
            const target = personHistoryOpenTarget(line, source.transactions, source.settlements);
            if (target) onOpenBill(entry.groupId, target);
          }
          : undefined}
        onRecordSettlement={recordSettlement}
        onRemind={(line) => {
          const message = personRemindMessage(line, getGroupLinkUrl(line.groupId));
          void openSettleRemind({ message, forceShare: true }).catch((error) => {
            showErrorAlert(error, signOut, "Could not share settle message");
          });
        }}
        sendLink={sendLinkTarget && sendLinkCopy
          ? {
            label: sendLinkCopy.entryLabel,
            accessibilityLabel: sendLinkCopy.entryAccessibilityLabel,
            hint: sendLinkCopy.entryHint,
            onPress: () => setLinkTarget(sendLinkTarget),
          }
          : null}
        claimedAs={claimedAs}
      />
      <SendClaimLinkSheet
        target={linkTarget}
        userId={user?.id}
        source="person_screen"
        onDismiss={() => setLinkTarget(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  container: { maxWidth: WEB_MAX_WIDTH, width: "100%", alignSelf: "center", flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16, paddingTop: 4 },
  clearance: { height: 32 },
  bold: { fontWeight: "700" },
  identity: { flexDirection: "row", alignItems: "center", gap: 16, marginHorizontal: 4, marginBottom: 24 },
  identityStacked: { flexDirection: "column", alignItems: "flex-start" },
  identityText: { flex: 1, minWidth: 0, gap: 6, alignItems: "flex-start" },
  // In the column layout the avatar stays left, but the text column must take the
  // full row width so a long one-word name ellipsizes instead of running off-screen.
  identityTextStacked: { alignSelf: "stretch" },
  claimedAs: { alignSelf: "stretch" },
  personName: { maxWidth: "100%" },
  hero: { paddingHorizontal: 4, paddingTop: 4, gap: 4 },
  action: { borderRadius: 24 },
  actionContent: { minHeight: 48 },
  sectionTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    marginHorizontal: 4,
    marginTop: 32,
    marginBottom: 8,
  },
  inlineRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  list: { borderRadius: 14, overflow: "hidden" },
  loading: { gap: 12 },
  loadingCard: { height: 160, borderRadius: 24 },
  settled: { paddingVertical: 48, gap: 8 },
});
