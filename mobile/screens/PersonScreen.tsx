import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Appbar, Button, Icon, Text, TouchableRipple, useTheme } from "react-native-paper";
import { PersonAvatar } from "../components/PersonAvatar";
import { PersonStatusChip } from "../components/PersonStatusChip";
import { SendClaimLinkSheet, type SendClaimLinkTarget } from "../components/SendClaimLinkSheet";
import { useAuth } from "../contexts/AuthContext";
import { useGroupInvitations } from "../hooks/useGroupInvitations";
import { useGroups } from "../hooks/useGroups";
import { useParticipants } from "../hooks/useParticipants";
import { usePeopleSettlements } from "../hooks/usePeopleSettlements";
import { useSettlements } from "../hooks/useSettlements";
import { useTransactions } from "../hooks/useTransactions";
import { useServerSwitch } from "../hooks/useServerSwitch";
import { INVITE_CLAIM_SWITCH } from "../utils/serverSwitch";
import { isGuestUser } from "../utils/guestMode";
import { isHiddenLedger } from "../../shared/groupKind";
import { canSendClaimLink, claimLinkCopy, claimLinkPersonIsFormer, claimedAsLine } from "../utils/inviteClaim";
import { hasActiveSettlementMembership } from "../utils/settlementMembership";
import { balanceAmountColor } from "../utils/balanceRowLabels";
import { DENSE_CARD_GAP } from "../utils/denseListTokens";
import { showErrorAlert } from "../utils/errorHandling";
import { getGroupLinkUrl } from "../utils/inviteLinks";
import { openSettleRemind } from "../utils/openSettleRemind";
import { peopleBalancesByCurrency, type PersonBalances } from "../utils/peopleBalances";
import { formatPeopleAmount, personNameLayout } from "../utils/peopleHome";
import type { GroupSettlementLine } from "../utils/peopleSettlements";
import type { Settlement, Transaction } from "../types";
import {
  personBalanceTabs,
  personHistoryDays,
  personHistoryLines,
  personPayHint,
  personPayOption,
  personRemindMessage,
  personTabAccessibilityLabel,
  personTabHeadline,
  personTabTitle,
  type PersonBalanceTab,
  type PersonHistoryLine,
} from "../utils/personScreen";
import { accountUserId, personAccountStatus, personStatus } from "../utils/personStatus";
import { settleFirstName } from "../utils/settleShareMessage";
import {
  PeopleSettleForm,
  usePayeeUpiId,
  usePeopleRecordSettlement,
  type SettlementSaveInput,
} from "./PeopleSettleForm";

/** Which button opened the settle form. All three open the same existing form. */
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
  onRetryBalances: () => void;
  tabs: PersonBalanceTab[];
  selectedTabId: string | null;
  onSelectTab: (tabId: string) => void;
  history: PersonHistoryState;
  /** Payee UPI ID for the selected tab: undefined = unknown, null = none. */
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

function amountTone(direction: "pay" | "receive"): number {
  return direction === "receive" ? 1 : -1;
}

function TabCard({
  tab,
  name,
  selected,
  onPress,
}: {
  tab: PersonBalanceTab;
  name: string;
  selected: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const color = balanceAmountColor(amountTone(tab.direction), theme.colors, { dark: theme.dark });
  return (
    <Pressable
      testID={`person-tab-${tab.id}`}
      accessibilityRole="tab"
      accessibilityLabel={personTabAccessibilityLabel(tab, name)}
      accessibilityState={{ selected }}
      aria-selected={selected}
      onPress={onPress}
      style={[
        styles.tab,
        {
          backgroundColor: selected ? theme.colors.primaryContainer : theme.colors.elevation.level1,
          borderColor: selected ? theme.colors.primary : theme.colors.outlineVariant,
        },
      ]}
    >
      <Text variant="labelLarge" style={{ color: selected ? theme.colors.onPrimaryContainer : theme.colors.onSurface }}>
        {personTabTitle(tab)}
      </Text>
      <Text variant="titleSmall" style={[styles.bold, { color }]}>
        {formatPeopleAmount(tab.amount, tab.currency)}
      </Text>
    </Pressable>
  );
}

/** A pencil, not a tick: recording a payment never moves money. */
const RECORD_PAYMENT_ICON = "pencil-outline";

/**
 * A pill button whose label wraps instead of truncating (Paper's Button keeps
 * its label to one line). Used for the hero actions and Open group, where
 * long names or large text must stay readable.
 */
function ActionButton({
  mode,
  icon,
  label,
  testID,
  accessibilityLabel,
  accessibilityHint,
  onPress,
  style,
}: {
  mode: "contained" | "outlined";
  icon: string;
  label: string;
  testID: string;
  accessibilityLabel: string;
  accessibilityHint?: string;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const contained = mode === "contained";
  const ink = contained ? theme.colors.onPrimary : theme.colors.primary;
  return (
    <TouchableRipple
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={[
        styles.actionButton,
        contained
          ? { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary }
          : { borderColor: theme.colors.outline },
        style,
      ]}
    >
      <View style={styles.actionButtonInner}>
        <Icon source={icon} size={18} color={ink} />
        <Text variant="labelLarge" style={[styles.actionLabel, { color: ink }]}>
          {label}
        </Text>
      </View>
    </TouchableRipple>
  );
}

function HeroCard({
  tab,
  name,
  payeeUpiId,
  stacked,
  onAction,
}: {
  tab: PersonBalanceTab;
  name: string;
  payeeUpiId?: string | null;
  stacked: boolean;
  onAction: (intent: PersonSettleIntent) => void;
}) {
  const theme = useTheme();
  const first = settleFirstName(name);
  const amount = formatPeopleAmount(tab.amount, tab.currency);
  const headline = personTabHeadline(tab, name);
  const color = balanceAmountColor(amountTone(tab.direction), theme.colors, { dark: theme.dark });
  const payOption = personPayOption(tab, payeeUpiId);
  const payHint = personPayHint(payOption, tab, name);
  return (
    <View
      testID="person-hero"
      style={[styles.hero, { backgroundColor: theme.colors.elevation.level2, borderColor: theme.colors.outlineVariant }]}
    >
      <View accessible accessibilityLabel={`${headline}, ${amount}`} testID="person-hero-summary">
        <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
          {headline}
        </Text>
        <Text testID="person-hero-amount" variant="displaySmall" style={[styles.heroAmount, { color }]}>
          {amount}
        </Text>
      </View>
      {tab.direction === "receive" ? (
        <View style={[styles.actions, stacked ? styles.actionsStacked : null]}>
          <ActionButton
            mode="outlined"
            icon="bell-outline"
            label="Remind"
            testID="person-remind"
            accessibilityLabel={`Remind ${first}`}
            onPress={() => onAction("remind")}
            style={stacked ? styles.actionFull : styles.actionFlex}
          />
          <ActionButton
            mode="contained"
            icon={RECORD_PAYMENT_ICON}
            label="Record payment"
            testID="person-record"
            accessibilityLabel={`Record a payment from ${first}`}
            onPress={() => onAction("record")}
            style={stacked ? styles.actionFull : styles.actionFlex}
          />
        </View>
      ) : (
        <View style={styles.payBlock}>
          {/* "Pay" only when the next screen opens a UPI payment; otherwise the
              user records how they paid (name-only, non-INR, no UPI ID). */}
          <ActionButton
            mode="contained"
            icon={payOption.upi ? "cellphone-arrow-down" : RECORD_PAYMENT_ICON}
            label={payOption.upi ? `Pay ${first}` : "Record payment"}
            testID="person-pay"
            accessibilityLabel={payOption.upi ? `Pay ${first} ${amount}` : `Record a payment to ${first}, ${amount}`}
            accessibilityHint={payHint || undefined}
            onPress={() => onAction("pay")}
            style={styles.actionFull}
          />
          <Text testID="person-pay-hint" variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {payHint}
          </Text>
        </View>
      )}
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
        SharedMoney records payments. It doesn't move money.
      </Text>
    </View>
  );
}

function HistoryRow({ line, onPress }: { line: PersonHistoryLine; onPress?: (line: PersonHistoryLine) => void }) {
  const theme = useTheme();
  const color = balanceAmountColor(line.tone === "receive" ? 1 : -1, theme.colors, { dark: theme.dark });
  const isBill = line.kind === "bill";
  // A plain Pressable (not a gesture-only touchable) so web clicks and
  // keyboard activation open the bill too.
  return (
    <Pressable
      testID={`person-history-${line.id}`}
      accessible
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={line.accessibilityLabel}
      accessibilityHint={onPress ? (isBill ? "Opens the bill" : "Opens the payment") : undefined}
      disabled={!onPress}
      onPress={onPress ? () => onPress(line) : undefined}
      style={({ pressed }) => [
        styles.historyRow,
        { backgroundColor: pressed && onPress ? theme.colors.surfaceVariant : theme.colors.elevation.level1 },
      ]}
    >
      <View style={[styles.historyIcon, { backgroundColor: theme.colors.surfaceVariant }]}>
        <Icon
          source={isBill ? "receipt-text-outline" : "cash-check"}
          size={20}
          color={theme.colors.onSurfaceVariant}
        />
      </View>
      <View style={styles.historyBody}>
        <Text variant="titleSmall" style={[styles.bold, { color: theme.colors.onSurface }]}>
          {line.title}
        </Text>
        {line.kind === "bill" ? (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {line.detail}
          </Text>
        ) : (
          <>
            {line.detail ? (
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                {line.detail}
              </Text>
            ) : null}
            <Text
              variant="labelSmall"
              style={[styles.chip, { backgroundColor: theme.colors.surfaceVariant, color: theme.colors.onSurfaceVariant }]}
            >
              {line.recordedBy}
            </Text>
          </>
        )}
      </View>
      <View style={styles.historyAmount}>
        {line.kind === "bill" ? (
          line.share ? (
            <>
              <Text variant="bodySmall" style={[styles.historyAmountText, { color: theme.colors.onSurfaceVariant }]}>{line.shareLabel}</Text>
              <Text variant="titleSmall" style={[styles.bold, styles.historyAmountText, { color }]}>{line.share}</Text>
            </>
          ) : null
        ) : (
          <>
            <Text variant="bodySmall" style={[styles.historyAmountText, { color: theme.colors.onSurfaceVariant }]}>{line.amountLabel}</Text>
            <Text variant="titleSmall" style={[styles.bold, styles.historyAmountText, { color }]}>{line.amount}</Text>
          </>
        )}
      </View>
    </Pressable>
  );
}

/** Presentational Person screen; `PersonScreen` below feeds it live data. */
export function PersonView({
  person,
  fallbackName,
  loading,
  failed,
  onRetryBalances,
  tabs,
  selectedTabId,
  onSelectTab,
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
  const tab = tabs.find((entry) => entry.id === selectedTabId) ?? tabs[0] ?? null;
  const status = person ? personStatus(person) : null;
  // Not memoised: "Today" must follow the clock, and the list is short.
  const days = personHistoryDays(history.lines, now ?? new Date());

  let body: React.ReactNode;
  if (loading && !person) {
    body = (
      <View testID="person-loading" style={styles.loading}>
        <View style={[styles.loadingCard, { backgroundColor: theme.colors.surfaceVariant }]} />
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>Loading balances…</Text>
      </View>
    );
  } else if (!tab && failed) {
    body = (
      <View testID="person-balances-error" style={styles.settled}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface, textAlign: "center" }}>
          Couldn’t load balances
        </Text>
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
        {tabs.length > 1 ? (
          <View testID="person-tabs" accessibilityRole="tablist" style={styles.tabs}>
            {tabs.map((entry) => (
              <TabCard
                key={entry.id}
                tab={entry}
                name={name}
                selected={entry.id === tab.id}
                onPress={() => onSelectTab(entry.id)}
              />
            ))}
          </View>
        ) : null}
        <HeroCard
          tab={tab}
          name={name}
          payeeUpiId={payeeUpiId}
          stacked={stacked}
          onAction={(intent) => setSettle({ intent, tab })}
        />
        {sendLink ? (
          <ActionButton
            mode="outlined"
            icon="link-variant"
            label={sendLink.label}
            testID="person-send-link"
            accessibilityLabel={sendLink.accessibilityLabel}
            accessibilityHint={sendLink.hint}
            onPress={sendLink.onPress}
            style={styles.sendLink}
          />
        ) : null}
        <Text
          variant="titleSmall"
          accessibilityRole="header"
          style={[styles.sectionTitle, { color: theme.colors.onSurfaceVariant }]}
        >
          {`History · ${personTabTitle(tab)} · ${tab.currency}`}
        </Text>
        {history.loading && history.lines.length === 0 ? (
          <Text testID="person-history-loading" variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            Loading history…
          </Text>
        ) : null}
        {history.failed ? (
          <View style={styles.inlineRow}>
            <Text testID="person-history-error" variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, flexShrink: 1 }}>
              Couldn’t load the history.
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
        ) : null}
        {!history.loading && !history.failed && history.lines.length === 0 ? (
          <Text testID="person-history-empty" variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
            {history.hasMore ? "No bills with them in the latest activity." : "No bills or payments with them here yet."}
          </Text>
        ) : null}
        {days.map((day) => (
          <View key={day.label} style={styles.day}>
            <Text
              variant="labelMedium"
              accessibilityRole="header"
              style={[styles.dayLabel, { color: theme.colors.onSurfaceVariant }]}
            >
              {day.label.toUpperCase()}
            </Text>
            <View style={styles.list}>
              {day.lines.map((line) => <HistoryRow key={line.id} line={line} onPress={onOpenHistoryLine} />)}
            </View>
          </View>
        ))}
        {history.hasMore ? (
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
        ) : null}
        <ActionButton
          mode="outlined"
          icon="account-group-outline"
          label={`Open ${personTabTitle(tab)}`}
          testID="person-open-group"
          accessibilityLabel={`Open ${personTabTitle(tab)}`}
          onPress={() => onOpenGroup(tab.groupId)}
          style={styles.openGroup}
        />
      </>
    );
  }

  const line = settle?.tab.line ?? null;

  return (
    <View testID="person-screen" style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Appbar.Header style={{ backgroundColor: theme.colors.background }}>
        <Appbar.BackAction onPress={onBack} accessibilityLabel="Back to People" testID="person-back" />
        <Appbar.Content title="" />
      </Appbar.Header>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={[styles.identity, stacked ? styles.identityStacked : null]}>
          <PersonAvatar name={name} uri={person?.avatarUrl ?? null} personKey={person?.key ?? name} size={56} />
          <View testID="person-identity-text" style={[styles.identityText, stacked ? styles.identityTextStacked : null]}>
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
            {status ? (
              <PersonStatusChip
                testID="person-status"
                status={status}
                surfaceColor={theme.colors.background}
                label={`${status.chip} · ${status.detail}`}
                accessibilityLabel={`${status.chip}, ${status.detail}`}
                wrap
              />
            ) : null}
            {claimedAs ? (
              <Text
                testID="person-claimed-as"
                variant="bodySmall"
                style={[styles.claimedAs, { color: theme.colors.onSurfaceVariant }]}
              >
                {claimedAs}
              </Text>
            ) : null}
          </View>
        </View>
        {body}
        <View style={styles.clearance} />
      </ScrollView>
      {settle && line && currentUserId ? (
        <PeopleSettleForm
          line={line}
          name={name}
          currentUserId={currentUserId}
          onRecordSettlement={onRecordSettlement}
          onRemind={onRemind}
          onClose={() => setSettle(null)}
        />
      ) : null}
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

/** Person screen (slice 5): balances and history with one person. */
export function PersonScreen({ personKey, fallbackName, onBack, onOpenGroup, onOpenBill }: PersonScreenProps) {
  const { user, signOut } = useAuth();
  const settlements = usePeopleSettlements();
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
  const [selectedTabId, setSelectedTabId] = useState<string | null>(null);
  const tab = tabs.find((entry) => entry.id === selectedTabId) ?? tabs[0] ?? null;

  // "Send <name> a link" only while the `invite_claim` server switch is on.
  const inviteClaimOn = useServerSwitch(INVITE_CLAIM_SWITCH);
  const [linkTarget, setLinkTarget] = useState<SendClaimLinkTarget | null>(null);
  const sendLinkParticipantId = tab?.line.other.participant_id ?? "";
  // Fetched only with the switch on: a former member never gets the entry point.
  const sendLinkGroupId = inviteClaimOn && tab && sendLinkParticipantId ? tab.groupId : null;
  const sendLinkParticipants = useParticipants(sendLinkGroupId, { enabled: sendLinkGroupId !== null });
  const sendLinkTarget: SendClaimLinkTarget | null = tab && person && sendLinkParticipantId && canSendClaimLink({
    enabled: inviteClaimOn,
    viewerIsGuest: isGuestUser(user),
    viewerIsActiveMember: (groups ?? []).some((group) => group.id === tab.groupId && hasActiveSettlementMembership(group)),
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
  const sendLinkCopy = sendLinkTarget ? claimLinkCopy(sendLinkTarget.personName, sendLinkTarget.groupName) : null;

  // "Joined as <name>": only for a person with an account, and only for
  // viewers who already see the group's invitations list.
  const claimedAsGroupId = tab
    && sendLinkParticipantId
    && accountUserId(tab.line.other) !== null
    && !isGuestUser(user)
    && !isHiddenLedger(tab.kind ?? null)
    && (groups ?? []).some((group) => group.id === tab.groupId && hasActiveSettlementMembership(group))
    ? tab.groupId
    : null;
  const claimedAsInvitations = useGroupInvitations(claimedAsGroupId, { enabled: claimedAsGroupId !== null });
  const claimedAs = claimedAsGroupId
    ? claimedAsLine(claimedAsInvitations.data, sendLinkParticipantId)
    : null;

  const transactions = useTransactions(tab?.groupId ?? null, { enabled: Boolean(tab) });
  const groupSettlements = useSettlements(tab?.groupId ?? null, { enabled: Boolean(tab) });

  // UPI is only ever offered to an INR payee with an account (the form checks again).
  // No profile lookup for a name-only or invited payee: they have no UPI ID.
  const payeeUpiId = usePayeeUpiId(tab);

  const lines = useMemo(() => {
    if (!tab || !person) return [];
    return personHistoryLines({
      transactions: transactions.data,
      settlements: groupSettlements.data.settlements,
      groupId: tab.groupId,
      currency: tab.currency,
      you: { participantId: tab.line.you.participant_id, userId: user?.id ?? null },
      them: {
        participantId: tab.line.other.participant_id,
        userId: accountUserId(tab.line.other),
        name: person.displayName,
      },
    });
  }, [tab, person, transactions.data, groupSettlements.data.settlements, user?.id]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [onBack]);

  return (
    <>
    <PersonView
      person={person}
      fallbackName={lastName.current || "Someone"}
      loading={settlements.isLoading}
      failed={Boolean(settlements.error)}
      onRetryBalances={() => {
        void settlements.refetch();
      }}
      tabs={tabs}
      selectedTabId={tab?.id ?? null}
      onSelectTab={setSelectedTabId}
      history={{
        lines,
        loading: transactions.isLoading || groupSettlements.isLoading,
        failed: Boolean(transactions.error || groupSettlements.error),
        hasMore: Boolean(transactions.hasNextPage),
        loadingMore: transactions.isFetchingNextPage,
        onRetry: () => {
          void transactions.refetch();
          void groupSettlements.refetch();
        },
        onLoadMore: () => {
          void transactions.fetchNextPage();
        },
      }}
      payeeUpiId={payeeUpiId}
      currentUserId={user?.id ?? null}
      onBack={onBack}
      onOpenGroup={onOpenGroup}
      onOpenHistoryLine={tab && onOpenBill
        ? (line) => {
          const target = personHistoryOpenTarget(line, transactions.data, groupSettlements.data.settlements);
          if (target) onOpenBill(tab.groupId, target);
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
  container: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16, paddingTop: 4 },
  clearance: { height: 32 },
  bold: { fontWeight: "700" },
  identity: { flexDirection: "row", alignItems: "center", gap: 14, marginBottom: 16 },
  identityStacked: { flexDirection: "column", alignItems: "flex-start" },
  identityText: { flex: 1, minWidth: 0, gap: 6, alignItems: "flex-start" },
  // In the column layout the avatar stays left, but the text column must take the
  // full row width so a long one-word name ellipsizes instead of running off-screen.
  identityTextStacked: { alignSelf: "stretch" },
  claimedAs: { alignSelf: "stretch" },
  personName: { maxWidth: "100%" },
  chip: { borderRadius: 8, overflow: "hidden", paddingHorizontal: 8, paddingVertical: 3, alignSelf: "flex-start" },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  tab: { minHeight: 56, minWidth: 120, flexGrow: 1, borderRadius: 16, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 8, gap: 2 },
  hero: { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, padding: 18, gap: 14 },
  heroAmount: { fontWeight: "700", marginTop: 4 },
  // Wraps to one button per row whenever the pair does not fit side by side.
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  // Narrow (< 360 px) or large text: one full-width button per line.
  // No wrap: a wrapping column line shrinks to its widest button, so stretch had nothing to fill.
  actionsStacked: { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch" },
  actionFull: { alignSelf: "stretch" },
  action: { borderRadius: 24 },
  // Grow to share the row, never shrink below the label's natural width.
  actionFlex: { flexGrow: 1, flexShrink: 0, flexBasis: "auto" },
  actionButton: {
    minHeight: 48,
    maxWidth: "100%",
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 10,
    justifyContent: "center",
    overflow: "hidden",
  },
  actionButtonInner: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  actionLabel: { flexShrink: 1, textAlign: "center" },
  actionContent: { minHeight: 48 },
  payBlock: { gap: 8 },
  sectionTitle: { marginTop: 24, marginBottom: 4 },
  inlineRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  day: { marginTop: 12 },
  dayLabel: { marginBottom: 6, letterSpacing: 0.5 },
  list: { gap: DENSE_CARD_GAP },
  // No wrap: the amount column stays on the right of every row; the body wraps instead.
  historyRow: { flexDirection: "row", alignItems: "flex-start", gap: 12, borderRadius: 16, padding: 12 },
  historyIcon: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  historyBody: { flex: 1, minWidth: 0, gap: 4 },
  historyAmount: { alignItems: "flex-end", flexShrink: 0, maxWidth: "50%" },
  historyAmountText: { textAlign: "right" },
  openGroup: { marginTop: 20, borderRadius: 24 },
  sendLink: { marginTop: 12, alignSelf: "stretch" },
  loading: { gap: 12 },
  loadingCard: { height: 160, borderRadius: 24 },
  settled: { paddingVertical: 48, gap: 8 },
});
