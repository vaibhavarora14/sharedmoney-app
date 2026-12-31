import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Alert,
  FlatList,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import {
  Button,
  Dialog,
  Icon,
  IconButton,
  Portal,
  Searchbar,
  Surface,
  Text,
  TextInput,
  TouchableRipple,
  useTheme,
} from "react-native-paper";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { useKeyboardOverlap } from "../hooks/useKeyboardOverlap";
import { keyboardLift } from "../utils/addMemberSheetLayout";
import { filterCurrencies, getCurrencyName, getCurrencySymbol } from "../utils/currency";
import {
  budgetAmountDraft,
  budgetAmountInputError,
  type GroupBudget,
  type GroupBudgetPeriod,
  parseBudgetAmountInput,
  sameGroupBudget,
} from "../utils/groupBudget";

interface GroupBudgetSheetProps {
  visible: boolean;
  groupName?: string;
  /** The saved budget, or null when the group has none yet. */
  budget: GroupBudget | null;
  /** Currency to start with when there is no budget yet. */
  defaultCurrency: string;
  saving?: boolean;
  /** Save or remove failure, shown right above Save. */
  error?: string | null;
  onDismiss: () => void;
  onSave: (budget: GroupBudget) => void;
  /** Called after the person confirms "Remove budget?". */
  onRemove: () => void;
}

const REMOVE_TITLE = "Remove budget?";

export function removeBudgetMessage(groupName?: string): string {
  const name = groupName?.trim() || "this group";
  return `The budget card goes away for everyone in ${name}. Expenses and balances stay the same.`;
}

function announce(message: string) {
  // Android reads the polite live region on the error text itself.
  if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(message);
}

export const GroupBudgetSheet: React.FC<GroupBudgetSheetProps> = ({
  visible,
  groupName,
  budget,
  defaultCurrency,
  saving = false,
  error,
  onDismiss,
  onSave,
  onRemove,
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardOverlap(visible);
  const [containerHeight, setContainerHeight] = useState(0);
  const restingContainerHeight = useRef(0);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const amountY = useRef(0);

  const [period, setPeriod] = useState<GroupBudgetPeriod>(budget?.period ?? "total");
  const [amountText, setAmountText] = useState(budgetAmountDraft(budget?.amount));
  const [currency, setCurrency] = useState(budget?.currency ?? defaultCurrency);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => filterCurrencies(search), [search]);

  if (keyboard.frame.height <= 0 && containerHeight > 0) {
    restingContainerHeight.current = containerHeight;
  }

  // Start from the saved budget each time the sheet opens. Only on open: a
  // refetch while it is open must not wipe what is being typed.
  useEffect(() => {
    if (!visible) return;
    setPeriod(budget?.period ?? "total");
    setAmountText(budgetAmountDraft(budget?.amount));
    setCurrency(budget?.currency ?? defaultCurrency);
    setFieldError(null);
    setPickerOpen(false);
    setConfirmOpen(false);
    setSearch("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (visible && error) announce(error);
  }, [visible, error]);

  if (!visible) return null;

  const scrollToAmount = () => {
    // Wait for the keyboard lift to shrink the page, then bring the field up.
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, amountY.current - 16), animated: true });
    }, 250);
  };

  const showFieldError = (message: string) => {
    setFieldError(message);
    announce(message);
    scrollToAmount();
  };

  const handleSave = () => {
    if (saving) return;
    const message = budgetAmountInputError(amountText, currency);
    const amount = parseBudgetAmountInput(amountText);
    if (message || amount === null) {
      showFieldError(message ?? "Enter an amount");
      return;
    }
    const next: GroupBudget = { amount, currency, period };
    // Nothing changed: close without writing (and without re-arming alerts).
    if (budget && sameGroupBudget(budget, next)) {
      onDismiss();
      return;
    }
    onSave(next);
  };

  const handleClose = () => {
    if (confirmOpen) {
      setConfirmOpen(false);
      return;
    }
    if (saving) return;
    onDismiss();
  };

  const askRemove = () => {
    if (saving) return;
    if (Platform.OS === "web") {
      setConfirmOpen(true);
      return;
    }
    Alert.alert(REMOVE_TITLE, removeBudgetMessage(groupName), [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: onRemove },
    ]);
  };

  const effectiveHeight = containerHeight > 0 ? containerHeight : keyboard.windowHeight;
  const restingHeight = restingContainerHeight.current > 0
    ? restingContainerHeight.current
    : keyboard.restingWindowHeight;
  const lift = keyboardLift({
    windowHeight: effectiveHeight,
    restingWindowHeight: restingHeight,
    keyboardHeight: keyboard.frame.height,
    keyboardScreenY: keyboard.frame.screenY,
  });
  const keyboardOpen = lift > 0 || keyboard.frame.height > 0;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <Portal.Host>
        <SafeAreaView
          style={[styles.root, { backgroundColor: theme.colors.background }]}
          edges={["top", "left", "right"]}
          onLayout={(event) => {
            const nextHeight = event.nativeEvent.layout.height;
            if (nextHeight > 0) setContainerHeight(nextHeight);
          }}
          testID="group-budget-sheet"
        >
          <View style={[styles.frame, { paddingBottom: lift }]}>
            <View style={styles.header}>
              <IconButton
                icon="arrow-left"
                iconColor={theme.colors.onSurface}
                accessibilityLabel="Back"
                onPress={handleClose}
                disabled={saving}
                testID="group-budget-back"
              />
              <Text variant="titleLarge" style={styles.title} accessibilityRole="header">
                Budget
              </Text>
            </View>

            <ScrollView
              ref={scrollRef}
              style={styles.scroll}
              contentContainerStyle={styles.body}
              keyboardShouldPersistTaps="handled"
            >
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                Set a spending limit for this group. Members get one alert at 80% and one at 100%.
              </Text>

              <PeriodCard
                title="Whole group"
                description="One limit for everything, like a trip or an event."
                selected={period === "total"}
                disabled={saving}
                testID="group-budget-period-total"
                onPress={() => setPeriod("total")}
              />
              <PeriodCard
                title="Every month"
                description="Starts again on the 1st, like a shared flat."
                selected={period === "monthly"}
                disabled={saving}
                testID="group-budget-period-monthly"
                onPress={() => setPeriod("monthly")}
              />

              <View
                onLayout={(event) => {
                  amountY.current = event.nativeEvent.layout.y;
                }}
                style={styles.fieldBlock}
              >
                <TextInput
                  mode="outlined"
                  label={period === "monthly" ? "Monthly limit" : "Limit"}
                  value={amountText}
                  onChangeText={(text) => {
                    setAmountText(text);
                    if (fieldError) setFieldError(null);
                  }}
                  onFocus={scrollToAmount}
                  onSubmitEditing={handleSave}
                  returnKeyType="done"
                  keyboardType="decimal-pad"
                  autoFocus={Platform.OS === "web" && !budget}
                  left={<TextInput.Affix text={getCurrencySymbol(currency)} />}
                  error={fieldError !== null}
                  disabled={saving}
                  testID="group-budget-amount"
                />
                {fieldError ? (
                  <Text
                    variant="bodySmall"
                    style={[styles.fieldError, { color: theme.colors.error }]}
                    accessibilityLiveRegion="polite"
                    testID="group-budget-amount-error"
                  >
                    {fieldError}
                  </Text>
                ) : null}
              </View>

              <Surface
                style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant }]}
                elevation={0}
              >
                <TouchableRipple
                  onPress={() => setPickerOpen(true)}
                  disabled={saving}
                  accessibilityRole="button"
                  accessibilityLabel={`Currency, ${currency}, ${getCurrencyName(currency)}. Change`}
                  accessibilityState={{ disabled: saving }}
                  testID="group-budget-currency"
                >
                  <View style={styles.currencyRow}>
                    <View style={styles.currencyCopy}>
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                        Currency
                      </Text>
                      <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
                        {`${currency} · ${getCurrencyName(currency)}`}
                      </Text>
                    </View>
                    <Text variant="labelLarge" style={{ color: theme.colors.primary }}>Change</Text>
                  </View>
                </TouchableRipple>
              </Surface>
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                Expenses in other currencies count at the group's exchange rates. Payments between members don't count as spending.
              </Text>

              {budget ? (
                <TouchableRipple
                  onPress={askRemove}
                  disabled={saving}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: saving }}
                  style={styles.removeRow}
                  testID="group-budget-remove"
                >
                  <View style={styles.removeContent}>
                    <Icon source="trash-can-outline" size={20} color={theme.colors.error} />
                    <Text variant="labelLarge" style={{ color: theme.colors.error }}>
                      Remove budget
                    </Text>
                  </View>
                </TouchableRipple>
              ) : null}
            </ScrollView>

            <View
              style={[
                styles.footer,
                {
                  borderTopColor: theme.colors.outlineVariant,
                  paddingBottom: keyboardOpen ? 12 : Math.max(16, insets.bottom + 8),
                },
              ]}
            >
              {error ? (
                <View style={styles.saveError}>
                  <Icon source="alert-circle-outline" size={18} color={theme.colors.error} />
                  <Text
                    variant="bodySmall"
                    accessibilityLiveRegion="polite"
                    style={[styles.saveErrorText, { color: theme.colors.error }]}
                    testID="group-budget-save-error"
                  >
                    {error}
                  </Text>
                </View>
              ) : null}
              <Button
                mode="contained"
                loading={saving}
                disabled={saving}
                onPress={handleSave}
                accessibilityState={{ busy: saving, disabled: saving }}
                testID="group-budget-save"
              >
                Save
              </Button>
            </View>
          </View>
        </SafeAreaView>

        {Platform.OS === "web" ? (
          <Portal>
            <Dialog
              visible={confirmOpen}
              onDismiss={() => setConfirmOpen(false)}
              style={styles.dialog}
              testID="group-budget-remove-dialog"
            >
              <Dialog.Title>{REMOVE_TITLE}</Dialog.Title>
              <Dialog.Content>
                <Text variant="bodyMedium">{removeBudgetMessage(groupName)}</Text>
              </Dialog.Content>
              <Dialog.Actions>
                <Button mode="text" onPress={() => setConfirmOpen(false)}>
                  Cancel
                </Button>
                <Button
                  mode="contained"
                  buttonColor={theme.colors.error}
                  textColor={theme.colors.onError}
                  onPress={() => {
                    setConfirmOpen(false);
                    onRemove();
                  }}
                  testID="group-budget-remove-confirm"
                >
                  Remove
                </Button>
              </Dialog.Actions>
            </Dialog>
          </Portal>
        ) : null}
      </Portal.Host>

      <Modal
        visible={pickerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPickerOpen(false)}
      >
        <TouchableOpacity
          style={styles.overlay}
          activeOpacity={1}
          onPress={() => setPickerOpen(false)}
          accessible={false}
        >
          <View
            style={[styles.picker, { backgroundColor: theme.colors.surface }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.pickerHeader}>
              <Text variant="titleLarge" accessibilityRole="header">Budget currency</Text>
              <IconButton icon="close" accessibilityLabel="Close" onPress={() => setPickerOpen(false)} />
            </View>
            <Searchbar
              placeholder="Search currencies"
              value={search}
              onChangeText={setSearch}
              style={styles.search}
              testID="group-budget-currency-search"
            />
            <FlatList
              data={filtered}
              keyExtractor={(item) => item.code}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text
                  variant="bodyMedium"
                  style={[styles.pickerEmpty, { color: theme.colors.onSurfaceVariant }]}
                  accessibilityLiveRegion="polite"
                  testID="group-budget-currency-empty"
                >
                  {`No currency matches “${search.trim()}”`}
                </Text>
              }
              renderItem={({ item }) => {
                const selected = item.code === currency;
                return (
                  <TouchableOpacity
                    style={[styles.pickerItem, selected && { backgroundColor: theme.colors.primaryContainer }]}
                    accessibilityRole="radio"
                    accessibilityState={{ selected, checked: selected }}
                    accessibilityLabel={`${item.code}, ${item.name}`}
                    onPress={() => {
                      setCurrency(item.code);
                      if (fieldError) setFieldError(null);
                      setPickerOpen(false);
                      setSearch("");
                    }}
                  >
                    <View style={styles.pickerCopy}>
                      <Text variant="bodyLarge">{`${item.code} (${item.symbol})`}</Text>
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{item.name}</Text>
                    </View>
                    {selected ? <Icon source="check" size={22} color={theme.colors.primary} /> : null}
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        </TouchableOpacity>
      </Modal>
    </Modal>
  );
};

function PeriodCard({
  title,
  description,
  selected,
  disabled,
  testID,
  onPress,
}: {
  title: string;
  description: string;
  selected: boolean;
  disabled: boolean;
  testID: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Surface
      style={[
        styles.card,
        {
          backgroundColor: selected ? theme.colors.primaryContainer : theme.colors.surface,
          borderColor: selected ? theme.colors.primary : theme.colors.outlineVariant,
        },
      ]}
      elevation={0}
    >
      <TouchableRipple
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="radio"
        accessibilityState={{ selected, checked: selected, disabled }}
        accessibilityLabel={`${title}. ${description}`}
        testID={testID}
      >
        <View style={styles.cardCopy}>
          <Text variant="titleSmall" style={{ fontWeight: "700", color: theme.colors.onSurface }}>
            {title}
          </Text>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {description}
          </Text>
        </View>
      </TouchableRipple>
    </Surface>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  frame: {
    flex: 1,
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    minHeight: 64,
  },
  title: {
    flex: 1,
    fontWeight: "700",
    marginHorizontal: 8,
  },
  scroll: {
    flex: 1,
  },
  body: {
    padding: 16,
    gap: 12,
    paddingBottom: 24,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },
  cardCopy: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 4,
  },
  fieldBlock: {
    gap: 4,
  },
  fieldError: {
    paddingHorizontal: 4,
  },
  currencyRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    columnGap: 12,
    rowGap: 4,
  },
  currencyCopy: {
    flex: 1,
    minWidth: 160,
  },
  removeRow: {
    marginTop: 12,
    borderRadius: 8,
    alignSelf: "flex-start",
  },
  removeContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 4,
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  saveError: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  saveErrorText: {
    flex: 1,
  },
  dialog: {
    maxWidth: 420,
    width: "100%",
    alignSelf: "center",
  },
  overlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 32, 0.45)",
    justifyContent: "center",
    padding: 16,
  },
  picker: {
    borderRadius: 20,
    maxHeight: "80%",
    overflow: "hidden",
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
  },
  pickerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  search: {
    marginHorizontal: 12,
    marginBottom: 8,
  },
  pickerItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 8,
    minHeight: 56,
    gap: 12,
  },
  pickerCopy: {
    flex: 1,
  },
  pickerEmpty: {
    textAlign: "center",
    paddingHorizontal: 16,
    paddingVertical: 32,
  },
});
