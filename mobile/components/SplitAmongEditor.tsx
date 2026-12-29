import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  Button,
  Chip,
  IconButton,
  Icon,
  Menu,
  Text,
  TextInput,
  TouchableRipple,
  useTheme,
} from "react-native-paper";
import { Participant } from "../types";
import { formatShareCurrency } from "../utils/settleShareMessage";
import {
  calculateEqualSplits,
  calculateShareSplits,
  clampShareCount,
  formatEditorAmountField,
  MAX_SHARE_COUNT,
  remainingSplitAmount,
  roundMoney,
  sanitizeAmountInput,
  sumSelectedAmounts,
} from "../utils/splits";
import { resolveParticipantDisplayName, resolveParticipantNameString } from "../utils/memberDisplayName";
import { PresenceCaption } from "./PresenceCaption";

export type SplitMode = "equal" | "unequal" | "shares";

interface SplitAmongEditorProps {
  participants: Participant[];
  selectedIds: string[];
  amounts: Record<string, string>;
  /** Blank rows outside an edited expense's original split; still editable. */
  excludedAmountIds?: string[];
  shares: Record<string, number>;
  mode: SplitMode;
  totalAmount: number | null;
  currency: string;
  error?: string;
  /** A form can own validation and focus. Null suppresses automatic messages. */
  validationMessage?: React.ReactNode;
  onAmountFocus?: () => void;
  disabled?: boolean;
  areAllSelected: boolean;
  onToggleMember: (participantId: string) => void;
  onToggleAll: () => void;
  onModeChange: (mode: SplitMode) => void;
  onAmountChange: (participantId: string, text: string) => void;
  onShareChange: (participantId: string, shares: number) => void;
  onSplitRemaining: () => void;
  /** One-time bills always include their creator. Group expense defaults stay unchanged. */
  requiredIds?: string[];
  modeTestID?: string;
  showEqualSummary?: boolean;
  title?: string;
  hideEqual?: boolean;
  editorTestID?: string;
  remainingTestID?: string;
  leftoverTestID?: string;
  chipTestIDPrefix?: string;
  amountTestIDPrefix?: string;
  exactLabel?: string;
  leftLabel?: string;
  overLabel?: string;
  equalSummaryPrefix?: string;
  /** Label these people You without locking them in. */
  youIds?: string[];
  hideSelectAll?: boolean;
  hideRowRemove?: boolean;
  /** Quiet payer summary: "Adds up to ₹4,800" / "₹1,800 left". */
  quietSummary?: boolean;
  /** Short invite guidance shown when only one person is in the group. */
  soloHint?: string;
  /**
   * Notice shown under the people chips, in place of `soloHint`
   * (the solo-bill guard's "Only you are on this bill").
   */
  notice?: React.ReactNode;
  onSwitchToSingle?: () => void;
}

function displayName(participant: Participant): string {
  return resolveParticipantNameString({
    participantId: participant.id,
    userId: participant.user_id,
    row: participant,
    participants: [participant],
  });
}

/** "Invited" for pending invitees, null otherwise (and never for the viewer). */
function invitedCaption(participant: Participant): string | null {
  return resolveParticipantDisplayName({
    participantId: participant.id,
    userId: participant.user_id,
    row: participant,
    participants: [participant],
  }).hint;
}

function isYouPerson(participantId: string, youIds: string[], requiredIds: string[]): boolean {
  return requiredIds.includes(participantId) || youIds.includes(participantId);
}

function personLabel(
  participant: Participant,
  youIds: string[],
  requiredIds: string[],
): string {
  return isYouPerson(participant.id, youIds, requiredIds) ? "You" : displayName(participant);
}

export const SplitAmongEditor: React.FC<SplitAmongEditorProps> = ({
  participants,
  selectedIds,
  amounts,
  excludedAmountIds = [],
  shares,
  mode,
  totalAmount,
  currency,
  error,
  validationMessage,
  onAmountFocus,
  disabled,
  areAllSelected,
  onToggleMember,
  onToggleAll,
  onModeChange,
  onAmountChange,
  onShareChange,
  onSplitRemaining,
  requiredIds = [],
  modeTestID = "split-mode-dropdown",
  showEqualSummary = true,
  title = "Split among",
  hideEqual = false,
  editorTestID = "split-among-editor",
  remainingTestID = "split-remaining-label",
  leftoverTestID = "split-leftover-button",
  chipTestIDPrefix = "split-among-chip",
  amountTestIDPrefix = "split-amount-input",
  exactLabel = "Splits add up: ",
  leftLabel = "Left to assign: ",
  overLabel = "Over by: ",
  equalSummaryPrefix = "",
  youIds = [],
  hideSelectAll = false,
  hideRowRemove = false,
  quietSummary = false,
  soloHint,
  notice,
  onSwitchToSingle,
}) => {
  const theme = useTheme();
  const [modeMenuVisible, setModeMenuVisible] = useState(false);
  const isSolo = participants.length === 1;
  const hideModeSelector = isSolo && mode === "equal" && !onSwitchToSingle;
  const selectionTheme = {
    colors: {
      secondaryContainer: theme.colors.primaryContainer,
      onSecondaryContainer: theme.colors.onPrimaryContainer,
    },
  };
  // Shared selection across Equal / Amounts / Shares — never re-expand to the full group.
  const effectiveIds = useMemo(() => selectedIds, [selectedIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedParticipants = useMemo(
    () => participants.filter((participant) => selectedSet.has(participant.id)),
    [participants, selectedSet],
  );
  const hasTotal = totalAmount !== null && totalAmount > 0;

  const assignedAmounts = useMemo(() => {
    if (!hasTotal || effectiveIds.length === 0) return {} as Record<string, number>;
    if (mode === "equal") {
      return Object.fromEntries(
        calculateEqualSplits(totalAmount, effectiveIds).map((split) => [
          split.participant_id,
          split.amount,
        ]),
      );
    }
    if (mode === "shares") {
      return Object.fromEntries(
        calculateShareSplits(totalAmount, effectiveIds, shares).map((split) => [
          split.participant_id,
          split.amount,
        ]),
      );
    }
    return Object.fromEntries(
      effectiveIds.map((id) => [id, sumSelectedAmounts({ [id]: amounts[id] ?? "" }, [id])]),
    );
  }, [amounts, hasTotal, mode, effectiveIds, shares, totalAmount]);

  const assigned = useMemo(
    () => roundMoney(effectiveIds.reduce((sum, id) => sum + (assignedAmounts[id] ?? 0), 0)),
    [assignedAmounts, effectiveIds],
  );
  const remaining = hasTotal ? remainingSplitAmount(totalAmount, assigned) : null;
  const leftover = remaining !== null && remaining > 0.01;
  const over = remaining !== null && remaining < -0.01;
  const exact = remaining !== null && !leftover && !over && effectiveIds.length > 0;
  const statusColor = over
    ? theme.colors.error
    : exact
      ? theme.colors.primary
      : theme.colors.onSurfaceVariant;

  const modeLabel =
    mode === "equal" ? "Equal" : mode === "unequal" ? "Amounts" : "Shares";
  const roundingError = hasTotal && mode !== "unequal" &&
    effectiveIds.some((id) => !(assignedAmounts[id] > 0))
    ? mode === "equal"
      ? "Each person's split must round to an amount greater than 0. Increase the amount or select fewer people."
      : "Each person's share must round to an amount greater than 0. Increase the amount or adjust the shares."
    : undefined;
  const selectionError = error || (selectedIds.length === 0
    ? "Select at least one person"
    : roundingError);

  const modeOptions = hideEqual
    ? ([
      { value: "unequal", label: "Amounts" },
      { value: "shares", label: "Shares" },
    ] as const)
    : ([
      { value: "equal", label: "Equal" },
      { value: "unequal", label: "Amounts" },
      { value: "shares", label: "Shares" },
    ] as const);

  return (
    <View testID={editorTestID}>
      <View style={styles.sectionHeaderWithAction}>
        {title ? (
          <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
            {title}
          </Text>
        ) : (
          <View />
        )}
        <View style={styles.headerActions}>
          {hideModeSelector ? null : (
            <Menu
              nativeModal
              visible={modeMenuVisible && !disabled}
              onDismiss={() => setModeMenuVisible(false)}
              anchorPosition="bottom"
              testID="split-mode-menu"
              anchor={
                <TouchableRipple
                  style={styles.modeButton}
                  onPress={() => setModeMenuVisible(true)}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityLabel={`Split method: ${modeLabel}`}
                  accessibilityState={{ expanded: modeMenuVisible && !disabled, disabled: !!disabled }}
                  testID={modeTestID}
                >
                  <View style={styles.modeButtonContent}>
                    <Text variant="labelLarge" style={{ color: disabled ? theme.colors.onSurfaceDisabled : theme.colors.primary }}>{modeLabel}</Text>
                    <Icon source="chevron-down" size={18} color={disabled ? theme.colors.onSurfaceDisabled : theme.colors.primary} />
                  </View>
                </TouchableRipple>
              }
            >
              {modeOptions.map((option) => (
                <Menu.Item
                  key={option.value}
                  title={option.label}
                  accessibilityState={{ selected: mode === option.value }}
                  trailingIcon={mode === option.value ? "check" : undefined}
                  disabled={disabled}
                  onPress={() => {
                    setModeMenuVisible(false);
                    onModeChange(option.value);
                  }}
                  testID={`split-mode-${option.value}`}
                />
              ))}
              {onSwitchToSingle ? (
                <Menu.Item
                  title="One person"
                  disabled={disabled}
                  onPress={() => {
                    setModeMenuVisible(false);
                    onSwitchToSingle();
                  }}
                  testID="split-mode-single"
                />
              ) : null}
            </Menu>
          )}
          {!hideSelectAll && !areAllSelected && participants.length > 0 ? (
            <Button mode="text" compact onPress={onToggleAll} disabled={disabled} testID="split-select-all">
              Select all
            </Button>
          ) : null}
        </View>
      </View>

      {validationMessage !== undefined ? validationMessage : selectionError ? (
        <Text variant="bodySmall" accessibilityLiveRegion="polite" style={{ color: theme.colors.error, marginBottom: 8 }}>
          {selectionError}
        </Text>
      ) : null}

      <View style={styles.chipWrap}>
        {participants.map((participant) => {
          const selected = selectedSet.has(participant.id);
          const isFormer = participant.type === "former";
          const isRequired = requiredIds.includes(participant.id);
          const label = personLabel(participant, youIds, requiredIds);
          // Locked You stays selected, not greyed-out. Drop the check so it
          // reads as a plain locked chip; press is a no-op while included.
          const showCheck = selected && !disabled && !isRequired;
          const caption = invitedCaption(participant);
          return (
            <View key={participant.id} style={styles.chipItem}>
            <Chip
              selected={selected}
              onPress={() => {
                if (isRequired) return;
                onToggleMember(participant.id);
              }}
              style={[
                styles.wrapChip,
                isFormer && styles.formerChip,
                !selected && { backgroundColor: theme.colors.surfaceVariant },
              ]}
              theme={selectionTheme}
              disabled={disabled}
              showSelectedCheck={showCheck}
              testID={`${chipTestIDPrefix}-${participant.email || participant.id}`}
            >
              {label}
              {!isRequired && isFormer ? " (Former)" : ""}
            </Chip>
            <PresenceCaption caption={caption} testID={`split-chip-presence-${participant.id}`} />
            </View>
          );
        })}
      </View>

      {notice ? notice : isSolo && soloHint ? (
        <Text
          variant="bodySmall"
          style={[styles.soloHint, { color: theme.colors.onSurfaceVariant }]}
          testID="split-solo-invite-hint"
        >
          {soloHint}
        </Text>
      ) : null}

      {showEqualSummary && mode === "equal" && hasTotal && selectedIds.length > 0 ? (
        <View style={[styles.summary, { backgroundColor: theme.colors.surfaceVariant }]}>
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
            {isSolo && selectedIds.length === 1 ? "Full amount: " : equalSummaryPrefix}
            <Text style={{ color: theme.colors.primary, fontWeight: "600" }}>
              {isSolo && selectedIds.length === 1
                ? formatShareCurrency(totalAmount, currency)
                : `${formatShareCurrency(totalAmount / selectedIds.length, currency)} each`}
            </Text>
          </Text>
        </View>
      ) : null}

      {mode !== "equal" && participants.length === 0 ? (
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginTop: 12 }}>
          No people available.
        </Text>
      ) : null}

      {mode !== "equal" ? (
        <View style={styles.detailList}>
          {selectedParticipants.map((participant) => {
            const name = personLabel(participant, youIds, requiredIds);
            const personAmount = assignedAmounts[participant.id] ?? 0;
            const shareCount = clampShareCount(shares[participant.id] ?? 1);
            const isExcluded = mode === "unequal" && excludedAmountIds.includes(participant.id);
            const showShareAmount = mode === "shares" && hasTotal && personAmount > 0 && !isExcluded;
            const amountText = formatShareCurrency(personAmount, currency);

            return (
              <View key={participant.id} style={styles.detailRow}>
                <View style={styles.detailCopy}>
                  <Text variant="bodyLarge" numberOfLines={1}>
                    {name}
                    {participant.type === "former" ? " (Former)" : ""}
                  </Text>
                  <PresenceCaption
                    caption={invitedCaption(participant)}
                    testID={`split-row-presence-${participant.id}`}
                  />
                  {isExcluded ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      Not included
                    </Text>
                  ) : showShareAmount ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {amountText}
                    </Text>
                  ) : null}
                </View>

                {mode === "unequal" ? (
                  <TextInput
                    mode="outlined"
                    onFocus={onAmountFocus}
                    dense
                    value={formatEditorAmountField(amounts[participant.id] ?? "", currency)}
                    accessibilityLabel={`Amount for ${name}, ${currency}${isExcluded ? ", Not included" : ""}`}
                    onChangeText={(text) => {
                      const next = sanitizeAmountInput(text);
                      if (next === null) return;
                      onAmountChange(participant.id, next);
                    }}
                    keyboardType="decimal-pad"
                    disabled={disabled}
                    style={[styles.amountInput, { backgroundColor: theme.colors.surface }]}
                    outlineColor={theme.colors.outline}
                    activeOutlineColor={theme.colors.primary}
                    placeholder=""
                    testID={`${amountTestIDPrefix}-${participant.email || participant.id}`}
                  />
                ) : (
                  <View style={styles.shareStepper}>
                    <IconButton
                      icon={shareCount === 1 ? "close" : "minus"}
                      size={20}
                      disabled={!!disabled || (shareCount === 1 && requiredIds.includes(participant.id))}
                      onPress={() => {
                        if (shareCount === 1) {
                          onToggleMember(participant.id);
                          return;
                        }
                        onShareChange(participant.id, shareCount - 1);
                      }}
                      accessibilityLabel={
                        shareCount === 1
                          ? `Remove ${name} from split`
                          : `Fewer shares for ${name}`
                      }
                      accessibilityValue={
                        shareCount === 1
                          ? undefined
                          : { min: 1, max: MAX_SHARE_COUNT, now: shareCount, text: `${shareCount} shares` }
                      }
                      testID={`split-share-minus-${participant.email || participant.id}`}
                    />
                    <Text
                      variant="titleMedium"
                      accessibilityLiveRegion="polite"
                      accessibilityLabel={`${name}, ${shareCount} shares${showShareAmount ? `, ${amountText}` : ""}`}
                      style={{ color: theme.colors.onSurface, minWidth: 20, textAlign: "center" }}
                    >
                      {shareCount}
                    </Text>
                    <IconButton
                      icon="plus"
                      size={20}
                      disabled={disabled || shareCount >= MAX_SHARE_COUNT}
                      onPress={() => onShareChange(participant.id, shareCount + 1)}
                      accessibilityLabel={`More shares for ${name}`}
                      accessibilityValue={{ min: 1, max: MAX_SHARE_COUNT, now: shareCount, text: `${shareCount} shares` }}
                    />
                  </View>
                )}
                {hideRowRemove ? null : (
                  <IconButton
                    icon="account-remove"
                    size={20}
                    disabled={!!disabled || requiredIds.includes(participant.id)}
                    onPress={() => onToggleMember(participant.id)}
                    accessibilityLabel={`Remove ${name} from split`}
                    testID={`split-remove-${participant.email || participant.id}`}
                  />
                )}
              </View>
            );
          })}
        </View>
      ) : null}

      {mode !== "equal" && hasTotal && effectiveIds.length > 0 ? (
        quietSummary ? (
          <View
            style={[styles.quietSummary, leftover || exact ? styles.quietLeftover : undefined]}
            testID={remainingTestID}
          >
            {exact ? (
              <Icon source="check" size={16} color={theme.colors.onSurfaceVariant} />
            ) : null}
            <Text
              variant="bodyMedium"
              style={{
                // Balanced is quiet secondary text with a check; blue stays for
                // the Split leftover action (#559). Over keeps the error colour.
                color: exact ? theme.colors.onSurfaceVariant : statusColor,
                flex: leftover ? 1 : undefined,
              }}
            >
              {exact
                ? `Adds up to ${formatShareCurrency(totalAmount, currency)}`
                : leftover
                  ? `${formatShareCurrency(Math.abs(remaining ?? 0), currency)} left`
                  : `${formatShareCurrency(Math.abs(remaining ?? 0), currency)} over`}
            </Text>
            {mode === "unequal" && leftover ? (
              <Button
                mode="text"
                compact
                onPress={onSplitRemaining}
                disabled={disabled}
                testID={leftoverTestID}
              >
                Split leftover
              </Button>
            ) : null}
          </View>
        ) : (
          <View
            style={[styles.summary, { backgroundColor: theme.colors.surfaceVariant }]}
            testID={remainingTestID}
          >
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: "center" }}>
              {exact
                ? exactLabel
                : leftover
                  ? leftLabel
                  : overLabel}
              <Text style={{ color: statusColor, fontWeight: "600" }}>
                {exact
                  ? formatShareCurrency(totalAmount, currency)
                  : formatShareCurrency(Math.abs(remaining ?? 0), currency)}
              </Text>
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4 }}>
              {formatShareCurrency(assigned, currency)} of {formatShareCurrency(totalAmount, currency)}
            </Text>
            {mode === "unequal" && leftover ? (
              <Button
                mode="text"
                compact
                onPress={onSplitRemaining}
                disabled={disabled}
                testID={leftoverTestID}
              >
                Split leftover
              </Button>
            ) : null}
          </View>
        )
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  sectionHeaderWithAction: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
  },
  modeButton: {
    borderRadius: 20,
    overflow: "hidden",
  },
  modeButtonContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 12,
    gap: 8,
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chipItem: {
    maxWidth: "100%",
    alignItems: "flex-start",
    marginBottom: 4,
  },
  wrapChip: {
    maxWidth: "100%",
  },
  formerChip: {
    opacity: 0.7,
  },
  soloHint: {
    marginTop: 6,
  },
  summary: {
    marginTop: 16,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: "center",
  },
  quietSummary: {
    marginTop: 16,
  },
  quietLeftover: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  detailList: {
    marginTop: 8,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    gap: 12,
  },
  detailCopy: {
    flex: 1,
    minWidth: 0,
  },
  amountInput: {
    width: 112,
  },
  shareStepper: {
    flexDirection: "row",
    alignItems: "center",
  },
});
