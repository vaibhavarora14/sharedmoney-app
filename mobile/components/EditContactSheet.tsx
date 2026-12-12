import React, { useEffect, useRef, useState } from "react";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import {
  Button,
  Text,
  TextInput,
  useTheme,
} from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { useKeyboardOverlap } from "../hooks/useKeyboardOverlap";
import { CountryCodePicker } from "./CountryCodePicker";
import { Participant } from "../types";
import { keyboardLift } from "../utils/addMemberSheetLayout";
import {
  type CountryCode,
  getCountryByCode,
  parsePhoneNumber,
} from "../utils/countryCodes";
import { getOptionalEmailFormatError } from "../utils/emailValidation";
import {
  DEFAULT_PHONE_COUNTRY_CODE,
  getOptionalPhoneFormatError,
  normalizePhoneToE164,
} from "../utils/phoneValidation";

export interface EditContactPayload {
  fullName?: string;
  email: string | null;
  phone: string | null;
  countryCode: string | null;
}

export interface EditContactSheetProps {
  visible: boolean;
  participant: Participant | null;
  defaultCountryCode?: string | null;
  onDismiss: () => void;
  onSubmit: (payload: EditContactPayload) => Promise<void>;
  /**
   * Last error from the submit mutation, if any. Rendered inline so the owner
   * can retry without closing the sheet. Pass null to clear.
   */
  submitError?: string | null;
  loading?: boolean;
}

function defaultCountry(preferredCode?: string | null): CountryCode {
  return (
    (preferredCode ? getCountryByCode(preferredCode) : undefined) ||
    getCountryByCode(DEFAULT_PHONE_COUNTRY_CODE) || {
      code: DEFAULT_PHONE_COUNTRY_CODE,
      dialCode: "+91",
      name: "India",
      flag: "🇮🇳",
    }
  );
}

function resolveInitialPhoneState(
  storedPhone: string | null | undefined,
  preferredCountryCode?: string | null,
): { country: CountryCode; localPhone: string } {
  const fallback = defaultCountry(preferredCountryCode);
  const trimmed = storedPhone?.trim() ?? "";
  if (!trimmed) {
    return { country: fallback, localPhone: "" };
  }

  if (trimmed.startsWith("+")) {
    const parsed = parsePhoneNumber(trimmed);
    if (trimmed.startsWith(parsed.countryCode) && parsed.possibleCountries.length > 0) {
      const preferredMatch = preferredCountryCode
        ? parsed.possibleCountries.find(
          (c) => c.code === preferredCountryCode.toUpperCase(),
        )
        : undefined;
      return {
        country: preferredMatch || parsed.possibleCountries[0],
        localPhone: parsed.number,
      };
    }
  }

  return { country: fallback, localPhone: trimmed };
}

export const EditContactSheet: React.FC<EditContactSheetProps> = ({
  visible,
  participant,
  defaultCountryCode,
  onDismiss,
  onSubmit,
  submitError,
  loading = false,
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardOverlap(visible);
  const [containerHeight, setContainerHeight] = useState(0);
  const restingContainerHeight = useRef(0);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [country, setCountry] = useState<CountryCode>(() =>
    defaultCountry(defaultCountryCode)
  );
  const [showCountryPicker, setShowCountryPicker] = useState(false);

  if (keyboard.frame.height <= 0 && containerHeight > 0) {
    restingContainerHeight.current = containerHeight;
  }

  useEffect(() => {
    if (!visible || !participant) return;
    setFullName(participant.full_name ?? "");
    setEmail(participant.email ?? "");
    const initialPhone = resolveInitialPhoneState(
      participant.phone,
      defaultCountryCode,
    );
    setCountry(initialPhone.country);
    setPhone(initialPhone.localPhone);
    setEmailError(null);
    setPhoneError(null);
  }, [visible, participant, defaultCountryCode]);

  const handleDismiss = () => {
    if (loading) return;
    onDismiss();
  };

  const handleSubmit = async () => {
    const trimmedName = fullName.trim();
    const nameRequired =
      participant?.type !== "invited" || !!participant.full_name?.trim();
    if (nameRequired && !trimmedName) {
      return;
    }

    const emailFmt = getOptionalEmailFormatError(email);
    if (emailFmt) {
      setEmailError(emailFmt);
      return;
    }
    const phoneFmt = getOptionalPhoneFormatError(phone, country.code);
    if (phoneFmt) {
      setPhoneError(phoneFmt);
      return;
    }

    const trimmedPhone = phone.trim();
    const normalizedPhone = trimmedPhone
      ? normalizePhoneToE164(trimmedPhone, country.code)
      : null;

    await onSubmit({
      fullName: trimmedName.length > 0 ? trimmedName : undefined,
      email: email.trim() ? email.trim().toLowerCase() : null,
      phone: normalizedPhone,
      countryCode: country.code,
    });
  };

  if (!participant) return null;

  const nameRequired =
    participant.type !== "invited" || !!participant.full_name?.trim();
  const canSave = !loading && (!nameRequired || fullName.trim().length > 0);
  const effectiveHeight =
    containerHeight > 0 ? containerHeight : keyboard.windowHeight;
  const restingHeight =
    restingContainerHeight.current > 0
      ? restingContainerHeight.current
      : keyboard.restingWindowHeight;
  const lift = keyboardLift({
    windowHeight: effectiveHeight,
    restingWindowHeight: restingHeight,
    keyboardHeight: keyboard.frame.height,
    keyboardScreenY: keyboard.frame.screenY,
  });
  const shrunkBy = restingHeight - effectiveHeight;
  const keyboardOpen =
    lift > 0 ||
    (keyboard.frame.height > 0 &&
      shrunkBy >= Math.min(80, keyboard.frame.height * 0.5));
  const maxSheetHeight =
    effectiveHeight > 0
      ? Math.max(240, effectiveHeight - lift - insets.top - 12)
      : undefined;

  return (
    <>
      <Modal
        visible={visible}
        transparent
        animationType={Platform.OS === "web" ? "fade" : "slide"}
        statusBarTranslucent
        onRequestClose={handleDismiss}
      >
        <View
          style={styles.overlay}
          onLayout={(event) => {
            const nextHeight = event.nativeEvent.layout.height;
            if (nextHeight > 0) setContainerHeight(nextHeight);
          }}
          testID="edit-contact-sheet"
        >
          <Pressable
            style={styles.backdrop}
            onPress={handleDismiss}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel="Close edit contact"
            testID="edit-contact-backdrop"
          />
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                marginBottom: lift,
                paddingBottom: keyboardOpen
                  ? 12
                  : Math.max(24, insets.bottom + 12),
                ...(maxSheetHeight ? { maxHeight: maxSheetHeight } : {}),
              },
            ]}
          >
            <View
              style={[
                styles.handle,
                {
                  backgroundColor: theme.dark
                    ? theme.colors.outline
                    : "#C4C7C5",
                },
              ]}
              testID="edit-contact-handle"
            />
            <Text
              style={[styles.title, { color: theme.colors.onSurface }]}
            >
              Edit contact
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.helper, { color: theme.colors.onSurfaceVariant }]}
              testID="edit-contact-helper"
            >
              Add an email or phone to connect them.
            </Text>

            <ScrollView
              style={styles.formScroll}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <TextInput
                label="Name"
                value={fullName}
                onChangeText={setFullName}
                mode="outlined"
                style={[styles.input, { backgroundColor: theme.colors.surface }]}
                outlineStyle={styles.fieldOutline}
                autoCapitalize="words"
                disabled={loading}
                testID="edit-contact-name"
              />

              <TextInput
                label="Email (optional)"
                value={email}
                onChangeText={(value) => {
                  setEmail(value);
                  setEmailError(null);
                }}
                onBlur={() => setEmailError(getOptionalEmailFormatError(email))}
                mode="outlined"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                style={[styles.input, { backgroundColor: theme.colors.surface }]}
                outlineStyle={styles.fieldOutline}
                disabled={loading}
                error={!!emailError}
                placeholder="name@example.com"
                testID="edit-contact-email"
              />
              {emailError ? (
                <Text
                  variant="bodySmall"
                  style={[styles.errorText, { color: theme.colors.error }]}
                >
                  {emailError}
                </Text>
              ) : null}

              <View style={styles.phoneRow}>
                <Pressable
                  onPress={() => setShowCountryPicker(true)}
                  disabled={loading}
                  style={({ pressed }) => [
                    styles.countryButton,
                    {
                      borderColor: theme.colors.outline,
                      backgroundColor: theme.colors.surfaceVariant,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`Country code ${country.name} ${country.dialCode}`}
                  testID="edit-contact-country"
                >
                  <Text style={styles.countryFlag}>{country.flag}</Text>
                  <Text
                    style={[
                      styles.countryDialCode,
                      { color: theme.colors.onSurface },
                    ]}
                  >
                    {country.dialCode}
                  </Text>
                </Pressable>
                <TextInput
                  label="Phone (optional)"
                  value={phone}
                  onChangeText={(value) => {
                    setPhone(value);
                    setPhoneError(null);
                  }}
                  onBlur={() =>
                    setPhoneError(getOptionalPhoneFormatError(phone, country.code))}
                  mode="outlined"
                  keyboardType="phone-pad"
                  style={[
                    styles.phoneInput,
                    { backgroundColor: theme.colors.surface },
                  ]}
                  outlineStyle={styles.fieldOutline}
                  disabled={loading}
                  error={!!phoneError}
                  placeholder="98765 43210"
                  testID="edit-contact-phone"
                />
              </View>
              {phoneError ? (
                <Text
                  variant="bodySmall"
                  style={[styles.errorText, { color: theme.colors.error }]}
                >
                  {phoneError}
                </Text>
              ) : null}

              {submitError ? (
                <Text
                  variant="bodyMedium"
                  style={{ color: theme.colors.error, marginTop: 8 }}
                >
                  {submitError}
                </Text>
              ) : null}
            </ScrollView>

            <View style={styles.actions}>
              <Button
                mode="contained"
                onPress={handleSubmit}
                loading={loading}
                disabled={!canSave}
                style={styles.saveButton}
                contentStyle={styles.actionButtonContent}
                labelStyle={styles.actionButtonLabel}
                testID="edit-contact-save"
              >
                Save
              </Button>
              <Button
                mode="text"
                onPress={handleDismiss}
                disabled={loading}
                style={styles.cancelButton}
                contentStyle={styles.actionButtonContent}
                labelStyle={styles.actionButtonLabel}
                testID="edit-contact-cancel"
              >
                Cancel
              </Button>
            </View>
          </View>
        </View>
      </Modal>
      <CountryCodePicker
        visible={showCountryPicker}
        onDismiss={() => setShowCountryPicker(false)}
        onSelect={(next) => {
          setCountry(next);
          setPhoneError(null);
          setShowCountryPicker(false);
        }}
        selectedCountry={country}
      />
    </>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0, 0, 0, 0.35)",
  },
  sheet: {
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
    paddingHorizontal: 24,
    paddingTop: 12,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: "92%",
  },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 16,
  },
  formScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  title: {
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 28,
  },
  helper: {
    marginTop: 4,
    fontSize: 13,
    lineHeight: 18,
  },
  // Paper TextInput adds 8px labelPaddingTop and positions Outline at top: 6,
  // so input height 54 yields a 56px visible outline box (54 + 8 - 6 = 56) and
  // marginTop 10 produces a 16px visual gap from the previous block.
  input: {
    height: 54,
    marginTop: 10,
  },
  fieldOutline: {
    borderRadius: 6,
  },
  errorText: {
    marginTop: 4,
  },
  phoneRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginTop: 10,
  },
  countryButton: {
    width: 92,
    height: 56,
    marginTop: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  countryFlag: {
    fontSize: 18,
  },
  countryDialCode: {
    fontSize: 14,
    fontWeight: "600",
  },
  phoneInput: {
    flex: 1,
    height: 54,
  },
  actions: {
    marginTop: 24,
  },
  saveButton: {
    width: "100%",
    height: 48,
    borderRadius: 24,
    justifyContent: "center",
  },
  cancelButton: {
    width: "100%",
    height: 48,
    marginTop: 4,
    borderRadius: 24,
    justifyContent: "center",
  },
  actionButtonContent: {
    height: 48,
  },
  actionButtonLabel: {
    fontSize: 15,
    fontWeight: "600",
    marginVertical: 0,
  },
});
