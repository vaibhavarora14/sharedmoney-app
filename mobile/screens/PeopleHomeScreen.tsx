import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import {
  Appbar,
  Button,
  Dialog,
  Icon,
  Portal,
  Surface,
  Text,
  TouchableRipple,
  useTheme,
} from "react-native-paper";
import { floatingNavListClearance } from "../components/FloatingNavBar";
import { PersonAvatar } from "../components/PersonAvatar";
import { shellHeaderStyle, shellHeaderTitle } from "../components/ShellHeaderTitle";
import { PersonStatusChip } from "../components/PersonStatusChip";
import { useAuth } from "../contexts/AuthContext";
import { useGroups } from "../hooks/useGroups";
import { CreateGroupScreen } from "./CreateGroupScreen";
import {
  PeopleSettleForm,
  usePayeeUpiId,
  usePeopleRecordSettlement,
  type SettlementSaveInput,
} from "./PeopleSettleForm";
import type { Group } from "../types";
import { usePeopleSettlements } from "../hooks/usePeopleSettlements";
import { darkTheme, lightTheme } from "../theme";
import { balanceAmountColor } from "../utils/balanceRowLabels";
import { BALANCE_ROW_LAYOUT } from "../utils/balanceRowLayout";
import {
  DENSE_AVATAR_SIZE,
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_PADDING_H,
  DENSE_CARD_PADDING_V,
  DENSE_ROW_MIN_HEIGHT,
  denseCardSurface,
} from "../utils/denseListTokens";
import { peopleBalancesByCurrency, type PersonBalances } from "../utils/peopleBalances";
import { peopleCardPay, peopleCardPayCandidate, type PeopleCardPay } from "../utils/peopleCardPay";
import {
  directionWords,
  formatPeopleAmount,
  keptSeparateText,
  peopleHomeHeadline,
  peopleHomeSections,
  peopleHomeSummary,
  personAmountLines,
  personDirectionLabel,
  personGroupsMoreText,
  personGroupsSummary,
  personNameLayout,
  personRowAccessibilityLabel,
  type PeopleHomeSummary,
} from "../utils/peopleHome";
import { personStatus } from "../utils/personStatus";
import { hasActiveSettlementMembership } from "../utils/settlementMembership";

/**
 * The balance card is dark in both themes (12-people, 12-people-dark), so its
 * ink comes from the dark palette; light mode uses the brand ink as the card.
 */
export const BALANCE_CARD_COLORS = {
  light: { background: lightTheme.colors.onSurface, border: lightTheme.colors.onSurface },
  dark: { background: darkTheme.colors.elevation.level3, border: darkTheme.colors.outlineVariant },
  label: darkTheme.colors.onSurfaceVariant,
  number: "#FFFFFF",
  owed: darkTheme.colors.tertiary,
  owe: darkTheme.colors.secondary,
  settleBackground: "#FFFFFF",
  settleInk: lightTheme.colors.onSurface,
  /** "Pay {first}": outlined, secondary to the filled Settle up. */
  payBorder: darkTheme.colors.onSurfaceVariant,
  payInk: "#FFFFFF",
  payRipple: "rgba(255, 255, 255, 0.16)",
} as const;

export type PeopleHomeViewProps = {
  people: PersonBalances[];
  preferredCurrency?: string | null;
  /** First load with nothing to show yet. */
  loading: boolean;
  /** The last request failed (saved balances, if any, stay on screen). */
  refreshFailed: boolean;
  /** The viewer is in at least one active group. */
  hasActiveGroups: boolean;
  headerRight?: React.ReactNode;
  onRetry: () => void;
  onSettleUp: () => void;
  onSplitPress: () => void;
  onCreateGroup: () => void;
  onOpenGroup: (groupId: string) => void;
  /** Space under the last row so it scrolls clear of the floating nav (nav height + 16). */
  listBottomPadding?: number;
  /** When set (people_home Person screen, slice 5), a row opens the person instead of a group. */
  onOpenPerson?: (person: PersonBalances) => void;
  /**
   * Slice 10: the balance card's "Pay {first}" for the one INR debt whose payee
   * has a UPI ID (see `peopleCardPay`). Null or absent: no Pay button.
   */
  cardPay?: PeopleCardPay | null;
  /** Needed to open the settle form from the card's Pay. */
  currentUserId?: string | null;
  onRecordSettlement?: (data: SettlementSaveInput) => Promise<void>;
};

/**
 * Smallest the hero amount may shrink to (of its scaled size) so it stays on one
 * line. At the largest text size 0.4 of displaySmall is still well above body text.
 */
export const PEOPLE_HERO_MIN_FONT_SCALE = 0.4;

/** Avatar size on a person row; the divider starts after it. */
const PERSON_AVATAR_SIZE = DENSE_AVATAR_SIZE + 8;

function BalanceCard({
  summary,
  onSettleUp,
  pay,
  onPay,
}: {
  summary: PeopleHomeSummary;
  onSettleUp: () => void;
  pay?: PeopleCardPay | null;
  onPay?: () => void;
}) {
  const theme = useTheme();
  const primary = summary.primary;
  if (!primary) return null;
  const card = theme.dark ? BALANCE_CARD_COLORS.dark : BALANCE_CARD_COLORS.light;
  const headline = peopleHomeHeadline(primary);
  const netText = formatPeopleAmount(primary.net, primary.currency);
  const owedText = formatPeopleAmount(primary.owedToYou, primary.currency);
  const oweText = formatPeopleAmount(primary.youOwe, primary.currency);
  const barTotal = primary.owedToYou + primary.youOwe;
  const separateText = summary.separate.map(keptSeparateText).join(", ");
  const spoken = [
    `${headline}${primary.net === 0 ? "" : ` ${netText}`}`,
    `Owed to you ${owedText}`,
    `You owe ${oweText}`,
    separateText ? `Kept separate ${separateText}` : "",
  ].filter(Boolean).join(". ");

  return (
    <View
      testID="people-balance-card"
      style={[styles.card, { backgroundColor: card.background, borderColor: card.border }]}
    >
      <View style={styles.cardTop}>
        <View
          style={styles.cardHeadline}
          accessible
          accessibilityLabel={spoken}
          testID="people-balance-summary"
        >
          <View style={styles.cardLabelRow}>
            <Icon
              source={primary.net < 0 ? "arrow-top-right" : "arrow-bottom-left"}
              size={16}
              color={primary.net < 0 ? BALANCE_CARD_COLORS.owe : BALANCE_CARD_COLORS.owed}
            />
            <Text variant="bodyMedium" style={{ color: BALANCE_CARD_COLORS.label, flexShrink: 1 }}>
              {headline}
            </Text>
          </View>
          {primary.net === 0 ? null : (
            <Text
              testID="people-balance-net"
              variant="displaySmall"
              // An amount must never split mid-number ("₹1,4" / "50"): keep it on one
              // line and let it shrink to fit the card. Text still scales with the
              // user's setting first, so it stays large at the biggest sizes.
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={PEOPLE_HERO_MIN_FONT_SCALE}
              style={[styles.cardNumber, { color: BALANCE_CARD_COLORS.number }]}
            >
              {netText}
            </Text>
          )}
        </View>
        <Button
          mode="contained"
          testID="people-settle-up"
          accessibilityLabel="Settle up"
          buttonColor={BALANCE_CARD_COLORS.settleBackground}
          textColor={BALANCE_CARD_COLORS.settleInk}
          onPress={onSettleUp}
          contentStyle={styles.settleContent}
          labelStyle={styles.settleLabel}
          style={styles.settleButton}
        >
          Settle up
        </Button>
      </View>
      {barTotal > 0 ? (
        <View style={styles.bar} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {primary.owedToYou > 0 ? (
            <View style={[styles.barPart, { flex: primary.owedToYou, backgroundColor: BALANCE_CARD_COLORS.owed }]} />
          ) : null}
          {primary.youOwe > 0 ? (
            <View style={[styles.barPart, { flex: primary.youOwe, backgroundColor: BALANCE_CARD_COLORS.owe }]} />
          ) : null}
        </View>
      ) : null}
      <View style={styles.cardColumns} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <View style={styles.cardColumn}>
          <Text variant="bodySmall" style={{ color: BALANCE_CARD_COLORS.label }}>Owed to you</Text>
          <Text variant="titleMedium" style={[styles.cardFigure, { color: BALANCE_CARD_COLORS.owed }]}>{owedText}</Text>
        </View>
        <View style={styles.cardColumn}>
          <Text variant="bodySmall" style={{ color: BALANCE_CARD_COLORS.label }}>You owe</Text>
          <Text variant="titleMedium" style={[styles.cardFigure, { color: BALANCE_CARD_COLORS.owe }]}>{oweText}</Text>
        </View>
        {summary.separate.length > 0 ? (
          <View style={styles.cardColumn} testID="people-kept-separate">
            <Text variant="bodySmall" style={{ color: BALANCE_CARD_COLORS.label }}>Kept separate</Text>
            {summary.separate.map((total) => (
              <Text
                key={total.currency}
                variant="titleMedium"
                style={[
                  styles.cardFigure,
                  { color: total.net < 0 ? BALANCE_CARD_COLORS.owe : BALANCE_CARD_COLORS.owed },
                ]}
              >
                {keptSeparateText(total)}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
      {pay && onPay ? (
        // Its own full-width row under the figures, so it fits at 320 px and
        // at large text without squeezing Settle up or the amount.
        <TouchableRipple
          testID="people-card-pay"
          accessibilityRole="button"
          accessibilityLabel={pay.accessibilityLabel}
          accessibilityHint={pay.accessibilityHint}
          rippleColor={BALANCE_CARD_COLORS.payRipple}
          onPress={onPay}
          style={[styles.cardPay, { borderColor: BALANCE_CARD_COLORS.payBorder }]}
        >
          <View style={styles.cardPayInner}>
            <Icon source="cellphone-arrow-down" size={18} color={BALANCE_CARD_COLORS.payInk} />
            <Text variant="labelLarge" style={[styles.cardPayLabel, { color: BALANCE_CARD_COLORS.payInk }]}>
              {pay.label}
            </Text>
          </View>
        </TouchableRipple>
      ) : null}
    </View>
  );
}

function PersonRow({
  person,
  expandedText,
  first,
  opensPerson,
  onPress,
}: {
  person: PersonBalances;
  expandedText: boolean;
  /** The first row in its card has no divider above it. */
  first: boolean;
  opensPerson: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const label = personDirectionLabel(person);
  const lines = personAmountLines(person);
  const amountBlocks = label
    ? [{ label, lines }]
    : lines.map((line) => ({ label: directionWords(line.direction), lines: [line] }));
  const groupsLine = personGroupsSummary(person);
  const moreGroups = personGroupsMoreText(person);
  const colorFor = (direction: string) =>
    balanceAmountColor(
      direction === "receive" ? 1 : direction === "pay" ? -1 : 0,
      theme.colors,
      { dark: theme.dark },
    );

  const nameLayout = personNameLayout(person.displayName);
  // The chip line spans the whole text column (under the amounts too), so the
  // one-line chip never has to wrap. At large text it stays under the name.
  const statusLine = (
    <View testID={`person-status-line-${person.key}`} style={styles.rowStatus}>
      <PersonStatusChip
        testID={`person-status-${person.key}`}
        status={personStatus(person)}
        surfaceColor={denseCardSurface(theme).backgroundColor}
      />
    </View>
  );

  return (
    <View>
      {first ? null : (
        <View
          testID={`person-divider-${person.key}`}
          style={[styles.divider, { backgroundColor: theme.colors.outlineVariant }]}
        />
      )}
      <Pressable
        testID={`person-row-${person.key}`}
        accessibilityRole="button"
        accessibilityLabel={personRowAccessibilityLabel(person)}
        accessibilityHint={
          opensPerson
            ? "Opens their balances and history"
            : person.groups.length > 1 ? "Choose a group to open" : "Opens the group"
        }
        onPress={onPress}
        style={({ pressed }) => [
          styles.row,
          pressed ? { backgroundColor: theme.colors.surfaceVariant } : null,
        ]}
      >
        <PersonAvatar
          name={person.displayName}
          uri={person.avatarUrl}
          personKey={person.key}
          size={PERSON_AVATAR_SIZE}
        />
        <View style={styles.rowMain}>
        <View style={[styles.rowBody, expandedText ? styles.rowBodyStacked : null]}>
          <View style={[styles.rowText, expandedText ? styles.rowTextStacked : null]}>
            {/* Names are never cut: up to two lines, or all of it at large text. */}
            <Text
              variant="titleMedium"
              testID={`person-name-${person.key}`}
              accessibilityLabel={person.displayName}
              numberOfLines={nameLayout.singleLine ? 1 : expandedText ? undefined : 2}
              ellipsizeMode="tail"
              style={[styles.rowName, { color: theme.colors.onSurface }]}
            >
              {nameLayout.text}
            </Text>
            {/*
              Only the group name is cut; "+N" stays pinned after it (Design Q1).
              "+N" starts with a no-break space: a plain leading space collapses
              at the start of a flex item on web ("SF trip+1"). At large text the
              name and "+N" are one wrapping Text, so the no-break space keeps
              "+N" with the last word and it never wraps onto a line alone.
            */}
            {groupsLine ? (
              <View testID={`person-groups-${person.key}`} style={styles.groupsLine}>
                <Text
                  variant="bodyMedium"
                  testID={`person-group-name-${person.key}`}
                  numberOfLines={expandedText ? undefined : 1}
                  style={[styles.groupName, { color: theme.colors.onSurfaceVariant }]}
                >
                  {person.groups[0].groupName}
                  {expandedText && moreGroups ? (
                    <Text
                      variant="bodyMedium"
                      testID={`person-groups-more-${person.key}`}
                      style={{ color: theme.colors.onSurfaceVariant }}
                    >
                      {moreGroups}
                    </Text>
                  ) : null}
                </Text>
                {!expandedText && moreGroups ? (
                  <Text
                    variant="bodyMedium"
                    testID={`person-groups-more-${person.key}`}
                    numberOfLines={1}
                    style={[styles.groupsMore, { color: theme.colors.onSurfaceVariant }]}
                  >
                    {moreGroups}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {expandedText ? statusLine : null}
          </View>
          <View
            testID={`person-amounts-${person.key}`}
            style={[styles.rowAmounts, expandedText ? styles.rowAmountsStacked : null]}
          >
            {/*
              Every row uses the single-currency style: a small direction label,
              then the amount. Currencies that point the same way share one
              label; when they differ, each currency gets its own label + amount.
            */}
            {amountBlocks.map((block) => (
              <React.Fragment key={block.lines[0].currency}>
                <Text
                  variant="bodySmall"
                  testID={`person-amount-label-${person.key}-${block.lines[0].currency}`}
                  style={{ color: colorFor(block.lines[0].direction) }}
                >
                  {block.label}
                </Text>
                {block.lines.map((line) => (
                  <Text
                    key={line.currency}
                    testID={`person-amount-${person.key}-${line.currency}`}
                    variant="titleMedium"
                    style={[styles.rowAmount, { color: colorFor(line.direction) }]}
                  >
                    {line.text}
                  </Text>
                ))}
              </React.Fragment>
            ))}
          </View>
        </View>
        {expandedText ? null : statusLine}
        </View>
        <Icon source="chevron-right" size={22} color={theme.colors.onSurfaceVariant} />
      </Pressable>
    </View>
  );
}

function EmptyPeople({
  onSplitPress,
  onCreateGroup,
}: {
  onSplitPress: () => void;
  onCreateGroup: () => void;
}) {
  const theme = useTheme();
  const steps = [
    { icon: "account-multiple-outline", label: "1 · Who was there" },
    { icon: "receipt-text-outline", label: "2 · The amount" },
    { icon: "link-variant", label: "3 · Send links" },
  ];
  return (
    <View testID="people-empty-state" style={styles.empty}>
      <View
        style={[styles.emptyIllustration, { borderColor: theme.colors.outline }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {[0, 1].map((index) => (
          <View key={index} style={styles.emptyGhostRow}>
            <View style={[styles.emptyGhostAvatar, { borderColor: theme.colors.outline }]} />
            <View style={styles.emptyGhostLines}>
              <View style={[styles.emptyGhostLine, { width: "70%", backgroundColor: theme.colors.surfaceVariant }]} />
              <View style={[styles.emptyGhostLine, { width: "40%", backgroundColor: theme.colors.surfaceVariant }]} />
            </View>
          </View>
        ))}
      </View>
      <Text
        variant="headlineSmall"
        accessibilityRole="header"
        style={[styles.emptyTitle, { color: theme.colors.onSurface }]}
      >
        Who do you split with?
      </Text>
      <Text variant="bodyLarge" style={[styles.emptyBody, { color: theme.colors.onSurfaceVariant }]}>
        Split a bill with anyone. Each person gets one running balance here. They don't need the app.
      </Text>
      <View style={styles.emptySteps}>
        {steps.map((step) => (
          <View key={step.label} style={styles.emptyStep}>
            <View style={[styles.emptyStepIcon, { backgroundColor: theme.colors.primaryContainer }]}>
              <Icon source={step.icon} size={22} color={theme.colors.onPrimaryContainer} />
            </View>
            <Text variant="labelLarge" style={{ color: theme.colors.onSurface, textAlign: "center" }}>
              {step.label}
            </Text>
          </View>
        ))}
      </View>
      <Button
        mode="contained"
        icon="plus"
        testID="people-empty-split"
        accessibilityLabel="Split a bill"
        onPress={onSplitPress}
        style={styles.emptyPrimary}
        contentStyle={styles.emptyPrimaryContent}
        labelStyle={styles.settleLabel}
      >
        Split a bill
      </Button>
      <Button
        mode="text"
        testID="people-empty-new-group"
        accessibilityLabel="Start a group for a trip or flat"
        onPress={onCreateGroup}
        contentStyle={{ minHeight: 48 }}
      >
        Start a group for a trip or flat
      </Button>
    </View>
  );
}

/** Presentational People home; the screen below feeds it live data. */
export function PeopleHomeView({
  people,
  preferredCurrency,
  loading,
  refreshFailed,
  hasActiveGroups,
  headerRight,
  onRetry,
  onSettleUp,
  onSplitPress,
  onCreateGroup,
  onOpenGroup,
  listBottomPadding = floatingNavListClearance(),
  onOpenPerson,
  cardPay,
  currentUserId,
  onRecordSettlement,
}: PeopleHomeViewProps) {
  const theme = useTheme();
  const rowsSurface = denseCardSurface(theme);
  const { fontScale } = useWindowDimensions();
  const expandedText = fontScale > 1;
  const [chooser, setChooser] = useState<PersonBalances | null>(null);
  // The card's Pay: the one line it opened the settle form for.
  const [paying, setPaying] = useState<PeopleCardPay | null>(null);
  const canPay = Boolean(cardPay && currentUserId && onRecordSettlement);
  const summary = useMemo(
    () => peopleHomeSummary(people, preferredCurrency),
    [people, preferredCurrency],
  );
  const sections = useMemo(() => peopleHomeSections(people), [people]);

  const openPerson = (person: PersonBalances) => {
    if (onOpenPerson) {
      onOpenPerson(person);
      return;
    }
    // Without the Person screen a person opens their group.
    if (person.groups.length === 1) {
      onOpenGroup(person.groups[0].groupId);
      return;
    }
    setChooser(person);
  };

  const renderSection = (title: string, list: PersonBalances[], testID: string) => {
    if (list.length === 0) return null;
    return (
      <View testID={testID}>
        <Text
          variant="titleSmall"
          accessibilityRole="header"
          style={[styles.sectionTitle, { color: theme.colors.onSurfaceVariant }]}
        >
          {title}
        </Text>
        {/* One card per section with dividers between people (12-people). */}
        <Surface
          testID={`${testID}-card`}
          elevation={rowsSurface.elevation}
          style={[styles.list, { backgroundColor: rowsSurface.backgroundColor }]}
        >
          {list.map((person, index) => (
            <PersonRow
              key={person.key}
              person={person}
              expandedText={expandedText}
              first={index === 0}
              opensPerson={Boolean(onOpenPerson)}
              onPress={() => openPerson(person)}
            />
          ))}
        </Surface>
      </View>
    );
  };

  let body: React.ReactNode;
  if (loading && people.length === 0) {
    body = (
      <View testID="people-loading" style={styles.loading}>
        <View style={[styles.loadingCard, { backgroundColor: theme.colors.surfaceVariant }]} />
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          Loading balances…
        </Text>
      </View>
    );
  } else if (people.length === 0 && refreshFailed) {
    body = null;
  } else if (people.length === 0 && hasActiveGroups) {
    body = (
      <View testID="people-all-even" style={styles.allEven}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface, textAlign: "center" }}>
          You're even with everyone
        </Text>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: "center" }}>
          People show up here when a shared bill leaves a balance.
        </Text>
      </View>
    );
  } else if (people.length === 0) {
    body = <EmptyPeople onSplitPress={onSplitPress} onCreateGroup={onCreateGroup} />;
  } else {
    body = (
      <>
        <BalanceCard
          summary={summary}
          onSettleUp={onSettleUp}
          pay={canPay ? cardPay : null}
          onPay={cardPay ? () => setPaying(cardPay) : undefined}
        />
        {renderSection(
          `Needs you · ${sections.needsYou.length}`,
          sections.needsYou,
          "people-section-needs-you",
        )}
        {renderSection(
          sections.needsYou.length > 0 ? "Everyone else" : "People",
          sections.everyoneElse,
          "people-section-everyone-else",
        )}
      </>
    );
  }

  return (
    <View testID="people-home" style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Appbar.Header style={shellHeaderStyle(theme.colors.background)}>
        <Appbar.Content title={shellHeaderTitle("People", theme.colors.onSurface)} />
        {headerRight}
      </Appbar.Header>
      {refreshFailed ? (
        <Text
          variant="bodySmall"
          testID="people-refresh-error"
          style={[styles.statusLine, { color: theme.colors.onSurfaceVariant }]}
        >
          {people.length > 0 ? "Couldn’t refresh. Showing the last balances · " : "Couldn’t load balances · "}
          <Text
            variant="bodySmall"
            onPress={onRetry}
            accessibilityRole="button"
            accessibilityLabel="Retry loading balances"
            testID="people-refresh-retry"
            style={{ color: theme.colors.primary, fontWeight: "600" }}
          >
            Retry
          </Text>
        </Text>
      ) : null}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {body}
        {/* The nav floats over this list: nav height + 16 lets the last row scroll fully clear. */}
        <View testID="people-list-clearance" style={{ height: listBottomPadding }} />
      </ScrollView>
      <Portal>
        <Dialog
          visible={chooser !== null}
          onDismiss={() => setChooser(null)}
          testID="person-group-chooser"
        >
          <Dialog.Title>{chooser ? `Open a group with ${chooser.displayName}` : ""}</Dialog.Title>
          <Dialog.Content style={styles.chooserList}>
            {chooser?.groups.map((group) => (
              <Button
                key={group.groupId}
                mode="outlined"
                testID={`person-group-${group.groupId}`}
                accessibilityLabel={`Open ${group.groupName}`}
                contentStyle={styles.chooserButton}
                onPress={() => {
                  setChooser(null);
                  onOpenGroup(group.groupId);
                }}
              >
                {group.groupName}
              </Button>
            ))}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setChooser(null)}>Cancel</Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
      {paying && currentUserId && onRecordSettlement ? (
        <PeopleSettleForm
          line={paying.tab.line}
          name={paying.person.displayName}
          currentUserId={currentUserId}
          onRecordSettlement={onRecordSettlement}
          onClose={() => setPaying(null)}
        />
      ) : null}
    </View>
  );
}

/** No active group means the first-run People empty state (02-people-empty). */
export function hasActivePeopleGroups(groups: Array<Pick<Group, "user_status">>): boolean {
  return groups.some((group) => hasActiveSettlementMembership(group));
}

type PeopleHomeScreenProps = Omit<
  PeopleHomeViewProps,
  | "people"
  | "preferredCurrency"
  | "loading"
  | "refreshFailed"
  | "hasActiveGroups"
  | "onRetry"
  | "onCreateGroup"
> & {
  onCreateGroup: (groupData: { name: string; description?: string }) => Promise<void>;
};

/** People home (people_home flag): one row per person across active groups, per currency. */
export function PeopleHomeScreen({ onCreateGroup, ...props }: PeopleHomeScreenProps) {
  const { user } = useAuth();
  const settlements = usePeopleSettlements();
  const { data: groups } = useGroups();
  const [creatingGroup, setCreatingGroup] = useState(false);
  const people = useMemo(
    () => peopleBalancesByCurrency(settlements.people, { groups }),
    [settlements.people, groups],
  );
  // Slice 10: one INR debt to an account holder → look up their UPI ID (only theirs).
  const payCandidate = useMemo(
    () => peopleCardPayCandidate(people, { groups: groups ?? [] }),
    [people, groups],
  );
  const payeeUpiId = usePayeeUpiId(payCandidate?.tab ?? null);
  const recordSettlement = usePeopleRecordSettlement();
  const hasActiveGroups = hasActivePeopleGroups(groups);
  return (
    <>
      <PeopleHomeView
        {...props}
        people={people}
        preferredCurrency={settlements.preferredCurrency}
        loading={settlements.isLoading}
        refreshFailed={Boolean(settlements.error)}
        hasActiveGroups={hasActiveGroups}
        cardPay={peopleCardPay(payCandidate, payeeUpiId)}
        currentUserId={user?.id ?? null}
        onRecordSettlement={recordSettlement}
        onRetry={() => {
          void settlements.refetch();
        }}
        onCreateGroup={() => setCreatingGroup(true)}
      />
      <CreateGroupScreen
        visible={creatingGroup}
        onCreateGroup={async (groupData) => {
          await onCreateGroup(groupData);
          setCreatingGroup(false);
        }}
        onDismiss={() => setCreatingGroup(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  statusLine: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 4,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 4,
  },
  card: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 18,
    gap: 14,
  },
  cardTop: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  cardHeadline: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 150,
  },
  cardLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardNumber: {
    fontWeight: "700",
    marginTop: 4,
  },
  settleButton: {
    borderRadius: 24,
  },
  settleContent: {
    minHeight: 48,
    paddingHorizontal: 8,
  },
  settleLabel: {
    fontWeight: "700",
  },
  cardPay: {
    alignSelf: "stretch",
    minHeight: 48,
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 10,
    justifyContent: "center",
    overflow: "hidden",
  },
  cardPayInner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  /** Wraps (never truncates) at large text or with a long first name. */
  cardPayLabel: {
    flexShrink: 1,
    textAlign: "center",
    fontWeight: "700",
  },
  bar: {
    flexDirection: "row",
    gap: 4,
    height: 6,
  },
  barPart: {
    borderRadius: 3,
  },
  cardColumns: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 16,
    rowGap: 8,
  },
  cardColumn: {
    flexGrow: 1,
    minWidth: 88,
  },
  cardFigure: {
    fontWeight: "700",
  },
  sectionTitle: {
    marginTop: 24,
    marginBottom: 8,
  },
  list: {
    borderRadius: 20,
    overflow: "hidden",
  },
  row: {
    minHeight: DENSE_ROW_MIN_HEIGHT,
    paddingHorizontal: DENSE_CARD_PADDING_H,
    paddingVertical: DENSE_CARD_PADDING_V,
    flexDirection: "row",
    alignItems: "center",
    gap: DENSE_AVATAR_TITLE_GAP,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: DENSE_CARD_PADDING_H + PERSON_AVATAR_SIZE + DENSE_AVATAR_TITLE_GAP,
  },
  /** Name, groups and amounts, then the status line across the full width. */
  rowMain: BALANCE_ROW_LAYOUT.rowMain,
  rowBody: BALANCE_ROW_LAYOUT.rowBody,
  rowBodyStacked: BALANCE_ROW_LAYOUT.rowBodyStacked,
  rowText: BALANCE_ROW_LAYOUT.rowText,
  rowName: {
    fontWeight: "600",
  },
  groupsLine: {
    flexDirection: "row",
    alignItems: "baseline",
    minWidth: 0,
  },
  groupName: {
    flexShrink: 1,
    minWidth: 0,
  },
  groupsMore: {
    flexShrink: 0,
  },
  /** Large text: the text column takes the full row width (the chip line too). */
  rowTextStacked: BALANCE_ROW_LAYOUT.rowTextStacked,
  /** Status chip on its own line, so it never squeezes the name or amount. */
  rowStatus: {
    flexDirection: "row",
    marginTop: 2,
  },
  rowAmounts: BALANCE_ROW_LAYOUT.rowAmounts,
  rowAmountsStacked: BALANCE_ROW_LAYOUT.rowAmountsStacked,
  rowAmount: BALANCE_ROW_LAYOUT.rowAmount,
  loading: {
    gap: 12,
  },
  loadingCard: {
    height: 160,
    borderRadius: 24,
  },
  allEven: {
    paddingVertical: 48,
    gap: 8,
  },
  empty: {
    alignItems: "center",
    paddingTop: 8,
  },
  emptyIllustration: {
    alignSelf: "stretch",
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderRadius: 20,
    padding: 16,
    gap: 16,
    marginHorizontal: 8,
  },
  emptyGhostRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  emptyGhostAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    borderStyle: "dashed",
  },
  emptyGhostLines: {
    flex: 1,
    gap: 8,
  },
  emptyGhostLine: {
    height: 10,
    borderRadius: 5,
  },
  emptyTitle: {
    fontWeight: "700",
    textAlign: "center",
    marginTop: 28,
  },
  emptyBody: {
    textAlign: "center",
    marginTop: 8,
  },
  emptySteps: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 16,
    marginTop: 24,
  },
  emptyStep: {
    alignItems: "center",
    gap: 8,
    minWidth: 88,
    flexShrink: 1,
  },
  emptyStepIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyPrimary: {
    alignSelf: "stretch",
    marginTop: 32,
    borderRadius: 16,
  },
  emptyPrimaryContent: {
    minHeight: 56,
  },
  chooserList: {
    gap: 8,
  },
  chooserButton: {
    minHeight: 48,
  },
});
