import React, { useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Platform, FlatList, Modal, ScrollView, StyleSheet, TouchableOpacity, View } from "react-native";
import {
  Button,
  Dialog,
  Portal,
  IconButton,
  Searchbar,
  Surface,
  Text,
  TextInput,
  TouchableRipple,
  useTheme,
} from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { filterCurrencies, getCurrencyName, getCurrencySymbol } from "../utils/currency";
import {
  budgetAmountDraft,
  budgetAmountInputError,
  type GroupBudget,
  type GroupBudgetPeriod,
  parseBudgetAmountInput,
} from "../utils/groupBudget";

interface GroupBudgetSheetProps {
  visible: boolean;
  groupName?: string;
  /** The saved budget, or null when the group has none yet. */
  budget: GroupBudget | null;
  /** Currency to start with when there is no budget yet. */
  defaultCurrency: string;
  busy: string;
  uncertain: boolean;
  onCheck: () => void;
  error?: string | null;
  onDismiss: () => void;
  onSave: (budget: GroupBudget) => void;
  onRemove: () => void;
}

export const GroupBudgetSheet: React.FC<GroupBudgetSheetProps> = ({
  visible,
  groupName,
  budget,
  defaultCurrency,
  busy, uncertain, onCheck,
  error,
  onDismiss,
  onSave,
  onRemove,
}) => {
  const saving = !!busy || uncertain;
  const field = React.useRef<{focus(): void} | null>(null);
  const [confirm, setConfirm] = useState(false);
  const theme = useTheme();
  // Only the user's changes survive an interruption. Read saved fields
  // from the newly verified snapshot, never from a prior sheet instance.
  const [draftPeriod, setPeriod] = useState<GroupBudgetPeriod>();
  const [draftText, setAmountText] = useState<string>();
  const [draftCurrency, setCurrency] = useState<string>();
  const period = draftPeriod ?? budget?.period ?? "total";
  const amountText = draftText ?? budgetAmountDraft(budget?.amount);
  const currency = draftCurrency ?? budget?.currency ?? defaultCurrency;
  const [showAmountError, setShowAmountError] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => filterCurrencies(search), [search]);

  useEffect(() => {
    if (!visible) { setConfirm(false); setPickerOpen(false); setSearch(""); }
  }, [visible]);

  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (pickerOpen) setPickerOpen(false);
      else if (confirm) setConfirm(false);
      else onDismiss();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [visible, pickerOpen, confirm, onDismiss]);

  if (!visible) return null;

  const amountError = budgetAmountInputError(amountText, currency);

  const handleSave = () => {
    if (saving || confirm || pickerOpen) return;
    const amount = parseBudgetAmountInput(amountText);
    if (amount === null) {
      setShowAmountError(true);
      field.current?.focus();
      return;
    }
    onSave({ amount, currency, period });
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => confirm ? setConfirm(false) : onDismiss()}>
      <SafeAreaView
        style={[styles.root, { backgroundColor: theme.colors.background }]}
        edges={["top", "left", "right"]}
      >
        <KeyboardAvoidingView style={styles.frame} behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <Portal.Host>
          <View style={styles.header}>
            <IconButton
              icon="arrow-left"
              iconColor={theme.colors.onSurface}
              accessibilityLabel="Back"
              onPress={onDismiss}
              testID="group-budget-back"
            />
            <Text variant="titleLarge" style={styles.title}>
              Budget
            </Text>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              Set a spending limit for this group. Eligible members can get alerts at 80% and 100%.
            </Text>

            <PeriodCard
              title="Whole group"
              description="One limit for everything, like a trip or an event."
              selected={period === "total"}
              disabled={saving}
              testID="group-budget-period-total"
              onPress={() => setPeriod((budget?.period ?? "total") === "total" ? undefined : "total")}
            />
            <PeriodCard
              title="Every month"
              description="Starts again on the 1st, like a shared flat."
              selected={period === "monthly"}
              disabled={saving}
              testID="group-budget-period-monthly"
              onPress={() => setPeriod((budget?.period ?? "total") === "monthly" ? undefined : "monthly")}
            />

            <TextInput
              ref={(input: unknown) => {
                field.current = input && typeof input === "object" && "focus" in input &&
                  typeof input.focus === "function" ? { focus: input.focus.bind(input) } : null;
              }}
              autoFocus={Platform.OS === "web" && !budget}
              onSubmitEditing={handleSave}
              mode="outlined"
              label={period === "monthly" ? "Monthly limit" : "Limit"}
              value={amountText}
              onChangeText={(text) => {
                setAmountText(text === budgetAmountDraft(budget?.amount) ? undefined : text);
                if (showAmountError) setShowAmountError(false);
              }}
              onBlur={() => setShowAmountError(amountText.trim() !== "" && amountError !== null)}
              keyboardType="decimal-pad"
              left={<TextInput.Affix text={getCurrencySymbol(currency)} />}
              error={showAmountError && amountError !== null}
              disabled={saving}
              testID="group-budget-amount"
            />
            {showAmountError && amountError ? (
              <Text variant="bodySmall" style={{ color: theme.colors.error }} accessibilityLiveRegion="polite">
                {amountError}
              </Text>
            ) : null}

            <Surface
              style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant }]}
              elevation={0}
            >
              <TouchableRipple
                onPress={() => setPickerOpen(true)}
                disabled={saving}
                accessibilityRole="button"
                accessibilityLabel={`Budget currency, ${getCurrencyName(currency)}. Change`}
                testID="group-budget-currency"
              >
                <View style={styles.currencyRow}>
                  <View style={styles.currencyCopy}>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      Currency
                    </Text>
                    <Text variant="bodyLarge">{`${currency} · ${getCurrencyName(currency)}`}</Text>
                  </View>
                  <Text variant="labelLarge" style={{ color: theme.colors.primary }}>Change</Text>
                </View>
              </TouchableRipple>
            </Surface>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              Expenses in other currencies count at the group's exchange rates. Payments between members don't count as spending.
            </Text>

            {budget ? (
              <Button
                mode="text"
                textColor={theme.colors.error}
                disabled={saving}
                icon="delete-outline"
                onPress={() => setConfirm(true)}
                testID="group-budget-remove"
              >
                Remove budget
              </Button>
            ) : null}
            {busy || error ? (
              <Text accessibilityLiveRegion="polite" style={{ color: busy ? theme.colors.onSurface : theme.colors.error }}>
                {busy || error}
              </Text>
            ) : null}
            {uncertain && !busy ? <Button onPress={onCheck}>Check again</Button> : null}
            <View style={[styles.footer, { borderTopColor: theme.colors.outlineVariant }]}>
              <Button
                mode="contained"
                loading={busy === "Saving…"}
                disabled={saving}
                onPress={handleSave}
                style={styles.saveButton}
                testID="group-budget-save"
              >
                Save
              </Button>
            </View>
          </ScrollView>
          <Portal>
            <Dialog visible={confirm} onDismiss={() => setConfirm(false)}>
              <Dialog.Title>Remove budget?</Dialog.Title>
              <Dialog.Content>
                <Text>The budget card goes away for everyone in {groupName}. Expenses and balances stay the same.</Text>
              </Dialog.Content>
              <Dialog.Actions>
                <Button onPress={() => setConfirm(false)}>Cancel</Button>
                <Button textColor={theme.colors.error} disabled={saving}
                  onPress={() => { setConfirm(false); onRemove(); }}>Remove</Button>
              </Dialog.Actions>
            </Dialog>
          </Portal>
          </Portal.Host>
        </KeyboardAvoidingView>
      </SafeAreaView>

      <Modal visible={pickerOpen} transparent animationType="fade" onRequestClose={() => setPickerOpen(false)}>
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={() => setPickerOpen(false)}>
          <View style={[styles.picker, { backgroundColor: theme.colors.surface }]} onStartShouldSetResponder={() => true}>
            <View style={styles.pickerHeader}>
              <Text variant="titleLarge">Budget currency</Text>
              <IconButton icon="close" accessibilityLabel="Close" onPress={() => setPickerOpen(false)} />
            </View>
            <Searchbar
              placeholder="Search currencies"
              value={search}
              onChangeText={setSearch}
              style={styles.search}
            />
            <FlatList
              data={filtered}
              ListEmptyComponent={<Text style={styles.cardCopy}>No currency matches “{search}”</Text>}
              keyExtractor={(item) => item.code}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => {
                const selected = item.code === currency;
                return (
                  <TouchableOpacity
                    style={[styles.pickerItem, selected && { backgroundColor: theme.colors.primaryContainer }]}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      setCurrency(item.code === (budget?.currency ?? defaultCurrency) ? undefined : item.code);
                      setPickerOpen(false);
                      setSearch("");
                    }}
                  >
                    <View>
                      <Text variant="bodyLarge">{item.code} ({item.symbol})</Text>
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{item.name}</Text>
                    </View>
                    {selected ? <IconButton icon="check" iconColor={theme.colors.primary} /> : null}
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
        accessibilityState={{ selected, disabled }}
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
  body: {
    padding: 16,
    gap: 12,
    paddingBottom: 24,
    flexGrow: 1,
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
  currencyRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  currencyCopy: {
    flex: 1,
    minWidth: 0,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: "auto",
    paddingVertical: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  saveButton: {
    flexGrow: 1,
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
    minHeight: 56,
  },
});
