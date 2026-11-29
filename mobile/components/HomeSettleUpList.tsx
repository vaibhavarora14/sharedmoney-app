import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Appbar, Text, useTheme } from "react-native-paper";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { densePeopleForTransfer } from "../utils/denseListPeople";
import {
  DENSE_CARD_GAP,
  DENSE_STACK_AVATAR_SIZE,
  DENSE_TX_STACK_MAX,
} from "../utils/denseListTokens";
import { formatShareCurrency } from "../utils/settleShareMessage";
import type { SettlementPayment } from "../utils/simplestSettlementPlan";
import { settlePersonToDense, settlePlanPersonLabel } from "../utils/simplestSettlementPlan";
import { AvatarStack, DenseAvatarSlot } from "./AvatarStack";
import { DenseListCard } from "./DenseListCard";

export type HomeSettleGroupRow = {
  groupId: string;
  groupName: string;
  payment: SettlementPayment;
};

interface HomeSettleUpListProps {
  rows: HomeSettleGroupRow[];
  viewerUserId?: string | null;
  onBack: () => void;
  onOpenGroup: (groupId: string) => void;
}

export const HomeSettleUpList: React.FC<HomeSettleUpListProps> = ({
  rows,
  viewerUserId = null,
  onBack,
  onOpenGroup,
}) => {
  const theme = useTheme();

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]} testID="home-settle-up-list">
      <Appbar.Header style={{ backgroundColor: theme.colors.background }}>
        <Appbar.BackAction onPress={onBack} />
        <Appbar.Content title="Settle up" titleStyle={{ fontWeight: "bold" }} />
      </Appbar.Header>
      <ScrollView contentContainerStyle={styles.body}>
        {rows.length === 0 ? (
          <Text
            variant="bodyMedium"
            style={{ color: theme.colors.onSurfaceVariant, paddingHorizontal: 16 }}
          >
            No groups need settling.
          </Text>
        ) : (
          <View style={styles.list}>
            {rows.map((row) => {
              const payment = row.payment;
              const title = row.groupName;
              const subline = `${settlePlanPersonLabel(payment.from, viewerUserId)} → ${settlePlanPersonLabel(payment.to, viewerUserId)}`;
              const amount = formatShareCurrency(payment.amount, payment.currency);
              const people = densePeopleForTransfer(
                settlePersonToDense(payment.from),
                settlePersonToDense(payment.to),
                viewerUserId,
              );
              return (
                <DenseListCard
                  key={row.groupId}
                  testID={`home-settle-group-${row.groupId}`}
                  onPress={() => onOpenGroup(row.groupId)}
                  accessibilityRole="button"
                  accessibilityLabel={`${title}, ${subline}, ${amount}`}
                >
                  <DenseAvatarSlot size={DENSE_STACK_AVATAR_SIZE}>
                    <AvatarStack
                      people={people}
                      size={DENSE_STACK_AVATAR_SIZE}
                      max={DENSE_TX_STACK_MAX}
                      viewerUserId={viewerUserId}
                    />
                  </DenseAvatarSlot>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text variant="titleMedium" numberOfLines={1} style={{ color: theme.colors.onSurface }}>
                      {title}
                    </Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
                      {subline}
                    </Text>
                  </View>
                  <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: "700" }}>
                    {amount}
                  </Text>
                </DenseListCard>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: {
    paddingBottom: 48,
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
  },
  list: {
    gap: DENSE_CARD_GAP,
    paddingHorizontal: 16,
  },
});
