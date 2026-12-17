import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Button, HelperText, Icon, IconButton, type MD3Theme, Text, TextInput, useTheme } from "react-native-paper";
import { filterCurrencies } from "../utils/currency";
import { type ExistingPerson, existingPersonLabel, filterAndSortExistingPeople } from "../utils/peoplePicker";
import { SOLO_GUARD_COPY, soloNoticeColors } from "../utils/soloGuard";
import {
  billSaveState,
  equalShareRows,
  type FastPathPerson,
  knownPersonKey,
  ONEOFF_MAX_OTHERS,
  VIEWER_KEY,
} from "../utils/splitFastPath";

/**
 * One-off bill fast path (split_fast_path flag), screens 03 Who's in, 04/05/07
 * The bill, 31 offline, 33 save failed and 10 saved. Presentational only: the
 * container (SplitFastPathScreen) owns state and saving.
 */

const KNOWN_ROWS_MAX = 30;

/** Draft wording, the same on the kept-draft card, the draft row and its status. */
export const KEPT_COPY = { title: "Not saved yet", row: "Kept on this phone", status: "Not saved yet" } as const;

/** Offline is not an error (neutral info banner); a timeout or server error is one message. */
export const SAVE_PROBLEM_COPY = {
  offline: "This bill is saved on this phone. Tap Try again when you're back online.",
  failed: "SharedMoney couldn't save it just now. It's kept on this phone, so nothing is lost.",
} as const;

function useLayout() {
  const { width, fontScale } = useWindowDimensions();
  return {
    narrow: width < 360,
    largeText: fontScale >= 1.3,
    padding: width < 360 ? 16 : 20,
  };
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

/**
 * Selected-people chips and tonal buttons: the primary tonal pair, as the
 * expense form's selected split chips use. Never the secondary (pink/maroon)
 * pair, which this app uses for "you owe".
 */
export function neutralTonal(theme: MD3Theme): { background: string; text: string } {
  return { background: theme.colors.primaryContainer, text: theme.colors.onPrimaryContainer };
}

function StepHeader({
  step,
  title,
  leading,
  onLeading,
}: {
  step: string;
  title: string;
  leading: "close" | "back";
  onLeading: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <IconButton
          icon={leading === "close" ? "close" : "arrow-left"}
          size={24}
          testID={leading === "close" ? "fast-path-close" : "fast-path-back"}
          accessibilityLabel={leading === "close" ? "Close" : "Back to Who's in"}
          onPress={onLeading}
          style={styles.headerButton}
        />
        <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
          {step}
        </Text>
      </View>
      <Text variant="headlineSmall" accessibilityRole="header" style={[styles.title, { color: theme.colors.onSurface }]}>
        {title}
      </Text>
    </View>
  );
}

function PersonChip({
  name,
  onRemove,
  testID,
}: {
  name: string;
  onRemove?: () => void;
  testID: string;
}) {
  const theme = useTheme();
  const tint = neutralTonal(theme);
  const chipStyle = [styles.chip, { backgroundColor: tint.background }];
  const label = (
    <Text variant="labelLarge" numberOfLines={1} style={[styles.chipLabel, { color: tint.text }]}>
      {name}
    </Text>
  );
  if (!onRemove) {
    return (
      <View style={chipStyle} testID={testID} accessible accessibilityLabel={`${name}, always on this bill`}>
        {label}
      </View>
    );
  }
  return (
    <Pressable
      style={chipStyle}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`Remove ${name}`}
      onPress={onRemove}
      hitSlop={6}
    >
      {label}
      <Icon source="close" size={16} color={tint.text} />
    </Pressable>
  );
}

export type KeptDraftSummary = {
  clientRequestId: string;
  title: string;
  detail: string;
  /** "with Asha", "with Asha and Dev", "with Asha, Dev and 2 more". */
  people?: string;
};

export function KeptDraftCard({
  draft,
  onResume,
  onDiscard,
}: {
  draft: KeptDraftSummary;
  onResume: () => void;
  onDiscard: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      testID="fast-path-kept-draft"
      style={[styles.card, { backgroundColor: theme.colors.surfaceVariant }]}
    >
      <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
        {KEPT_COPY.title}
      </Text>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {[draft.title, draft.detail, draft.people].filter(Boolean).join(" · ")}
      </Text>
      <View style={styles.cardActions}>
        <Button
          mode="contained-tonal"
          buttonColor={neutralTonal(theme).background}
          textColor={neutralTonal(theme).text}
          testID="fast-path-kept-draft-retry"
          accessibilityLabel={`Try again to save ${draft.title}`}
          onPress={onResume}
          contentStyle={styles.minTouch}
        >
          Try again
        </Button>
        <Button
          mode="text"
          testID="fast-path-kept-draft-discard"
          accessibilityLabel={`Discard the kept bill ${draft.title}`}
          onPress={onDiscard}
          contentStyle={styles.minTouch}
        >
          Discard
        </Button>
      </View>
    </View>
  );
}

export type WhosInStepProps = {
  others: FastPathPerson[];
  knownPeople: ExistingPerson[];
  search: string;
  onSearchChange: (text: string) => void;
  contactOpen: boolean;
  onToggleContact: () => void;
  email: string;
  onEmailChange: (text: string) => void;
  phone: string;
  onPhoneChange: (text: string) => void;
  error: string | null;
  /** Same-name block for the typed name, shown under the field; Add is off while set. */
  blocked?: string | null;
  onAddTyped: () => void;
  onToggleKnown: (person: ExistingPerson) => void;
  onRemove: (key: string) => void;
  onNext: () => void;
  onClose: () => void;
  keptDraft?: KeptDraftSummary | null;
  onResumeDraft?: () => void;
  onDiscardDraft?: () => void;
};

/** Screen 03: Who's in. You are always in; add people you know or type a name. */
export function WhosInStep(props: WhosInStepProps) {
  const theme = useTheme();
  const layout = useLayout();
  const selected = new Set(props.others.map((person) => person.key));
  const typedName = props.search.trim();
  const rows = filterAndSortExistingPeople(props.knownPeople, props.search).slice(0, KNOWN_ROWS_MAX);
  const exactKnown = rows.some(
    (person) => existingPersonLabel(person).trim().toLocaleLowerCase() === typedName.toLocaleLowerCase(),
  );
  const atMax = props.others.length >= ONEOFF_MAX_OTHERS;
  const blocked = typedName && !exactKnown && props.blocked ? props.blocked : null;
  const addDisabled = atMax || !!blocked;

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.background }]} testID="fast-path-whos-in">
      <ScrollView
        contentContainerStyle={[styles.content, { paddingHorizontal: layout.padding }]}
        keyboardShouldPersistTaps="handled"
      >
        <StepHeader step="Step 1 of 2" title="Who's in?" leading="close" onLeading={props.onClose} />
        <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
          Add the people who shared it. Adding a name sends nothing, and they don't need the app.
        </Text>

        {props.keptDraft && props.onResumeDraft && props.onDiscardDraft ? (
          <KeptDraftCard draft={props.keptDraft} onResume={props.onResumeDraft} onDiscard={props.onDiscardDraft} />
        ) : null}

        <View style={styles.chips} testID="fast-path-chips">
          <PersonChip name="You" testID="fast-path-chip-you" />
          {props.others.map((person) => (
            <PersonChip
              key={person.key}
              name={person.name}
              testID={`fast-path-chip-${person.key}`}
              onRemove={() => props.onRemove(person.key)}
            />
          ))}
        </View>

        <TextInput
          mode="outlined"
          label="Name, or search people you know"
          value={props.search}
          onChangeText={props.onSearchChange}
          testID="fast-path-search"
          accessibilityLabel="Search people you know, or type a name"
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={typedName && !exactKnown && !addDisabled ? props.onAddTyped : undefined}
          left={<TextInput.Icon icon="magnify" accessibilityLabel="Search" />}
        />

        {blocked ? (
          <HelperText
            type="error"
            visible
            testID="fast-path-same-name"
            accessibilityLiveRegion="polite"
            style={[styles.helper, styles.underField]}
          >
            {blocked}
          </HelperText>
        ) : null}

        {typedName && !exactKnown ? (
          <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant, borderWidth: 1 }]}>
            <Pressable
              testID="fast-path-add-typed"
              accessibilityRole="button"
              accessibilityLabel={`Add ${typedName} as a name`}
              accessibilityState={{ disabled: addDisabled }}
              disabled={addDisabled}
              onPress={addDisabled ? undefined : props.onAddTyped}
              style={[styles.row, addDisabled && styles.disabledRow]}
            >
              <View style={[styles.avatar, { backgroundColor: neutralTonal(theme).background }]}>
                <Icon source="account-plus-outline" size={20} color={neutralTonal(theme).text} />
              </View>
              <View style={styles.rowText}>
                <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                  Add "{typedName}" as a name
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  Name only. You can invite them later.
                </Text>
              </View>
            </Pressable>
            <Button
              mode="text"
              compact
              icon={props.contactOpen ? "chevron-up" : "chevron-down"}
              testID="fast-path-contact-toggle"
              accessibilityLabel={props.contactOpen ? "Hide email and phone" : "Add an email or phone (optional)"}
              onPress={props.onToggleContact}
              contentStyle={styles.minTouch}
              style={styles.alignStart}
            >
              {props.contactOpen ? "Hide email and phone" : "Add email or phone"}
            </Button>
            {props.contactOpen ? (
              <View style={styles.contactFields}>
                <TextInput
                  mode="outlined"
                  dense={!layout.largeText}
                  label="Email (optional)"
                  value={props.email}
                  onChangeText={props.onEmailChange}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="fast-path-email"
                  accessibilityLabel="Email (optional)"
                />
                <TextInput
                  mode="outlined"
                  dense={!layout.largeText}
                  label="Phone (optional)"
                  value={props.phone}
                  onChangeText={props.onPhoneChange}
                  keyboardType="phone-pad"
                  testID="fast-path-phone"
                  accessibilityLabel="Phone (optional)"
                />
              </View>
            ) : null}
          </View>
        ) : null}

        {props.error ? (
          <HelperText
            type="error"
            visible
            testID="fast-path-people-error"
            accessibilityLiveRegion="polite"
            style={styles.helper}
          >
            {props.error}
          </HelperText>
        ) : atMax ? (
          <HelperText type="info" visible testID="fast-path-max" style={styles.helper}>
            {`A bill can have up to ${ONEOFF_MAX_OTHERS} people besides you.`}
          </HelperText>
        ) : null}

        {rows.length > 0 ? (
          <View testID="fast-path-known">
            <Text variant="labelLarge" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
              People you know
            </Text>
            {rows.map((person) => {
              const key = knownPersonKey(person);
              const checked = selected.has(key);
              const name = existingPersonLabel(person);
              const detail = person.user_id ? "Has the app" : "Name only";
              return (
                <Pressable
                  key={key}
                  testID={`fast-path-known-${key}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked, disabled: !checked && atMax }}
                  accessibilityLabel={`${name}, ${detail}`}
                  disabled={!checked && atMax}
                  onPress={() => props.onToggleKnown(person)}
                  style={styles.row}
                >
                  <View testID={`fast-path-known-avatar-${key}`} style={[styles.avatar, { backgroundColor: theme.colors.surfaceVariant }]}>
                    <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                      {initials(name)}
                    </Text>
                  </View>
                  <View style={styles.rowText}>
                    <Text variant="titleSmall" numberOfLines={layout.largeText ? 2 : 1} style={{ color: theme.colors.onSurface }}>
                      {name}
                    </Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {detail}
                    </Text>
                  </View>
                  <Icon
                    source={checked ? "checkbox-marked" : "checkbox-blank-outline"}
                    size={24}
                    color={checked ? theme.colors.primary : theme.colors.onSurfaceVariant}
                  />
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
      <View style={[styles.footer, { paddingHorizontal: layout.padding, borderTopColor: theme.colors.outlineVariant }]}>
        <Button
          mode="contained"
          testID="fast-path-next"
          accessibilityLabel="Next: the bill"
          onPress={props.onNext}
          contentStyle={styles.primaryContent}
          icon="arrow-right"
        >
          Next: the bill
        </Button>
      </View>
    </View>
  );
}

export type BillStepProps = {
  others: FastPathPerson[];
  amount: string;
  onAmountChange: (text: string) => void;
  description: string;
  onDescriptionChange: (text: string) => void;
  currency: string;
  currencyOpen: boolean;
  onToggleCurrency: () => void;
  currencySearch: string;
  onCurrencySearchChange: (text: string) => void;
  onPickCurrency: (code: string) => void;
  payerKey: string;
  onPayerChange: (key: string) => void;
  saving: boolean;
  onSave: () => void;
  /** 0 others: "Add who shared it" goes back to Who's in. */
  onAddPeople: () => void;
  onBack: () => void;
};

/** Screens 04, 05 (only you) and 07 (equal split preview): The bill. */
export function BillStep(props: BillStepProps) {
  const theme = useTheme();
  const layout = useLayout();
  const everyone = [{ key: VIEWER_KEY, name: "You" }, ...props.others.map((person) => ({ key: person.key, name: person.name }))];
  const solo = props.others.length === 0;
  const save = billSaveState({
    amount: props.amount,
    description: props.description,
    headcount: everyone.length,
    currency: props.currency,
  });
  const shareRows = save.amount && !solo ? equalShareRows(save.amount, everyone, props.currency) : [];
  const notice = soloNoticeColors(theme.colors, theme.dark);
  const currencies = props.currencyOpen ? filterCurrencies(props.currencySearch).slice(0, 8) : [];

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.background }]} testID="fast-path-bill">
      <ScrollView
        contentContainerStyle={[styles.content, { paddingHorizontal: layout.padding }]}
        keyboardShouldPersistTaps="handled"
      >
        <StepHeader
          step="Step 2 of 2"
          title={solo ? "Only you so far" : "The bill"}
          leading="back"
          onLeading={props.onBack}
        />

        <Text variant="labelLarge" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
          Split between
        </Text>
        <View style={styles.chips} testID="fast-path-split-between" accessible accessibilityLabel={`Split between ${everyone.map((p) => p.name).join(", ")}`}>
          {everyone.map((person) => (
            <View key={person.key} testID={`fast-path-between-${person.key}`} style={[styles.chip, { backgroundColor: neutralTonal(theme).background }]}>
              <Text variant="labelLarge" numberOfLines={1} style={[styles.chipLabel, { color: neutralTonal(theme).text }]}>
                {person.name}
              </Text>
            </View>
          ))}
        </View>

        {solo ? (
          <View
            testID="fast-path-solo-notice"
            accessible
            accessibilityRole="summary"
            accessibilityLabel={`${SOLO_GUARD_COPY.title}. A split needs at least one more person.`}
            accessibilityLiveRegion="polite"
            style={[styles.card, { backgroundColor: notice.background }]}
          >
            <Text variant="titleSmall" style={[styles.bold, { color: notice.text }]}>
              {SOLO_GUARD_COPY.title}
            </Text>
            <Text variant="bodyMedium" style={{ color: notice.text }}>
              A split needs at least one more person. Add who shared it.
            </Text>
          </View>
        ) : null}

        <View style={[styles.amountRow, layout.largeText && styles.stack]}>
          <Button
            mode="outlined"
            testID="fast-path-currency"
            accessibilityLabel={`Currency, ${props.currency}. Change currency`}
            onPress={props.onToggleCurrency}
            contentStyle={styles.minTouch}
            icon={props.currencyOpen ? "chevron-up" : "chevron-down"}
          >
            {props.currency}
          </Button>
          <TextInput
            mode="outlined"
            label="Amount"
            value={props.amount}
            onChangeText={props.onAmountChange}
            keyboardType="decimal-pad"
            autoFocus={!solo}
            testID="fast-path-amount"
            accessibilityLabel={`Amount in ${props.currency}`}
            style={styles.amountInput}
          />
        </View>

        {props.currencyOpen ? (
          <View testID="fast-path-currency-list" style={styles.currencyList}>
            <TextInput
              mode="outlined"
              dense={!layout.largeText}
              label="Search currencies"
              value={props.currencySearch}
              onChangeText={props.onCurrencySearchChange}
              autoCapitalize="none"
              testID="fast-path-currency-search"
              accessibilityLabel="Search currencies"
            />
            {currencies.map((item) => (
              <Pressable
                key={item.code}
                testID={`fast-path-currency-${item.code}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: item.code === props.currency }}
                accessibilityLabel={`${item.name}, ${item.code}`}
                onPress={() => props.onPickCurrency(item.code)}
                style={styles.row}
              >
                <Text variant="bodyLarge" style={[styles.rowText, { color: theme.colors.onSurface }]}>
                  {item.code} · {item.name}
                </Text>
                {item.code === props.currency ? <Icon source="check" size={20} color={theme.colors.primary} /> : null}
              </Pressable>
            ))}
          </View>
        ) : null}

        <TextInput
          mode="outlined"
          label="What was it for?"
          value={props.description}
          onChangeText={props.onDescriptionChange}
          testID="fast-path-description"
          accessibilityLabel="What was it for?"
          maxLength={200}
        />

        {!solo ? (
          <>
            <Text variant="labelLarge" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
              Who paid
            </Text>
            <View style={[styles.chips, layout.largeText && styles.stack]} accessibilityRole="radiogroup" testID="fast-path-payers">
              {everyone.map((person) => {
                const chosen = person.key === props.payerKey;
                return (
                  <Pressable
                    key={person.key}
                    testID={`fast-path-payer-${person.key}`}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: chosen }}
                    accessibilityLabel={person.key === VIEWER_KEY ? "You paid" : `${person.name} paid`}
                    onPress={() => props.onPayerChange(person.key)}
                    style={[
                      styles.chip,
                      styles.payerChip,
                      {
                        backgroundColor: chosen ? theme.colors.primary : theme.colors.surface,
                        borderColor: chosen ? theme.colors.primary : theme.colors.outline,
                      },
                    ]}
                  >
                    <Text
                      variant="labelLarge"
                      numberOfLines={1}
                      style={[styles.chipLabel, { color: chosen ? theme.colors.onPrimary : theme.colors.onSurface }]}
                    >
                      {person.key === VIEWER_KEY ? "You paid" : `${person.name} paid`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.metaRow}>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                Today · Split equally
              </Text>
            </View>
            {shareRows.length > 0 ? (
              <View
                testID="fast-path-shares"
                accessible
                accessibilityLabel={`Each share: ${shareRows.map((row) => `${row.name} ${row.amount}`).join(", ")}`}
                style={[styles.card, { backgroundColor: theme.colors.surfaceVariant }]}
              >
                {shareRows.map((row) => (
                  <View key={row.key} style={styles.shareRow}>
                    <Text variant="bodyLarge" numberOfLines={1} style={[styles.rowText, { color: theme.colors.onSurface }]}>
                      {row.name}
                    </Text>
                    <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                      {row.amount}
                    </Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text variant="bodyMedium" testID="fast-path-share-hint" style={{ color: theme.colors.onSurfaceVariant }}>
                Type the amount to see each person's share.
              </Text>
            )}
          </>
        ) : null}
      </ScrollView>
      <View style={[styles.footer, { paddingHorizontal: layout.padding, borderTopColor: theme.colors.outlineVariant }]}>
        {solo ? (
          <Button
            mode="contained"
            testID="fast-path-save"
            accessibilityLabel={SOLO_GUARD_COPY.addPeople}
            onPress={props.onAddPeople}
            contentStyle={styles.primaryContent}
          >
            {SOLO_GUARD_COPY.addPeople}
          </Button>
        ) : (
          <Button
            mode="contained"
            testID="fast-path-save"
            accessibilityLabel={save.label}
            accessibilityState={{ disabled: !save.ready || props.saving, busy: props.saving }}
            disabled={!save.ready || props.saving}
            loading={props.saving}
            onPress={props.onSave}
            contentStyle={styles.primaryContent}
          >
            {save.label}
          </Button>
        )}
      </View>
    </View>
  );
}

export type SaveProblemProps = {
  kind: "offline" | "failed";
  title: string;
  amountLabel: string;
  /** "with Asha", "with Asha and Dev", "with Asha, Dev and 2 more". */
  people?: string;
  retrying: boolean;
  onRetry: () => void;
  onPickGroup: () => void;
  onClose: () => void;
};

/** Screens 31 (offline) and 33 (save failed). The bill is kept on this phone. */
export function FastPathSaveProblem(props: SaveProblemProps) {
  const theme = useTheme();
  const layout = useLayout();
  const offline = props.kind === "offline";
  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.background }]} testID={`fast-path-${props.kind}`}>
      <ScrollView contentContainerStyle={[styles.content, { paddingHorizontal: layout.padding }]}>
        <StepHeader step="Step 2 of 2" title="The bill" leading="close" onLeading={props.onClose} />
        {offline ? (
          <View
            testID="fast-path-problem-card"
            accessible
            accessibilityLiveRegion="polite"
            style={[styles.infoBanner, { backgroundColor: theme.colors.surfaceVariant }]}
          >
            <View style={styles.row}>
              <Icon source="wifi-off" size={20} color={theme.colors.onSurfaceVariant} />
              <Text variant="titleMedium" style={[styles.rowText, styles.bold, { color: theme.colors.onSurface }]}>
                You're offline
              </Text>
            </View>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              {SAVE_PROBLEM_COPY.offline}
            </Text>
          </View>
        ) : (
          <View
            testID="fast-path-problem-card"
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={[styles.card, { backgroundColor: theme.colors.errorContainer }]}
          >
            <View style={styles.row}>
              <Icon source="alert-circle-outline" size={24} color={theme.colors.onErrorContainer} />
              <Text variant="titleMedium" style={[styles.rowText, styles.bold, { color: theme.colors.onErrorContainer }]}>
                {`Couldn't save ${props.title}`}
              </Text>
            </View>
            <Text variant="bodyMedium" style={{ color: theme.colors.onErrorContainer }}>
              {SAVE_PROBLEM_COPY.failed}
            </Text>
          </View>
        )}
        <View
          testID="fast-path-waiting-row"
          accessible
          accessibilityLabel={[props.title, props.people, KEPT_COPY.row, props.amountLabel, KEPT_COPY.status].filter(Boolean).join(", ")}
          style={[styles.card, styles.waitingRow, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant, borderWidth: 1 }]}
        >
          <View style={styles.rowText}>
            <Text variant="titleSmall" numberOfLines={2} style={{ color: theme.colors.onSurface }}>
              {props.title}
            </Text>
            {props.people ? (
              <Text variant="bodySmall" testID="fast-path-waiting-people" style={{ color: theme.colors.onSurfaceVariant }}>
                {props.people}
              </Text>
            ) : null}
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              {KEPT_COPY.row}
            </Text>
          </View>
          <View style={styles.waitingAmount}>
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
              {props.amountLabel}
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              {KEPT_COPY.status}
            </Text>
          </View>
        </View>
      </ScrollView>
      <View style={[styles.footer, { paddingHorizontal: layout.padding, borderTopColor: theme.colors.outlineVariant }]}>
        <Button
          mode="contained"
          testID="fast-path-retry"
          accessibilityLabel="Try again"
          accessibilityState={{ disabled: props.retrying, busy: props.retrying }}
          disabled={props.retrying}
          loading={props.retrying}
          onPress={props.onRetry}
          contentStyle={styles.primaryContent}
        >
          Try again
        </Button>
        <Button
          mode="contained-tonal"
          buttonColor={neutralTonal(theme).background}
          textColor={neutralTonal(theme).text}
          testID="fast-path-pick-group"
          accessibilityLabel="Pick a group instead"
          disabled={props.retrying}
          onPress={props.onPickGroup}
          contentStyle={styles.minTouch}
        >
          Pick a group instead
        </Button>
      </View>
    </View>
  );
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
  fill: { flex: 1 },
  content: { paddingTop: 8, paddingBottom: 32, gap: 16 },
  header: { gap: 4 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: -12 },
  headerButton: { margin: 0, minWidth: 48, minHeight: 48 },
  title: { fontWeight: "700" },
  bold: { fontWeight: "700" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  stack: { flexDirection: "column", alignItems: "stretch" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    maxWidth: "100%",
  },
  payerChip: { borderWidth: 1 },
  chipLabel: { flexShrink: 1 },
  card: { borderRadius: 12, padding: 12, gap: 8 },
  // Same shape and tokens as the Activity tab's refresh banner (#718): neutral, not an error.
  infoBanner: { borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  cardActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  rowText: { flex: 1, minWidth: 0 },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  sectionLabel: { textTransform: "uppercase", letterSpacing: 0.5 },
  helper: { paddingHorizontal: 0 },
  underField: { marginTop: -12 },
  disabledRow: { opacity: 0.5 },
  contactFields: { gap: 8 },
  amountRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  amountInput: { flex: 1, fontSize: 28 },
  currencyList: { gap: 4 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  shareRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 32 },
  waitingRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  waitingAmount: { alignItems: "flex-end" },
  footer: { paddingTop: 12, paddingBottom: 16, gap: 4, borderTopWidth: StyleSheet.hairlineWidth },
  primaryContent: { minHeight: 52 },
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
