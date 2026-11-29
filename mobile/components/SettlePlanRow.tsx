import React from "react";
import { View } from "react-native";
import { Button, Icon, Text, useTheme } from "react-native-paper";
import { densePeopleForTransfer } from "../utils/denseListPeople";
import {
  DENSE_STACK_AVATAR_SIZE,
  DENSE_TX_STACK_MAX,
} from "../utils/denseListTokens";
import { formatShareCurrency } from "../utils/settleShareMessage";
import type { SettlementPayment, SettlePlanInvolvement } from "../utils/simplestSettlementPlan";
import {
  paymentArrowLabel,
  settlePersonToDense,
  settlePlanActionLabel,
  settlePlanPersonLabel,
} from "../utils/simplestSettlementPlan";
import { AvatarStack, DenseAvatarSlot } from "./AvatarStack";
import { DenseListCard } from "./DenseListCard";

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
  const people = densePeopleForTransfer(
    settlePersonToDense(payment.from),
    settlePersonToDense(payment.to),
    viewerUserId,
  );

  return (
    <DenseListCard
      testID={`settle-plan-row-${payment.key}`}
      accessibilityLabel={ticked ? `${title}, ${amount}, done` : `${title}, ${amount}, ${action}`}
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
          contentStyle={{ minHeight: 36 }}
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
