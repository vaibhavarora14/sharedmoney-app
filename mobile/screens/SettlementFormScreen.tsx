import DateTimePicker from "@react-native-community/datetimepicker";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
    ActionSheetIOS,
    Alert,
    AppState,
    Clipboard,
    KeyboardAvoidingView,
    Linking,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    type TextStyle,
    View,
    useWindowDimensions,
} from "react-native";
import {
  Appbar,
  Button,
  Chip,
  Dialog,
  Icon,
  Portal,
  Text,
  TextInput,
  useTheme,
} from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isSettlementMembershipError } from "../utils/settlementMembership";
import { Skeleton, SkeletonGroup } from "../components/Skeleton";
import { UpiQrCode } from "../components/UpiQrCode";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { useUserProfiles } from "../hooks/useUserProfiles";
import { Balance, GroupMember, Participant, Settlement } from "../types";
import {
    getCurrencySymbol,
    getDefaultCurrency,
} from "../utils/currency";
import { getUserFriendlyErrorMessage } from "../utils/errorMessages";
import { captureIdentifiedAnalyticsEvent } from "../utils/posthogAnalytics";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import {
  COPIED_UPI_LABEL,
  COPY_UPI_ID_LABEL,
  formatDidYouPayQuestion,
  formatPayeeUpiLine,
  NOT_YET_LABEL,
  PAY_VIA_UPI_LABEL,
  RECORD_SETTLEMENT_LABEL,
  SETTLE_OUTSIDE_APP_HELP,
  UPI_ID_COPIED_LABEL,
  UPDATE_SETTLEMENT_LABEL,
  YES_RECORD_IT_LABEL,
} from "../utils/settleCopy";
import {
  disambiguatedShortNames,
  type ShortNameParticipant,
} from "../utils/disambiguatedShortNames";
import {
  formatShareAmountInput,
  formatShareCurrency,
  parseShareAmountInput,
  settleModalPersonName,
  settleModalYouLabel,
} from "../utils/settleShareMessage";
import {
  settlementCounterpartyDisplayName,
  type SettlementPresence,
} from "../utils/settlementPresence";
import {
  buildUpiAppPayUri,
  buildUpiPayUri,
  isDesktopWebUpiSurface,
  needsUpiAppPicker,
  normalizeUpiId,
  type UpiAppDefinition,
  type UpiPayUriInput,
} from "../utils/upi";
import { detectInstalledUpiApps } from "../utils/upiApps";
import {
  payeeUpiLineParts,
  payeeUpiLinePieces,
  shouldStackUpiQr,
  splitUpiIdAtHandle,
} from "../utils/upiIdLayout";
import { emailLocalPart } from "../utils/memberDisplayName";

type UpiPhase = "idle" | "awaiting_return" | "confirm";

/**
 * #730: a UPI ID (QR surface, web payee line) as one string. On web a `<wbr>` right before
 * "@" is the only line-break opportunity; it adds no characters, so selecting
 * and copying still gives the exact ID. Other platforms get the plain ID.
 */
export function upiIdWithBreakBeforeHandle(upiId: string, os: string): React.ReactNode {
  if (os !== "web") return upiId;
  const parts = splitUpiIdAtHandle(upiId);
  if (parts.length < 2) return upiId;
  return [parts[0], React.createElement("wbr", { key: "wbr" }), parts[1]];
}

/**
 * Web only: `keep-all` adds no break points of its own, so the `<wbr>` before
 * "@" (and spaces in the payee line) are the normal break points. A part that
 * still cannot fit on a line breaks as a last resort (`anywhere`, used by the
 * browser only when no `<wbr>`/space break works), so a very long ID never
 * runs past the card edge. Copying is unaffected.
 */
const upiIdKeepPartsWholeWebStyle = {
  wordWrap: "anywhere",
  overflowWrap: "anywhere",
  wordBreak: "keep-all",
} as unknown as TextStyle;

interface SettlementFormScreenProps {
  visible: boolean;
  balance: Balance | null; // The balance to settle (null = manual entry)
  settlement?: Settlement | null; // The settlement to edit (null = create new)
  groupMembers: GroupMember[];
  currentUserId: string;
  groupId: string;
  defaultCurrency?: string;
  onSave: (data: {
    group_id: string;
    from_participant_id: string;
    to_participant_id: string;
    amount: number;
    currency: string;
    notes?: string;
  }) => Promise<void>;
  onUpdate?: (data: {
    id: string;
    amount?: number;
    currency?: string;
    notes?: string;
    from_participant_id?: string;
    to_participant_id?: string;
    date?: string;
    group_id?: string;
  }) => Promise<void>;
  onDelete?: () => Promise<void>;
  onDismiss: () => void;
  // Admin mode: explicit sender/receiver
  fromParticipantId?: string;
  toParticipantId?: string;
  initialAmount?: number;
  initialCurrency?: string;
  participants?: Participant[];
  /**
   * Owes-you create only: secondary Remind under the primary Record CTA.
   * Parent omits these when the viewer owes the counterparty or when editing.
   * Opening share/WhatsApp must not dismiss this modal.
   */
  remindLabel?: string;
  remindShareAnotherWay?: boolean;
  onRemindPress?: () => void;
  onRemindShareAnotherWay?: () => void;
  /** Group display name for UPI `tn` note (`SharedMoney · {group}`). */
  groupName?: string;
  /**
   * People flow only (people_home flag): plain copy shown when you pay in INR
   * and this form's own lookup finds the payee has an account but no UPI ID,
   * e.g. "Rohan hasn't added a UPI ID. Record cash or another way."
   * Omitted everywhere else, so nothing changes with the flag off.
   */
  noPayeeUpiIdNote?: string;
  /**
   * @deprecated Presence chrome lives on the group settle row only — the modal
   * header is a single sentence with no suffix. Kept optional for call-site compat.
   */
  counterpartyPresence?: SettlementPresence;
  /** Design-review only: force payee VPA (skips profile fetch when set). */
  previewPayeeUpiId?: string | null;
  /** Design-review only: force post-UPI confirm / awaiting state. */
  previewUpiPhase?: UpiPhase;
  /**
   * Design-review only: open the in-app UPI app picker sheet.
   * Ignored on iOS (native ActionSheetIOS only; never the custom sheet).
   */
  previewShowUpiAppPicker?: boolean;
  /** Design-review only: apps listed in the picker / ActionSheet stub. */
  previewInstalledUpiApps?: UpiAppDefinition[];
  /** Design-review only: render desktop web QR + Copy surface. */
  previewForceDesktopWeb?: boolean;
  /** Design-review only: show web/Android sheet Copy row as Copied. */
  previewUpiCopied?: boolean;
  /**
   * Design-review only (iOS): present ActionSheetIOS with stubbed installed
   * apps on first paint so the native sheet can be shot on simulator.
   */
  previewPresentIosActionSheet?: boolean;
  /** Design-review only: pin inline "UPI ID copied" on the settle screen. */
  previewUpiInlineCopied?: boolean;
}

function toDateInputValue(value?: string | null): string {
  if (!value) return new Date().toISOString().split("T")[0];
  const safe = value.endsWith("Z") || value.includes("+") ? value : `${value}Z`;
  const parsed = new Date(safe);
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString().split("T")[0];
  }
  return parsed.toISOString().split("T")[0];
}

function formatDateForDisplay(dateStr: string): string {
  if (!dateStr) return "Select date";
  try {
    const d = new Date(`${dateStr}T00:00:00`);
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function participantLabelBase(
  item: { id: string; full_name?: string | null; email?: string | null },
): string {
  const name = item.full_name?.trim();
  if (name) return name;
  const local = item.email?.includes("@")
    ? emailLocalPart(item.email)
    : null;
  if (local) return local;
  return `Member ${item.id.substring(0, 8)}`;
}

function formatParticipantLabel(
  item: { id: string; user_id?: string | null; full_name?: string | null; email?: string | null },
  labels: Map<string, string>,
  currentUserId?: string,
): string {
  if (currentUserId && item.user_id === currentUserId) return "You";
  const label = labels.get(item.id);
  if (label && label !== "You") return label;
  return participantLabelBase(item);
}

export const SettlementFormScreen: React.FC<SettlementFormScreenProps> = ({
  visible,
  balance,
  settlement,
  groupMembers,
  currentUserId,
  groupId,
  defaultCurrency,
  onSave,
  onUpdate,
  onDelete,
  onDismiss,
  fromParticipantId,
  toParticipantId,
  initialAmount,
  initialCurrency,
  participants = [],
  remindLabel,
  remindShareAnotherWay = false,
  onRemindPress,
  onRemindShareAnotherWay,
  groupName,
  noPayeeUpiIdNote,
  previewPayeeUpiId,
  previewUpiPhase,
  previewShowUpiAppPicker,
  previewInstalledUpiApps,
  previewForceDesktopWeb = false,
  previewUpiCopied = false,
  previewPresentIosActionSheet = false,
  previewUpiInlineCopied = false,
}) => {
  const isEditing = !!settlement;
  const isAdminMode = !!(fromParticipantId && toParticipantId);

  // If settling a specific balance, use that currency. Otherwise use default.
  // Note: The form currently does not allow changing currency, so it is effectively locked.
  const effectiveDefaultCurrency =
    settlement?.currency ||
    balance?.currency ||
    initialCurrency ||
    defaultCurrency ||
    getDefaultCurrency();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const chipSelectionTheme = useMemo(() => ({
    colors: {
      secondaryContainer: theme.colors.primaryContainer,
      onSecondaryContainer: theme.colors.onPrimaryContainer,
    },
  }), [theme.colors.primaryContainer, theme.colors.onPrimaryContainer]);

  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [date, setDate] = useState("");
  const [selectedFromParticipantId, setSelectedFromParticipantId] = useState<string>("");
  const [selectedToParticipantId, setSelectedToParticipantId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [amountError, setAmountError] = useState<string>("");
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [upiCopied, setUpiCopied] = useState(!!previewUpiCopied);
  const [upiInlineCopied, setUpiInlineCopied] = useState(
    !!previewUpiInlineCopied,
  );
  const [upiPhase, setUpiPhase] = useState<UpiPhase>(
    previewUpiPhase ?? "idle",
  );
  // Custom bottom sheet is web/Android only. iOS never mounts it open.
  const [showUpiAppPicker, setShowUpiAppPicker] = useState(
    !!previewShowUpiAppPicker && Platform.OS !== "ios",
  );
  const [installedUpiApps, setInstalledUpiApps] = useState<UpiAppDefinition[]>(
    previewInstalledUpiApps ?? [],
  );
  const [upiAppsLoading, setUpiAppsLoading] = useState(false);
  const launchedUpiRef = useRef(false);
  const upiCopiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const upiInlineCopiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const iosActionSheetPreviewPresentedRef = useRef(false);

  // Determine settlement direction
  const isPaying = useMemo(() => {
    if (balance) {
      // Negative balance means you owe them, so you're paying
      return balance.amount < 0;
    }
    // For manual entry, we'll assume user is paying (from_user_id = currentUserId)
    return true;
  }, [balance]);

  // Owes-you create only: secondary Remind under primary. You-owe / edit: never.
  const showRemind = !isEditing && !isPaying && !!onRemindPress;

  const isInrSettle = effectiveDefaultCurrency.toUpperCase() === "INR";
  const webUserAgent =
    Platform.OS === "web" && typeof navigator !== "undefined"
      ? navigator.userAgent
      : undefined;
  // Design preview: default to mobile Pay via UPI CTA; only
  // previewForceDesktopWeb opts into QR + Copy (desktop web).
  const inUpiDesignPreview = previewPayeeUpiId !== undefined;
  const desktopWebUpi = previewForceDesktopWeb
    ? true
    : inUpiDesignPreview
      ? false
      : isDesktopWebUpiSurface(Platform.OS, webUserAgent);
  const iosUpiPicker = previewShowUpiAppPicker
    ? true
    : inUpiDesignPreview
      ? false
      : needsUpiAppPicker(Platform.OS);

  const payeeUserId = useMemo(() => {
    if (isEditing || !isPaying) return null;
    if (balance?.user_id) return balance.user_id;
    const targetParticipantId = toParticipantId || selectedToParticipantId;
    if (!targetParticipantId) return null;
    const member = groupMembers.find(
      (m) => m.participant_id === targetParticipantId,
    );
    if (member?.user_id) return member.user_id;
    const person = participants.find((p) => p.id === targetParticipantId);
    return person?.user_id || null;
  }, [
    isEditing,
    isPaying,
    balance?.user_id,
    toParticipantId,
    selectedToParticipantId,
    groupMembers,
    participants,
  ]);

  const shouldFetchPayeeUpi =
    previewPayeeUpiId === undefined &&
    visible &&
    isInrSettle &&
    !!payeeUserId;
  const payeeProfilesQuery = useUserProfiles(
    shouldFetchPayeeUpi && payeeUserId ? [payeeUserId] : [],
  );
  const payeeUpiId = useMemo(() => {
    if (previewPayeeUpiId !== undefined) {
      return normalizeUpiId(previewPayeeUpiId);
    }
    if (!payeeUserId) return null;
    return normalizeUpiId(
      payeeProfilesQuery.data.get(payeeUserId)?.upi_id ?? null,
    );
  }, [previewPayeeUpiId, payeeUserId, payeeProfilesQuery.data]);

  // #730: narrow windows stack the desktop QR above the UPI ID block.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const stackUpiQr = shouldStackUpiQr(windowWidth, fontScale);

  const payeeDisplayName = useMemo(() => {
    if (balance) {
      return settlementCounterpartyDisplayName(balance, participants);
    }
    const targetParticipantId = toParticipantId || selectedToParticipantId;
    const member = groupMembers.find(
      (m) => m.participant_id === targetParticipantId,
    );
    if (member) return settleModalPersonName(member);
    const person = participants.find((p) => p.id === targetParticipantId);
    if (person) return settleModalPersonName(person);
    return "Member";
  }, [
    balance,
    participants,
    toParticipantId,
    selectedToParticipantId,
    groupMembers,
  ]);

  const effectiveUpiPhase = previewUpiPhase ?? upiPhase;
  const showUpiSkeleton =
    !isEditing &&
    isPaying &&
    isInrSettle &&
    !!payeeUserId &&
    previewPayeeUpiId === undefined &&
    payeeProfilesQuery.isLoading;
  const showPayViaUpi =
    !isEditing &&
    isPaying &&
    isInrSettle &&
    !!payeeUpiId &&
    effectiveUpiPhase !== "confirm";
  // Only once the lookup has answered "none": never while loading or failed.
  const showNoPayeeUpiIdNote =
    !!noPayeeUpiIdNote &&
    !isEditing &&
    isPaying &&
    shouldFetchPayeeUpi &&
    !payeeProfilesQuery.isLoading &&
    !payeeProfilesQuery.error &&
    !payeeUpiId;
  const showingConfirm =
    !isEditing && isPaying && isInrSettle && effectiveUpiPhase === "confirm";

  const upiPayInput = useMemo((): UpiPayUriInput | null => {
    if (!payeeUpiId) return null;
    const amountNum = parseShareAmountInput(amount);
    if (amountNum == null || amountNum <= 0) return null;
    return {
      vpa: payeeUpiId,
      payeeName: payeeDisplayName,
      amount: amountNum,
      groupName: groupName || "group",
    };
  }, [payeeUpiId, amount, payeeDisplayName, groupName]);

  const desktopUpiUri = useMemo(() => {
    if (!desktopWebUpi || !upiPayInput) return null;
    try {
      return buildUpiPayUri(upiPayInput);
    } catch {
      return null;
    }
  }, [desktopWebUpi, upiPayInput]);

  const confirmAmountLabel = useMemo(() => {
    const amountNum = parseShareAmountInput(amount);
    if (amountNum == null) {
      return formatShareCurrency(0, effectiveDefaultCurrency);
    }
    return formatShareCurrency(amountNum, effectiveDefaultCurrency);
  }, [amount, effectiveDefaultCurrency]);

  useEffect(() => {
    if (!visible) {
      if (upiCopiedTimeoutRef.current) {
        clearTimeout(upiCopiedTimeoutRef.current);
        upiCopiedTimeoutRef.current = null;
      }
      if (upiInlineCopiedTimeoutRef.current) {
        clearTimeout(upiInlineCopiedTimeoutRef.current);
        upiInlineCopiedTimeoutRef.current = null;
      }
      setUpiCopied(false);
      setUpiInlineCopied(false);
      setUpiPhase("idle");
      setShowUpiAppPicker(false);
      setInstalledUpiApps([]);
      launchedUpiRef.current = false;
      iosActionSheetPreviewPresentedRef.current = false;
    }
  }, [visible]);

  useEffect(() => {
    // Never open the custom sheet on iOS, even in Design preview.
    if (previewShowUpiAppPicker && Platform.OS !== "ios") {
      setShowUpiAppPicker(true);
      if (previewInstalledUpiApps) {
        setInstalledUpiApps(previewInstalledUpiApps);
        setUpiAppsLoading(false);
      }
    }
  }, [previewShowUpiAppPicker, previewInstalledUpiApps]);

  useEffect(() => {
    if (previewUpiCopied) setUpiCopied(true);
  }, [previewUpiCopied]);

  useEffect(() => {
    if (previewUpiInlineCopied) setUpiInlineCopied(true);
  }, [previewUpiInlineCopied]);

  useEffect(() => {
    return () => {
      if (upiCopiedTimeoutRef.current) {
        clearTimeout(upiCopiedTimeoutRef.current);
      }
      if (upiInlineCopiedTimeoutRef.current) {
        clearTimeout(upiInlineCopiedTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (upiPhase !== "awaiting_return") return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active" && launchedUpiRef.current) {
        launchedUpiRef.current = false;
        setUpiPhase("confirm");
      }
    });
    return () => sub.remove();
  }, [upiPhase]);

  const flashButtonCopied = () => {
    setUpiCopied(true);
    if (upiCopiedTimeoutRef.current) {
      clearTimeout(upiCopiedTimeoutRef.current);
      upiCopiedTimeoutRef.current = null;
    }
    if (!previewUpiCopied) {
      upiCopiedTimeoutRef.current = setTimeout(() => {
        setUpiCopied(false);
        upiCopiedTimeoutRef.current = null;
      }, 2000);
    }
  };

  const flashInlineCopied = () => {
    setUpiInlineCopied(true);
    if (upiInlineCopiedTimeoutRef.current) {
      clearTimeout(upiInlineCopiedTimeoutRef.current);
      upiInlineCopiedTimeoutRef.current = null;
    }
    if (!previewUpiInlineCopied) {
      upiInlineCopiedTimeoutRef.current = setTimeout(() => {
        setUpiInlineCopied(false);
        upiInlineCopiedTimeoutRef.current = null;
      }, 2000);
    }
  };

  const copyPayeeUpiId = (confirm: "inline" | "button" = "button") => {
    if (!payeeUpiId) return;
    Clipboard.setString(payeeUpiId);
    if (confirm === "inline") {
      flashInlineCopied();
    } else {
      flashButtonCopied();
    }
    captureIdentifiedAnalyticsEvent(
      currentUserId,
      ANALYTICS_EVENTS.UPI_PAY_TAPPED,
      {
        currency: "INR",
        platform: Platform.OS,
        mode: "copy",
        group_id: groupId,
      },
    );
  };

  const launchUpiUri = async (uri: string, mode: string) => {
    captureIdentifiedAnalyticsEvent(
      currentUserId,
      ANALYTICS_EVENTS.UPI_PAY_TAPPED,
      {
        currency: "INR",
        platform: Platform.OS,
        mode,
        group_id: groupId,
      },
    );
    launchedUpiRef.current = true;
    setUpiPhase("awaiting_return");
    try {
      await Linking.openURL(uri);
    } catch {
      launchedUpiRef.current = false;
      setUpiPhase("idle");
      Alert.alert(
        "Could not open UPI",
        "Open your UPI app and pay manually, then come back to record it.",
      );
    }
  };

  const launchGenericUpi = async () => {
    if (!upiPayInput) {
      setAmountError("Please enter a valid amount greater than 0");
      return;
    }
    try {
      await launchUpiUri(buildUpiPayUri(upiPayInput), "deep_link");
    } catch {
      setAmountError("Please enter a valid amount greater than 0");
    }
  };

  const launchUpiApp = async (app: UpiAppDefinition) => {
    if (!upiPayInput) {
      setAmountError("Please enter a valid amount greater than 0");
      return;
    }
    setShowUpiAppPicker(false);
    try {
      await launchUpiUri(buildUpiAppPayUri(app, upiPayInput), `app_${app.id}`);
    } catch {
      setAmountError("Please enter a valid amount greater than 0");
    }
  };

  const presentUpiAppPicker = async (appsOverride?: UpiAppDefinition[]) => {
    setUpiAppsLoading(true);
    let apps: UpiAppDefinition[] = [];
    try {
      apps = appsOverride
        ? [...appsOverride]
        : previewInstalledUpiApps
          ? [...previewInstalledUpiApps]
          : await detectInstalledUpiApps();
      setInstalledUpiApps(apps);
    } finally {
      setUpiAppsLoading(false);
    }

    // iOS: native ActionSheet when any UPI app is installed; otherwise copy
    // immediately with inline confirmation. Never open the custom sheet.
    if (Platform.OS === "ios") {
      if (apps.length === 0) {
        copyPayeeUpiId("inline");
        return;
      }
      const options = [
        ...apps.map((app) => app.label),
        COPY_UPI_ID_LABEL,
        "Cancel",
      ];
      const cancelButtonIndex = options.length - 1;
      const copyButtonIndex = options.length - 2;
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: "Pay with",
          options,
          cancelButtonIndex,
        },
        (buttonIndex) => {
          if (buttonIndex === undefined || buttonIndex === cancelButtonIndex) {
            return;
          }
          if (buttonIndex === copyButtonIndex) {
            copyPayeeUpiId("inline");
            return;
          }
          const app = apps[buttonIndex];
          if (app) void launchUpiApp(app);
        },
      );
      return;
    }

    // Web / Android Design preview: in-app bottom sheet.
    setShowUpiAppPicker(true);
  };

  const handlePayViaUpi = async () => {
    if (!payeeUpiId) return;
    const amountNum = parseShareAmountInput(amount);
    if (amountNum == null || amountNum <= 0) {
      setAmountError("Please enter a valid amount greater than 0");
      return;
    }
    if (desktopWebUpi) {
      copyPayeeUpiId("button");
      return;
    }
    if (iosUpiPicker || Platform.OS === "ios") {
      await presentUpiAppPicker();
      return;
    }
    await launchGenericUpi();
  };

  useEffect(() => {
    if (
      !previewPresentIosActionSheet ||
      Platform.OS !== "ios" ||
      !visible ||
      iosActionSheetPreviewPresentedRef.current
    ) {
      return;
    }
    iosActionSheetPreviewPresentedRef.current = true;
    void presentUpiAppPicker(
      previewInstalledUpiApps?.length
        ? previewInstalledUpiApps
        : undefined,
    );
    // presentUpiAppPicker closes over latest payee/amount; preview mounts once.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Design preview one-shot
  }, [previewPresentIosActionSheet, visible, previewInstalledUpiApps]);

  // Determine fixed payer/receiver display names
  const adminPayer = useMemo(() => {
     if (!fromParticipantId) return null;
     return groupMembers.find(m => m.participant_id === fromParticipantId);
  }, [fromParticipantId, groupMembers]);

  const adminReceiver = useMemo(() => {
     if (!toParticipantId) return null;
     return groupMembers.find(m => m.participant_id === toParticipantId);
  }, [toParticipantId, groupMembers]);

  // Get available users to settle with (excluding current user)
  const availableUsers = useMemo(() => {
    return groupMembers.filter((m) => m.user_id !== currentUserId);
  }, [groupMembers, currentUserId]);

  const shortNameRoster = useMemo(() => {
    const byId = new Map<string, ShortNameParticipant>();
    const put = (person: ShortNameParticipant) => {
      if (!person.id) return;
      const current = byId.get(person.id);
      if (!current) {
        byId.set(person.id, person);
        return;
      }
      const currentName = current.full_name?.trim() ?? "";
      const nextName = person.full_name?.trim() ?? "";
      const currentEmail = current.email?.includes("@") ? current.email : null;
      byId.set(person.id, {
        id: person.id,
        user_id: current.user_id || person.user_id,
        full_name: currentName && currentName.toLowerCase() !== "you"
          ? current.full_name
          : (nextName || current.full_name),
        email: currentEmail ?? person.email ?? current.email,
      });
    };
    for (const person of participants) {
      put({
        id: person.id,
        user_id: person.user_id,
        full_name: person.full_name,
        email: person.email,
      });
    }
    for (const member of groupMembers) {
      if (!member.participant_id) continue;
      put({
        id: member.participant_id,
        user_id: member.user_id,
        full_name: member.full_name,
        email: member.email,
      });
    }
    return [...byId.values()];
  }, [groupMembers, participants]);

  const shortNames = useMemo(
    () => disambiguatedShortNames(shortNameRoster, currentUserId),
    [shortNameRoster, currentUserId],
  );

  const editableParticipants = useMemo(() => {
    return shortNameRoster.map((item) => ({
      ...item,
      label: formatParticipantLabel(item, shortNames, currentUserId),
    }));
  }, [currentUserId, shortNameRoster, shortNames]);

  const availableUserList = useMemo(() => {
    return availableUsers.map((member) => ({
      id: member.participant_id || member.user_id || "",
      user_id: member.user_id,
      full_name: member.full_name,
      email: member.email,
      participant_id: member.participant_id,
    }));
  }, [availableUsers]);

  const formatAvailableUserLabel = (member: { id: string; user_id?: string | null; full_name?: string | null; email?: string | null }) => {
    return formatParticipantLabel(member, shortNames, currentUserId);
  };

  const shortLabel = (id: string | null | undefined, fallback: string): string => {
    if (!id) return fallback;
    const label = shortNames.get(id);
    if (label && label !== "You") return label;
    return fallback;
  };

  // Initialize form when modal becomes visible
  useEffect(() => {
    if (!visible) {
      setAmount("");
      setNotes("");
      setDate("");
      setSelectedFromParticipantId("");
      setSelectedToParticipantId("");
      setAmountError("");
      setShowDatePicker(false);
      setShowDeleteConfirm(false);
      setUpiPhase("idle");
      setShowUpiAppPicker(false);
      setUpiCopied(false);
      setUpiInlineCopied(false);
      launchedUpiRef.current = false;
      return;
    }

    // If editing, pre-fill from settlement
    if (settlement) {
      setAmount(
        formatShareAmountInput(
          settlement.amount,
          settlement.currency || effectiveDefaultCurrency,
        ),
      );
      setNotes(settlement.notes || "");
      setDate(toDateInputValue(settlement.created_at));
      setSelectedFromParticipantId(settlement.from_participant_id || "");
      setSelectedToParticipantId(settlement.to_participant_id || "");
    }
    // Pre-fill based on balance if provided
    else if (balance) {
      const member = groupMembers.find(m => m.user_id === balance.user_id);
      // For invited users, balance.user_id IS the participant_id
      setSelectedToParticipantId(balance.participant_id || member?.participant_id || balance.user_id);
      // Prefill whole amounts without .00, with grouping (matches share/remind copy)
      setAmount(
        formatShareAmountInput(
          Math.abs(balance.amount),
          balance.currency || effectiveDefaultCurrency,
        ),
      );
      setDate(toDateInputValue(null));
    } else if (isAdminMode) {
      if (initialAmount) {
        setAmount(
          formatShareAmountInput(initialAmount, effectiveDefaultCurrency),
        );
      }
      setSelectedFromParticipantId(fromParticipantId || "");
      setSelectedToParticipantId(toParticipantId || "");
      setDate(toDateInputValue(null));
    } else if (availableUsers.length > 0) {
      // Default to first available user
      setSelectedToParticipantId(availableUsers[0].participant_id || "");
      setDate(toDateInputValue(null));
    } else {
      setDate(toDateInputValue(null));
    }
  }, [
    visible,
    balance,
    settlement,
    availableUsers,
    currentUserId,
    isAdminMode,
    initialAmount,
    fromParticipantId,
    toParticipantId,
    groupMembers,
    effectiveDefaultCurrency,
  ]);

  const validateForm = (): boolean => {
    let isValid = true;

    // Validate amount (commas from share-style prefill are allowed)
    const amountNum = parseShareAmountInput(amount);
    if (amountNum == null || amountNum <= 0) {
      setAmountError("Please enter a valid amount greater than 0");
      isValid = false;
    } else {
      setAmountError("");
    }

    // Validate participant selection (for manual entry)
    if (!balance && !settlement && !isAdminMode && !selectedToParticipantId) {
      isValid = false;
    }

    if (isEditing) {
      if (!selectedFromParticipantId || !selectedToParticipantId) {
        isValid = false;
      } else if (selectedFromParticipantId === selectedToParticipantId) {
        Alert.alert("Error", "Payer and receiver must be different people");
        isValid = false;
      }
    }

    return isValid;
  };

  const handleSave = async () => {
    if (!validateForm()) {
      return;
    }

    const amountNum = parseShareAmountInput(amount);
    if (amountNum == null || amountNum <= 0) {
      return;
    }

    try {
      setLoading(true);

      // If editing, call onUpdate
      if (isEditing && settlement) {
        if (!onUpdate) {
          Alert.alert("Error", "Unable to update this settlement right now");
          return;
        }
        await onUpdate({
          id: settlement.id,
          group_id: settlement.group_id || groupId,
          amount: amountNum,
          currency: effectiveDefaultCurrency,
          notes: notes.trim() || undefined,
          from_participant_id: selectedFromParticipantId || undefined,
          to_participant_id: selectedToParticipantId || undefined,
          date: date || undefined,
        });
      } else if (isAdminMode) {
            // Explicit mode
            if (!fromParticipantId || !toParticipantId) return; // Should likely alert
            
            await onSave({
              group_id: groupId,
              from_participant_id: fromParticipantId,
              to_participant_id: toParticipantId,
              amount: amountNum,
              currency: effectiveDefaultCurrency,
              notes: notes.trim() || undefined,
            });
            
        } else {
             // Standard "Me vs Them" mode
             // Determine the current user's participant ID
            const currentMember = groupMembers.find(m => m.user_id === currentUserId);
            const currentParticipantId = currentMember?.participant_id;

            if (!currentParticipantId) {
            Alert.alert("Error", "Unable to identify your participant record in this group");
            return;
            }

            // Determine the other participant ID
            let otherParticipantId: string;
            if (balance) {
            const member = groupMembers.find(m => m.user_id === balance.user_id);
            // Prioritize the member's participant_id if found (since balance.participant_id might be the user_id)
            otherParticipantId = member?.participant_id || balance.participant_id || balance.user_id;
            } else if (selectedToParticipantId) {
            otherParticipantId = selectedToParticipantId;
            } else {
            Alert.alert("Error", "Please select a member to settle with");
            return;
            }

            if (!otherParticipantId) {
            Alert.alert("Error", "Selected member does not have a valid participant record");
            return;
            }

            // Determine from_participant_id and to_participant_id
            const fromId = isPaying ? currentParticipantId : otherParticipantId;
            const toId = isPaying ? otherParticipantId : currentParticipantId;

            await onSave({
            group_id: groupId,
            from_participant_id: fromId,
            to_participant_id: toId,
            amount: amountNum,
            currency: effectiveDefaultCurrency,
            notes: notes.trim() || undefined,
            });
        }


      // Reset form
      setAmount("");
      setNotes("");
      setDate("");
      setSelectedFromParticipantId("");
      setSelectedToParticipantId("");
      setAmountError("");
    } catch (error) {
      if (isSettlementMembershipError(error)) onDismiss();
      Alert.alert("Error", getUserFriendlyErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  const performDelete = async () => {
    if (!onDelete || !settlement) return;
    setShowDeleteConfirm(false);
    setLoading(true);
    try {
      await onDelete();
    } catch (error) {
      Alert.alert("Error", getUserFriendlyErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = () => {
    if (!onDelete || !settlement || loading) return;

    if (Platform.OS === "web") {
      setShowDeleteConfirm(true);
      return;
    }

    Alert.alert(
      "Delete Settlement",
      "Are you sure you want to delete this settlement? Balances will be recalculated. This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void performDelete();
          },
        },
      ]
    );
  };

  const getParticipantDisplayName = (participantId: string): string => {
    const participant = participants.find((p: Participant) => p.id === participantId);
    const member = groupMembers.find((m) => m.participant_id === participantId);
    const fallback = participant
      ? settleModalPersonName(participant)
      : member
        ? settleModalPersonName(member)
        : `Member ${participantId.substring(0, 8)}`;
    return shortLabel(participantId, fallback);
  };

  const reformatAmountOnBlur = () => {
    const parsed = parseShareAmountInput(amount);
    if (parsed == null) return;
    setAmount(formatShareAmountInput(parsed, effectiveDefaultCurrency));
  };

  const headerFromId = isEditing
    ? selectedFromParticipantId
    : isAdminMode
    ? fromParticipantId
    : undefined;
  const headerToId = isEditing
    ? selectedToParticipantId
    : isAdminMode
    ? toParticipantId
    : undefined;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={onDismiss}
      presentationStyle="pageSheet"
      testID="settlement-form-modal"
    >
      <View
        style={[
          styles.rootContainer,
          { backgroundColor: theme.colors.background },
        ]}
      >
        <KeyboardAvoidingView
          style={[
            styles.container,
            { backgroundColor: theme.colors.background },
          ]}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          keyboardVerticalOffset={insets.top}
        >
          <Appbar.Header
            elevated={false}
            style={[
              styles.sheetHeader,
              { backgroundColor: theme.colors.background },
            ]}
            theme={{
              colors: {
                surface: theme.colors.background,
              },
            }}
          >
            <Pressable
              onPress={onDismiss}
              accessibilityRole="button"
              accessibilityLabel="Close settlement"
              testID="settlement-form-close"
              hitSlop={8}
              style={[
                styles.closePressable,
                Platform.OS === "web"
                  ? ({ outlineStyle: "none", outlineWidth: 0 } as object)
                  : null,
              ]}
            >
              <Icon source="close" size={24} color={theme.colors.onSurface} />
            </Pressable>
            <Appbar.Content title={isEditing ? "Edit settlement" : "Record settlement"} />
            {isEditing && onDelete ? (
              <Appbar.Action
                icon="delete-outline"
                onPress={handleDelete}
                iconColor={theme.colors.error}
                accessibilityLabel="Delete settlement"
                testID="delete-settlement-button"
              />
            ) : null}
          </Appbar.Header>

          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {!isEditing && !showPayViaUpi && !showingConfirm ? (
              <Text
                variant="bodyMedium"
                style={{
                  color: theme.colors.onSurfaceVariant,
                  marginBottom: 16,
                  paddingHorizontal: 4,
                }}
                testID="settle-outside-app-help"
              >
                {SETTLE_OUTSIDE_APP_HELP}
              </Text>
            ) : null}
            {showNoPayeeUpiIdNote ? (
              <Text
                variant="bodyMedium"
                style={{
                  color: theme.colors.onSurfaceVariant,
                  marginBottom: 16,
                  paddingHorizontal: 4,
                }}
                testID="settlement-no-upi-id-note"
              >
                {noPayeeUpiIdNote}
              </Text>
            ) : null}

            {/* Unified Settlement Header: Shows Who is Paying Who */}
            <View
              style={[
                styles.balanceInfo,
                { backgroundColor: theme.colors.surfaceVariant },
              ]}
            >
              <View style={{ width: "100%" }}>
                {(() => {
                  let fromName = "";
                  let toName = "";

                  if (isEditing && headerFromId && headerToId) {
                    const currentMember = groupMembers.find(m => m.user_id === currentUserId);
                    const currentParticipantId = currentMember?.participant_id;
                    
                    fromName =
                      headerFromId === currentParticipantId
                        ? settleModalYouLabel("from")
                        : getParticipantDisplayName(headerFromId);
                    toName =
                      headerToId === currentParticipantId
                        ? settleModalYouLabel("to")
                        : getParticipantDisplayName(headerToId);
                  } else if (isAdminMode) {
                    fromName = adminPayer?.participant_id
                      ? shortLabel(adminPayer.participant_id, settleModalPersonName(adminPayer))
                      : "Payer";
                    toName = adminReceiver?.participant_id
                      ? shortLabel(adminReceiver.participant_id, settleModalPersonName(adminReceiver))
                      : "Receiver";
                    if (adminPayer?.user_id === currentUserId) {
                      fromName = settleModalYouLabel("from");
                    }
                    if (adminReceiver?.user_id === currentUserId) {
                      toName = settleModalYouLabel("to");
                    }
                  } else if (balance) {
                    const typedName = settlementCounterpartyDisplayName(balance, participants);
                    const counterpartyId = balance.participant_id
                      || participants.find((person) => person.user_id && person.user_id === balance.user_id)?.id
                      || groupMembers.find((member) => member.user_id === balance.user_id)?.participant_id;
                    const counterparty = shortLabel(
                      counterpartyId,
                      typedName.split(/\s+/)[0] || typedName,
                    );
                    if (isPaying) {
                      fromName = settleModalYouLabel("from");
                      toName = counterparty;
                    } else {
                      fromName = counterparty;
                      toName = settleModalYouLabel("to");
                    }
                  } else if (selectedToParticipantId) {
                     // Manual entry
                     fromName = settleModalYouLabel("from");
                     const member = availableUsers.find(u => u.participant_id === selectedToParticipantId);
                     toName = member?.participant_id
                       ? shortLabel(member.participant_id, settleModalPersonName(member))
                       : "Member";
                  } else {
                    return (
                      <Text variant="titleMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                        Choose who paid whom
                      </Text>
                    );
                  }

                  const fromIsYou = fromName === settleModalYouLabel("from");
                  const toIsYou = toName === settleModalYouLabel("to");

                  // Single sentence — no presence suffix (that lives on the group row).
                  return (
                    <View
                      style={styles.paidHeaderRow}
                      testID="settlement-paid-header"
                    >
                      <Text
                        variant="titleMedium"
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={{
                          color: theme.colors.onSurface,
                          fontWeight: "bold",
                          flexShrink: fromIsYou ? 0 : 1,
                          flexGrow: 0,
                          minWidth: fromIsYou ? undefined : 0,
                        }}
                        testID="settlement-paid-from"
                      >
                        {fromName}
                      </Text>
                      <Text
                        variant="titleMedium"
                        style={{
                          color: theme.colors.onSurfaceVariant,
                          marginHorizontal: 8,
                          flexShrink: 0,
                          flexGrow: 0,
                        }}
                      >
                        paid
                      </Text>
                      <Text
                        variant="titleMedium"
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={{
                          color: theme.colors.onSurface,
                          fontWeight: "bold",
                          flexShrink: toIsYou ? 0 : 1,
                          flexGrow: 0,
                          minWidth: toIsYou ? undefined : 0,
                        }}
                        testID="settlement-paid-to"
                      >
                        {toName}
                      </Text>
                    </View>
                  );
                })()}
              </View>
              
              {(amount || isEditing || isAdminMode) && (
                <Text
                  variant="bodyMedium"
                  style={[
                    styles.balanceAmount,
                    { color: theme.colors.onSurfaceVariant, marginTop: 8 },
                  ]}
                  testID="settlement-header-amount"
                >
                  {formatShareCurrency(
                    parseShareAmountInput(amount) ||
                      initialAmount ||
                      settlement?.amount ||
                      0,
                    effectiveDefaultCurrency
                  )}
                </Text>
              )}
            </View>

            {isEditing ? (
              <>
                <View style={styles.section}>
                  <Text variant="labelLarge" style={styles.label}>
                    From (payer)
                  </Text>
                  <View style={styles.chipWrap}>
                    {editableParticipants.map((participant) => {
                      const isSelected = selectedFromParticipantId === participant.id;
                      return (
                        <Chip
                          key={`from-${participant.id}`}
                          selected={isSelected}
                          onPress={() => setSelectedFromParticipantId(participant.id)}
                          disabled={loading}
                          showSelectedCheck
                          style={[
                            styles.wrapChip,
                            !isSelected && { backgroundColor: theme.colors.surfaceVariant },
                          ]}
                          theme={chipSelectionTheme}
                          testID={`settlement-from-${participant.id}`}
                        >
                          {participant.label}
                        </Chip>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.section}>
                  <Text variant="labelLarge" style={styles.label}>
                    To (receiver)
                  </Text>
                  <View style={styles.chipWrap}>
                    {editableParticipants.map((participant) => {
                      const isSelected = selectedToParticipantId === participant.id;
                      return (
                        <Chip
                          key={`to-${participant.id}`}
                          selected={isSelected}
                          onPress={() => setSelectedToParticipantId(participant.id)}
                          disabled={loading}
                          showSelectedCheck
                          style={[
                            styles.wrapChip,
                            !isSelected && { backgroundColor: theme.colors.surfaceVariant },
                          ]}
                          theme={chipSelectionTheme}
                          testID={`settlement-to-${participant.id}`}
                        >
                          {participant.label}
                        </Chip>
                      );
                    })}
                  </View>
                </View>
              </>
            ) : null}

            {!isEditing && !balance && !isAdminMode && (
              <>
                <View style={styles.section}>
                  <Text variant="labelLarge" style={styles.label}>
                    From
                  </Text>
                  <TextInput
                    mode="outlined"
                    value="You"
                    accessibilityLabel="From (payer)"
                    editable={false}
                    right={<TextInput.Icon icon="account-outline" accessible={false} importantForAccessibility="no" />}
                    testID="settlement-from-you"
                  />
                </View>
                <View style={styles.section}>
                  <Text variant="labelLarge" style={styles.label}>
                    To
                  </Text>
                  <View style={styles.chipWrap}>
                    {availableUserList.map((member) => {
                      const isSelected = selectedToParticipantId === member.participant_id;
                      return (
                        <Chip
                          key={member.participant_id}
                          selected={isSelected}
                          onPress={() => setSelectedToParticipantId(member.participant_id || "")}
                          disabled={loading}
                          showSelectedCheck
                          style={[
                            styles.wrapChip,
                            !isSelected && { backgroundColor: theme.colors.surfaceVariant },
                          ]}
                          theme={chipSelectionTheme}
                          testID={`settlement-to-${member.participant_id}`}
                        >
                          {formatAvailableUserLabel(member)}
                        </Chip>
                      );
                    })}
                  </View>
                </View>
              </>
            )}

            {showingConfirm ? (
              <View
                style={styles.buttonContainer}
                testID="settlement-upi-confirm"
              >
                <Text
                  variant="titleMedium"
                  style={[
                    styles.confirmQuestion,
                    { color: theme.colors.onSurface },
                  ]}
                  testID="settlement-upi-confirm-question"
                >
                  {formatDidYouPayQuestion(payeeDisplayName, confirmAmountLabel)}
                </Text>
                <Button
                  mode="contained"
                  onPress={handleSave}
                  loading={loading}
                  disabled={loading || !amount}
                  style={[styles.saveButton, { borderRadius: 8 }]}
                  testID="settlement-upi-confirm-yes"
                  accessibilityLabel={YES_RECORD_IT_LABEL}
                >
                  {YES_RECORD_IT_LABEL}
                </Button>
                <Button
                  mode="text"
                  onPress={() => setUpiPhase("idle")}
                  disabled={loading}
                  style={styles.notYetButton}
                  testID="settlement-upi-confirm-not-yet"
                  accessibilityLabel={NOT_YET_LABEL}
                >
                  {NOT_YET_LABEL}
                </Button>
              </View>
            ) : (
              <>
            <View style={styles.section}>
              <TextInput
                label="Amount"
                value={amount}
                onChangeText={(text) => {
                  // Do not reformat per keystroke (cursor jump); commas stripped on parse/blur.
                  setAmount(text);
                  if (amountError) setAmountError("");
                }}
                onBlur={reformatAmountOnBlur}
                keyboardType="decimal-pad"
                error={!!amountError}
                mode="outlined"
                placeholder="$ 0.00"
                testID="settlement-amount-input"
                accessibilityHint={amountError || undefined}
                left={
                  <TextInput.Affix
                    text={getCurrencySymbol(effectiveDefaultCurrency)}
                  />
                }
              />
              {amountError ? (
                <Text
                  variant="bodySmall"
                  accessibilityLiveRegion="polite"
                  style={[styles.errorText, { color: theme.colors.error }]}
                >
                  {amountError}
                </Text>
              ) : null}
              {showPayViaUpi && payeeUpiId ? (
                <View style={styles.payeeUpiLineSlot} accessibilityLiveRegion="polite">
                  {upiInlineCopied ? (
                    <Text
                      variant="bodySmall"
                      style={[
                        styles.payeeUpiLine,
                        { color: theme.colors.onSurface, opacity: 1 },
                      ]}
                      testID="settlement-upi-copied-confirm"
                    >
                      {UPI_ID_COPIED_LABEL}
                    </Text>
                  ) : Platform.OS === "web" ? (
                    // #730 on web: one Text so screen readers read one item
                    // (react-native-web ignores `accessible` on a View). Text is
                    // exactly formatPayeeUpiLine; inside the ID the only break
                    // is the <wbr> before "@".
                    <Text
                      variant="bodySmall"
                      style={[
                        styles.payeeUpiLine,
                        { color: theme.colors.onSurface, opacity: 0.82 },
                        upiIdKeepPartsWholeWebStyle,
                      ]}
                      testID="settlement-payee-upi-line"
                    >
                      {formatPayeeUpiLine(payeeDisplayName, "")}
                      {upiIdWithBreakBeforeHandle(payeeUpiId, Platform.OS)}
                    </Text>
                  ) : (
                    // #730 on native: same words as formatPayeeUpiLine; the ID
                    // only breaks before "@" (large text on a narrow phone).
                    <View
                      style={styles.payeeUpiLineRow}
                      testID="settlement-payee-upi-line"
                      accessible
                      accessibilityLabel={formatPayeeUpiLine(payeeDisplayName, payeeUpiId)}
                    >
                      {payeeUpiLinePieces(payeeUpiLineParts(payeeDisplayName, payeeUpiId)).map((part, index) => (
                        <Text
                          key={index}
                          variant="bodySmall"
                          style={[
                            styles.payeeUpiLine,
                            styles.upiIdPart,
                            { color: theme.colors.onSurface, opacity: 0.82 },
                          ]}
                          testID={`settlement-payee-upi-line-part-${index}`}
                        >
                          {part}
                        </Text>
                      ))}
                    </View>
                  )}
                </View>
              ) : null}
            </View>

            {isEditing ? (
              <View style={styles.section}>
                <Text variant="labelLarge" style={styles.label}>
                  Date
                </Text>
                <Pressable
                  onPress={() => setShowDatePicker(true)}
                  testID="settlement-date-picker"
                  style={[
                    styles.dateButton,
                    {
                      borderColor: theme.colors.outline,
                      backgroundColor: theme.colors.surface,
                    },
                  ]}
                >
                  <Text variant="bodyLarge">{formatDateForDisplay(date)}</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.section}>
              <TextInput
                label="Note"
                value={notes}
                onChangeText={setNotes}
                mode="outlined"
                multiline
                numberOfLines={3}
                testID="settlement-notes-input"
              />
            </View>

            <View style={styles.buttonContainer}>
              {showUpiSkeleton ? (
                <SkeletonGroup
                  style={styles.upiSkeleton}
                  testID="settlement-upi-skeleton"
                >
                  <Skeleton width="100%" height={48} borderRadius={8} />
                </SkeletonGroup>
              ) : null}
              {showPayViaUpi && !desktopWebUpi ? (
                <Button
                  mode="contained"
                  onPress={() => {
                    void handlePayViaUpi();
                  }}
                  disabled={loading || !amount}
                  style={[styles.saveButton, { borderRadius: 8 }]}
                  icon="contactless-payment"
                  testID="settlement-pay-via-upi-button"
                  accessibilityLabel={PAY_VIA_UPI_LABEL}
                >
                  {PAY_VIA_UPI_LABEL}
                </Button>
              ) : null}
              {showPayViaUpi && desktopWebUpi ? (
                <View
                  style={[
                    styles.upiDesktopBlock,
                    stackUpiQr ? styles.upiDesktopBlockStacked : null,
                    { borderColor: theme.colors.outline },
                  ]}
                  testID="settlement-upi-desktop-copy"
                >
                  {desktopUpiUri ? (
                    stackUpiQr ? (
                      <View style={styles.upiQrStacked} testID="settlement-upi-qr-stacked">
                        <UpiQrCode value={desktopUpiUri} size={160} />
                      </View>
                    ) : (
                      <UpiQrCode value={desktopUpiUri} size={160} />
                    )
                  ) : null}
                  <View
                    style={stackUpiQr ? styles.upiDesktopCopyStacked : styles.upiDesktopCopy}
                  >
                    <Text
                      variant="labelLarge"
                      style={{ color: theme.colors.onSurfaceVariant }}
                    >
                      UPI ID
                    </Text>
                    {/* #730: one selectable string; on web it only ever breaks before "@". */}
                    <Text
                      variant="titleMedium"
                      selectable
                      style={[
                        { color: theme.colors.onSurface },
                        Platform.OS === "web" ? upiIdKeepPartsWholeWebStyle : null,
                      ]}
                      testID="settlement-upi-id-value"
                    >
                      {upiIdWithBreakBeforeHandle(payeeUpiId, Platform.OS)}
                    </Text>
                    <Button
                      mode="outlined"
                      compact
                      onPress={() => copyPayeeUpiId("button")}
                      disabled={loading}
                      style={{ borderRadius: 8, alignSelf: "flex-start", marginTop: 8 }}
                      testID="settlement-upi-copy-button"
                      accessibilityLabel={
                        upiCopied ? COPIED_UPI_LABEL : COPY_UPI_ID_LABEL
                      }
                    >
                      {upiCopied ? COPIED_UPI_LABEL : "Copy"}
                    </Button>
                  </View>
                </View>
              ) : null}
              {showPayViaUpi && desktopWebUpi ? (
                // #731: on the QR surface Record is the only action, so it is the
                // same filled primary button as the no-UPI form.
                <Button
                  mode="contained"
                  onPress={handleSave}
                  loading={loading}
                  disabled={
                    loading ||
                    !amount ||
                    (!isEditing && !isAdminMode && !selectedToParticipantId && !balance)
                  }
                  style={[styles.saveButton, { borderRadius: 8 }]}
                  icon="arrow-right"
                  contentStyle={{ flexDirection: "row-reverse" }}
                  testID="settlement-save-button"
                  accessibilityLabel={RECORD_SETTLEMENT_LABEL}
                >
                  {RECORD_SETTLEMENT_LABEL}
                </Button>
              ) : showPayViaUpi ? (
                // Mobile Pay via UPI: "Pay via UPI" is the primary; Record stays quiet.
                <Button
                  mode="text"
                  onPress={handleSave}
                  loading={loading}
                  disabled={
                    loading ||
                    !amount ||
                    (!isEditing && !isAdminMode && !selectedToParticipantId && !balance)
                  }
                  style={styles.quietRecordButton}
                  testID="settlement-save-button"
                  accessibilityLabel={RECORD_SETTLEMENT_LABEL}
                >
                  {RECORD_SETTLEMENT_LABEL}
                </Button>
              ) : (
                <Button
                  mode="contained"
                  onPress={handleSave}
                  loading={loading}
                  disabled={
                    loading ||
                    !amount ||
                    (!isEditing && !isAdminMode && !selectedToParticipantId && !balance) ||
                    (isEditing &&
                      (!selectedFromParticipantId || !selectedToParticipantId))
                  }
                  style={[styles.saveButton, { borderRadius: 8 }]}
                  icon={isEditing ? undefined : "arrow-right"}
                  contentStyle={
                    isEditing ? undefined : { flexDirection: "row-reverse" }
                  }
                  testID="settlement-save-button"
                >
                  {isEditing ? UPDATE_SETTLEMENT_LABEL : RECORD_SETTLEMENT_LABEL}
                </Button>
              )}
              {showRemind ? (
                <View style={styles.remindBlock}>
                  <Button
                    mode="text"
                    icon="share-variant"
                    compact
                    testID="settlement-remind-button"
                    accessibilityLabel={remindLabel || "Remind"}
                    accessibilityHint={
                      remindShareAnotherWay && onRemindShareAnotherWay
                        ? "Long press to share another way"
                        : undefined
                    }
                    onPress={onRemindPress}
                    onLongPress={
                      remindShareAnotherWay && onRemindShareAnotherWay
                        ? onRemindShareAnotherWay
                        : undefined
                    }
                    delayLongPress={350}
                    disabled={loading}
                    style={styles.remindButton}
                  >
                    {remindLabel || "Remind"}
                  </Button>
                  {remindShareAnotherWay && onRemindShareAnotherWay ? (
                    <Button
                      mode="text"
                      compact
                      testID="settlement-remind-share-another-way"
                      accessibilityLabel="Share another way"
                      onPress={onRemindShareAnotherWay}
                      disabled={loading}
                      style={styles.shareAnotherWayButton}
                      labelStyle={{ fontSize: 12 }}
                    >
                      Share another way
                    </Button>
                  ) : null}
                </View>
              ) : null}
              <Button
                mode="outlined"
                onPress={onDismiss}
                disabled={loading}
                style={styles.cancelButton}
              >
                Cancel
              </Button>
            </View>
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>

        {showDatePicker && Platform.OS === "ios" && (
          <Modal visible={showDatePicker} transparent animationType="slide">
            <View style={styles.datePickerOverlay}>
              <View
                style={[
                  styles.datePickerModal,
                  { backgroundColor: theme.colors.surface },
                ]}
              >
                <View style={styles.datePickerHeader}>
                  <Button onPress={() => setShowDatePicker(false)}>Done</Button>
                </View>
                <DateTimePicker
                  value={date ? new Date(`${date}T00:00:00`) : new Date()}
                  mode="date"
                  display="spinner"
                  onChange={(_event, selectedDate) => {
                    if (selectedDate) {
                      setDate(selectedDate.toISOString().split("T")[0]);
                    }
                  }}
                />
              </View>
            </View>
          </Modal>
        )}

        {showDatePicker && Platform.OS === "android" && (
          <DateTimePicker
            value={date ? new Date(`${date}T00:00:00`) : new Date()}
            mode="date"
            display="default"
            onChange={(event, selectedDate) => {
              setShowDatePicker(false);
              if (event.type === "set" && selectedDate) {
                setDate(selectedDate.toISOString().split("T")[0]);
              }
            }}
          />
        )}

        {showDatePicker && Platform.OS === "web" && (
          <Modal visible={showDatePicker} transparent animationType="slide">
            <View style={styles.datePickerOverlay}>
              <View
                style={[
                  styles.datePickerModal,
                  { backgroundColor: theme.colors.surface },
                ]}
              >
                <View style={styles.datePickerHeader}>
                  <Button onPress={() => setShowDatePicker(false)}>Done</Button>
                </View>
                <DateTimePicker
                  value={date ? new Date(`${date}T00:00:00`) : new Date()}
                  mode="date"
                  display="default"
                  onChange={(_event, selectedDate) => {
                    if (selectedDate) {
                      setDate(selectedDate.toISOString().split("T")[0]);
                    }
                  }}
                />
              </View>
            </View>
          </Modal>
        )}

        {/* Bottom sheet for web / Android Design preview only. iOS always uses
            ActionSheetIOS (or silent copy when no apps) and never this sheet. */}
        <Modal
          visible={showUpiAppPicker && Platform.OS !== "ios"}
          transparent
          animationType="slide"
          onRequestClose={() => setShowUpiAppPicker(false)}
        >
          <View style={styles.upiPickerOverlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => setShowUpiAppPicker(false)}
              accessibilityRole="button"
              accessibilityLabel="Dismiss Pay with"
            />
            <View
              style={[
                styles.upiPickerSheet,
                {
                  backgroundColor: theme.colors.surface,
                  paddingBottom: Math.max(insets.bottom, 16),
                },
              ]}
              testID="settlement-upi-app-picker"
            >
              <Text
                variant="titleMedium"
                style={[styles.upiPickerTitle, { color: theme.colors.onSurface }]}
              >
                Pay with
              </Text>
              {upiAppsLoading ? (
                <SkeletonGroup testID="settlement-upi-apps-skeleton">
                  <Skeleton width="100%" height={44} borderRadius={8} />
                  <View style={{ height: 8 }} />
                  <Skeleton width="100%" height={44} borderRadius={8} />
                </SkeletonGroup>
              ) : (
                installedUpiApps.map((app) => (
                  <Button
                    key={app.id}
                    mode="outlined"
                    onPress={() => {
                      void launchUpiApp(app);
                    }}
                    style={styles.upiAppRow}
                    testID={`settlement-upi-app-${app.id}`}
                  >
                    {app.label}
                  </Button>
                ))
              )}
              <Button
                mode="outlined"
                onPress={() => copyPayeeUpiId("button")}
                style={styles.upiAppRow}
                testID="settlement-upi-picker-copy"
                accessibilityLabel={
                  upiCopied ? COPIED_UPI_LABEL : COPY_UPI_ID_LABEL
                }
              >
                {upiCopied ? COPIED_UPI_LABEL : COPY_UPI_ID_LABEL}
              </Button>
              <Button
                mode="text"
                onPress={() => setShowUpiAppPicker(false)}
                style={{ marginTop: 4 }}
                testID="settlement-upi-picker-cancel"
              >
                Cancel
              </Button>
            </View>
          </View>
        </Modal>

        <Portal>
          <Dialog
            visible={showDeleteConfirm}
            onDismiss={() => setShowDeleteConfirm(false)}
            testID="delete-settlement-confirm-dialog"
          >
            <Dialog.Title>Delete Settlement</Dialog.Title>
            <Dialog.Content>
              <Text variant="bodyMedium">
                Are you sure you want to delete this settlement? Balances will be
                recalculated. This cannot be undone.
              </Text>
            </Dialog.Content>
            <Dialog.Actions>
              <Button
                onPress={() => setShowDeleteConfirm(false)}
                disabled={loading}
              >
                Cancel
              </Button>
              <Button
                onPress={() => {
                  void performDelete();
                }}
                mode="contained"
                buttonColor={theme.colors.error}
                textColor={theme.colors.onError}
                loading={loading}
                disabled={loading}
                testID="confirm-delete-settlement-button"
              >
                Delete
              </Button>
            </Dialog.Actions>
          </Dialog>
        </Portal>
      </View>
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
    backgroundColor: "transparent",
  },
  sheetHeader: {
    width: "100%",
    elevation: 0,
    shadowOpacity: 0,
  },
  closePressable: {
    width: 44,
    height: 44,
    marginLeft: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  balanceInfo: {
    padding: 16,
    borderRadius: 8,
    marginBottom: 24,
    alignItems: "center",
  },
  paidHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "nowrap",
    width: "100%",
  },
  balanceText: {
    fontWeight: "600",
    marginBottom: 4,
  },
  balanceAmount: {
    // color removed, set via theme
  },
  section: {
    marginBottom: 24,
  },
  label: {
    marginBottom: 8,
    fontWeight: "600",
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  wrapChip: {
    marginBottom: 4,
  },
  userPicker: {
    marginTop: 8,
  },
  userButton: {
    marginRight: 8,
  },
  errorText: {
    marginTop: 4,
  },
  buttonContainer: {
    marginTop: 8,
    marginBottom: 24,
  },
  saveButton: {
    marginBottom: 4,
  },
  upiSkeleton: {
    marginBottom: 8,
  },
  payeeUpiLineSlot: {
    marginTop: 8,
    minHeight: 20,
    justifyContent: "center",
  },
  payeeUpiLine: {
    // color/opacity set inline
  },
  /** Prefix, local part and "@handle" wrap as whole pieces (#730). */
  payeeUpiLineRow: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  upiDesktopBlock: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 8,
  },
  /** Narrow screens (#730): QR on top, the UPI ID block full width below. */
  upiDesktopBlockStacked: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 12,
  },
  upiQrStacked: {
    alignSelf: "center",
  },
  upiDesktopCopy: {
    flex: 1,
    gap: 2,
  },
  upiDesktopCopyStacked: {
    alignSelf: "stretch",
    gap: 2,
  },
  /**
   * Native payee line pieces may shrink to the row width. A single piece wider
   * than the whole line can still break inside itself (extreme IDs only).
   */
  upiIdPart: {
    flexShrink: 1,
    minWidth: 0,
  },
  quietRecordButton: {
    alignSelf: "center",
    marginBottom: 4,
  },
  confirmQuestion: {
    textAlign: "center",
    fontWeight: "600",
    marginBottom: 16,
  },
  notYetButton: {
    alignSelf: "center",
    marginBottom: 4,
  },
  upiAppRow: {
    marginBottom: 8,
    borderRadius: 8,
  },
  upiPickerOverlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  upiPickerSheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 20,
    paddingTop: 20,
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
  },
  upiPickerTitle: {
    fontWeight: "700",
    marginBottom: 16,
    textAlign: "center",
  },
  remindBlock: {
    alignItems: "center",
    marginBottom: 4,
  },
  remindButton: {
    alignSelf: "center",
  },
  shareAnotherWayButton: {
    alignSelf: "center",
    marginTop: -4,
  },
  cancelButton: {
    marginTop: 4,
  },
  dateButton: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  datePickerOverlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  datePickerModal: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 24,
  },
  datePickerHeader: {
    alignItems: "flex-end",
    paddingHorizontal: 8,
    paddingTop: 8,
  },
});
