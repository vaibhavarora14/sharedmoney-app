import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    Alert,
    BackHandler,
    KeyboardAvoidingView,
    Modal,
    Platform,
    ScrollView,
    StyleSheet,
    View,
} from "react-native";
import { Appbar, Button, Chip, Text, TextInput, useTheme } from "react-native-paper";
import {
    SafeAreaView,
} from "react-native-safe-area-context";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { useAuth } from "../contexts/AuthContext";
import { showErrorAlert } from "../utils/errorHandling";
import {
    FIRST_RUN_COPY,
    FIRST_RUN_GROUP_SUGGESTIONS,
} from "../utils/firstRunOnboarding";

interface CreateGroupScreenProps {
  visible: boolean;
  onCreateGroup: (groupData: {
    name: string;
    description?: string;
  }) => Promise<void>;
  onDismiss: () => void;
  /** First-run onboarding step 1: focused group name + Skip for now. */
  firstRun?: boolean;
  /** Render inline as a root screen (used by first-run onboarding) instead of a Modal. */
  presentation?: "modal" | "screen";
}

export const CreateGroupScreen: React.FC<CreateGroupScreenProps> = ({
  visible,
  onCreateGroup,
  onDismiss,
  firstRun = false,
  presentation = "modal",
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const scrollViewRef = useRef<ScrollView>(null);
  const theme = useTheme();
  const { signOut } = useAuth();

  const handleDismiss = useCallback(() => {
    if (loading) return;
    setName("");
    setDescription("");
    onDismiss();
  }, [loading, onDismiss]);

  useEffect(() => {
    if (!visible || presentation !== "screen") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      handleDismiss();
      return true;
    });
    return () => subscription.remove();
  }, [visible, presentation, handleDismiss]);

  const handleCreate = async () => {
    // Validation
    if (!name.trim()) {
      Alert.alert("Name your group", "Add a name, like Goa trip or Flat 4B.");
      return;
    }

    setLoading(true);
    try {
      await onCreateGroup({
        name: name.trim(),
        description: description.trim() || undefined,
      });
      setName("");
      setDescription("");
      if (!firstRun) {
        onDismiss();
      }
    } catch (error) {
      showErrorAlert(error, signOut, "Error");
    } finally {
      setLoading(false);
    }
  };

  if (!visible && presentation === "screen") {
    return null;
  }

  const content = (
    <View style={[styles.rootContainer, { backgroundColor: theme.colors.background }]}>
      <SafeAreaView
        style={styles.container}
        edges={presentation === "screen" ? ["top", "bottom", "left", "right"] : ["top", "left", "right"]}
      >
        {firstRun ? (
          <Appbar.Header
            style={[styles.header, { backgroundColor: theme.colors.background }]}
          >
            <View style={styles.firstRunHeaderSpacer} />
            <Button
              mode="text"
              compact
              onPress={handleDismiss}
              disabled={loading}
              testID="first-run-skip-group"
              contentStyle={styles.skipButtonContent}
            >
              {FIRST_RUN_COPY.skipLabel}
            </Button>
          </Appbar.Header>
        ) : (
          <Appbar.Header
            style={[styles.header, { backgroundColor: theme.colors.surface }]}
            elevated
          >
            <Appbar.BackAction onPress={handleDismiss} />
            <Appbar.Content
              title="New group"
              titleStyle={{ fontWeight: "bold" }}
            />
          </Appbar.Header>
        )}
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.keyboardView}
          keyboardVerticalOffset={0}
        >
          <ScrollView
            ref={scrollViewRef}
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            nestedScrollEnabled={true}
          >
            {firstRun ? (
              <View style={styles.firstRunIntro}>
                <Text
                  variant="labelMedium"
                  style={[styles.stepLabel, { color: theme.colors.primary }]}
                >
                  {FIRST_RUN_COPY.step1Label}
                </Text>
                <Text
                  variant="headlineSmall"
                  testID="first-run-group-title"
                  style={[styles.firstRunTitle, { color: theme.colors.onBackground }]}
                >
                  {FIRST_RUN_COPY.title}
                </Text>
                <Text
                  variant="bodyMedium"
                  testID="first-run-group-subtitle"
                  style={[styles.firstRunSubtitle, { color: theme.colors.onSurfaceVariant }]}
                >
                  {FIRST_RUN_COPY.subtitle}
                </Text>
              </View>
            ) : null}

            <TextInput
              label="Group Name"
              value={name}
              onChangeText={setName}
              mode="outlined"
              disabled={loading}
              autoFocus={firstRun}
              returnKeyType={firstRun ? "done" : "default"}
              onSubmitEditing={firstRun ? () => { void handleCreate(); } : undefined}
              style={styles.input}
              left={<TextInput.Icon icon="account-group" />}
              placeholder={firstRun ? "e.g., Goa trip, Flat 4B" : "e.g., Weekend Trip, Roommates"}
              testID={firstRun ? "first-run-group-name-input" : undefined}
            />

            {firstRun ? (
              <View style={styles.suggestionsRow} testID="first-run-group-suggestions">
                {FIRST_RUN_GROUP_SUGGESTIONS.map((suggestion) => {
                  const selected =
                    name.trim().toLowerCase() === suggestion.toLowerCase();
                  return (
                    <Chip
                      key={suggestion}
                      mode="flat"
                      selected={selected}
                      showSelectedCheck={false}
                      disabled={loading}
                      onPress={() => setName(suggestion)}
                      testID={`first-run-suggestion-${suggestion.toLowerCase()}`}
                      style={[
                        styles.suggestionChip,
                        {
                          backgroundColor: selected
                            ? theme.colors.primaryContainer
                            : theme.colors.surfaceVariant,
                        },
                      ]}
                      textStyle={{
                        color: selected
                          ? theme.colors.onPrimaryContainer
                          : theme.colors.onSurfaceVariant,
                      }}
                    >
                      {suggestion}
                    </Chip>
                  );
                })}
              </View>
            ) : (
              <>
                <TextInput
                  label="Description (Optional)"
                  value={description}
                  onChangeText={setDescription}
                  mode="outlined"
                  disabled={loading}
                  style={styles.input}
                  multiline
                  numberOfLines={3}
                  left={<TextInput.Icon icon="text" />}
                  placeholder="Add a description for this group"
                />

                <Text
                  variant="bodyMedium"
                  style={[styles.hint, { color: theme.colors.onSurfaceVariant }]}
                >
                  Next you can add people to this group.
                </Text>
              </>
            )}

            <Button
              mode="contained"
              onPress={handleCreate}
              disabled={loading}
              loading={loading}
              style={styles.createButton}
              contentStyle={firstRun ? styles.firstRunButtonContent : undefined}
              icon={firstRun ? "arrow-right" : "account-plus"}
              testID={
                firstRun
                  ? "create-group-and-add-expense"
                  : "create-group-and-add-people"
              }
            >
              {firstRun ? FIRST_RUN_COPY.ctaLabel : "Create & add people"}
            </Button>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );

  if (presentation === "screen") {
    return content;
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={handleDismiss}
      presentationStyle="fullScreen"
    >
      {content}
    </Modal>
  );
};

const styles = StyleSheet.create({
  rootContainer: {
    flex: 1,
    width: "100%",
  },
  container: {
    flex: 1,
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
  },
  header: {
    elevation: 0,
  },
  firstRunHeaderSpacer: {
    flex: 1,
  },
  skipButtonContent: {
    minHeight: 44,
  },
  keyboardView: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 32,
  },
  firstRunIntro: {
    marginBottom: 20,
  },
  stepLabel: {
    fontWeight: "600",
    marginBottom: 6,
  },
  firstRunTitle: {
    fontWeight: "700",
    marginBottom: 6,
  },
  firstRunSubtitle: {
    lineHeight: 22,
  },
  input: {
    marginBottom: 16,
  },
  suggestionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 16,
  },
  suggestionChip: {
    borderRadius: 16,
  },
  hint: {
    marginBottom: 8,
  },
  createButton: {
    marginTop: 8,
  },
  firstRunButtonContent: {
    minHeight: 48,
  },
});
