import React from "react";
import { StyleSheet, View } from "react-native";
import { Button, Icon, Text, useTheme } from "react-native-paper";
import { DENSE_AVATAR_SIZE } from "../utils/denseListTokens";
import { formatShareCurrency } from "../utils/settleShareMessage";
import type { SettlementPayment, SettlePlanInvolvement } from "../utils/simplestSettlementPlan";
import {
  paymentArrowLabel,
  settlePlanActionLabel,
  settlePlanPersonLabel,
} from "../utils/simplestSettlementPlan";
import { DenseListCard } from "./DenseListCard";
import { PersonAvatar } from "./PersonAvatar";

const ACTION_MIN_HEIGHT = 44;
// Keeps short labels pill-shaped: compact drops Paper's minWidth, so "Settle" renders near-circular.
const ACTION_MIN_WIDTH = 88;

interface SettlePlanRowProps {
  payment: SettlementPayment;
  involvement: SettlePlanInvolvement;
  viewerUserId?: string | null;
  ticked?: boolean;
  actionPrimary?: boolean;
  onAction?: () => void;
  disabled?: boolean;
}

export const SettlePlanRow: React.FC<SettlePlanRowProps> = ({
  payment,
  involvement,
  viewerUserId = null,
  ticked = false,
  actionPrimary = false,
  onAction,
  disabled = false,
}) => {
  const theme = useTheme();
  const fromLabel = settlePlanPersonLabel(payment.from, viewerUserId);
  const toLabel = settlePlanPersonLabel(payment.to, viewerUserId);
  const title = `${fromLabel} → ${toLabel}`;
  const amount = formatShareCurrency(payment.amount, payment.currency);
  const action = settlePlanActionLabel(involvement);

  return (
    <DenseListCard
      testID={`settle-plan-row-${payment.key}`}
      accessibilityLabel={ticked ? `${title}, ${amount}, done` : `${title}, ${amount}, ${action}`}
    >
      <PersonAvatar
        name={payment.from.name}
        uri={payment.from.avatarUrl}
        personKey={payment.from.key}
        size={DENSE_AVATAR_SIZE}
      />
      <View style={styles.copy}>
        <Text
          variant="titleMedium"
          numberOfLines={1}
          style={{ color: theme.colors.onSurface }}
        >
          {title}
        </Text>
        <Text
          variant="bodySmall"
          style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}
        >
          {amount}
        </Text>
      </View>
      {ticked ? (
        <Icon source="check-circle" size={24} color={theme.colors.tertiary} />
      ) : onAction ? (
        <Button
          mode={actionPrimary ? "contained" : "text"}
          compact
          onPress={onAction}
          disabled={disabled}
          testID={`settle-plan-action-${payment.key}`}
          accessibilityLabel={action}
          style={styles.action}
          contentStyle={styles.actionContent}
          labelStyle={styles.actionLabel}
        >
          {action}
        </Button>
      ) : null}
    </DenseListCard>
  );
};

export function settlePlanRowTitle(payment: SettlementPayment): string {
  return paymentArrowLabel(payment);
}

const styles = StyleSheet.create({
  copy: {
    flex: 1,
    minWidth: 0,
  },
  action: {
    marginVertical: 0,
    justifyContent: "center",
  },
  actionContent: {
    minHeight: ACTION_MIN_HEIGHT,
    minWidth: ACTION_MIN_WIDTH,
    justifyContent: "center",
  },
  actionLabel: {
    marginVertical: 0,
  },
});
