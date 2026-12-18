import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import React, { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import {
  ActivityIndicator,
  Appbar,
  Button,
  Surface,
  Text,
  useTheme,
} from "react-native-paper";
import { isSettlementMembershipError, shouldReportSettlementError } from "../utils/settlementMembership";
import { PeopleSettlementsList } from "../components/PeopleSettlementsList";
import { useAuth } from "../contexts/AuthContext";
import { usePeopleSettlements, type PersonSettlementView } from "../hooks/usePeopleSettlements";
import { useCreateSettlement, useCreateSettlements } from "../hooks/useSettlements";
import { useGroups } from "../hooks/useGroups";
import { HomePositionView } from "./GroupsListScreen";
import { settleConvertedCurrency, settleHeroFromPeople } from "../utils/homePosition";
import { directRecentTitle } from "../utils/quickSettle";
import { directActivitySubtitle } from "../utils/groupRecency";
import { Group } from "../types";
import { getDefaultCurrency } from "../utils/currency";
import { showErrorAlert } from "../utils/errorHandling";
import { createPreviewRateBook } from "../utils/previewRates";
import { getGroupLinkUrl } from "../utils/inviteLinks";
import { openSettleRemind, settleRemindLabel } from "../utils/openSettleRemind";
import {
  buildSettleRemindMessage,
  settleFirstName,
  settleModalPersonName,
} from "../utils/settleShareMessage";
import {
  clubPersonSettlements,
  membersFromSettlementLine,
  personSettleNotes,
  personSettlePlan,
  personSettlementHeadline,
  settleBalanceFromLine,
  settlementSummary,
  type GroupSettlementContext,
  type GroupSettlementLine,
} from "../utils/peopleSettlements";
import { SettlementFormScreen } from "./SettlementFormScreen";
import { emailLocalPart } from "../utils/memberDisplayName";

interface AllSettlementsScreenProps {
  onOpenGroup?: (group: Group) => void;
  preview?: boolean;
  /** Shows a back arrow (people_home shell, where Settle is not a tab). */
  onBack?: () => void;
}

const YOU = "you";

function previewPeople(): PersonSettlementView[] {
  const book = createPreviewRateBook();
  const groups: GroupSettlementContext[] = [
    {
      groupId: "trip",
      groupName: "Phuket",
      balances: [
        { user_id: YOU, participant_id: "p-you-trip", amount: -500, currency: "INR", full_name: "You" },
        {
          user_id: "u-maya",
          participant_id: "p-maya-trip",
          amount: 500,
          currency: "INR",
          full_name: "Maya Kapoor",
          email: "maya@example.com",
        },
      ],
      unifyEnabled: true,
      settlementCurrency: "INR",
      rateBook: book,
      defaultCurrency: "INR",
    },
    {
      groupId: "home",
      groupName: "Roommates",
      balances: [
        { user_id: YOU, participant_id: "p-you-home", amount: 200, currency: "INR", full_name: "You" },
        {
          user_id: "u-maya",
          participant_id: "p-maya-home",
          amount: -200,
          currency: "INR",
          full_name: "Maya",
          email: "maya@example.com",
        },
      ],
      unifyEnabled: true,
      settlementCurrency: "INR",
      rateBook: book,
      defaultCurrency: "INR",
    },
    {
      groupId: "weekend",
      groupName: "Weekend trip",
      balances: [
        { user_id: YOU, participant_id: "p-you-weekend", amount: -300, currency: "INR", full_name: "You" },
        {
          user_id: "u-rental",
          participant_id: "p-rental-weekend",
          amount: 300,
          currency: "INR",
          full_name: "",
          email: "rentalscout+tag@example.com",
        },
      ],
      unifyEnabled: true,
      settlementCurrency: "INR",
      rateBook: book,
      defaultCurrency: "INR",
    },
    {
      groupId: "dinner",
      groupName: "Dinner club",
      balances: [
        { user_id: YOU, participant_id: "p-you-dinner", amount: -80, currency: "USD", full_name: "You" },
        {
          user_id: "u-raj",
          participant_id: "p-raj-dinner",
          amount: 80,
          currency: "USD",
          full_name: "Raj",
          email: "raj@example.com",
        },
      ],
      unifyEnabled: false,
      settlementCurrency: "USD",
      rateBook: book,
      defaultCurrency: "INR",
    },
  ];

  return clubPersonSettlements(groups, YOU).map((person) => ({
    ...person,
    headline: personSettlementHeadline(person, "INR", book),
  }));
}

export const AllSettlementsScreen: React.FC<AllSettlementsScreenProps> = ({
  onOpenGroup,
  preview = false,
  onBack,
}) => {
  const theme = useTheme();
  const { user, signOut } = useAuth();
  const live = usePeopleSettlements();
  const { data: groups } = useGroups();
  const createSettlement = useCreateSettlement();
  const createSettlements = useCreateSettlements();
  const [selectedLine, setSelectedLine] = useState<GroupSettlementLine | null>(null);
  const [selectedPerson, setSelectedPerson] = useState<PersonSettlementView | null>(null);

  const people = preview ? previewPeople() : live.people;
  const position = people.length > 0
    ? settleHeroFromPeople(people, { convertedInto: settleConvertedCurrency(people) })
    : { kind: "unknown" as const };
  const summary = preview ? settlementSummary(people) : live.summary;
  const isLoading = preview ? false : live.isLoading;

  const selectedMembers = useMemo(() => {
    if (!selectedLine || !user?.id) return { members: [], participants: [] };
    return membersFromSettlementLine(selectedLine, user.id);
  }, [selectedLine, user?.id]);

  const handleOpenGroup = (groupId: string) => {
    const group = groups.find((item) => item.id === groupId);
    if (group) onOpenGroup?.(group);
  };

  const buildRemindMessageForLine = (line: GroupSettlementLine) => {
    if (line.direction !== "receive") return "";
    const hasAccount = Boolean(line.other.user_id?.trim());
    const counterpartyName = settleModalPersonName(line.other);
    if (!hasAccount) {
      // People settlements do not carry invite tokens — soft copy, no group link.
      return buildSettleRemindMessage({
        counterpartyName,
        amount: Math.abs(line.amount),
        currency: line.currency,
        groupName: line.groupName,
        audience: "off_app",
      });
    }
    return buildSettleRemindMessage({
      counterpartyName,
      amount: Math.abs(line.amount),
      currency: line.currency,
      groupName: line.groupName,
      audience: "app_member",
      settleLink: getGroupLinkUrl(line.groupId),
    });
  };

  const handleRemindLine = (line: GroupSettlementLine) => {
    if (line.direction !== "receive") return;
    const message = buildRemindMessageForLine(line);
    // People settlements do not carry phone numbers today — share sheet only.
    // Stay in SettlementFormScreen after the share sheet closes.
    void openSettleRemind({ message, forceShare: true }).catch((error) => {
      showErrorAlert(error, signOut, "Could not share settle message");
    });
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Appbar.Header style={{ backgroundColor: theme.colors.background }}>
        {onBack ? <Appbar.BackAction onPress={onBack} accessibilityLabel="Back" /> : null}
        <Appbar.Content title="Settle" titleStyle={{ fontWeight: "bold" }} />
      </Appbar.Header>

      {isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" />
          <Text variant="bodyLarge" style={{ marginTop: 16 }}>
            Loading settlements...
          </Text>
        </View>
      ) : (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {!preview && position.kind !== "unknown" ? (
            <HomePositionView position={position} />
          ) : null}
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 16 }}>
            The same person is grouped across every leftover payment. One
            action records a settlement in each group so you only exchange the
            net.
          </Text>

          {preview ? (
            <Surface
              style={[styles.previewBanner, { backgroundColor: theme.colors.secondaryContainer }]}
              elevation={0}
            >
              <Text variant="labelLarge" style={{ color: theme.colors.onSecondaryContainer, fontWeight: "700" }}>
                Preview data
              </Text>
              <Text variant="bodySmall" style={{ color: theme.colors.onSecondaryContainer }}>
                Maya appears in two groups so you can review how one person is clubbed together.
              </Text>
            </Surface>
          ) : null}

          {people.length === 0 ? (
            <Surface style={styles.empty} elevation={0}>
              <MaterialCommunityIcons name="check-decagram" size={28} color={theme.colors.primary} />
              <Text variant="titleMedium" style={{ fontWeight: "700", color: theme.colors.onSurface }}>
                You are all caught up
              </Text>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: "center" }}>
                When a group still has a simplified payment that includes you, it will show up here by person.
              </Text>
            </Surface>
          ) : (
            <>
              <Surface
                style={[styles.summaryCard, { backgroundColor: theme.colors.primaryContainer }]}
                elevation={0}
              >
                <Text variant="labelMedium" style={{ color: theme.colors.onPrimaryContainer, opacity: 0.8 }}>
                  People to settle
                </Text>
                <Text variant="headlineSmall" style={{ color: theme.colors.onPrimaryContainer, fontWeight: "800" }}>
                  {summary.personCount} {summary.personCount === 1 ? "person" : "people"}
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onPrimaryContainer }}>
                  {summary.lineCount} group {summary.lineCount === 1 ? "payment" : "payments"}
                  {summary.payCount > 0 ? ` · ${summary.payCount} to pay` : ""}
                  {summary.receiveCount > 0 ? ` · ${summary.receiveCount} to receive` : ""}
                </Text>
              </Surface>

              <PeopleSettlementsList
                people={people}
                confirmingPerson={selectedPerson}
                submitting={createSettlements.isLoading}
                preview={preview}
                onSettlePerson={setSelectedPerson}
                onCancelPerson={() => setSelectedPerson(null)}
                onConfirmPerson={async () => {
                  if (!selectedPerson) return;
                  if (preview) {
                    setSelectedPerson(null);
                    return;
                  }
                  const plan = personSettlePlan(selectedPerson, personSettleNotes(selectedPerson));
                  try {
                    await createSettlements.mutate(plan.recordable);
                    setSelectedPerson(null);
                  } catch (error) {
                    if (isSettlementMembershipError(error)) setSelectedPerson(null);
                    showErrorAlert(error, signOut, "Couldn’t settle all groups", {
                      skipLog: !shouldReportSettlementError(error),
                    });
                  }
                }}
                onSettleLine={(line) => {
                  if (preview) {
                    handleOpenGroup(line.groupId);
                    return;
                  }
                  setSelectedLine(line);
                }}
              />
            </>
          )}

          {!preview && groups.some((group) => group.kind === "direct" && group.last_activity) ? (
            <View style={{ marginTop: 8 }}>
              <Text style={{ fontSize: 12, fontWeight: "700", letterSpacing: 0.6, color: theme.colors.onSurfaceVariant, marginBottom: 4 }}>
                RECENT
              </Text>
              {groups.filter((group) => group.kind === "direct" && group.last_activity).map((group) => {
                const activity = group.last_activity as NonNullable<typeof group.last_activity>;
                const initial = (group.name.trim()[0] || "?").toUpperCase();
                return (
                  <View key={group.id} style={{ minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12 }} testID={`direct-recent-${group.id}`}>
                    <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: theme.dark ? "#3B2F63" : "#E8E1F7" }}>
                      <Text style={{ fontWeight: "700", color: theme.dark ? "#ECE5FF" : "#3B2F63" }}>{initial}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text style={{ fontWeight: "600", color: theme.colors.onSurface }}>
                          {directRecentTitle(group.name, activity)}
                        </Text>
                        <Text style={{ fontSize: 11, fontWeight: "700", letterSpacing: 0.4, textTransform: "uppercase", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4, overflow: "hidden", backgroundColor: theme.colors.surfaceVariant, color: theme.colors.onSurfaceVariant }}>
                          Direct
                        </Text>
                      </View>
                      <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 13 }}>
                        {directActivitySubtitle(activity, new Date())}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}

          {live.error && !preview ? (
            <Button mode="contained" onPress={() => void live.refetch()} style={{ marginTop: 16 }}>
              Retry
            </Button>
          ) : null}
        </ScrollView>
      )}

      {selectedLine && user?.id ? (
        <SettlementFormScreen
          visible
          balance={settleBalanceFromLine(selectedLine)}
          settlement={null}
          groupMembers={selectedMembers.members}
          participants={selectedMembers.participants}
          currentUserId={user.id}
          groupId={selectedLine.groupId}
          groupName={selectedLine.groupName}
          defaultCurrency={selectedLine.currency || getDefaultCurrency()}
          fromParticipantId={
            selectedLine.direction === "pay"
              ? selectedLine.you.participant_id
              : selectedLine.other.participant_id
          }
          toParticipantId={
            selectedLine.direction === "pay"
              ? selectedLine.other.participant_id
              : selectedLine.you.participant_id
          }
          initialAmount={selectedLine.amount}
          initialCurrency={selectedLine.currency}
          {...(selectedLine.direction === "receive"
            ? {
              remindLabel: settleRemindLabel(
                "share",
                settleFirstName(
                  selectedLine.other.full_name
                    || emailLocalPart(selectedLine.other.email)
                    || "Someone",
                ),
              ),
              remindShareAnotherWay: false,
              onRemindPress: () => handleRemindLine(selectedLine),
            }
            : {})}
          onSave={async (data) => {
            await createSettlement.mutate(data);
            setSelectedLine(null);
          }}
          onDismiss={() => setSelectedLine(null)}
        />
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: "visible",
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
  },
  previewBanner: {
    borderRadius: 12,
    padding: 14,
    gap: 4,
    marginBottom: 16,
  },
  summaryCard: {
    borderRadius: 16,
    padding: 16,
    gap: 4,
    marginBottom: 16,
  },
  empty: {
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 40,
    paddingHorizontal: 24,
    borderRadius: 16,
    backgroundColor: "transparent",
  },
});
