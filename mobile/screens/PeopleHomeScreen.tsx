import { useIsOffline } from "../hooks/useIsOffline";
import { WEB_MAX_WIDTH } from "../constants/layout";
import React, { useMemo, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Button, Dialog, Portal, Surface, Text, useTheme } from "react-native-paper";
import { SharedRow, SharedRowSkeletons } from "../components/SharedRow";
import { StatusPanel } from "../components/StatusPanel";
import { personTabTitle } from "../utils/personScreen";
import { floatingNavListClearance } from "../components/FloatingNavBar";
import { ShellHeader } from "../components/ShellHeaderTitle";
import { useGroups } from "../hooks/useGroups";
import { CreateGroupScreen } from "./CreateGroupScreen";
import type { Group } from "../types";
import { usePeopleSettlements } from "../hooks/usePeopleSettlements";
import { denseCardSurface } from "../utils/denseListTokens";
import { peopleBalancesByCurrency, type PersonBalances } from "../utils/peopleBalances";
import {
  formatPeopleAmount,
  homeHero,
  peopleHomeSections,
  type PeopleHomeSummary,
  peopleHomeSummary,
  personAddition,
  personTotals,
} from "../utils/peopleHome";
import { hasActiveSettlementMembership } from "../utils/settlementMembership";

export type PeopleHomeViewProps = {
  people: PersonBalances[];
  preferredCurrency?: string | null;
  /** First load with nothing to show yet. */
  loading: boolean;
  /** The last request failed (saved balances, if any, stay on screen). */
  refreshFailed: boolean;
  retrying?: boolean;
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
  /** When set (Person screen, slice 5), a row opens the person instead of a group. */
  onOpenPerson?: (person: PersonBalances) => void;
};

export const PEOPLE_HERO_MIN_FONT_SCALE = 0.3;

function BalanceCard({ summary, onSettleUp }: { summary: PeopleHomeSummary; onSettleUp: () => void }) {
  const hero = homeHero(summary);
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  if (!hero) return null;
  const stacked = Math.min(width, WEB_MAX_WIDTH) < (hero.amount.length * 23 + 168) * fontScale;
  return (
    <Surface
      testID="people-balance-card"
      elevation={0}
      style={{ backgroundColor: colors.background, paddingHorizontal: 4, paddingTop: 4, gap: 4 }}
    >
      <View
        style={{
          flexDirection: stacked ? "column" : "row",
          alignItems: stacked ? "stretch" : "flex-end",
          gap: 12,
        }}
      >
        <View style={{ flexGrow: 1, flexShrink: 1 }}>
          <Text style={{ fontSize: 15, lineHeight: 20, color: colors.onSurfaceVariant }}>
            {hero.headline}
          </Text>
          <Text
            testID="people-balance-net"
            style={{ fontSize: 40, lineHeight: 48, letterSpacing: -0.6, fontWeight: "600" }}
            adjustsFontSizeToFit
            minimumFontScale={PEOPLE_HERO_MIN_FONT_SCALE}
            numberOfLines={1}
          >
            {hero.amount}
          </Text>
        </View>
        <Button
          mode="contained-tonal"
          contentStyle={{ minHeight: 44 }}
          testID="people-settle-up"
          onPress={onSettleUp}
        >
          Settle up
        </Button>
      </View>
      {hero.detail ? <Text style={{ color: colors.onSurfaceVariant }}>{hero.detail}</Text> : null}
    </Surface>
  );
}

/** Presentational People home; the screen below feeds it live data. */
export function PeopleHomeView({
  people,
  preferredCurrency,
  loading,
  refreshFailed,
  retrying,
  hasActiveGroups,
  headerRight,
  onRetry,
  onSettleUp,
  onSplitPress,
  onCreateGroup,
  onOpenGroup,
  listBottomPadding = floatingNavListClearance(),
  onOpenPerson,
}: PeopleHomeViewProps) {
  const theme = useTheme();
  const rowsSurface = denseCardSurface(theme);
  const [chooser, setChooser] = useState<PersonBalances | null>(null);
  // The card's Pay: the one line it opened the settle form for.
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
          {list.map((person, index) => {
            const currency = summary.primary?.currency;
            const { primary } = personTotals(person, currency);
            const group = person.groups[0];
            if (!primary) return null;
            return (
              <SharedRow
                key={person.key}
                testID={`person-row-${person.key}`}
                hint={onOpenPerson ? "Opens their balances and history" : "Opens the group"}
                title={person.displayName}
                avatarUri={person.avatarUrl}
                detail={group ? personTabTitle(group) : ""}
                suffix={person.groups.length > 1 ? " and " + (person.groups.length - 1) + " more" : ""}
                addition={personAddition(person, currency)}
                amount={formatPeopleAmount(primary.amount, primary.currency)}
                direction={primary.direction}
                spokenAmount={formatPeopleAmount(primary.amount, primary.currency)}
                divider={index < list.length - 1}
                onPress={() => openPerson(person)}
              />
            );
          })}
        </Surface>
      </View>
    );
  };

  let body: React.ReactNode;
  if (loading && people.length === 0) {
    body = (
      <View testID="people-loading" style={styles.loading}>
        <View style={[styles.loadingCard, { backgroundColor: theme.colors.surfaceVariant }]} />
        <SharedRowSkeletons />
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          Loading balances…
        </Text>
      </View>
    );
  } else if (people.length === 0 && refreshFailed) {
    body = (
      <StatusPanel
        icon="cloud-alert-outline"
        title="Couldn’t load balances"
        detail="Check your connection and try again."
        action={{
          label: "Retry",
          onPress: onRetry,
          busyLabel: retrying ? "Retrying…" : undefined,
          testID: "people-refresh-retry",
        }}
      />
    );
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
    body = (
      <StatusPanel
        testID="people-empty-state"
        icon="account-multiple-outline"
        title="Who do you split with?"
        detail="Split a bill with anyone. They don't need the app."
        action={{ label: "Split a bill", onPress: onSplitPress, testID: "people-empty-split" }}
        afterAction={
          <Button
            testID="people-empty-new-group"
            accessibilityLabel="Start a group for a trip or flat"
            onPress={onCreateGroup}
          >
            Start a group for a trip or flat
          </Button>
        }
      />
    );
  } else {
    body = (
      <>
        <BalanceCard
          summary={summary}
          onSettleUp={onSettleUp}
        />
        {renderSection(
          "Needs you",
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
      <ShellHeader
        title="People"
        backgroundColor={theme.colors.background}
        titleColor={theme.colors.onSurface}
      >
        {headerRight}
      </ShellHeader>
      {refreshFailed && people.length > 0
        ? (
          <Text
            variant="bodySmall"
            testID="people-refresh-error"
            style={[styles.statusLine, { color: theme.colors.onSurfaceVariant }]}
          >
            Couldn’t refresh. Showing the last balances ·{" "}
            <Text
              variant="bodySmall"
              disabled={retrying}
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel="Retry loading balances"
              testID="people-refresh-retry"
              style={{ color: theme.colors.primary, fontWeight: "600" }}
            >
              Retry
            </Text>
          </Text>
        )
        : null}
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
    </View>
  );
}

/** No active group means the first-run People empty state (02-people-empty). */
export function hasActivePeopleGroups(groups: Array<Pick<Group, "user_status">>): boolean {
  return groups.some((group) => hasActiveSettlementMembership(group));
}

type PeopleHomeScreenProps =
  & Omit<
    PeopleHomeViewProps,
    | "people"
    | "preferredCurrency"
    | "loading"
    | "refreshFailed"
    | "hasActiveGroups"
    | "onRetry"
    | "onCreateGroup"
  >
  & {
    onCreateGroup: (groupData: { name: string; description?: string }) => Promise<void>;
  };

/** People home: one row per person across active groups, per currency. */
export function PeopleHomeScreen({ onCreateGroup, ...props }: PeopleHomeScreenProps) {
  const offline = useIsOffline();
  const settlements = usePeopleSettlements();
  const { data: groups } = useGroups();
  const [creatingGroup, setCreatingGroup] = useState(false);
  const people = useMemo(
    () => peopleBalancesByCurrency(settlements.people, { groups }),
    [settlements.people, groups],
  );
  const hasActiveGroups = hasActivePeopleGroups(groups);
  return (
    <>
      <PeopleHomeView
        {...props}
        people={people}
        preferredCurrency={settlements.preferredCurrency}
        loading={!offline && settlements.isLoading}
        retrying={settlements.isFetching}
        refreshFailed={offline || Boolean(settlements.error)}
        hasActiveGroups={hasActiveGroups}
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
  container: { maxWidth: WEB_MAX_WIDTH, width: "100%", alignSelf: "center", flex: 1 },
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
  sectionTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    marginHorizontal: 4,
    marginTop: 32,
    marginBottom: 8,
  },
  list: { borderRadius: 14, overflow: "hidden" },
  loading: { gap: 12 },
  loadingCard: { height: 132, borderRadius: 24 },
  allEven: { padding: 24, gap: 8 },
  chooserList: { gap: 8 },
  chooserButton: { minHeight: 44 },
});
