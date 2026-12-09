import React, { useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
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
import { CountryCodePicker } from "./CountryCodePicker";
import { Participant } from "../types";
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
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [country, setCountry] = useState<CountryCode>(() =>
    defaultCountry(defaultCountryCode)
  );
  const [showCountryPicker, setShowCountryPicker] = useState(false);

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

  return (
    <>
      <Modal
        visible={visible}
        transparent
        animationType={Platform.OS === "web" ? "fade" : "slide"}
        onRequestClose={onDismiss}
      >
        <View
          style={[styles.overlay, { backgroundColor: "rgba(0,0,0,0.3)" }]}
          testID="edit-contact-sheet"
        >
          <KeyboardAvoidingView
            style={styles.overlay}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
          >
            <View
              style={[
                styles.sheet,
                { backgroundColor: theme.colors.background },
              ]}
            >
              <ScrollView
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <Text variant="titleLarge" style={styles.title}>
                  Edit contact
                </Text>
                <Text
                  variant="bodyMedium"
                  style={{ color: theme.colors.onSurfaceVariant, marginBottom: 12 }}
                >
                  Change this person&apos;s name, email, or phone. You can then
                  connect them to a SharedMoney account.
                </Text>

                <TextInput
                  label="Name"
                  value={fullName}
                  onChangeText={setFullName}
                  mode="outlined"
                  style={styles.input}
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
                  style={styles.input}
                  disabled={loading}
                  error={!!emailError}
                  placeholder="name@example.com"
                  testID="edit-contact-email"
                />
                {emailError ? (
                  <Text
                    variant="bodySmall"
                    style={{ color: theme.colors.error, marginBottom: 8 }}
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
                      variant="bodyMedium"
                      style={{ color: theme.colors.onSurface }}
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
                    style={styles.phoneInput}
                    disabled={loading}
                    error={!!phoneError}
                    placeholder="98765 43210"
                    testID="edit-contact-phone"
                  />
                </View>
                {phoneError ? (
                  <Text
                    variant="bodySmall"
                    style={{ color: theme.colors.error, marginBottom: 8 }}
                  >
                    {phoneError}
                  </Text>
                ) : null}

                {submitError ? (
                  <Text
                    variant="bodyMedium"
                    style={{ color: theme.colors.error, marginTop: 4 }}
                  >
                    {submitError}
                  </Text>
                ) : null}

                <View style={styles.actions}>
                  <Button onPress={onDismiss} disabled={loading}>
                    Cancel
                  </Button>
                  <Button
                    mode="contained"
                    onPress={handleSubmit}
                    loading={loading}
                    disabled={!canSave}
                    testID="edit-contact-save"
                  >
                    Save
                  </Button>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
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
  sheet: {
    padding: 20,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    maxHeight: "90%",
  },
  title: {
    fontWeight: "bold",
    marginBottom: 4,
  },
  input: {
    marginBottom: 8,
  },
  phoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  countryButton: {
    minWidth: 92,
    height: 50,
    paddingHorizontal: 12,
    borderRadius: 4,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 6,
  },
  countryFlag: {
    fontSize: 18,
  },
  phoneInput: {
    flex: 1,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 12,
  },
});
