import React from "react";
import { StyleSheet, View } from "react-native";
import {
  ActivityIndicator,
  IconButton,
  Menu,
  Surface,
  Text,
  useTheme,
} from "react-native-paper";
import { Participant } from "../types";
import { formatDayMonthYear, formatShortDate } from "../utils/date";
import {
  canSendClaimLinkToParticipant,
  claimLinkCopy,
  claimedMemberRow,
  type ClaimLinkHistoryInvitation,
} from "../utils/inviteClaim";
import {
  DENSE_AVATAR_SIZE,
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_PADDING_H,
  DENSE_CARD_PADDING_V,
  DENSE_CARD_RADIUS,
  DENSE_ROW_MIN_HEIGHT,
  denseCardSurface,
} from "../utils/denseListTokens";
import { personDisplayName } from "../utils/memberDisplayName";
import {
  canRemovePerson,
  memberRowActions,
  memberRowShowsMenu,
} from "../utils/peoplePicker";
import { isYouLabel } from "../utils/personInitials";
import { PersonAvatar } from "./PersonAvatar";
import { styles } from "./MembersList.styles";

interface MembersListProps {
  people: Participant[];
  currentUserId?: string;
  /** If true, the current user can remove people from this group. */
  canManageMembers: boolean;
  removingMemberId: string | null;
  workingParticipantId?: string | null;
  onRemove: (participant: Participant, claimedTitle?: string) => void;
  onInvite?: (participant: Participant) => void;
  onConnect?: (participant: Participant) => void;
  onEditContact?: (participant: Participant) => void;
  onBlock?: (participant: Participant, claimedTitle?: string) => void;
  /**
   * "Send <name> a link". Passed only while the `invite_claim` server switch
   * is on; the row item shows for Name only / Invited people without an account.
   */
  sendLink?: {
    viewerIsGuest: boolean;
    viewerIsActiveMember: boolean;
    groupKind?: string | null;
    groupName: string;
    onSend: (participant: Participant) => void;
  };
  /**
   * #742: the group's invitations (already loaded for the People page). A
   * member who claimed a named person is titled with their account name and
   * shows "Joined as <name>". Absent = rows as before (guests, hidden ledgers).
   */
  claimInvitations?: ReadonlyArray<ClaimLinkHistoryInvitation>;
  /** Account names by user id, from the group's members. */
  accountNames?: Readonly<Record<string, string | null | undefined>>;
}

export const MembersList: React.FC<MembersListProps> = ({
  people,
  currentUserId,
  canManageMembers,
  removingMemberId,
  workingParticipantId,
  onRemove,
  onInvite,
  onConnect,
  onEditContact,
  onBlock,
  sendLink,
  claimInvitations,
  accountNames,
}) => {
  const theme = useTheme();
  const surface = denseCardSurface(theme);
  const [menuParticipantId, setMenuParticipantId] = React.useState<string | null>(null);
  const sortedPeople = React.useMemo(() => {
    return [...people].sort((a, b) => {
      if (a.type === "former" && b.type !== "former") return 1;
      if (a.type !== "former" && b.type === "former") return -1;
      return 0;
    });
  }, [people]);

  const rows = React.useMemo(() => {
    return sortedPeople.map((person) => {
      const personName = personDisplayName(
        person,
        `Person ${person.id.substring(0, 8)}`,
      );
      const isCurrentUser = person.user_id === currentUserId;
      const isActive = person.type !== "former";
      const canRemove = !isCurrentUser && canRemovePerson(person, {
        canManageMembers,
        currentUserId,
      });
      const isRemoving = removingMemberId === person.id;
      const isWorking = workingParticipantId === person.id || isRemoving;
      const actions = memberRowActions(person, {
        canManageMembers,
        currentUserId,
        canBlock: !!onBlock,
      });
      const canSendLink = !!sendLink && !isCurrentUser && canSendClaimLinkToParticipant(person, {
        enabled: true,
        viewerIsGuest: sendLink.viewerIsGuest,
        viewerIsActiveMember: sendLink.viewerIsActiveMember,
        groupKind: sendLink.groupKind,
      });
      const hasMenuActions = canSendLink || memberRowShowsMenu(person, {
        canManageMembers,
        currentUserId,
        canBlock: !!onBlock,
      });
      const dateLabel = person.joined_at || person.created_at;
      const contactDetail = person.email || person.phone || "";
      // #741: at 320 px the joined date wrapped; drop the year when it is this
      // year on screen, and keep the full date for screen readers.
      // #749: day first ("Joined 18 Dec"), like the link rows on this screen.
      const shortJoined = !contactDetail ? formatShortDate(dateLabel) : null;
      const fullJoined = shortJoined ? formatDayMonthYear(dateLabel) : null;
      const claimed = claimInvitations && accountNames && person.user_id
        ? claimedMemberRow(claimInvitations, person, accountNames[person.user_id])
        : null;
      if (claimed) {
        const title = isCurrentUser ? "You" : claimed.title;
        return {
          person,
          personName: title,
          claimedTitle: claimed.title,
          isCurrentUser,
          isActive,
          canRemove,
          isRemoving,
          isWorking,
          hasMenuActions,
          canInvite: actions.canInvite,
          canConnect: actions.canConnect,
          canEditContact: actions.canEditContact,
          canBlock: actions.canBlock,
          canSendLink,
          detail: claimed.detail,
          detailAccessibilityLabel: claimed.detail,
          rowAccessibilityLabel: isCurrentUser
            ? `You, ${claimed.accessibilityLabel}`
            : claimed.accessibilityLabel,
        };
      }
      return {
        person,
        personName: isCurrentUser ? "You" : personName,
        isCurrentUser,
        isActive,
        canRemove,
        isRemoving,
        isWorking,
        hasMenuActions,
        canInvite: actions.canInvite,
        canConnect: actions.canConnect,
        canEditContact: actions.canEditContact,
        canBlock: actions.canBlock,
        canSendLink,
        detail: contactDetail || (shortJoined ? `Joined ${shortJoined}` : ""),
        detailAccessibilityLabel: contactDetail ||
          (fullJoined ? `Joined ${fullJoined}` : ""),
        rowAccessibilityLabel: null as string | null,
      };
    });
  }, [
    sortedPeople,
    canManageMembers,
    currentUserId,
    removingMemberId,
    workingParticipantId,
    onBlock,
    sendLink,
    claimInvitations,
    accountNames,
  ]);

  const reserveRemove = rows.some((row) => row.canRemove || row.isRemoving);
  const reserveMenu = rows.some((row) => row.hasMenuActions || (row.isWorking && !row.isRemoving));

  if (people.length === 0) {
    return (
      <Text
        variant="bodyMedium"
        style={{
          color: theme.colors.onSurfaceVariant,
          textAlign: "center",
        }}
      >
        No people yet
      </Text>
    );
  }

  return (
    <Surface
      elevation={surface.elevation}
      style={[
        cardStyles.card,
        { backgroundColor: surface.backgroundColor },
      ]}
    >
      {rows.map((row, index) => {
        const {
          person,
          personName,
          isActive,
          canRemove,
          isRemoving,
          isWorking,
          hasMenuActions,
          canInvite,
          canConnect,
          canEditContact,
          canBlock,
          canSendLink,
          detail,
          detailAccessibilityLabel,
          rowAccessibilityLabel,
        } = row;

        return (
          <View key={person.id}>
            {index > 0 ? (
              <View
                style={[
                  cardStyles.hairline,
                  {
                    backgroundColor: theme.colors.outlineVariant,
                    marginLeft: DENSE_CARD_PADDING_H + DENSE_AVATAR_SIZE + DENSE_AVATAR_TITLE_GAP,
                  },
                ]}
              />
            ) : null}
            <View
              style={[
                cardStyles.row,
                isRemoving ? styles.memberCardRemoving : undefined,
                { opacity: isWorking ? 0.6 : 1 },
              ]}
            >
              <PersonAvatar
                name={row.claimedTitle ?? (person.full_name?.trim() && !isYouLabel(person.full_name)
                  ? person.full_name.trim()
                  : (person.email || personName))}
                uri={person.avatar_url}
                personKey={person.id}
                style={{ opacity: isActive ? 1 : 0.7 }}
              />
              <View
                style={styles.memberLeft}
                testID={`member-left-${person.id}`}
                // A claimed member reads as one stop carrying both names.
                accessible={rowAccessibilityLabel ? true : undefined}
                accessibilityLabel={rowAccessibilityLabel
                  ? `${rowAccessibilityLabel}${!isActive ? ", former" : ""}`
                  : undefined}
              >
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <Text
                    testID={`member-name-${person.id}`}
                    variant="titleMedium"
                    style={[
                      styles.memberName,
                      rowAccessibilityLabel ? { flexShrink: 1 } : null,
                      isRemoving && { opacity: 0.6 },
                    ]}
                  >
                    {personName}
                    {!isActive ? " (Former)" : ""}
                  </Text>
                </View>
                {detail ? (
                  // Let claimed names wrap. Keep emails and dates on one line (#741).
                  <Text
                    testID={`member-detail-${person.id}`}
                    numberOfLines={rowAccessibilityLabel ? undefined : 1}
                    ellipsizeMode={rowAccessibilityLabel ? undefined : "tail"}
                    accessibilityLabel={detailAccessibilityLabel || detail}
                    variant="bodyMedium"
                    style={{
                      color: theme.colors.onSurfaceVariant,
                      opacity: isRemoving ? 0.6 : 1,
                    }}
                  >
                    {detail}
                  </Text>
                ) : null}
              </View>
              <View style={styles.memberRight}>
                {reserveRemove ? (
                  <View style={styles.actionSlot}>
                    {isRemoving ? (
                      <ActivityIndicator
                        size="small"
                        color={theme.colors.primary}
                        accessible
                        accessibilityLabel={removingLabel(personName)}
                      />
                    ) : canRemove ? (
                      <IconButton
                        icon="delete-outline"
                        size={24}
                        iconColor={theme.colors.error}
                        accessibilityRole="button"
                        accessibilityLabel={removeLabel(personName)}
                        onPress={() => onRemove(person, row.claimedTitle)}
                        style={styles.removeMemberButton}
                        disabled={removingMemberId !== null}
                      />
                    ) : null}
                  </View>
                ) : null}
                {reserveMenu ? (
                  <View style={styles.actionSlot}>
                    {hasMenuActions && !isWorking ? (
                      <Menu
                        visible={menuParticipantId === person.id}
                        onDismiss={() => setMenuParticipantId(null)}
                        anchor={
                          <IconButton
                            icon="dots-vertical"
                            size={24}
                            accessibilityLabel={`Actions for ${personName}`}
                            onPress={() => setMenuParticipantId(person.id)}
                            style={styles.removeMemberButton}
                            disabled={!!workingParticipantId}
                          />
                        }
                      >
                        {canSendLink && sendLink ? (
                          <Menu.Item
                            testID={`member-send-link-${person.id}`}
                            title={claimLinkCopy(personName, sendLink.groupName).entryLabel}
                            accessibilityLabel={claimLinkCopy(personName, sendLink.groupName).entryAccessibilityLabel}
                            leadingIcon="link-variant"
                            onPress={() => {
                              setMenuParticipantId(null);
                              sendLink.onSend(person);
                            }}
                          />
                        ) : null}
                        {canInvite ? (
                          <Menu.Item
                            title="Invite to SharedMoney"
                            leadingIcon="email-outline"
                            onPress={() => {
                              setMenuParticipantId(null);
                              onInvite?.(person);
                            }}
                          />
                        ) : null}
                        {canConnect ? (
                          <Menu.Item
                            title="Connect account"
                            leadingIcon="account-check-outline"
                            onPress={() => {
                              setMenuParticipantId(null);
                              onConnect?.(person);
                            }}
                          />
                        ) : null}
                        {canEditContact ? (
                          <Menu.Item
                            title="Edit contact"
                            leadingIcon="account-edit-outline"
                            onPress={() => {
                              setMenuParticipantId(null);
                              onEditContact?.(person);
                            }}
                          />
                        ) : null}
                        {canBlock ? (
                          <Menu.Item
                            title={`Block ${personName} everywhere`}
                            leadingIcon="account-cancel-outline"
                            onPress={() => {
                              setMenuParticipantId(null);
                              onBlock?.(person, row.claimedTitle);
                            }}
                          />
                        ) : null}
                      </Menu>
                    ) : isWorking && !isRemoving ? (
                      <ActivityIndicator
                        size="small"
                        color={theme.colors.primary}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        );
      })}
    </Surface>
  );
};

/** #749: the trash button's name, e.g. "Remove Dev from the group". */
export function removeLabel(name: string | null | undefined): string {
  const trimmed = (name ?? "").trim();
  return trimmed ? `Remove ${trimmed} from the group` : "Remove this person from the group";
}

/** Spinner shown in the trash slot while that person is being removed. */
export function removingLabel(name: string | null | undefined): string {
  const trimmed = (name ?? "").trim();
  return trimmed ? `Removing ${trimmed}` : "Removing this person";
}

const cardStyles = StyleSheet.create({
  card: {
    borderRadius: DENSE_CARD_RADIUS,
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
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
});
