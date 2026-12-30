import React from "react";
import { View } from "react-native";
import { Button } from "react-native-paper";
import type { Balance, Group } from "../types";
import { groupListDenseSubline } from "../utils/groupListBalanceDisplay";
import { SharedRow } from "./SharedRow";
import { GroupListBalanceBits } from "./GroupBalanceBadge";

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
   * People shell (Design Q5): the group has no bills yet. The row reads
   * "No bills yet" and shows an "Add the first bill" button under it.
   */
  onAddFirstBill?: () => void;
}

export const GROUP_NO_BILLS_SUBLINE = "No bills yet";
export const GROUP_ADD_FIRST_BILL_LABEL = "Add the first bill";
/** Material/iOS minimum touch target for the "Add the first bill" action. */
export const GROUP_ADD_FIRST_BILL_MIN_HEIGHT = 48;
export const GroupDenseCard: React.FC<GroupDenseCardProps> = ({
  group,
  currentUserId,
  balances,
  loading,
  isNew = false,
  unreadActivityCount = 0,
  onPress,
  accessibilityExtra = "",
  onAddFirstBill,
}) => {
  return (
    <GroupListBalanceBits
      groupId={group.id}
      balanceData={balances ? { group_id: group.id, balances } : null}
      currentUserId={currentUserId}
      loading={loading}
    >
      {(display) => {
        const noBills = Boolean(onAddFirstBill);
        const count = group.people_count;
        const people = count && display.kind !== "even" ? count === 1 ? "1 person" : count + " people" : groupListDenseSubline(display);
        const detail = (isNew ? "New · " : "") + (noBills ? GROUP_NO_BILLS_SUBLINE : people);
        const balance = !noBills && display.kind === "amount" ? display : null;
        const amount = balance?.headline ?? "";
        const direction = !balance ? "settled" : balance.signedAmount > 0 ? "receive" : "pay";
        const label = [
          group.name + accessibilityExtra,
          detail,
          balance && groupListDenseSubline(balance) + " " + amount,
          balance?.addition,
          unreadActivityCount ? unreadActivityCount + " unread" : "",
        ].filter(Boolean).join(", ");
        return (
          <View>
            <SharedRow
              adaptive
              keepDetail
              testID={`group-card-${group.id}`}
              title={group.name}
              label={label}
              icon="account-group-outline"
              detail={detail}
              addition={balance?.addition}
              loading={!noBills && display.kind === "loading"}
              unread={unreadActivityCount > 0}
              amount={amount}
              direction={direction}
              spokenAmount={amount}
              onPress={onPress}
            />
            {onAddFirstBill
              ? (
                <Button
                  mode="text"
                  onPress={onAddFirstBill}
                  testID={`add-first-bill-${group.id}`}
                  contentStyle={{ minHeight: GROUP_ADD_FIRST_BILL_MIN_HEIGHT }}
                >
                  {GROUP_ADD_FIRST_BILL_LABEL}
                </Button>
              )
              : null}
          </View>
        );
      }}
    </GroupListBalanceBits>
  );
};
