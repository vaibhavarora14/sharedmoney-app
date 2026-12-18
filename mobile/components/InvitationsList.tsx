import React from "react";
import { View } from "react-native";
import {
    ActivityIndicator,
    Avatar,
    Button,
    IconButton,
    Text,
    useTheme,
} from "react-native-paper";
import { GroupInvitation, Participant } from "../types";
import { formatDayMonthYear, formatShortDate } from "../utils/date";
import {
  canSendClaimLinkToParticipant,
  claimLinkHistoryRow,
  claimLinkInvitationRow,
  type ClaimLinkHistoryRow,
} from "../utils/inviteClaim";
import { DENSE_CARD_GAP } from "../utils/denseListTokens";
import { DenseListCard } from "./DenseListCard";
import { PersonAvatar } from "./PersonAvatar";
import { SeparatedPieces } from "./SeparatedPieces";
import { styles } from "./InvitationsList.styles";

interface InvitationsListProps {
  invitations: GroupInvitation[];
  loading: boolean;
  canManageInvites: boolean;
  /** Keep cancel in the remove column when member rows also show an overflow menu. */
  reserveMenuColumn?: boolean;
  cancellingInvitationId: string | null;
  onCancel: (invitationId: string) => void;
  /** Group people, so a link made for one person reads "Link for <name>". */
  participants?: ReadonlyArray<InvitationPerson>;
  /**
   * Every group invitation, so links for one person used in
   * the last 7 days show who joined (or that the person is still waiting).
   */
  historyInvitations?: GroupInvitation[];
  /** Offers "Send a new link" on a used link when allowed. Passed only while the `invite_claim` server switch is on. */
  sendLink?: InvitationSendLink;
  /** Account (profile) names by user id, for "<name> joined as …". */
  accountNames?: Readonly<Record<string, string | null | undefined>>;
}

/** The group participant rows GroupDetailsScreen passes in. */
export type InvitationPerson = Participant;

export type InvitationSendLink = {
  viewerIsGuest: boolean;
  viewerIsActiveMember: boolean;
  groupKind?: string | null;
  onSend(participant: InvitationPerson): void;
};

export const InvitationsList: React.FC<InvitationsListProps> = ({
  invitations,
  loading,
  canManageInvites,
  reserveMenuColumn = false,
  cancellingInvitationId,
  onCancel,
  participants,
  historyInvitations,
  sendLink,
  accountNames,
}) => {
  const theme = useTheme();
  const now = Date.now();
  const history: Array<{ invitation: GroupInvitation; row: ClaimLinkHistoryRow }> = [];
  for (const invitation of historyInvitations ?? []) {
    const row = claimLinkHistoryRow(invitation, participants, now, {
      invitations: historyInvitations,
      accountNames,
    });
    if (row) history.push({ invitation, row });
  }

  if (invitations.length === 0 && history.length === 0) {
    return null;
  }

  if (loading) {
    return (
      <ActivityIndicator size="small" style={{ marginVertical: 16 }} />
    );
  }

  const markFor = (invitation: GroupInvitation):
    | { kind: "initials"; label: string }
    | { kind: "icon"; icon: "phone" | "link-variant" } => {
    if (invitation.email) {
      return { kind: "initials", label: invitation.email.substring(0, 2).toUpperCase() };
    }
    if (invitation.phone) return { kind: "icon", icon: "phone" };
    return { kind: "icon", icon: "link-variant" };
  };

  return (
    <View style={{ gap: DENSE_CARD_GAP, marginTop: 8 }}>
      {invitations.length > 0 ? (
        <Text variant="titleSmall" style={{ paddingHorizontal: 4, color: theme.colors.onSurfaceVariant }}>
          Pending Invitations
        </Text>
      ) : null}
      {invitations.map((invitation) => {
        const isCancelling = cancellingInvitationId === invitation.id;
        const expiresDate = new Date(invitation.expires_at);
        const isExpired = expiresDate < new Date();
        const mark = markFor(invitation);
        const named = claimLinkInvitationRow(invitation, participants, Date.now());
        const identified = !!(invitation.email || invitation.phone);
        const avatarStyle = {
          backgroundColor: identified
            ? theme.colors.surfaceVariant
            : theme.colors.primaryContainer,
          marginRight: 16,
          flexShrink: 0,
        };
        const title = invitation.email ||
          invitation.phone ||
          named?.title ||
          (() => {
            const remaining = Math.max(
              (invitation.max_uses ?? 1) - (invitation.uses_count ?? 0),
              0
            );
            return `Invite link (${remaining} ${
              remaining === 1 ? "use" : "uses"
            } left)`;
          })();
        // #749: day-first like the rest of the People screen ("Expires 25 Dec");
        // screen readers get the year too.
        const expiresShort = formatShortDate(invitation.expires_at);
        const expiresFull = formatDayMonthYear(invitation.expires_at);
        const subtitleParts = named
          ? named.subtitleParts
          : [isExpired ? "Expired" : expiresShort ? `Expires ${expiresShort}` : "Expires"];
        const subtitleLabel = named
          ? named.subtitle
          : isExpired
            ? "Expired"
            : expiresFull ? `Expires ${expiresFull}` : "Expires";
        const foreground = identified
          ? theme.colors.onSurfaceVariant
          : theme.colors.onPrimaryContainer;

        return (
          <DenseListCard
            key={invitation.id}
            style={[
              isCancelling && styles.memberCardRemoving,
              isExpired ? { opacity: 0.6 } : null,
            ]}
          >
            <View style={styles.memberContent} testID={`invitation-row-${invitation.id}`}>
              {mark.kind === "initials" ? (
                <PersonAvatar
                  name={invitation.email || mark.label}
                  personKey={invitation.id}
                  style={avatarStyle}
                />
              ) : (
                <Avatar.Icon
                  size={40}
                  icon={mark.icon}
                  style={avatarStyle}
                  color={foreground}
                />
              )}
              <View style={styles.memberLeft} testID={`invitation-text-${invitation.id}`}>
                {/* At 320 px (#741) the title keeps one line and the subtitle up to two,
                    so the expiry stays readable; the full text stays the label.
                    #749: the subtitle pieces are separate runs, so a wrap never
                    leaves the "·" at a line edge. */}
                <Text
                  variant="titleMedium"
                  testID={`invitation-title-${invitation.id}`}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  accessibilityLabel={title}
                  style={[
                    styles.memberName,
                    isCancelling && { opacity: 0.6 },
                  ]}
                >
                  {title}
                </Text>
                <SeparatedPieces
                  variant="bodyMedium"
                  testID={`invitation-subtitle-${invitation.id}`}
                  pieces={subtitleParts}
                  accessibilityLabel={subtitleLabel}
                  style={{
                    color: theme.colors.onSurfaceVariant,
                    opacity: isCancelling ? 0.6 : 1,
                  }}
                />
              </View>
              <View style={styles.memberRight}>
                {canManageInvites ? (
                  <View style={styles.actionSlot} testID={`invitation-cancel-slot-${invitation.id}`}>
                    {isCancelling ? (
                      <ActivityIndicator
                        size="small"
                        color={theme.colors.primary}
                      />
                    ) : (
                      <IconButton
                        icon="close-circle-outline"
                        size={24}
                        iconColor={named ? theme.colors.onSurfaceVariant : theme.colors.error}
                        accessibilityLabel={named ? `Cancel the link for ${named.firstName}` : "Cancel invitation"}
                        testID={`invitation-cancel-${invitation.id}`}
                        onPress={() => onCancel(invitation.id)}
                        style={styles.removeMemberButton}
                        disabled={cancellingInvitationId !== null}
                      />
                    )}
                  </View>
                ) : null}
                {canManageInvites && reserveMenuColumn ? <View style={styles.actionSlot} /> : null}
              </View>
            </View>
          </DenseListCard>
        );
      })}
      {history.length > 0 ? (
        <Text
          variant="titleSmall"
          style={{ paddingHorizontal: 4, color: theme.colors.onSurfaceVariant }}
          testID="invitations-history-heading"
        >
          Recently used links
        </Text>
      ) : null}
      {history.map(({ invitation, row }) => {
        const person = row.kind === "not_me"
          ? (participants ?? []).find((entry) => entry.id === row.participantId)
          : undefined;
        const offerNewLink = row.kind === "not_me"
          && row.canOfferNewLink
          && !!sendLink
          && !!person
          && canSendClaimLinkToParticipant(
            { user_id: person.user_id, email: person.email, type: person.type },
            {
              enabled: true,
              viewerIsGuest: sendLink.viewerIsGuest,
              viewerIsActiveMember: sendLink.viewerIsActiveMember,
              groupKind: sendLink.groupKind,
            },
          );
        return (
          <DenseListCard key={`used-${invitation.id}`}>
            {/* One column the width of the card: the row on top, the action under its text. */}
            <View style={styles.historyCard} testID={`invitation-history-${invitation.id}`}>
              <View
                style={styles.historyRow}
                accessible
                accessibilityLabel={row.accessibilityLabel}
              >
                <Avatar.Icon
                  size={40}
                  icon={row.kind === "claimed" ? "check" : "link-variant-off"}
                  style={{
                    backgroundColor: theme.colors.surfaceVariant,
                    marginRight: 16,
                    flexShrink: 0,
                  }}
                  color={theme.colors.onSurfaceVariant}
                />
                <View style={styles.historyText}>
                  <Text variant="titleMedium" style={styles.memberName}>
                    {row.title}
                  </Text>
                  {/* #749: separate pieces, so a wrap never starts a line with "·".
                      The row above is the one screen-reader stop, so not this. */}
                  <SeparatedPieces
                    variant="bodyMedium"
                    testID={`invitation-history-subtitle-${invitation.id}`}
                    pieces={row.subtitleParts}
                    accessibilityLabel={row.subtitle}
                    accessible={false}
                    maxLines={null}
                    style={{ color: theme.colors.onSurfaceVariant }}
                  />
                </View>
              </View>
              {offerNewLink && person && row.kind === "not_me" ? (
                <View style={styles.historyAction}>
                  <Button
                    mode="text"
                    compact
                    onPress={() => sendLink?.onSend(person)}
                    accessibilityLabel={row.newLinkAccessibilityLabel}
                    testID={`invitation-history-send-${invitation.id}`}
                  >
                    {row.newLinkLabel}
                  </Button>
                </View>
              ) : null}
            </View>
          </DenseListCard>
        );
      })}
    </View>
  );
};
