import React from "react";
import { StyleSheet, View } from "react-native";
import { Appbar, Icon, Text, useTheme } from "react-native-paper";
import { WEB_MAX_WIDTH } from "../constants/layout";
import {
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_GAP,
  DENSE_CARD_PADDING_H,
} from "../utils/denseListTokens";
import { formatShareCurrency } from "../utils/settleShareMessage";
import type { SettlementPayment, SettlePayMethod } from "../utils/simplestSettlementPlan";
import {
  settlePayMethodLabel,
  settlePayMethodSubline,
  settlePlanPersonLabel,
} from "../utils/simplestSettlementPlan";
import { DenseListCard } from "./DenseListCard";
import { PersonAvatar } from "./PersonAvatar";

const PAY_FACE_SIZE = 40;
const METHODS: SettlePayMethod[] = ["upi", "cash", "already_paid"];

interface SettlePayStepProps {
  payment: SettlementPayment;
  viewerUserId?: string | null;
  busy?: boolean;
  onBack: () => void;
  onChoose: (method: SettlePayMethod) => void;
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

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]} testID="settle-pay-step">
      <Appbar.Header style={{ backgroundColor: theme.colors.background }}>
        <Appbar.BackAction onPress={onBack} />
        <Appbar.Content title="Pay" titleStyle={{ fontWeight: "bold" }} />
      </Appbar.Header>
      <View style={styles.body}>
        <View style={styles.header}>
          <PersonAvatar
            name={payment.from.name}
            uri={payment.from.avatarUrl}
            personKey={payment.from.key}
            size={PAY_FACE_SIZE}
          />
          <View style={styles.headerCopy}>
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
              <View style={styles.optionCopy}>
                <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
                  {settlePayMethodLabel(method)}
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
                  {settlePayMethodSubline(method)}
                </Text>
              </View>
              <Icon source="chevron-right" size={22} color={theme.colors.onSurfaceVariant} />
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
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: DENSE_AVATAR_TITLE_GAP,
    paddingHorizontal: DENSE_CARD_PADDING_H,
    marginBottom: 16,
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
  },
  list: {
    gap: DENSE_CARD_GAP,
    paddingHorizontal: DENSE_CARD_PADDING_H,
  },
  optionCopy: {
    flex: 1,
    minWidth: 0,
  },
});
