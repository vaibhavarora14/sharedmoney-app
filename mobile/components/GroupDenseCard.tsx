import React from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { Balance, Group } from "../types";
import { balanceAmountColor } from "../utils/balanceRowLabels";
import {
  densePeopleForHomeGroup,
  fallbackDensePerson,
} from "../utils/denseListPeople";
import {
  DENSE_AVATAR_SIZE,
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_PADDING_H,
  DENSE_CARD_PADDING_V,
  DENSE_SUBLINE_LINE_HEIGHT,
  DENSE_TITLE_LINE_HEIGHT,
  DENSE_TITLE_SUBLINE_GAP,
  DENSE_TX_STACK_MAX,
  denseStackReservedWidth,
} from "../utils/denseListTokens";
import {
  groupListDenseAmountText,
  groupListDenseSubline,
} from "../utils/groupListBalanceDisplay";
import { usesLargeTextLayout } from "../utils/largeTextLayout";
import { AvatarStack, DenseAvatarSlot } from "./AvatarStack";
import { DenseListCard } from "./DenseListCard";
import { GroupListBalanceBits } from "./GroupBalanceBadge";
import { Skeleton } from "./Skeleton";
import { WholeWordsText } from "./WholeWordsText";

interface GroupDenseCardProps {
  group: Group;
  currentUserId?: string;
  balances?: Balance[];
  loading: boolean;
  isNew?: boolean;
  unreadActivityCount?: number;
  expandedText?: boolean;
  onPress: () => void;
  accessibilityExtra?: string;
  /**
   * people_home shell (Design Q5): the group has no bills yet. The row reads
   * "No bills yet" and shows an "Add the first bill" button under it.
   */
  onAddFirstBill?: () => void;
}

export const GROUP_NO_BILLS_SUBLINE = "No bills yet";
export const GROUP_ADD_FIRST_BILL_LABEL = "Add the first bill";
/** Material/iOS minimum touch target for the "Add the first bill" action. */
export const GROUP_ADD_FIRST_BILL_MIN_HEIGHT = 48;
/** x of the group name inside the card: padding + reserved avatar column + gap. */
export const GROUP_NAME_COLUMN_X =
  DENSE_CARD_PADDING_H + denseStackReservedWidth(DENSE_AVATAR_SIZE) + DENSE_AVATAR_TITLE_GAP;
/**
 * Large text only: smallest a group name may shrink to (of its scaled size)
 * so no word breaks inside itself (WholeWordsText).
 */
export const GROUP_NAME_MIN_FONT_SCALE = 0.5;
const ADD_FIRST_BILL_ICON_SIZE = 18;
/** The "plus" glyph's ink starts 5/24 into its box; pull it back onto the name column. */
const ADD_FIRST_BILL_ICON_INSET = Math.round((ADD_FIRST_BILL_ICON_SIZE * 5) / 24);

export const GroupDenseCard: React.FC<GroupDenseCardProps> = ({
  group,
  currentUserId,
  balances,
  loading,
  isNew = false,
  unreadActivityCount = 0,
  expandedText = false,
  onPress,
  accessibilityExtra = "",
  onAddFirstBill,
}) => {
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  // Stacked layout (avatar row, whole-word name, amount below) only from the
  // shared large-text threshold. Just above default text (1 < fontScale < 1.3)
  // the card keeps its default row; `expandedText` only lifts the name's line limit.
  const stacked = expandedText && usesLargeTextLayout(fontScale);
  const people = densePeopleForHomeGroup(balances, {
    excludeUserId: currentUserId,
    recentName: group.last_activity?.actor ?? null,
  });
  const stack = people.length > 0
    ? people
    : [fallbackDensePerson(group.id, group.name)];
  const hasUnreadActivity = unreadActivityCount > 0;

  return (
    <GroupListBalanceBits
      groupId={group.id}
      balanceData={balances ? { group_id: group.id, balances } : null}
      currentUserId={currentUserId}
      loading={loading}
    >
      {(display) => {
        const noBills = Boolean(onAddFirstBill);
        const subline = noBills ? GROUP_NO_BILLS_SUBLINE : groupListDenseSubline(display);
        const amountText = noBills ? "" : groupListDenseAmountText(display);
        const amountColor = display.kind === "amount"
          ? balanceAmountColor(display.signedAmount, theme.colors, { dark: theme.dark })
          : theme.colors.onSurfaceVariant;
        // At large text sizes (stacked) the amount moves under the name so the name gets the
        // full row width and breaks only between words (a side column squeezed it
        // to a few letters per line).
        const amount = display.kind === "loading" && !noBills ? (
          <Skeleton width={72} height={16} borderRadius={4} />
        ) : amountText ? (
          <Text
            variant="titleSmall"
            testID={`group-amount-${group.id}`}
            numberOfLines={stacked ? undefined : 2}
            style={{
              color: amountColor,
              fontWeight: "700",
              textAlign: stacked ? "left" : "right",
            }}
          >
            {amountText}
          </Text>
        ) : null;
        const avatar = (
          <DenseAvatarSlot size={DENSE_AVATAR_SIZE}>
            <AvatarStack
              people={stack}
              size={DENSE_AVATAR_SIZE}
              max={DENSE_TX_STACK_MAX}
              viewerUserId={currentUserId}
            />
          </DenseAvatarSlot>
        );
        const info = (
          <View style={stacked ? styles.expandedInfo : styles.info}>
            <View style={styles.titleRow}>
              {stacked ? (
                // Large text: wraps between words with no line limit; if a word
                // (one-word or multi-word name) is wider than the row it shrinks
                // only as far as it must so it never breaks inside the word.
                <WholeWordsText
                  variant="titleMedium"
                  testID={`group-name-${group.id}`}
                  minimumScale={GROUP_NAME_MIN_FONT_SCALE}
                  style={[styles.title, { color: theme.colors.onSurface }]}
                >
                  {group.name}
                </WholeWordsText>
              ) : (
                <Text
                  variant="titleMedium"
                  testID={`group-name-${group.id}`}
                  numberOfLines={expandedText ? undefined : 2}
                  ellipsizeMode="tail"
                  style={[styles.title, { color: theme.colors.onSurface }]}
                >
                  {group.name}
                </Text>
              )}
              {isNew ? (
                <Text
                  variant="labelSmall"
                  style={[styles.newBadge, { color: theme.colors.primary }]}
                  testID={`new-badge-${group.id}`}
                >
                  NEW
                </Text>
              ) : null}
              {hasUnreadActivity ? (
                <View
                  style={[styles.activityDot, { backgroundColor: theme.colors.primary }]}
                  testID={`notification-dot-${group.id}`}
                  accessibilityElementsHidden
                />
              ) : null}
            </View>
            {subline ? (
              <Text
                variant="bodySmall"
                numberOfLines={stacked ? undefined : 1}
                testID={`group-subline-${group.id}`}
                style={{
                  color: theme.colors.onSurfaceVariant,
                  marginTop: DENSE_TITLE_SUBLINE_GAP,
                  lineHeight: DENSE_SUBLINE_LINE_HEIGHT,
                }}
              >
                {subline}
              </Text>
            ) : null}
            {stacked && amount ? (
              <View testID={`group-amount-stacked-${group.id}`} style={styles.amountStacked}>
                {amount}
              </View>
            ) : null}
          </View>
        );
        return (
          <DenseListCard
            testID={`group-card-${group.id}`}
            onPress={onPress}
            accessibilityLabel={`${group.name}${subline ? `, ${subline}` : ""}${amountText ? `, ${amountText}` : ""}${isNew ? ", new group" : ""}${hasUnreadActivity ? `, ${unreadActivityCount} unread ${unreadActivityCount === 1 ? "notification" : "notifications"}` : ""}${accessibilityExtra}`}
            style={expandedText ? styles.expandedCard : undefined}
            footer={onAddFirstBill ? (
              <View style={[styles.footer, stacked && styles.footerExpanded]}>
                <Pressable
                  onPress={onAddFirstBill}
                  testID={`add-first-bill-${group.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${GROUP_ADD_FIRST_BILL_LABEL} to ${group.name}`}
                  style={({ pressed }) => [
                    styles.footerAction,
                    pressed && { opacity: 0.6 },
                  ]}
                >
                  <View style={styles.footerIcon}>
                    <Icon source="plus" size={ADD_FIRST_BILL_ICON_SIZE} color={theme.colors.primary} />
                  </View>
                  <Text
                    variant="labelLarge"
                    style={[styles.footerLabel, { color: theme.colors.primary }]}
                  >
                    {GROUP_ADD_FIRST_BILL_LABEL}
                  </Text>
                </Pressable>
              </View>
            ) : undefined}
          >
            {stacked ? (
              // Large text: the (decorative) avatar stack gets its own row above
              // the name, so the name column has the full card width.
              <View testID={`group-card-expanded-${group.id}`} style={styles.expandedColumn}>
                <View testID={`group-avatar-row-${group.id}`} style={styles.avatarRow}>
                  {avatar}
                </View>
                {info}
              </View>
            ) : (
              <>
                {avatar}
                {info}
                <View style={styles.amountSlot}>{amount}</View>
              </>
            )}
          </DenseListCard>
        );
      }}
    </GroupListBalanceBits>
  );
};

const styles = StyleSheet.create({
  info: {
    flex: 1,
    minWidth: 0,
  },
  expandedColumn: {
    flex: 1,
    minWidth: 0,
  },
  avatarRow: {
    flexDirection: "row",
    marginBottom: DENSE_TITLE_SUBLINE_GAP * 2,
  },
  expandedInfo: {
    alignSelf: "stretch",
    minWidth: 0,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  title: {
    fontWeight: "700",
    flexShrink: 1,
    letterSpacing: -0.2,
    lineHeight: DENSE_TITLE_LINE_HEIGHT,
  },
  newBadge: {
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  activityDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  amountSlot: {
    flexGrow: 0,
    flexShrink: 0,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  amountStacked: {
    marginTop: DENSE_TITLE_SUBLINE_GAP,
    alignItems: "flex-start",
  },
  // One text column: the "+" starts at the group name's left edge. The 48 pt
  // target's extra height overlaps the row's bottom padding, so the visible
  // text sits where a plain text link would.
  footer: {
    flexDirection: "row",
    paddingLeft: GROUP_NAME_COLUMN_X,
    paddingRight: DENSE_CARD_PADDING_H,
    marginTop: -DENSE_CARD_PADDING_V,
  },
  // Large text: the name starts at the card padding, so the button does too.
  footerExpanded: {
    paddingLeft: DENSE_CARD_PADDING_H,
  },
  footerAction: {
    minHeight: GROUP_ADD_FIRST_BILL_MIN_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "flex-start",
    gap: 4,
  },
  footerIcon: {
    marginLeft: -ADD_FIRST_BILL_ICON_INSET,
  },
  footerLabel: {
    fontWeight: "700",
  },
  expandedCard: {
    alignSelf: "stretch",
  },
});
