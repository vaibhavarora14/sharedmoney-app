import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Icon, Text, useTheme } from "react-native-paper";
import { SOLO_GUARD_COPY } from "../utils/soloGuard";

/** Smallest tap target for the text-only "It's just mine" choice. */
export const SOLO_JUST_MINE_MIN_HEIGHT = 48;
/** Filled "Add who shared it": the contained button's 40 + 2 × 8 padding. */
export const SOLO_ADD_PEOPLE_MIN_HEIGHT = 56;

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
      {/*
        Styled like the contained button, but a Pressable so the label wraps at
        large text sizes (Paper's Button keeps its label to one line and ends it
        with "…").
      */}
      <Pressable
        testID="solo-guard-add-people-button"
        onPress={onAddWhoShared}
        disabled={loading}
        accessibilityRole="button"
        accessibilityLabel={SOLO_GUARD_COPY.addPeople}
        accessibilityState={{ disabled: loading }}
        android_ripple={{ color: theme.colors.primaryContainer }}
        style={({ pressed }) => [
          styles.addPeople,
          {
            backgroundColor: loading ? theme.colors.surfaceDisabled : theme.colors.primary,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={styles.addPeopleContent}>
          {largeText ? null : (
            <Icon
              source="account-plus-outline"
              size={18}
              color={loading ? theme.colors.onSurfaceDisabled : theme.colors.onPrimary}
            />
          )}
          <Text
            variant="labelLarge"
            style={[
              styles.addPeopleLabel,
              { color: loading ? theme.colors.onSurfaceDisabled : theme.colors.onPrimary },
            ]}
          >
            {SOLO_GUARD_COPY.addPeople}
          </Text>
        </View>
      </Pressable>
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
  addPeople: {
    alignSelf: "stretch",
    minHeight: SOLO_ADD_PEOPLE_MIN_HEIGHT,
    borderRadius: 24,
    // Keeps the Android ripple inside the rounded corners.
    overflow: "hidden",
    paddingHorizontal: 24,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  addPeopleContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    maxWidth: "100%",
  },
  addPeopleLabel: {
    textAlign: "center",
    flexShrink: 1,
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
