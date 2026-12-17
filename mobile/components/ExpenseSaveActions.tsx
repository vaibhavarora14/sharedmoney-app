import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { ActivityIndicator, Button, Text, useTheme } from "react-native-paper";
import { SOLO_GUARD_COPY } from "../utils/soloGuard";

/** Smallest tap target for the text-only "It's just mine" choice. */
export const SOLO_JUST_MINE_MIN_HEIGHT = 48;

interface ExpenseSaveActionsProps {
  /** Solo-bill guard is showing (`solo_guard` flag on, only you on a new bill). */
  soloGuardActive: boolean;
  isEditing: boolean;
  loading: boolean;
  isSaveDisabled: boolean;
  /** Hide the primary icon at very large text so the label keeps its room. */
  largeText: boolean;
  /** `intentionalSolo` is undefined with the flag off, so the save payload is as today. */
  onSave: (intentionalSolo?: boolean) => void;
  /** Value passed with a normal save: false while the flag is on for a new bill. */
  saveIntentionalSolo?: boolean;
  onAddWhoShared: () => void;
}

/**
 * Sticky footer actions on the expense form. With the guard off this is the
 * usual Save / Update button. With it on, reading order is the filled
 * "Add who shared it", then the text-only "It's just mine".
 */
export function ExpenseSaveActions({
  soloGuardActive,
  isEditing,
  loading,
  isSaveDisabled,
  largeText,
  onSave,
  saveIntentionalSolo,
  onAddWhoShared,
}: ExpenseSaveActionsProps) {
  const theme = useTheme();

  if (!soloGuardActive) {
    return (
      <Button
        testID="save-expense-button"
        mode="contained"
        onPress={() => onSave(saveIntentionalSolo)}
        disabled={isSaveDisabled}
        loading={loading}
        style={styles.saveButton}
        contentStyle={styles.saveButtonContent}
      >
        {isEditing ? "Update" : "Save expense"}
      </Button>
    );
  }

  return (
    <>
      <Button
        testID="solo-guard-add-people-button"
        mode="contained"
        icon={largeText ? undefined : "account-plus-outline"}
        onPress={onAddWhoShared}
        disabled={loading}
        style={styles.saveButton}
        contentStyle={styles.saveButtonContent}
      >
        {SOLO_GUARD_COPY.addPeople}
      </Button>
      <Pressable
        testID="solo-guard-just-mine-button"
        onPress={() => onSave(true)}
        disabled={isSaveDisabled}
        accessibilityRole="button"
        accessibilityLabel={SOLO_GUARD_COPY.justMine}
        accessibilityState={{ disabled: isSaveDisabled, busy: loading }}
        style={({ pressed }) => [
          styles.justMine,
          { opacity: isSaveDisabled ? 0.38 : pressed ? 0.6 : 1 },
        ]}
      >
        {loading ? (
          <ActivityIndicator size="small" color={theme.colors.primary} />
        ) : (
          <Text
            variant="labelLarge"
            style={[styles.justMineLabel, { color: theme.colors.primary }]}
          >
            {SOLO_GUARD_COPY.justMine}
          </Text>
        )}
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  saveButton: {
    borderRadius: 24,
  },
  saveButtonContent: {
    paddingVertical: 8,
  },
  // Full footer width and at least 48 tall, so the whole row is the target.
  justMine: {
    alignSelf: "stretch",
    minHeight: SOLO_JUST_MINE_MIN_HEIGHT,
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  justMineLabel: {
    textAlign: "center",
    fontWeight: "600",
  },
});
