import React, { useEffect, useMemo, useState } from "react";
import { FlatList, Modal, ScrollView, StyleSheet, TouchableOpacity, View } from "react-native";
import {
  Button,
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
  saving?: boolean;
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
  saving = false,
  error,
  onDismiss,
  onSave,
  onRemove,
}) => {
  const theme = useTheme();
  const [period, setPeriod] = useState<GroupBudgetPeriod>(budget?.period ?? "total");
  const [amountText, setAmountText] = useState(budgetAmountDraft(budget?.amount));
  const [currency, setCurrency] = useState(budget?.currency ?? defaultCurrency);
  const [showAmountError, setShowAmountError] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => filterCurrencies(search), [search]);

  // Start from the saved budget each time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setPeriod(budget?.period ?? "total");
    setAmountText(budgetAmountDraft(budget?.amount));
    setCurrency(budget?.currency ?? defaultCurrency);
    setShowAmountError(false);
    setPickerOpen(false);
    setSearch("");
  }, [visible, budget?.period, budget?.amount, budget?.currency, defaultCurrency]);

  if (!visible) return null;

  const amountError = budgetAmountInputError(amountText);

  const handleSave = () => {
    const amount = parseBudgetAmountInput(amountText);
    if (amount === null) {
      setShowAmountError(true);
      return;
    }
    onSave({ amount, currency, period });
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onDismiss}>
      <SafeAreaView
        style={[styles.root, { backgroundColor: theme.colors.background }]}
        edges={["top", "left", "right"]}
      >
        <View style={styles.frame}>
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
              {groupName
                ? `Track ${groupName}'s spending against a limit. Members get a notification at 80% and at 100%.`
                : "Track the group's spending against a limit. Members get a notification at 80% and at 100%."}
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

            <TextInput
              mode="outlined"
              label={period === "monthly" ? "Monthly limit" : "Limit"}
              value={amountText}
              onChangeText={(text) => {
                setAmountText(text);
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

            {error ? (
              <Text variant="bodySmall" accessibilityLiveRegion="polite" style={{ color: theme.colors.error }}>
                {error}
              </Text>
            ) : null}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: theme.colors.outlineVariant }]}>
            {budget ? (
              <Button
                mode="text"
                textColor={theme.colors.error}
                disabled={saving}
                onPress={onRemove}
                testID="group-budget-remove"
              >
                Remove budget
              </Button>
            ) : null}
            <Button
              mode="contained"
              loading={saving}
              disabled={saving}
              onPress={handleSave}
              style={styles.saveButton}
              testID="group-budget-save"
            >
              Save
            </Button>
          </View>
        </View>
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
                      setCurrency(item.code);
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
    padding: 16,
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
