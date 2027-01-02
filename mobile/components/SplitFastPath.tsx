import React, { useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { Button, HelperText, IconButton, Text, TextInput, useTheme } from "react-native-paper";
function useLayout() {
  const { width, fontScale } = useWindowDimensions();
  return {
    narrow: width < 360,
    largeText: fontScale >= 1.3,
    padding: width < 360 ? 16 : 20,
  };
}

export type FastPathSavedNoticeProps = {
  message: string;
  ledgerKind: "direct" | "oneoff";
  autoName: string;
  /** Resolves when the ledger was kept as a group; rejects with a friendly message. */
  onKeep: (name: string) => Promise<void>;
  onDismiss: () => void;
  bottomInset?: number;
};

/**
 * Screen 10: back on People with a short confirmation. "Keep them as a group"
 * is for one-off ledgers only. The notice has no timer: it stays until
 * dismissed (or Split is opened again), so people and screen readers can reach
 * the action.
 */
export function FastPathSavedNotice(props: FastPathSavedNoticeProps) {
  const theme = useTheme();
  const layout = useLayout();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(props.autoName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [kept, setKept] = useState<string | null>(null);
  const canKeep = props.ledgerKind === "oneoff";

  const keep = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await props.onKeep(name);
      setKept(name.trim());
      setOpen(false);
    } catch (keepError) {
      setError(keepError instanceof Error ? keepError.message : "Couldn't keep them as a group. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <View
      testID="fast-path-saved"
      style={[
        styles.saved,
        {
          backgroundColor: theme.colors.inverseSurface,
          bottom: props.bottomInset ?? 96,
          left: layout.padding,
          right: layout.padding,
        },
      ]}
    >
      <View style={[styles.row, layout.largeText && styles.stack]}>
        <Text
          variant="bodyMedium"
          accessibilityLiveRegion="polite"
          testID="fast-path-saved-message"
          style={[styles.rowText, { color: theme.colors.inverseOnSurface }]}
        >
          {kept ? `${props.message} · Kept as ${kept}` : props.message}
        </Text>
        <IconButton
          icon="close"
          size={20}
          iconColor={theme.colors.inverseOnSurface}
          testID="fast-path-saved-dismiss"
          accessibilityLabel="Dismiss"
          onPress={props.onDismiss}
        />
      </View>
      {canKeep && !kept && !open ? (
        <Button
          mode="text"
          textColor={theme.colors.inversePrimary}
          testID="fast-path-keep-group"
          accessibilityLabel="Keep them as a group"
          onPress={() => setOpen(true)}
          contentStyle={styles.minTouch}
          style={styles.alignStart}
        >
          Keep them as a group
        </Button>
      ) : null}
      {canKeep && open && !kept ? (
        <View style={styles.contactFields} testID="fast-path-keep-form">
          <TextInput
            mode="flat"
            label="Group name"
            value={name}
            onChangeText={(text) => {
              setName(text);
              setError(null);
            }}
            maxLength={255}
            testID="fast-path-keep-name"
            accessibilityLabel="Group name"
          />
          {error ? (
            <HelperText type="error" visible testID="fast-path-keep-error" style={{ color: theme.colors.inverseOnSurface }}>
              {error}
            </HelperText>
          ) : null}
          <View style={styles.cardActions}>
            <Button
              mode="contained"
              testID="fast-path-keep-save"
              accessibilityLabel="Keep as a group"
              accessibilityState={{ disabled: saving, busy: saving }}
              disabled={saving}
              loading={saving}
              onPress={keep}
              contentStyle={styles.minTouch}
            >
              Keep as a group
            </Button>
            <Button
              mode="text"
              textColor={theme.colors.inverseOnSurface}
              testID="fast-path-keep-cancel"
              accessibilityLabel="Not now"
              onPress={() => setOpen(false)}
              contentStyle={styles.minTouch}
            >
              Not now
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { flexDirection: "column", alignItems: "stretch" },
  cardActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  rowText: { flex: 1, minWidth: 0 },
  contactFields: { gap: 8 },
  minTouch: { minHeight: 48 },
  alignStart: { alignSelf: "flex-start" },
  saved: {
    position: "absolute",
    borderRadius: 12,
    paddingLeft: 16,
    paddingRight: 4,
    paddingVertical: 4,
    zIndex: 30,
    elevation: 6,
  },
});
