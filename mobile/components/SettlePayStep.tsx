import React from "react";
import { StyleSheet, View } from "react-native";
import { Appbar, Text, useTheme } from "react-native-paper";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { densePeopleForTransfer } from "../utils/denseListPeople";
import {
  DENSE_CARD_GAP,
  DENSE_STACK_AVATAR_SIZE,
  DENSE_TX_STACK_MAX,
} from "../utils/denseListTokens";
import { formatShareCurrency } from "../utils/settleShareMessage";
import type { SettlementPayment, SettlePayMethod } from "../utils/simplestSettlementPlan";
import {
  settlePayMethodLabel,
  settlePersonToDense,
  settlePlanPersonLabel,
} from "../utils/simplestSettlementPlan";
import { AvatarStack, DenseAvatarSlot } from "./AvatarStack";
import { DenseListCard } from "./DenseListCard";

interface SettlePayStepProps {
  payment: SettlementPayment;
  viewerUserId?: string | null;
  busy?: boolean;
  onBack: () => void;
  onChoose: (method: SettlePayMethod) => void;
}

const METHODS: SettlePayMethod[] = ["upi", "cash", "already_paid"];

function methodSubline(method: SettlePayMethod): string {
  switch (method) {
    case "upi":
      return "Open your UPI app";
    case "cash":
      return "Record a cash payment";
    case "already_paid":
      return "Log a payment already made";
    default: {
      const _exhaustive: never = method;
      return _exhaustive;
    }
  }
}

export const SettlePayStep: React.FC<SettlePayStepProps> = ({
  payment,
  viewerUserId = null,
  busy = false,
  onBack,
  onChoose,
}) => {
  const theme = useTheme();
  const title = `${settlePlanPersonLabel(payment.from, viewerUserId)} → ${settlePlanPersonLabel(payment.to, viewerUserId)}`;
  const amount = formatShareCurrency(payment.amount, payment.currency);
  const people = densePeopleForTransfer(
    settlePersonToDense(payment.from),
    settlePersonToDense(payment.to),
    viewerUserId,
  );

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]} testID="settle-pay-step">
      <Appbar.Header style={{ backgroundColor: theme.colors.background }}>
        <Appbar.BackAction onPress={onBack} />
        <Appbar.Content title="Pay" titleStyle={{ fontWeight: "bold" }} />
      </Appbar.Header>
      <View style={styles.body}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, marginBottom: 16 }}>
          <DenseAvatarSlot size={DENSE_STACK_AVATAR_SIZE}>
            <AvatarStack
              people={people}
              size={DENSE_STACK_AVATAR_SIZE}
              max={DENSE_TX_STACK_MAX}
              viewerUserId={viewerUserId}
            />
          </DenseAvatarSlot>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>{title}</Text>
            <Text variant="headlineSmall" style={{ color: theme.colors.onSurface, fontWeight: "700" }}>
              {amount}
            </Text>
          </View>
        </View>
        <View style={styles.list}>
          {METHODS.map((method) => (
            <DenseListCard
              key={method}
              testID={`settle-pay-method-${method}`}
              onPress={() => onChoose(method)}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={settlePayMethodLabel(method)}
            >
              <View style={{ flex: 1 }}>
                <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
                  {settlePayMethodLabel(method)}
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
                  {methodSubline(method)}
                </Text>
              </View>
            </DenseListCard>
          ))}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: {
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
  },
  list: {
    gap: DENSE_CARD_GAP,
    paddingHorizontal: 16,
  },
});
