import React from "react";
import { Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { Button, Text, useTheme } from "react-native-paper";
import type {
  ConnectDialogAction,
  ConnectDialogActionKind,
} from "../utils/connectErrorCopy";

export interface ConnectResultDialogProps {
  visible: boolean;
  title: string;
  message: string;
  actions: ConnectDialogAction[];
  onAction: (kind: ConnectDialogActionKind) => void;
  onDismiss: () => void;
}

export const ConnectResultDialog: React.FC<ConnectResultDialogProps> = ({
  visible,
  title,
  message,
  actions,
  onAction,
  onDismiss,
}) => {
  const theme = useTheme();

  return (
    <Modal
      visible={visible}
      transparent
      animationType={Platform.OS === "web" ? "fade" : "fade"}
      statusBarTranslucent
      onRequestClose={onDismiss}
    >
      <View style={styles.overlay} testID="connect-result-dialog">
        <Pressable
          style={styles.scrim}
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss dialog"
          testID="connect-result-scrim"
        />
        <View
          style={[
            styles.dialog,
            { backgroundColor: theme.colors.surface },
          ]}
        >
          <Text
            style={[styles.title, { color: theme.colors.onSurface }]}
            testID="connect-result-title"
          >
            {title}
          </Text>
          <Text
            style={[styles.message, { color: theme.colors.onSurfaceVariant }]}
            testID="connect-result-message"
          >
            {message}
          </Text>
          <View style={styles.actions} testID="connect-result-actions">
            {actions.map((action) => {
              const isCancel = action.kind === "cancel";
              if (isCancel) {
                return (
                  <Button
                    key={action.kind}
                    mode="text"
                    onPress={onDismiss}
                    style={styles.button}
                    contentStyle={styles.cancelContent}
                    labelStyle={styles.buttonLabel}
                    testID="connect-result-cancel"
                  >
                    {action.label}
                  </Button>
                );
              }
              return (
                <Button
                  key={action.kind}
                  mode="contained"
                  onPress={() => onAction(action.kind)}
                  style={styles.button}
                  contentStyle={styles.primaryContent}
                  labelStyle={styles.buttonLabel}
                  testID={`connect-result-action-${action.kind}`}
                >
                  {action.label}
                </Button>
              );
            })}
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  scrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0, 0, 0, 0.35)",
  },
  dialog: {
    width: "100%",
    maxWidth: 342,
    borderRadius: 12,
    paddingTop: 24,
    paddingHorizontal: 24,
    paddingBottom: 16,
    elevation: 6,
  },
  title: {
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 24,
  },
  message: {
    marginTop: 12,
    fontSize: 14,
    lineHeight: 22,
  },
  actions: {
    marginTop: 20,
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 4,
  },
  button: {
    height: 44,
    borderRadius: 22,
    justifyContent: "center",
  },
  cancelContent: {
    height: 44,
    paddingHorizontal: 16,
  },
  primaryContent: {
    height: 44,
    paddingHorizontal: 22,
  },
  buttonLabel: {
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
    marginVertical: 0,
    marginHorizontal: 0,
  },
});
