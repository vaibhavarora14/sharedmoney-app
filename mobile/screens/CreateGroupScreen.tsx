import React, { useEffect, useRef, useState } from "react";
import {
    Alert,
    BackHandler,
    KeyboardAvoidingView,
    Modal,
    Platform,
    ScrollView,
    type ScrollViewInstance,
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
  /**
   * First-run onboarding step 1: focused group name + Skip for now. Renders
   * inline as a root screen instead of a Modal.
   */
  firstRun?: boolean;
}

export const CreateGroupScreen: React.FC<CreateGroupScreenProps> = ({
  visible,
  onCreateGroup,
  onDismiss,
  firstRun = false,
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const theme = useTheme();
  const { signOut } = useAuth();

  const handleDismiss = () => {
    setName("");
    setDescription("");
    onDismiss();
  };

  // The Modal gets hardware Back from onRequestClose; the inline screen does not.
  useEffect(() => {
    if (!visible || !firstRun) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      handleDismiss();
      return true;
    });
    return () => subscription.remove();
  });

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

  if (firstRun && !visible) {
    return null;
  }

  const content = (
    <View style={[styles.rootContainer, { backgroundColor: theme.colors.background }]}>
      <SafeAreaView
        style={styles.container}
        edges={firstRun ? ["top", "bottom", "left", "right"] : ["top", "left", "right"]}
      >
        {firstRun ? (
          <View style={styles.firstRunHeaderRow} testID="first-run-group-header">
            <Text
              variant="labelMedium"
              testID="first-run-group-step-label"
              style={[styles.stepLabel, { color: theme.colors.primary }]}
            >
              {FIRST_RUN_COPY.step1Label}
            </Text>
            <Button
              mode="text"
              compact
              onPress={handleDismiss}
              testID="first-run-skip-group"
              style={styles.firstRunSkipButton}
              contentStyle={styles.skipButtonContent}
            >
              {FIRST_RUN_COPY.skipLabel}
            </Button>
          </View>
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
            contentContainerStyle={[
              styles.scrollContent,
              firstRun && styles.firstRunScrollContent,
            ]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            nestedScrollEnabled={true}
          >
            {firstRun ? (
              <View style={styles.firstRunIntro}>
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
              label={firstRun ? FIRST_RUN_COPY.groupNameLabel : "Group Name"}
              value={name}
              onChangeText={setName}
              mode="outlined"
              disabled={loading}
              autoFocus={firstRun}
              returnKeyType={firstRun ? "done" : undefined}
              onSubmitEditing={firstRun ? () => { void handleCreate(); } : undefined}
              style={styles.input}
              left={<TextInput.Icon icon="account-group" />}
              placeholder={firstRun ? FIRST_RUN_COPY.groupNamePlaceholder : "e.g., Weekend Trip, Roommates"}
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
              icon={firstRun ? undefined : "account-plus"}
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

  if (firstRun) {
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
  firstRunHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 8,
    minHeight: 44,
  },
  firstRunSkipButton: {
    marginRight: -8,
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
  firstRunScrollContent: {
    paddingTop: 4,
  },
  firstRunIntro: {
    marginBottom: 20,
  },
  stepLabel: {
    fontWeight: "600",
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
