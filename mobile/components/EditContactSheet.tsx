import React, { useEffect, useState } from "react";
import { Modal, Platform, StyleSheet, View } from "react-native";
import {
  Button,
  Portal,
  Text,
  TextInput,
  useTheme,
} from "react-native-paper";
import { CountryCodePicker } from "./CountryCodePicker";
import { Participant } from "../types";
import {
  type CountryCode,
  getCountryByCode,
} from "../utils/countryCodes";
import { getOptionalEmailFormatError } from "../utils/emailValidation";
import {
  DEFAULT_PHONE_COUNTRY_CODE,
  getOptionalPhoneFormatError,
  normalizePhoneToE164,
} from "../utils/phoneValidation";

export interface EditContactPayload {
  fullName: string;
  email: string | null;
  phone: string | null;
  countryCode: string | null;
}

export interface EditContactSheetProps {
  visible: boolean;
  participant: Participant | null;
  onDismiss: () => void;
  onSubmit: (payload: EditContactPayload) => Promise<void>;
  /**
   * Last error from the submit mutation, if any. Rendered inline so the owner
   * can retry without closing the sheet. Pass null to clear.
   */
  submitError?: string | null;
  loading?: boolean;
}

function defaultCountry(): CountryCode {
  return (
    getCountryByCode(DEFAULT_PHONE_COUNTRY_CODE) || {
      code: DEFAULT_PHONE_COUNTRY_CODE,
      dialCode: "+91",
      name: "India",
      flag: "🇮🇳",
    }
  );
}

export const EditContactSheet: React.FC<EditContactSheetProps> = ({
  visible,
  participant,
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
  const [country, setCountry] = useState<CountryCode>(defaultCountry);
  const [showCountryPicker, setShowCountryPicker] = useState(false);

  useEffect(() => {
    if (!visible || !participant) return;
    setFullName(participant.full_name ?? "");
    setEmail(participant.email ?? "");
    setPhone(participant.phone ?? "");
    setEmailError(null);
    setPhoneError(null);
  }, [visible, participant]);

  const handleSubmit = async () => {
    const trimmedName = fullName.trim();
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
      fullName: trimmedName,
      email: email.trim() ? email.trim().toLowerCase() : null,
      phone: normalizedPhone,
      countryCode: country.code,
    });
  };

  if (!participant) return null;

  return (
    <Portal>
      <Modal
        visible={visible}
        transparent
        animationType={Platform.OS === "web" ? "fade" : "slide"}
        onRequestClose={onDismiss}
      >
        <View
          style={[
            styles.overlay,
            { backgroundColor: "rgba(0,0,0,0.3)" },
          ]}
          testID="edit-contact-sheet"
        >
          <View
            style={[
              styles.sheet,
              { backgroundColor: theme.colors.background },
            ]}
          >
            <Text variant="titleLarge" style={styles.title}>
              Edit contact
            </Text>
            <Text
              variant="bodyMedium"
              style={{ color: theme.colors.onSurfaceVariant, marginBottom: 12 }}
            >
              Change this person's name, email, or phone. You can then connect
              them to a SharedMoney account.
            </Text>

            <TextInput
              label="Name"
              value={fullName}
              onChangeText={setFullName}
              mode="outlined"
              style={styles.input}
              autoCapitalize="words"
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
              error={!!emailError}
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
              <Button
                mode="outlined"
                onPress={() => setShowCountryPicker(true)}
                style={styles.countryButton}
                testID="edit-contact-country"
              >
                {`${country.flag} ${country.dialCode}`}
              </Button>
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
                error={!!phoneError}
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
                disabled={loading || fullName.trim().length === 0}
                testID="edit-contact-save"
              >
                Save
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
          setShowCountryPicker(false);
        }}
        selectedCountry={country}
      />
    </Portal>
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
    gap: 8,
    marginBottom: 8,
  },
  countryButton: {
    minWidth: 92,
    justifyContent: "center",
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
