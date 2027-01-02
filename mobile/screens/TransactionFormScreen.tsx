import AsyncStorage from "@react-native-async-storage/async-storage";
import DateTimePicker from "@react-native-community/datetimepicker";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import {
    AccessibilityInfo,
    type LayoutChangeEvent,
    BackHandler,
    FlatList,
    InputAccessoryView,
    Keyboard,
    Modal,
    Platform,
    Pressable,
    TextInput as RNTextInput,
    ScrollView,
    type ScrollViewInstance,
    StyleSheet,
    type TextInputInstance,
    TouchableOpacity,
    View,
    useWindowDimensions,
} from "react-native";
import {
    Appbar,
    Button,
    Card,
    Chip,
    Divider,
    Icon,
    IconButton,
    Searchbar,
    Surface,
    Text,
    TextInput,
    useTheme,
} from "react-native-paper";
import {
    SafeAreaView,
    useSafeAreaInsets,
} from "react-native-safe-area-context";
import { ConvertedAmountHint } from "../components/ConvertedAmountHint";
import { ExpenseReceiptEditor } from "../components/ExpenseReceipts";
import { ExchangeRateEditor } from "../components/ExchangeRateEditor";
import { SplitAmongEditor, SplitMode } from "../components/SplitAmongEditor";
import { TransactionWebDateField } from "../components/TransactionWebDateField";
import { WEB_MAX_WIDTH } from "../constants/layout";
import { useAuth } from "../contexts/AuthContext";
import { useCurrencyPreferences } from "../hooks/useCurrencyPreferences";
import { useKeyboardOverlap } from "../hooks/useKeyboardOverlap";
import { useParticipants } from "../hooks/useParticipants";
import { Participant, Transaction } from "../types";
import { keyboardLift } from "../utils/addMemberSheetLayout";
import { normalizeTransactionReceipts } from "../utils/expenseReceipts";
import { currentExpenseReceipts, syncExpenseReceipts, type ReceiptDraft } from "../utils/expenseReceiptActions";
import { commitExpenseReceiptsToCache } from "../utils/transactionOptimisticCache";
import {
    filterCurrencies,
    getCurrencySymbol,
    getDefaultCurrency,
} from "../utils/currency";
import { convertAmount, resolveRate } from "../utils/currencyMerge";
import { getUserFriendlyErrorMessage } from "../utils/errorMessages";
import type { ExpenseValidationErrorCode } from "../utils/expenseFailureAnalytics";
import { reportExpenseSaveValidationFailure } from "../utils/expenseSaveFailedEvent";
import {
  newExpenseSplitFromGroupDefault,
  normalizeGroupDefaultSplit,
  storedExpenseSplitState,
} from "../utils/groupSplit";
import {
  HERO_AMOUNT_FONT_SIZE,
  HERO_AMOUNT_LETTER_SPACING,
  HERO_AMOUNT_MIN_WIDTH,
  getHeroAmountInputWidth,
} from "../utils/heroAmountLayout";
import {
  getStickyBarScrollInset,
  getStickyBarScrollViewportHeight,
  scrollYToRevealBlock,
} from "../utils/formScrollReveal";
import {
  FIRST_RUN_COPY,
  firstRunStep2GroupLabel,
} from "../utils/firstRunOnboarding";
import { resolveExpensePayers } from "../utils/expensePayers";
import { expenseSaveSummary, type ExpenseSaveSummary } from "../utils/expenseSaveSummary";
import {
    amountsFromShares,
    calculateEqualSplits,
    calculateShareSplits,
    defaultShareMap,
    distributeRemaining,
    equalSplitAmountMap,
    formatAmountInput,
    remainingSplitAmount,
    sharesAreUnequal,
    splitsFromAmountMap,
    sumSelectedAmounts,
} from "../utils/splits";
import { useGroupDetails, useGroups } from "../hooks/useGroups";
import { invalidateGroupAdjacents,useAddMember } from "../hooks/useGroupMutations";
import { isSoloGuardActive, mergeLoadedSoloAdds, SOLO_GUARD_COPY } from "../utils/soloGuard";
import { SoloGuardNotice } from "../components/SoloGuardNotice";
import { ExpenseSaveActions } from "../components/ExpenseSaveActions";
import { AddMemberScreen } from "./AddMemberScreen";
import { ExpensePeople } from "../components/ExpensePeople";
import { getGroupFormDefaultCurrency } from "../hooks/useTransactions";
import { useServerSwitch } from "../hooks/useServerSwitch";
import { ONEOFF_GROUPS_SWITCH } from "../utils/serverSwitch";
import { type ExpenseDraft, trackExpenseWrite, inLedger, forgetExpense, matchesExpense, moveToGroup, pickerSplitOrder } from "../utils/expenseDraft";
import { persistExpense, releaseExpensePhotos } from "../utils/keptExpense";
import { fastPathFailureKind, localDateString, newClientRequestId, oneoffAutoName, type FastPathPerson } from "../utils/splitFastPath";
import { openFastPathLedger, type FastPathLedger } from "../utils/splitFastPathDraft";
import { createOrGetDirectGroup } from "../utils/directGroup";
import { createOneoffGroup } from "../utils/oneoffGroup";
import { queryKeys } from "../hooks/queryKeys";
import { fetchParticipants } from "../hooks/useParticipants";
import { supabase } from "../supabase";
import { resolveParticipantNameString } from "../utils/memberDisplayName";
import { isHiddenLedger } from "../../shared/groupKind";

interface TransactionFormScreenProps {
  accountError?:Error|null;
  transaction?: Transaction | null;
  onSave: (
    transaction: Omit<Transaction, "id" | "created_at" | "user_id"> & {recoveringDraft?:boolean}
  ) => Promise<Transaction | void | null>;
  onDismiss: () => void;
  onReceiptSkipped?: (removal:boolean) => void;
  onExpenseSaved?: (summary: ExpenseSaveSummary) => void;
  /** The server has this bill with these values, also when Save only confirmed an earlier attempt. */
  onSaveConfirmed?: (groupId: string) => void;
  onDelete?: () => Promise<void>;
  defaultCurrency?: string;
  groupId?: string;
  groupName?: string;
  groupKind?: string;
  /**
   * First-run onboarding step 2: shows a Skip action and step hint. Called when
   * the user leaves without saving. A save still ends in onDismiss.
   */
  onSkipFirstRun?: (via: "skip" | "back") => void;
  initialDraft?: ExpenseDraft;
  onPeopleSaved?: (result: {ledger: FastPathLedger; message: string; autoName: string}) => void;
}

const AMOUNT_INPUT_ACCESSORY_ID = "transaction-amount-accessory";

const CATEGORY_OPTIONS = [
  { label: "Food", value: "Food", icon: "silverware-fork-knife" },
  { label: "Travel", value: "Travel", icon: "airplane" },
  { label: "Groceries", value: "Groceries", icon: "cart-outline" },
  { label: "Transport", value: "Transport", icon: "taxi" },
  { label: "Entertainment", value: "Entertainment", icon: "movie-open-outline" },
  { label: "Shopping", value: "Shopping", icon: "shopping-outline" },
  { label: "Rent", value: "Rent", icon: "home-outline" },
  { label: "Utilities", value: "Utilities", icon: "lightning-bolt-outline" },
  { label: "Health", value: "Health", icon: "medical-bag" },
  { label: "Other", value: "Other", icon: "tag-outline" },
] as const;

const isPresetCategory = (value: string) => {
  const normalized = value.trim().toLowerCase();
  return CATEGORY_OPTIONS.some((option) => option.value.toLowerCase() === normalized);
};

const getCategoryDisplayLabel = (value: string) => {
  const normalized = value.trim().toLowerCase();
  return CATEGORY_OPTIONS.find((option) => option.value.toLowerCase() === normalized)?.label || value.trim();
};

type Field = ExpenseValidationErrorCode;
type Block = React.ElementRef<typeof View>;
type TextField = "AMOUNT_INVALID" | "DESCRIPTION_INVALID";

function useSaveGuidance(
  scroll: React.RefObject<ScrollViewInstance | null>,
  amount: React.RefObject<TextInputInstance | null>,
  description: React.RefObject<TextInputInstance | null>,
  barHeight: number,
  keyboardOpen: boolean,
  largeText: boolean,
  narrowSolo: boolean,
) {
  const content = useRef<Block>(null);
  const blocks = useRef<Partial<Record<Field, Block | null>>>({});
  const errors = useRef<Partial<Record<Field, Block | null>>>({});
  const [request, setRequest] = useState<{ field: Field } | null>(null);
  const active = useRef<typeof request>(null);
  const reopening = useRef<TextField | null>(null);
  const [viewport, setViewport] = useState(0);
  const [fieldHeight, setFieldHeight] = useState(0);
  const [ring, setRing] = useState<TextField | null>(null);
  const keyboardInput = useRef(false);
  const hideBar = keyboardOpen && (largeText || narrowSolo ||
    (viewport > 0 && fieldHeight > viewport - barHeight));
  const inset = hideBar ? 0 : barHeight;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const key = (event: KeyboardEvent) => {
      if (["Tab", "Enter", " "].includes(event.key)) keyboardInput.current = true;
    };
    const pointer = () => { keyboardInput.current = false; setRing(null); };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", pointer, true);
    };
  }, []);

  const cancel = useCallback(() => {
    active.current = null;
    setRequest(null);
  }, []);

  const reveal = useCallback(() => {
    if (!request || request !== active.current || !content.current || !viewport) return;
    const { field } = request;
    const block = blocks.current[field];
    block?.measureLayout(content.current, (_x, y, _width, height) => {
      if (active.current !== request) return;
      if (field === "AMOUNT_INVALID" || field === "DESCRIPTION_INVALID") {
        setFieldHeight(height);
      }
      const viewportHeight = getStickyBarScrollViewportHeight(viewport, inset);
      if (viewportHeight > 0) {
        scroll.current?.scrollTo({
          y: scrollYToRevealBlock({ blockY: y, blockHeight: height, viewportHeight }),
          animated: false,
        });
      }
    }, () => {});
  }, [request, viewport, inset, scroll]);

  // Focus once per tap, after the new label is committed. Subsequent keyboard
  // and layout events only adjust the scroll position, never the caret.
  React.useLayoutEffect(() => {
    if (!request || request !== active.current) return;
    const { field } = request;
    const input = field === "AMOUNT_INVALID" ? amount.current :
      field === "DESCRIPTION_INVALID" ? description.current : null;
    if (input) {
      const alreadyFocused = input.isFocused();
      // Android Back can leave the native field focused with the IME hidden.
      // A second focus() alone is ignored by TextInputState in that state.
      const reopen = alreadyFocused && Platform.OS === "android" && !Keyboard.isVisible();
      if (reopen && (field === "AMOUNT_INVALID" || field === "DESCRIPTION_INVALID")) {
        reopening.current = field;
        input.blur();
      }
      input.focus();
      if (!reopen && alreadyFocused && Platform.OS !== "web") {
        const host = RNTextInput.State.currentlyFocusedInput();
        if (host) AccessibilityInfo.sendAccessibilityEvent(host, "focus");
      }
    } else {
      Keyboard.dismiss();
      const node = errors.current[field];
      if (!node) return;
      if (Platform.OS === "web") {
        (node as unknown as HTMLElement).tabIndex = -1;
        node.focus();
      } else {
        AccessibilityInfo.sendAccessibilityEvent(node, "focus");
      }
    }
  }, [request, amount, description]);

  useEffect(() => {
    const frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [reveal]);

  return {
    content, inset, hideBar, ring, cancel, reveal, setViewport,
    guide(field: Field) {
      active.current = { field };
      setRequest(active.current);
    },
    block(field: Field) {
      return {
        collapsable: false,
        onTouchStart: cancel,
        ref: (node: Block | null) => { blocks.current[field] = node; },
        onLayout: (event: LayoutChangeEvent) => {
          if (active.current?.field === field) reveal();
          if ((field === "AMOUNT_INVALID" && amount.current?.isFocused()) ||
              (field === "DESCRIPTION_INVALID" && description.current?.isFocused())) {
            setFieldHeight(event.nativeEvent.layout.height);
          }
        },
      };
    },
    focus(field: TextField) {
      reopening.current = null;
      if (active.current?.field !== field) cancel();
      setRing(keyboardInput.current ? field : null);
      blocks.current[field]?.measure((_x, _y, _width, height) => setFieldHeight(height));
    },
    blur(field: TextField) {
      if (reopening.current === field) {
        reopening.current = null;
        return;
      }
      if (active.current?.field === field) cancel();
      setRing(null);
      setFieldHeight(0);
    },
    errorRef(field: Field) {
      return (node: Block | null) => { errors.current[field] = node; };
    },
  };
}

export const TransactionFormScreen: React.FC<TransactionFormScreenProps> = ({
  transaction,
  onSave,
  onDismiss,
  accountError,
  onReceiptSkipped,
  onExpenseSaved,
  onSaveConfirmed,
  onDelete,
  defaultCurrency,
  groupId,
  groupName,
  groupKind,
  onPeopleSaved,
  onSkipFirstRun,
  initialDraft,
}) => {
  const effectiveDefaultCurrency = useRef(defaultCurrency || getDefaultCurrency()).current;
  const initialDraftRef = useRef(initialDraft);
  const queryClient = useQueryClient();
  const theme = useTheme();
  const { session, user, signOut } = useAuth();
  const editorOwner = useRef(user?.id);
  const stillCurrent = useRef(true);
  useEffect(()=>{
    stillCurrent.current=editorOwner.current===user?.id;
    return ()=>{stillCurrent.current=false;};
  },[user?.id]);
  const insets = useSafeAreaInsets();
  const { fontScale, width } = useWindowDimensions();
  const amountInputRef = useRef<TextInputInstance>(null);
  const descriptionInputRef = useRef<TextInputInstance>(null);
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const scrollViewportHeightRef = useRef(0);
  const detailsCardLayoutRef = useRef<{ y: number; height: number } | null>(null);
  // Set by amount "Next"; cleared when Description blurs. Keeps the details
  // card in view while the keyboard swaps from decimal pad to text.
  const revealDetailsCardRef = useRef(false);
  const [bottomBarHeight, setBottomBarHeight] = useState(0);
  const didDefaultSplitRef = useRef(false);
  const earlySelection=useRef(false);
  const automaticChange=useRef<string|null>(null);
  const isGlobalAddExpense = !groupId && !transaction;
  const keyboard = useKeyboardOverlap(true, { animateLayout: true });
  const keyboardLiftPx = keyboardLift({
    windowHeight: keyboard.windowHeight,
    restingWindowHeight: keyboard.restingWindowHeight,
    keyboardHeight: keyboard.frame.height,
    keyboardScreenY: keyboard.frame.screenY,
  });
  const isKeyboardVisible =
    keyboardLiftPx > 0 ||
    (keyboard.frame.height >= 1 &&
      keyboard.restingWindowHeight - keyboard.windowHeight >=
        Math.min(80, keyboard.frame.height * 0.5));

  // Form state
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [heroAmountWidth, setHeroAmountWidth] = useState(0);
  const [date, setDate] = useState("");
  const [type, setType] = useState<"income" | "expense">("expense");
  const [category, setCategory] = useState("");
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [useCustomCategoryInput, setUseCustomCategoryInput] = useState(false);
  const [currency, setCurrency] = useState<string>(effectiveDefaultCurrency);
  const [showCurrencyPicker, setShowCurrencyPicker] = useState(false);
  const [currencySearch, setCurrencySearch] = useState("");
  const [showRateEditor, setShowRateEditor] = useState(false);
  const [pickedGroupId, setPickedGroupId] = useState<string | undefined>(initialDraft?.groupId);
  const [showGroupPicker, setShowGroupPicker] = useState(false);
  const [groupPickError, setGroupPickError] = useState("");
  const [others,setOthers] = useState<FastPathPerson[]>(initialDraft?.others ?? []);
  const [expanded,setExpanded] = useState(false);
  const [showSolo,setShowSolo] = useState(false);
  const [amountFocused,setAmountFocused] = useState(false);
  const [problem,setProblem] = useState(initialDraft?.missingPhotos ? "A receipt is unavailable. It will stay on this phone for retry." : "");
  const [kept,setKept] = useState(!!initialDraft);
  const [receiptRetry,setReceiptRetry] = useState<{removal:boolean; retry:()=>Promise<void>; done:()=>void}|null>(null);
  const [confirm,setConfirm] = useState<"back"|"skip"|"delete"|"signin"|null>(null);
  const [requestId] = useState(()=>initialDraft?.clientRequestId ?? newClientRequestId());
  const ledgerRef = useRef(initialDraft?.ledger);
  const submitting = useRef(false);
  const multiple = useServerSwitch(ONEOFF_GROUPS_SWITCH);
  const needsGroup = others.length>1 && !multiple;
  const [createdName,setCreatedName] = useState("");
  const mapping = useRef<{ids:Map<string,string>;previous:string[]}|null>(
    initialDraft?.pendingMapping ? {ids:new Map(initialDraft.pendingMapping.ids),previous:initialDraft.pendingMapping.previous} : null
  );
  const restoring = useRef(!!initialDraft);
  const attempted = useRef(!!initialDraft);
  const confirmedBill = useRef(initialDraft?.confirmedBill);
  const currencyTouched = useRef(!!initialDraft);
  const effectiveGroupId = groupId || pickedGroupId;
  const { data: allGroups } = useGroups({preserveEditor:true});
  const groupDefaultQuery = useGroupDetails(
    transaction || !effectiveGroupId ? null : effectiveGroupId,true,
  );
  const {
    groupSettings,
    rateBook,
    setGroupRate,
    clearGroupRate,
  } = useCurrencyPreferences(effectiveGroupId,{preserveEditor:true});
  const settlementCurrency = groupSettings?.settlementCurrency;
  const [loading, setLoading] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [paidBy, setPaidBy] = useState<string>("");
  const [payerMode, setPayerMode] = useState<"single" | "multiple">("single");
  const [paidAmong, setPaidAmong] = useState<string[]>([]);
  const [payerSplitMode, setPayerSplitMode] = useState<SplitMode>("unequal");
  const [payerAmounts, setPayerAmounts] = useState<Record<string, string>>({});
  const [payerShares, setPayerShares] = useState<Record<string, number>>({});
  const [splitAmong, setSplitAmong] = useState<string[]>([]);
  const [splitMode, setSplitMode] = useState<SplitMode>("equal");
  const [splitAmounts, setSplitAmounts] = useState<Record<string, string>>({});
  const [splitShares, setSplitShares] = useState<Record<string, number>>({});
  const [showPaidByPicker, setShowPaidByPicker] = useState(false);
  const [showSoloPeoplePicker, setShowSoloPeoplePicker] = useState(false);
  const [showSoloAddPeople, setShowSoloAddPeople] = useState(false);
  // People added from the picker; each joins this bill once they load as participants.
  const [soloPendingAddIds, setSoloPendingAddIds] = useState<string[]>([]);
  // iOS can't present a modal while another is closing; open the add sheet on the picker's onDismiss.
  const soloAddAfterPickerRef = useRef(false);
  const pendingCreation=useRef(initialDraft?.pendingCreation ?
    {group:initialDraft.pendingCreation.group,ids:new Map(initialDraft.pendingCreation.ids)} : null);
  const refreshAfterExit=useRef(new Set<string>());
  const deferRefresh=useCallback((id:string)=>{
    if (!stillCurrent.current) {invalidateGroupAdjacents(queryClient,id);return;}
    refreshAfterExit.current.add(id);
  },[queryClient]);
  useEffect(()=>()=> {
    if (!refreshAfterExit.current.size) return;
    for (const id of refreshAfterExit.current) invalidateGroupAdjacents(queryClient,id);
    void queryClient.invalidateQueries({queryKey:["existing-people"]});
    refreshAfterExit.current.clear();
  },[queryClient]);
  const addMember = useAddMember(undefined,true,deferRefresh);

  // Error states
  const [descriptionError, setDescriptionError] = useState<string>("");
  const [amountError, setAmountError] = useState<string>("");
  const [dateError, setDateError] = useState<string>("");
  const [paidByError, setPaidByError] = useState<string>("");
  const [splitAmongError, setSplitAmongError] = useState<string>("");
  const [receiptDrafts, setReceiptDrafts] = useState<ReceiptDraft[]>([]);
  const [removedReceiptIds, setRemovedReceiptIds] = useState<string[]>([]);

  // Fetch participants
  const {
    data: groupParticipants,
    isLoading: isLoadingParticipants,
    error: participantsError, refetch: refreshParticipants,
  } = useParticipants(effectiveGroupId || null,{recoverDraft:true});

  const participants = useMemo<Participant[]|undefined>(()=>effectiveGroupId ? groupParticipants :
    others.length ? [{id:"me",group_id:"",type:"member",user_id:user?.id,full_name:"You"},
      ...others.map(p=>({id:p.key,group_id:"",type:"member" as const,user_id:p.userId,full_name:p.name}))] : undefined,
    [effectiveGroupId,groupParticipants,others,user?.id]);

  // Memoized values
  const isGroupExpense = useMemo(
    () => type === "expense" && (participants?.length || 0) > 0,
    [type, effectiveGroupId, participants?.length]
  );
  const pickedGroup = useMemo(
    () => (allGroups || []).find((group) => group.id === pickedGroupId),
    [allGroups, pickedGroupId],
  );
  const targetGroupName = useMemo(() => {
    return (
      groupName?.trim()
      || groupDefaultQuery.data?.name?.trim()
      || pickedGroup?.name?.trim()
      || allGroups?.find((group) => group.id === effectiveGroupId)?.name?.trim()
      || ""
    );
  }, [groupName, groupDefaultQuery.data?.name, pickedGroup?.name, allGroups, effectiveGroupId]);
  const firstRunGroupLabel = onSkipFirstRun
    ? firstRunStep2GroupLabel(targetGroupName)
    : null;
  const selectableGroups = useMemo(
    () => (allGroups || []).filter((group) => (
      group.user_status !== "left" && !group.archived_at && !isHiddenLedger(group.kind)
    )),
    [allGroups],
  );

  const activeParticipants = useMemo(
    () => (participants || []).filter((p) => p.type !== "former"),
    [participants]
  );

  const availableParticipants = useMemo(() => {
    const combined = [...activeParticipants];
    if (transaction) {
      // 1. Check payer
      if (transaction.paid_by_participant_id) {
        if (!combined.some(c => c.id === transaction.paid_by_participant_id)) {
          // Find the payer in the full participants list or reconstruct
          const p = (participants || []).find(p => p.id === transaction.paid_by_participant_id);
          if (p) {
            combined.push(p);
          }
        }
      }
      for (const payer of resolveExpensePayers(transaction)) {
        if (payer.participant_id && !combined.some((c) => c.id === payer.participant_id)) {
          const person = (participants || []).find((entry) => entry.id === payer.participant_id);
          if (person) combined.push(person);
        }
      }
      // 2. Check all split members
      if (Array.isArray(transaction.splits)) {
        transaction.splits.forEach(split => {
          if (split.participant_id && !combined.some(c => c.id === split.participant_id)) {
            const p = (participants || []).find(p => p.id === split.participant_id) || split.participant;
            if (p) {
              combined.push(p as Participant);
            }
          }
        });
      }
    }

    // Also ensure current paidBy is included if not already
    if (transaction && paidBy && !combined.some(c => c.id === paidBy)) {
      const p = (participants || []).find(p => p.id === paidBy);
      if (p) combined.push(p);
    }
    
    return combined;
  }, [activeParticipants, transaction, paidBy, participants]);

  const allParticipantIds = useMemo(
    () => availableParticipants.map((p) => p.id),
    [availableParticipants]
  );

  const areAllParticipantsSelected = useMemo(() => {
    return availableParticipants.length > 0 && availableParticipants.every((p) => splitAmong.includes(p.id));
  }, [availableParticipants, splitAmong]);

  const paidByParticipant = useMemo(
    () => paidBy ? availableParticipants.find((p) => p.id === paidBy) : undefined,
    [availableParticipants, paidBy]
  );

  const currentUserParticipantId = useMemo(
    () => availableParticipants.find((person) => person.user_id && person.user_id === user?.id)?.id,
    [availableParticipants, user?.id],
  );

  // Use inline chips if 5 or fewer participants
  const useInlineChipsForPaidBy = availableParticipants.length <= 5;

  // Helper functions
  const resetFormToDefaults = useCallback(() => {
    const today = new Date();
    const carried = initialDraftRef.current;
    setDescription(carried?.description ?? "");
    setAmount(carried?.amount ?? "");
    setDate(localDateString(today));
    setSelectedDate(today);
    setType("expense");
    setCategory("");
    setShowCategoryPicker(false);
    setUseCustomCategoryInput(false);
    setCurrency(carried?.currency || effectiveDefaultCurrency);
    setPaidBy("");
    setPayerMode("single");
    setPaidAmong([]);
    setPayerSplitMode("unequal");
    setPayerAmounts({});
    setPayerShares({});
    setSplitAmong([]);
    setSplitMode("equal");
    setSplitAmounts({});
    setSplitShares({});
    didDefaultSplitRef.current = false;
    setDescriptionError("");
    setAmountError("");
    setDateError("");
    setPaidByError("");
    setSplitAmongError("");
    setReceiptDrafts([]);
    setRemovedReceiptIds([]);
    if (carried) {
      setDate(carried.date); setSelectedDate(new Date(carried.date+"T12:00:00"));
      setCategory(carried.category); setUseCustomCategoryInput(!!carried.category && !isPresetCategory(carried.category));
      setPaidBy(carried.paidBy); setPayerMode(carried.payerMode); setPaidAmong(carried.paidAmong);
      setPayerSplitMode(carried.payerSplitMode); setPayerAmounts(carried.payerAmounts); setPayerShares(carried.payerShares);
      setSplitAmong(carried.splitAmong); setSplitMode(carried.splitMode);
      setSplitAmounts(carried.splitAmounts); setSplitShares(carried.splitShares);
      setReceiptDrafts(carried.receipts);
      didDefaultSplitRef.current = !carried.awaitingPeople || !!carried.splitAmong.length;
    }
  }, [effectiveDefaultCurrency]);

  const loadTransactionData = useCallback(
    (tx: Transaction) => {
      setDescription(tx.description || "");
      setAmount(tx.amount.toString());
      const transactionDate = tx.date ? new Date(tx.date+"T12:00:00") : new Date();
      setSelectedDate(transactionDate);
      setDate(tx.date || "");
      setType(tx.type || "expense");
      const nextCategory = tx.category || "";
      setCategory(nextCategory);
      setUseCustomCategoryInput(!!nextCategory && !isPresetCategory(nextCategory));
      setCurrency(tx.currency || effectiveDefaultCurrency);
      setReceiptDrafts(
        normalizeTransactionReceipts(tx.receipts).map((receipt) => ({ kind: "saved" as const, receipt })),
      );
      setRemovedReceiptIds([]);

      const storedPayers = resolveExpensePayers(tx);
      if (storedPayers.length >= 2) {
        const ids = storedPayers.map((payer) => payer.participant_id);
        setPayerMode("multiple");
        setPaidAmong(ids);
        setPaidBy(ids[0] ?? "");
        setPayerSplitMode("unequal");
        setPayerAmounts(Object.fromEntries(
          storedPayers.map((payer) => [payer.participant_id, formatAmountInput(payer.amount)]),
        ));
        setPayerShares(defaultShareMap(ids));
      } else {
        const singleId = storedPayers[0]?.participant_id || tx.paid_by_participant_id || "";
        setPayerMode("single");
        setPaidBy(singleId);
        setPaidAmong(singleId ? [singleId] : []);
        setPayerSplitMode("unequal");
        setPayerAmounts({});
        setPayerShares(singleId ? { [singleId]: 1 } : {});
      }

      // Saved expenses keep their own splits. The group default is not consulted.
      const stored = storedExpenseSplitState(tx);
      setSplitAmong(stored.selectedIds);
      setSplitAmounts(stored.amounts);
      setSplitShares(stored.shares);
      setSplitMode(stored.mode);
      didDefaultSplitRef.current = true;
    },
    [effectiveDefaultCurrency]
  );

  // Handle loading transaction data for editing
  useEffect(() => {
    if (transaction) {
      loadTransactionData(transaction);
    }
  }, [transaction?.id, loadTransactionData]);

  // Handle resetting form to defaults for new transactions
  useEffect(() => {
    if (!transaction) {
      resetFormToDefaults();
    }
  }, [transaction?.id, resetFormToDefaults]); 


  useEffect(() => {
    if (transaction) return;
    if (restoring.current) {
      // The first commit still closes over the pre-hydration state.
      if (!date) return;
      restoring.current=false;
    }
    if (effectiveGroupId && !participants?.length) return;
    if (mapping.current) {
      if (!currentUserParticipantId || [...mapping.current.ids.values()].some(id=>!allParticipantIds.includes(id))) return;
      const {ids,previous}=mapping.current;
      const moved=moveToGroup(ids,currentUserParticipantId,previous,splitAmong);
      automaticChange.current=fingerprint;
      mapping.current=null;
      didDefaultSplitRef.current=true;
      setPaidBy(moved.payer(paidBy));setPaidAmong(moved.translate(paidAmong));
      setPayerAmounts(moved.fields(payerAmounts));setPayerShares(moved.fields(payerShares));
      setSplitAmong(moved.split);setSplitAmounts(moved.fields(splitAmounts));setSplitShares(moved.fields(splitShares));
      return;
    }
    if (!isGroupExpense) {
      setSplitAmong([]);
      setSplitMode("equal");
      setSplitAmounts({});
      setSplitShares({});
      setPaidBy("");
      didDefaultSplitRef.current = false;
    } else {
      // Prefill once with all active members, preserving saved group weights.
      // Subsequent deselections (including an empty selection) stay intentional.
      if (!didDefaultSplitRef.current && (!splitAmong.length || (groupDefaultQuery.data && !groupDefaultQuery.error)) && allParticipantIds.length > 0) {
        const defaultReady = !effectiveGroupId || !!groupDefaultQuery.data || !!groupDefaultQuery.error;
        if (allParticipantIds.length === 1 || defaultReady) {
          const groupDefault = allParticipantIds.length === 1
            ? normalizeGroupDefaultSplit(null)
            : normalizeGroupDefaultSplit(groupDefaultQuery.data);
          const prefill = newExpenseSplitFromGroupDefault({
            groupDefault,
            availableParticipantIds: allParticipantIds,
          });
          if (JSON.stringify([splitAmong,splitShares,splitMode,splitAmounts]) !==
              JSON.stringify([prefill.selectedIds,prefill.shares,prefill.mode,{}])) {
            automaticChange.current=fingerprint;
          }
          setSplitAmong(prefill.selectedIds);
          setSplitShares(prefill.shares);
          setSplitMode(prefill.mode);
          setSplitAmounts({});
          // Offline fallback is a preview, not consent to replace stored weights.
          didDefaultSplitRef.current = allParticipantIds.length===1 || !effectiveGroupId || !!groupDefaultQuery.data;
        }
      }

      // Default "Paid By" to the current user (or sole member in a 1-member group).
      if (!paidBy && availableParticipants.length > 0) {
        const currentUserParticipant = user
          ? availableParticipants.find((p) => p.user_id === user.id)
          : undefined;
        const defaultPayer =
          currentUserParticipant
          ?? (availableParticipants.length === 1 ? availableParticipants[0] : undefined);
        if (defaultPayer) {
          automaticChange.current=fingerprint;
          setPaidBy(defaultPayer.id);
        }
      }
    }
  }, [
    isGroupExpense,
    date,
    transaction,
    allParticipantIds,
    availableParticipants,
    splitAmong.length,
    user,
    paidBy,
    effectiveGroupId,
    groupDefaultQuery.isFetched,
    groupDefaultQuery.error,
    groupDefaultQuery.data,
  ]);

  const formatDateForInput = (date: Date): string => {
    return localDateString(date);
  };

  const formatDateForDisplay = (dateStr: string): string => {
    if (!dateStr) return "Select date";
    try {
      const d = new Date(dateStr + "T00:00:00");
      return d.toLocaleDateString(undefined, { 
        weekday: 'short', 
        month: 'short', 
        day: 'numeric' 
      });
    } catch {
      return dateStr;
    }
  };

  const handleDateChange = (event: any, selectedDate?: Date) => {
    if (Platform.OS === "android") {
      setShowDatePicker(false);
      if (event.type === "set" && selectedDate) {
        setSelectedDate(selectedDate);
        setDate(formatDateForInput(selectedDate));
        if (dateError) setDateError("");
      }
    } else {
      if (selectedDate) {
        setSelectedDate(selectedDate);
      }
      if (event.type === "dismissed") {
        setShowDatePicker(false);
      }
    }
  };

  const parsedTotalAmount = useMemo(() => {
    if (!/^\d+(\.\d{1,2})?$/.test(amount.trim())) return null;
    const value = parseFloat(amount);
    return Number.isFinite(value) && value > 0 ? value : null;
  }, [amount]);

  // Inclusion is owned by shared selection chips (splitAmong) in every mode.
  // Older subset edits load only original participants into splitAmong; adding
  // someone is a chip toggle, not a blank amount field among the full group.
  const excludedAmountIds: string[] = [];
  const effectiveSplitIds = splitAmong;

  const handleToggleSplitMember = (participantId: string) => {
    earlySelection.current=true;
    didDefaultSplitRef.current = true;
    const uniquePrev = [...new Set(splitAmong)];
    if (allParticipantIds.length === 1 && uniquePrev.includes(participantId)) {
      return;
    }
    setSplitAmong(uniquePrev.includes(participantId)
      ? uniquePrev.filter((id) => id !== participantId)
      : [...uniquePrev, participantId]);
    if (splitAmongError) setSplitAmongError("");
  };

  const handleToggleAllMembers = () => {
    earlySelection.current=true;
    didDefaultSplitRef.current = true;
    setSplitAmong(areAllParticipantsSelected ? [] : [...new Set(allParticipantIds)]);
    if (splitAmongError) setSplitAmongError("");
  };

  const handleSplitModeChange = (mode: SplitMode) => {
    earlySelection.current=true;
    didDefaultSplitRef.current = true;
    setSplitMode(mode);
    const selectedIds = [...new Set(splitAmong)];
    if (mode === "unequal" && parsedTotalAmount && selectedIds.length > 0) {
      setSplitAmounts((current) => {
        const hasAny = selectedIds.some((id) => (current[id] || "").length > 0);
        if (hasAny) return current;
        if (splitMode === "shares") {
          return amountsFromShares(parsedTotalAmount, selectedIds, splitShares);
        }
        return equalSplitAmountMap(parsedTotalAmount, selectedIds);
      });
    }
    if (mode === "shares" && selectedIds.length > 0) {
      setSplitShares((current) => {
        const missing = selectedIds.some((id) => current[id] == null);
        return missing ? { ...defaultShareMap(selectedIds), ...current } : current;
      });
    }
    if (splitAmongError) setSplitAmongError("");
  };

  const handleSplitAmountChange = (participantId: string, text: string) => {
    earlySelection.current=true;
    setSplitAmounts((current) => ({ ...current, [participantId]: text }));
    if (splitAmongError) setSplitAmongError("");
  };

  const handleShareChange = (participantId: string, nextShares: number) => {
    earlySelection.current=true;
    setSplitShares((current) => ({ ...current, [participantId]: nextShares }));
    if (splitAmongError) setSplitAmongError("");
  };

  const handleSplitRemaining = () => {
    earlySelection.current=true;
    const selectedIds = [...new Set(splitAmong)];
    if (!parsedTotalAmount || selectedIds.length === 0) return;
    setSplitAmounts((current) =>
      distributeRemaining(current, selectedIds, parsedTotalAmount),
    );
    if (splitAmongError) setSplitAmongError("");
  };

  const areAllPayersSelected = useMemo(() => {
    return availableParticipants.length > 0
      && availableParticipants.every((person) => paidAmong.includes(person.id));
  }, [availableParticipants, paidAmong]);

  const handleTogglePayer = (participantId: string) => {
    const uniquePrev = [...new Set(paidAmong)];
    setPaidAmong(uniquePrev.includes(participantId)
      ? uniquePrev.filter((id) => id !== participantId)
      : [...uniquePrev, participantId]);
    if (paidByError) setPaidByError("");
  };

  const handleToggleAllPayers = () => {
    setPaidAmong(areAllPayersSelected ? [] : [...new Set(allParticipantIds)]);
    if (paidByError) setPaidByError("");
  };

  const handlePayerModeChange = (mode: SplitMode) => {
    setPayerSplitMode(mode);
    const selectedIds = [...new Set(paidAmong)];
    if (mode === "unequal" && parsedTotalAmount && selectedIds.length > 0) {
      setPayerAmounts((current) => {
        const hasAny = selectedIds.some((id) => (current[id] || "").length > 0);
        if (hasAny) return current;
        if (payerSplitMode === "shares") {
          return amountsFromShares(parsedTotalAmount, selectedIds, payerShares);
        }
        return equalSplitAmountMap(parsedTotalAmount, selectedIds);
      });
    }
    if (mode === "shares" && selectedIds.length > 0) {
      setPayerShares((current) => {
        const missing = selectedIds.some((id) => current[id] == null);
        return missing ? { ...defaultShareMap(selectedIds), ...current } : current;
      });
    }
    if (paidByError) setPaidByError("");
  };

  const handlePayerAmountChange = (participantId: string, text: string) => {
    setPayerAmounts((current) => ({ ...current, [participantId]: text }));
    if (paidByError) setPaidByError("");
  };

  const handlePayerShareChange = (participantId: string, nextShares: number) => {
    setPayerShares((current) => ({ ...current, [participantId]: nextShares }));
    if (paidByError) setPaidByError("");
  };

  const handlePayerRemaining = () => {
    const selectedIds = [...new Set(paidAmong)];
    if (!parsedTotalAmount || selectedIds.length === 0) return;
    setPayerAmounts((current) =>
      distributeRemaining(current, selectedIds, parsedTotalAmount),
    );
    if (paidByError) setPaidByError("");
  };

  const switchToMultiplePayers = () => {
    const seed = paidBy || paidAmong[0] || "";
    setPayerMode("multiple");
    setPaidAmong(seed ? [seed] : []);
    setPayerSplitMode("unequal");
    setPayerAmounts(seed && parsedTotalAmount
      ? { [seed]: formatAmountInput(parsedTotalAmount) }
      : {});
    setPayerShares(seed ? { [seed]: 1 } : {});
    if (paidByError) setPaidByError("");
  };

  const switchToSinglePayer = () => {
    const seed = paidAmong[0] || paidBy;
    setPayerMode("single");
    setPaidBy(seed);
    setPaidAmong(seed ? [seed] : []);
    if (paidByError) setPaidByError("");
  };

  const customPayersForSave = () => {
    if (!isGroupExpense || !parsedTotalAmount) return undefined;
    if (payerMode === "single") {
      return paidBy ? [{ participant_id: paidBy, amount: parsedTotalAmount }] : undefined;
    }
    switch (payerSplitMode) {
      case "unequal":
        return splitsFromAmountMap(payerAmounts, paidAmong) ?? undefined;
      case "shares":
        return calculateShareSplits(parsedTotalAmount, paidAmong, payerShares);
      case "equal":
        return calculateEqualSplits(parsedTotalAmount, paidAmong);
      default: {
        const _exhaustive: never = payerSplitMode;
        return _exhaustive;
      }
    }
  };

  const customSplitsForSave = () => {
    if (!isGroupExpense || !parsedTotalAmount) return undefined;
    if (splitMode === "unequal") {
      return splitsFromAmountMap(splitAmounts, effectiveSplitIds) ?? undefined;
    }
    if (splitMode === "shares" && sharesAreUnequal(effectiveSplitIds, splitShares)) {
      return calculateShareSplits(parsedTotalAmount, effectiveSplitIds, splitShares);
    }
    return undefined;
  };

  // Backend split rows require strictly positive amounts, including after rounding.
  const equalSplitsReady = splitMode !== "equal" || (
    !!parsedTotalAmount && effectiveSplitIds.length > 0 &&
    calculateEqualSplits(parsedTotalAmount, effectiveSplitIds)
      .every((split) => split.amount > 0)
  );
  const sharesReady = splitMode !== "shares" || (
    !!parsedTotalAmount && effectiveSplitIds.length > 0 &&
    calculateShareSplits(parsedTotalAmount, effectiveSplitIds, splitShares)
      .every((split) => split.amount > 0)
  );

  // Analytics keeps its historical description-first order. The UI follows screen order.
  const waitingForDefaults = !transaction && !!effectiveGroupId && isGroupExpense &&
    !didDefaultSplitRef.current && allParticipantIds.length>1 &&
    !groupDefaultQuery.data;
  const validateForm = () => {
    let target: Field | null = null;
    let firstInvalid: ExpenseValidationErrorCode | null = null;
    const invalid = (code: ExpenseValidationErrorCode) => {
      firstInvalid ??= code;
      if (!target || code === "AMOUNT_INVALID") target = code;
    };
    setDescriptionError("");
    setAmountError("");
    setDateError("");
    setPaidByError("");
    setSplitAmongError("");

    if (!description.trim()) {
      setDescriptionError("Please enter a description");
      invalid("DESCRIPTION_INVALID");
    }

    if (!amount.trim()) {
      setAmountError("Please enter an amount");
      invalid("AMOUNT_INVALID");
    } else {
      const amountRegex = /^\d+(\.\d{1,2})?$/;
      if (!amountRegex.test(amount.trim())) {
        setAmountError("Please enter a valid amount (e.g., 10.50)");
        invalid("AMOUNT_INVALID");
      } else {
        const amountValue = parseFloat(amount);
        if (isNaN(amountValue) || !isFinite(amountValue) || amountValue <= 0) {
          setAmountError("Please enter a valid amount greater than 0");
          invalid("AMOUNT_INVALID");
        }
      }
    }

    if (!date.trim()) {
      setDateError("Please enter a date");
      invalid("DATE_INVALID");
    }

    if (isGroupExpense) {
      if (payerMode === "single") {
        if (!paidBy) {
          setPaidByError("Please select who paid for this expense");
          invalid("PAYERS_INVALID");
        }
      } else if (paidAmong.length === 0) {
        setPaidByError("Please select at least one person who paid");
        invalid("PAYERS_INVALID");
      } else if (parsedTotalAmount && payerSplitMode === "unequal") {
        const customPayers = splitsFromAmountMap(payerAmounts, paidAmong);
        if (!customPayers) {
          setPaidByError("Enter an amount greater than 0 for each payer");
          invalid("PAYERS_INVALID");
        } else {
          const leftover = remainingSplitAmount(
            parseFloat(amount),
            sumSelectedAmounts(payerAmounts, paidAmong),
          );
          if (Math.abs(leftover) > 0.01) {
            setPaidByError("Payer amounts must add up to the expense total");
            invalid("PAYERS_INVALID");
          }
        }
      } else if (payerSplitMode === "equal" && parsedTotalAmount) {
        const ready = calculateEqualSplits(parsedTotalAmount, paidAmong)
          .every((row) => row.amount > 0);
        if (!ready) {
          setPaidByError("Each payer's amount must round to more than 0");
          invalid("PAYERS_INVALID");
        }
      } else if (payerSplitMode === "shares" && parsedTotalAmount) {
        const ready = calculateShareSplits(parsedTotalAmount, paidAmong, payerShares)
          .every((row) => row.amount > 0);
        if (!ready) {
          setPaidByError("Each payer's share must round to an amount greater than 0");
          invalid("PAYERS_INVALID");
        }
      }
      if (waitingForDefaults) {
        // No choice has been made. Never turn an unloaded default into a
        // deliberate empty selection or an equal split.
      } else if (effectiveSplitIds.length === 0) {
        setSplitAmongError("Please select at least one person to split the expense among");
        invalid("SPLITS_INVALID");
      } else if (parsedTotalAmount && splitMode === "unequal") {
        const customSplits = splitsFromAmountMap(splitAmounts, effectiveSplitIds);
        if (!customSplits) {
          setSplitAmongError("Enter an amount greater than 0 for each person");
          invalid("SPLITS_INVALID");
        } else {
          const leftover = remainingSplitAmount(
            parseFloat(amount),
            sumSelectedAmounts(splitAmounts, effectiveSplitIds),
          );
          if (Math.abs(leftover) > 0.01) {
            setSplitAmongError("Split amounts must add up to the expense total");
            invalid("SPLITS_INVALID");
          }
        }
      } else if (parsedTotalAmount && splitMode === "equal" && !equalSplitsReady) {
        setSplitAmongError("Each person's split must round to an amount greater than 0. Increase the amount or select fewer people.");
        invalid("SPLITS_INVALID");
      } else if (parsedTotalAmount && splitMode === "shares" && !sharesReady) {
        setSplitAmongError("Each person's share must round to an amount greater than 0");
        invalid("SPLITS_INVALID");
      }
    }

    return { firstInvalid, target };
  };

  /**
   * `intentionalSolo` is passed for a new bill: true for "It's just mine",
   * false for a normal save. Analytics only; the saved bill is the same
   * either way.
   */
  const saveSnapshot=(ownerId:string,waitingForPeople:boolean,override?:Partial<ExpenseDraft>)=>trackExpenseWrite(ownerId,persistExpense({
          version:2,unreadPhotos:initialDraftRef.current?.unreadPhotos,confirmedBill:confirmedBill.current,userId:ownerId,clientRequestId:requestId,updatedAt:new Date().toISOString(),
          groupId:effectiveGroupId,others,ledger:ledgerRef.current,amount,currency,description,date,category,
          awaitingPeople:waitingForPeople,
          pendingCreation: pendingCreation.current && !effectiveGroupId ? {group: pendingCreation.current.group, ids: [...pendingCreation.current.ids]} : undefined,
          pendingMapping:mapping.current ? {ids:[...mapping.current.ids],previous:mapping.current.previous}:undefined,
          paidBy,payerMode,paidAmong,payerSplitMode,payerAmounts,payerShares,
          splitAmong:waitingForDefaults ? [] : splitAmong,splitMode,splitAmounts,splitShares,receipts:receiptDrafts,...override,
        }));

  const handleSave = async (intentionalSolo?: boolean) => {
    if (!stillCurrent.current || !user?.id || editorOwner.current !== user.id) return;
    if (loading || submitting.current || receiptRetry) return;
    const { firstInvalid: invalidField, target } = validateForm();
    if (invalidField && target) {
      guideToError(target);
      reportExpenseSaveValidationFailure({
        user: session ? user : null,
        operation: transaction ? "edit" : "create",
        errorCode: invalidField,
      });
      return;
    }

    if (!effectiveGroupId && (!others.length || needsGroup)) {
      setGroupPickError("A split needs at least one more person. Add who shared it.");
      if (needsGroup) setShowGroupPicker(true);
      return;
    }
    const memberError=participantsError as {status?:number;code?:string;message?:string}|null;
    const expired=(accountError as {status?:number}|null)?.status===401 || /^(Unauthorized|Not authenticated)$/i.test(accountError?.message??"") || !!effectiveGroupId && (memberError?.status===401 || (groupDefaultQuery.error as {status?:number}|null)?.status===401);
    const denied=!!effectiveGroupId && (memberError?.status===403 || memberError?.code==="PERMISSION_DENIED" ||
      memberError?.message==="Failed to fetch participants: 403");
    const permissionMessage="You don't have permission to perform this action.";
    const waitingForPeople=expired || denied || waitingForDefaults || !!mapping.current || !!(effectiveGroupId && !isGroupExpense && type==="expense");
    if (waitingForPeople && transaction) {
      if (expired) {setProblem("Your session has expired. Please sign in again.");return;}
      if (denied) {setProblem(permissionMessage);return;}
      setGroupPickError(isLoadingParticipants ? "Loading people…" : "Couldn't load the people you know.");
      return;
    }
    if (solo && !effectiveGroupId) {setGroupPickError("A split needs at least one more person. Add who shared it.");setShowGroupPicker(true);return;}
    if (!expired && solo && !intentionalSolo) {setShowSolo(true);setExpanded(true);return;}
    if (!user?.id) return;
    if (transaction && !onlineManager.isOnline()) {
      setProblem("Unable to connect to the server. Please check your internet connection and try again.");
      return;
    }
    const amountValue = parseFloat(amount);
    submitting.current = true;
    setLoading(true);
    setProblem("");
    const retrying = !transaction && attempted.current;
    let draft: ExpenseDraft | undefined;
    let confirmed = false;
    try {
      const payload = {
        description: description.trim(),
        amount: amountValue,
        date: date.trim(),
        type,
        category: category.trim() || undefined,
        currency: currency || effectiveDefaultCurrency,
        paid_by_participant_id: isGroupExpense
          ? (customPayersForSave()?.[0]?.participant_id ?? paidBy)
          : undefined,
        payers: isGroupExpense ? customPayersForSave() : undefined,
        split_among_participant_ids: isGroupExpense ? effectiveSplitIds : undefined,
        splits: customSplitsForSave(),
        ...(isGroupExpense
          ? {
              analytics: {
                split_type: splitMode,
                ...(typeof intentionalSolo === "boolean" ? { intentional_solo: intentionalSolo } : {}),
              },
            }
          : {}),
        ...(isGlobalAddExpense && pickedGroupId ? { group_id: pickedGroupId } : {}),
        ...(!transaction ? {client_request_id:requestId} : {}),
      };
      if (!transaction) {
        draft = await saveSnapshot(user.id,waitingForPeople);
        attempted.current=true;
        setKept(true); baseline.current=fingerprint;
        if (!stillCurrent.current) return;
        if (waitingForPeople) {
          setProblem(expired ? "Your session has expired. Please sign in again. This bill is kept on this phone." : denied ? permissionMessage : waitingForDefaults ? "This bill is kept on this phone. Choose a split or reload group settings." : "This bill is kept on this phone. Load the group members before trying again.");
          return;
        }
        if (!onlineManager.isOnline()) throw new Error("offline");
        let openLedger = !draft.ledger;
        if (!effectiveGroupId && draft.ledger?.kind==="oneoff" && retrying && !confirmedBill.current) {
          // The people may have changed, or kept this ledger as a group, while
          // the bill waited here. Unless an earlier try already saved it, ask
          // for the ledger again: the server reuses it only for the same people.
          const {data:sent,error,status} = await supabase.from("transactions").select("id")
            .eq("user_id",user.id).eq("client_request_id",requestId).maybeSingle();
          if (!stillCurrent.current) return;
          if (error) throw Object.assign(new Error(error.message),{status});
          openLedger = !sent;
        }
        if (!effectiveGroupId && openLedger) {
          const ledger = await openFastPathLedger(others,{
            viewerUserId:user.id,openDirect:createOrGetDirectGroup,
            openOneoff:people=>createOneoffGroup(supabase,people),fetchParticipants:id=>fetchParticipants(id,true),
          });
          if (!stillCurrent.current) return;
          ledgerRef.current=ledger;
          draft = await trackExpenseWrite(draft.userId,persistExpense({...draft,ledger}));
        }
      }
      const ledger = draft?.ledger;
      const body = ledger ? inLedger(payload,ledger) : payload;
      if (!stillCurrent.current) return;
      const destination=body.group_id ?? effectiveGroupId;
      if (!transaction && !confirmedBill.current && destination && type==="expense") {
        const latest=await fetchParticipants(destination,true);
        if (!stillCurrent.current) return;
        const current=new Set(latest.filter(p=>p.type!=="former").map(p=>p.id));
        const chosen=[body.paid_by_participant_id,...(body.payers??[]).map(p=>p.participant_id),
          ...(body.split_among_participant_ids??[])];
        if (chosen.some(id=>id && !current.has(id))) {
          if (effectiveGroupId) {
            queryClient.setQueryData(queryKeys.participants(destination),latest);
            setPaidBy(current.has(paidBy)?paidBy:"");
            setPaidAmong(paidAmong.filter(id=>current.has(id)));
            setSplitAmong(splitAmong.filter(id=>current.has(id)));
            didDefaultSplitRef.current=true;
            setExpanded(true);
          } else {
            ledgerRef.current=undefined;
            setShowGroupPicker(true);
          }
          setProblem("Someone left this group. Check who paid and who shared the bill before saving.");
          return;
        }
      }
      if (!onlineManager.isOnline()) throw new Error("offline");
      const saved: Partial<Transaction> | void | null = confirmedBill.current ?? await onSave(retrying ? {...body,recoveringDraft:true} : body);
      if (!stillCurrent.current) return;
      const savedId = saved?.id ?? transaction?.id;
      const savedGroupId = saved?.group_id ?? transaction?.group_id ?? body.group_id ?? effectiveGroupId;
      if (!savedGroupId || (!savedId && (receiptDrafts.length || removedReceiptIds.length))) throw new Error("Save could not be confirmed.");
      if (draft && savedId && savedGroupId) {
        confirmed=true;
        confirmedBill.current={id:savedId,group_id:savedGroupId};
        draft=await trackExpenseWrite(draft.userId,persistExpense({...draft,confirmedBill:confirmedBill.current}));
      }
      if (!stillCurrent.current) return;
      if (retrying && savedId) {
        const {data:stored,error,status} = await supabase.from("transactions")
          .select("id,group_id,amount,description,date,type,category,currency,paid_by_participant_id,splits:transaction_splits(participant_id,amount),payers:transaction_payers(participant_id,amount)")
          .eq("user_id",user.id).eq("id",savedId).single();
        if (status===401 || (error as {status?:number}|null)?.status===401 ||
            error?.code==="PGRST301" || /^(Unauthorized|Not authenticated|JWT expired|JWT has expired)$/i.test(error?.message ?? "")) {
          setProblem("Your session has expired. Please sign in again. This bill is kept on this phone.");
          return;
        }
        if (error || !stored) {
          setProblem("The bill is saved. Couldn't check its details. Your changes are kept on this phone.");
          return;
        }
        if (!matchesExpense({...body,group_id:body.group_id ?? effectiveGroupId},stored as Transaction)) {
          setProblem("The original bill is saved. These changes and photos are kept on this phone. Open the saved bill to edit it.");
          return;
        }
      }
      confirmed = true;
      const matching = savedGroupId === (body.group_id ?? effectiveGroupId);
      const summary = !transaction && isGroupExpense && allParticipantIds.length>=2 && matching ? expenseSaveSummary(ledger ? payload : {
        ...payload, ...saved,
        splits:saved?.splits?.length ? saved.splits : payload.splits,
        payers:saved?.payers?.length ? saved.payers : payload.payers,
      },availableParticipants,user.id) : null;
      const finish = async (skipped=false,removal=false) => {
        if (!stillCurrent.current) return;
        if (draft?.unreadPhotos?.length) {
          skipped=true;
          await trackExpenseWrite(draft.userId,persistExpense({...draft,photosOnly:true,receipts:photos}));
        } else if (draft) {
          const completed=draft;
          await trackExpenseWrite(completed.userId,releaseExpensePhotos(completed).then(()=>forgetExpense(AsyncStorage,completed))).catch(()=>{});
        }
        if (!stillCurrent.current) return;
        discarded.current=true;
        if (ledger && matching && onPeopleSaved) {
          onPeopleSaved({ledger,autoName:oneoffAutoName(others),message:skipped ? "Saved without the receipt." : summary?.named ?? summary?.aggregate ?? "Saved"});
          return;
        }
        onSaveConfirmed?.(savedGroupId);
        if (skipped) onReceiptSkipped?.(removal);
        else if (summary) onExpenseSaved?.(summary);
        onDismiss();
      };
      // A confirmed expense is never submitted again to retry a photo.
      const photos = [...(draft?.receipts ?? receiptDrafts)];
      const removals = [...removedReceiptIds];
      if (!stillCurrent.current || !matching) return;
      if (photos.every(photo=>photo.kind==="saved") && !removedReceiptIds.length) {await finish();return;}
      if (draft && draft.confirmedBill) {
        draft=await trackExpenseWrite(draft.userId,persistExpense({...draft,photosOnly:true}));
      }
      let busy=false;
      async function refreshReceipts() {
        const current=await currentExpenseReceipts({
          ownerId:user!.id,isCurrent:()=>stillCurrent.current,
          groupId:savedGroupId!,transactionId:savedId!,
        });
        if (stillCurrent.current) await commitExpenseReceiptsToCache(queryClient,savedGroupId!,savedId!,current);
      }
      async function upload() {
        if (busy || !stillCurrent.current) return;
        busy=true;
        setLoading(true);
        try {
          await syncExpenseReceipts({
            ownerId:user!.id,isCurrent:()=>stillCurrent.current,
            groupId:savedGroupId!,transactionId:savedId!,drafts:photos,removedIds:removals,
            onUploaded:async(index,receipt)=>{
              if (!stillCurrent.current) return;
              photos[index]={kind:"saved",receipt};
              if (draft) draft=await trackExpenseWrite(draft.userId,persistExpense({...draft,receipts:[...photos]}));
            },
          });
          await refreshReceipts().catch(()=>{
            if (stillCurrent.current) void queryClient.invalidateQueries?.({queryKey:queryKeys.transactionsFeed(savedGroupId!)});
          });
          await finish();
        } catch (failure) {
          const removal=removals.length>0;
          if (stillCurrent.current) await refreshReceipts().catch(()=>{});
          setReceiptRetry({removal,retry:upload,done:()=>finish(true,removal)});
        } finally {busy=false;setLoading(false);}
      }
      await upload();
    } catch (error) {
      const api=error as {code?:string;status?:number}|null;
      if (draft && (api?.status===401 || /^(Unauthorized|Not authenticated|JWT expired|JWT has expired)$/i.test((error as Error)?.message ?? ""))) {
        setProblem("Your session has expired. Please sign in again. This bill is kept on this phone.");
      } else if (api?.code==="PERMISSION_DENIED" || (api?.status===403 && !/guest can have/i.test(getUserFriendlyErrorMessage(error)))) {
        setProblem("You don't have permission to perform this action.");
      } else if (confirmed || transaction || !draft) {
        setProblem(getUserFriendlyErrorMessage(error));
      } else {
        const message = getUserFriendlyErrorMessage(error);
        setProblem(/session has expired/i.test(message) ? "Your session has expired. Please sign in again. This bill is kept on this phone." :
          fastPathFailureKind(error,onlineManager.isOnline())==="offline" ? "This bill is kept on this phone. Tap Try again when you're back online." :
          /permission|guest can have/i.test(message) ? message : "SharedMoney couldn't save it just now. It's kept on this phone, so nothing is lost.");
      }
    } finally {submitting.current=false;setLoading(false);}
  };

  const handleDelete = () => {
    if (!onDelete || !transaction || loading) return;
    if (!onlineManager.isOnline()) {
      setProblem("Unable to connect to the server. Please check your internet connection and try again.");
      return;
    }
    const deleteTransaction = async () => {
      setLoading(true);
      try {
        await onDelete();
      } catch (error) {
        setProblem(getUserFriendlyErrorMessage(error));
      } finally {
        setLoading(false);
      }
    };

    void deleteTransaction();
  };

  const isSaveDisabled = loading;

  const filteredCurrencies = useMemo(
    () => filterCurrencies(currencySearch),
    [currencySearch]
  );

  useEffect(() => {
    if (!showCurrencyPicker) {
      setCurrencySearch("");
    }
  }, [showCurrencyPicker]);

  const solo = isGroupExpense && isSoloGuardActive({
    isEditing: !!transaction,
    splitParticipantIds: splitAmong,
    payerParticipantIds: payerMode === "single" ? [paidBy] : paidAmong,
    currentParticipantId: currentUserParticipantId,
  });
  const soloGuardActive = solo && showSolo;
  // New bill: tag every create with intentional_solo. Edits: undefined, payload as today.
  const saveIntentionalSolo = !transaction ? false : undefined;
  const otherActiveParticipants = activeParticipants
    .filter((person) => person.id !== currentUserParticipantId);

  // Someone added from the picker joins this bill once they load as a participant.
  useEffect(() => {
    if (soloPendingAddIds.length === 0) return;
    const activeIds = activeParticipants.map((person) => person.id);
    const { changed, pendingIds } = mergeLoadedSoloAdds([], soloPendingAddIds, activeIds);
    if (!changed) return;
    // Return state: they show selected in Split among, so the guard and notice go away.
    didDefaultSplitRef.current = true;
    setSplitAmong((current) => mergeLoadedSoloAdds(current, soloPendingAddIds, activeIds).splitParticipantIds);
    setSplitAmongError("");
    setSoloPendingAddIds(pendingIds);
  }, [activeParticipants, soloPendingAddIds]);

  // Pending adds belong to one group; drop them if the bill moves to another.
  useEffect(() => {
    setSoloPendingAddIds([]);
  }, [effectiveGroupId]);

  const openSoloAddPerson = () => {
    if (!effectiveGroupId) return;
    if (showSoloPeoplePicker && Platform.OS === "ios") {
      soloAddAfterPickerRef.current = true;
      setShowSoloPeoplePicker(false);
      return;
    }
    setShowSoloPeoplePicker(false);
    setShowSoloAddPeople(true);
  };

  const handleSoloPickerDismissed = () => {
    if (!soloAddAfterPickerRef.current) return;
    soloAddAfterPickerRef.current = false;
    setShowSoloAddPeople(true);
  };

  // "Add who shared it": pick from the group's other people, or add someone new.
  const handleAddWhoShared = () => {
    if (loading) return;
    Keyboard.dismiss();
    if (otherActiveParticipants.length > 0) {
      setShowSoloPeoplePicker(true);
    } else {
      openSoloAddPerson();
    }
  };

  const handleSoloAddMember = async (person: {
    fullName?: string;
    email?: string | null;
    phone?: string | null;
    countryCode?: string | null;
    sourceParticipantId?: string;
  }) => {
    if (!effectiveGroupId) throw new Error("Invalid request");
    if (!onlineManager.isOnline()) throw new Error("Unable to connect to the server. Check your internet connection and try again.");
    const result: unknown = await addMember.mutate({
      groupId: effectiveGroupId,
      fullName: person.fullName,
      email: person.email || null,
      phone: person.phone || null,
      countryCode: person.countryCode || null,
      sourceParticipantId: person.sourceParticipantId,
    });
    // A name or email add returns the participant; a phone add returns an invitation.
    void refreshParticipants();
    const addedId = !person.phone && result && typeof result === "object"
      ? (result as { id?: unknown }).id
      : undefined;
    if (typeof addedId === "string" && addedId) {
      setSoloPendingAddIds((current) => [...new Set([...current, addedId])]);
    }
    return result;
  };

  const fingerprint = JSON.stringify([amount,description,date,category,currency,pickedGroupId,others,paidBy,
    payerMode,paidAmong,payerAmounts,payerShares,payerSplitMode,splitAmong,splitMode,splitAmounts,splitShares,
    receiptDrafts,removedReceiptIds]);
  const baseline = useRef<string|null>(null);
  const initialLocalDate=useRef(localDateString(new Date()));
  const earlyChanges=!!(amount || description || category || receiptDrafts.length ||
    currencyTouched.current || (date && date!==initialLocalDate.current) || payerMode!=="single" ||
    (paidBy && paidBy!==currentUserParticipantId) ||
    paidAmong.length || Object.keys(splitAmounts).length || (didDefaultSplitRef.current && !splitAmong.length));
  const selectionRef = useRef<FastPathPerson[] | null>(null);
  const discarded = useRef(false);
  const keepingSelection = useRef(false);
  const pickerSnapshot = (people: FastPathPerson[]) => {
    const selected = new Set(["me", ...people.map(p => p.key)]);
    const pending = pendingCreation.current;
    return {
      others: people, groupId: undefined, ledger: undefined, pendingMapping: undefined,
      paidBy: selected.has(paidBy) ? paidBy : "me",
      paidAmong: paidAmong.filter(id => selected.has(id)),
      splitAmong: pickerSplitOrder(splitAmong, allParticipantIds, [...selected]),
      pendingCreation: pending ? { group: pending.group, ids: [...pending.ids] } : undefined,
    };
  };
  // A background 401 can remove the editor without going through Save.
  // Capture only the last committed render of the original account. Normal
  // exits and writes already owned by Save must never resurrect a bill.
  const interrupted = useRef<(() => void) | null>(null);
  React.useLayoutEffect(() => {
    const owner = editorOwner.current;
    if (!owner || user?.id !== owner) return;
    interrupted.current = () => {
      if (transaction || !date || discarded.current || submitting.current || keepingSelection.current || receiptRetry) return;
      const people = showGroupPicker ? selectionRef.current : null;
      const changedSelection = people && JSON.stringify(people) !== JSON.stringify(others);
      const dirty = baseline.current === null ? earlyChanges || earlySelection.current : baseline.current !== fingerprint;
      if (!dirty && !changedSelection && !pendingCreation.current) return;
      const override = people && (changedSelection || pendingCreation.current) ? pickerSnapshot(people) : undefined;
      void saveSnapshot(owner, !override && !!effectiveGroupId && (waitingForDefaults || !isGroupExpense || !!mapping.current), override)
        .catch(() => {}); // The editor is gone. Never delay sign-out or claim success.
    };
  });
  React.useLayoutEffect(() => () => {
    stillCurrent.current = false;
    interrupted.current?.();
    interrupted.current = null;
  }, [user?.id]);

  const expireSolo=async(people?:FastPathPerson[])=>{
    setShowGroupPicker(false);
    setShowSoloAddPeople(false);
    if (!user?.id || editorOwner.current!==user.id || !stillCurrent.current || keepingSelection.current) return;
    if (transaction) {setProblem("Your session has expired. Please sign in again.");return;}
    keepingSelection.current=true;
    setLoading(true);
    try {
      if (people) {
        const snapshot=pickerSnapshot(people);
        await saveSnapshot(user.id,false,snapshot);
        setOthers(people);setPickedGroupId(undefined);setPaidBy(snapshot.paidBy);
        setPaidAmong(snapshot.paidAmong);setSplitAmong(snapshot.splitAmong);
        mapping.current=null;ledgerRef.current=undefined;
      } else await saveSnapshot(user.id,false);
      if (!stillCurrent.current) return;
      attempted.current=true;
      baseline.current=people?null:fingerprint;
      setKept(true);
      setProblem("Your session has expired. Please sign in again. This bill is kept on this phone.");
    } catch {
      setProblem("Couldn't keep this bill on this phone. Check your storage and try again.");
    } finally {keepingSelection.current=false;setLoading(false);}
  };
  useEffect(()=>{
    // Only absorb automatic allocation changes when the preceding state
    // was clean. Edits made while the query was loading stay dirty.
    if (automaticChange.current!==null && automaticChange.current!==fingerprint) {
      if (baseline.current===automaticChange.current) baseline.current=fingerprint;
      automaticChange.current=null;
    }
    if (date && baseline.current===null && (!groupId || transaction || (!earlyChanges && !earlySelection.current && didDefaultSplitRef.current && paidBy && splitAmong.length))) {
      baseline.current=fingerprint;
    }
  },[date,groupId,transaction,paidBy,splitAmong,fingerprint]);
  const leave = (via:"skip"|"back")=>{discarded.current=true; return onSkipFirstRun ? onSkipFirstRun(via) : onDismiss();};
  const requestLeave = (via:"skip"|"back")=>{
    if (loading) return;
    if (receiptRetry) return receiptRetry.done();
    if (baseline.current===null ? earlyChanges || earlySelection.current : baseline.current!==fingerprint) {
      setConfirm(via);
    } else leave(via);
  };
  const cancelPicker = () => {
    selectionRef.current=null;
    pendingCreation.current=null;
    setShowGroupPicker(false);
  };
  const handleBack = ()=>requestLeave("back");
  const handleHardwareBack = useCallback(() => {
    if (confirm) {setConfirm(null);return true;}
    if (showGroupPicker) {cancelPicker();return true;}
    if (showCurrencyPicker) {
      setShowCurrencyPicker(false);
      return true;
    }
    if (showPaidByPicker) {
      setShowPaidByPicker(false);
      return true;
    }
    if (showCategoryPicker) {
      setShowCategoryPicker(false);
      return true;
    }
    if (
      showDatePicker &&
      (Platform.OS === "android" || Platform.OS === "web")
    ) {
      setShowDatePicker(false);
      return true;
    }
    handleBack();
    return true;
  }, [handleBack, showCurrencyPicker, showPaidByPicker, showCategoryPicker, showDatePicker]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", handleHardwareBack);
    const key=(event:KeyboardEvent)=>{
      if (event.key==="Escape" && !showSoloPeoplePicker && !showSoloAddPeople && !showRateEditor) {
        event.preventDefault();handleHardwareBack();
      }
    };
    if (Platform.OS==="web") document.addEventListener("keydown",key);
    return () => {
      subscription.remove();
      if (Platform.OS==="web") document.removeEventListener("keydown",key);
    };
  }, [handleHardwareBack]);

  const categoryPickerItems = useMemo(
    () => [
      {
        key: "none",
        label: "No category",
        value: "",
        icon: "help-circle-outline",
        type: "none" as const,
      },
      ...CATEGORY_OPTIONS.map((option) => ({
        key: option.value,
        label: option.label,
        value: option.value,
        icon: option.icon,
        type: "preset" as const,
      })),
      {
        key: "custom",
        label: "Custom...",
        value: "",
        icon: "pencil-outline",
        type: "custom" as const,
      },
    ],
    []
  );

  const largeText = fontScale >= 1.5;
  const guidance = useSaveGuidance(scrollViewRef, amountInputRef, descriptionInputRef,
    bottomBarHeight, isKeyboardVisible, largeText, soloGuardActive && width <= 320);
  function guideToError(field: Field) {
    if (field !== "AMOUNT_INVALID" && field !== "DESCRIPTION_INVALID") setExpanded(true);
    revealDetailsCardRef.current = false;
    guidance.guide(field);
  }
  // Keyboard and assistive-technology actions may not generate a touch.
  useEffect(() => {
    if (!paidByError && !splitAmongError && !dateError && !amountError && !descriptionError) {
      guidance.cancel();
    }
  }, [paidByError, splitAmongError, dateError, amountError, descriptionError, guidance.cancel]);

  const sectionError = (field: Field, message: string) => message ? (
    <View accessible accessibilityLabel={message} ref={guidance.errorRef(field)}>
      <Text variant="bodySmall" accessibilityLiveRegion="none" style={{ color: theme.colors.error, marginBottom: 8 }}>
        {message}
      </Text>
    </View>
  ) : null;

  // The ScrollView shrinks by keyboardLiftPx and the sticky bar lifts by the
  // same amount (`bottom: keyboardLiftPx`), so the bar still overlays the bottom
  // of the ScrollView and the visible area is the measured frame minus the bar.
  const revealDetailsCard = useCallback(() => {
    const card = detailsCardLayoutRef.current;
    const viewportHeight = getStickyBarScrollViewportHeight(
      scrollViewportHeightRef.current,
      guidance.inset
    );
    if (!card || viewportHeight <= 0) return;
    scrollViewRef.current?.scrollTo({
      y: scrollYToRevealBlock({
        blockY: card.y,
        blockHeight: card.height,
        viewportHeight,
      }),
      animated: true,
    });
  }, [guidance.inset]);

  useEffect(() => {
    if (revealDetailsCardRef.current) {
      revealDetailsCard();
    }
  }, [revealDetailsCard]);

  const handleAmountNext = useCallback(() => {
    revealDetailsCardRef.current = true;
    descriptionInputRef.current?.focus();
    requestAnimationFrame(revealDetailsCard);
  }, [revealDetailsCard]);

  const displayAmount = transaction && !amountFocused ? amount.replace(/^\d+/,v=>v.replace(/\B(?=(\d{3})+(?!\d))/g,",")) : amount;
  const heroAmountInputSize = getHeroAmountInputWidth(
    displayAmount.length,
    heroAmountWidth,
    fontScale
  );

  const webHeroAmountInputStyle =
    Platform.OS === "web"
      ? ({
          // RN Web focus ring; not in core TextStyle typings.
          outlineStyle: "solid",
          outlineWidth: guidance.ring === "AMOUNT_INVALID" ? 2 : 0,
          outlineColor: theme.colors.primary,
        } as const)
      : null;

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      edges={["top", "left", "right"]}
    >
      {/* Header */}
      <Appbar.Header style={[styles.header, { backgroundColor: theme.colors.background }]}>
        <IconButton
          icon="close"
          iconColor={theme.colors.onSurface}
          onPress={handleBack}
          accessibilityLabel="Close"
          testID="transaction-form-back-button"
        />
        {onSkipFirstRun ? (
          <Text
            variant="labelMedium"
            testID="first-run-expense-step-label"
            style={[styles.firstRunStepLabel, { color: theme.colors.primary }]}
          >
            {FIRST_RUN_COPY.step2Label}
          </Text>
        ) : (
          <Appbar.Content
            title={transaction ? "Edit expense" : "New expense"}
            titleStyle={{ fontWeight: "600", textAlign:"center", fontSize:17, marginRight:transaction?0:48 }}
          />
        )}
        {onSkipFirstRun ? (
          <Button
            mode="text"
            compact
            onPress={() => requestLeave("skip")}
            disabled={loading}
            testID="first-run-skip-expense"
            contentStyle={styles.firstRunSkipContent}
          >
            {FIRST_RUN_COPY.skipLabel}
          </Button>
        ) : null}
        {transaction && onDelete && (
          <Appbar.Action
            icon="delete-outline"
            onPress={()=>setConfirm("delete")}
            iconColor={theme.colors.error}
            accessibilityLabel="Delete expense"
            testID="delete-expense-button"
          />
        )}
      </Appbar.Header>

      <View style={[styles.keyboardView, { paddingBottom: keyboardLiftPx }]}>
        <ScrollView
          pointerEvents={loading ? "none" : "auto"}
          ref={scrollViewRef}
          style={styles.scrollView}
          contentContainerStyle={[
            styles.scrollContent,
            // Bar overlays the scroll view; measured height includes safe-area padding.
            { paddingBottom: getStickyBarScrollInset(guidance.inset) },
          ]}
          onLayout={(event) => {
            scrollViewportHeightRef.current = event.nativeEvent.layout.height;
            guidance.setViewport(event.nativeEvent.layout.height);
            if (revealDetailsCardRef.current) revealDetailsCard();
          }}
          onScrollBeginDrag={guidance.cancel}
          onContentSizeChange={guidance.reveal}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View ref={guidance.content} collapsable={false} style={{ paddingTop: onSkipFirstRun ? 4 : 16 }}>
          {onSkipFirstRun ? (
            <View style={styles.firstRunIntro} testID="first-run-expense-step-hint">
              <Text
                variant="headlineSmall"
                testID="first-run-expense-title"
                style={[styles.firstRunTitle, { color: theme.colors.onBackground }]}
              >
                {FIRST_RUN_COPY.step2Title}
              </Text>
              {firstRunGroupLabel ? (
                <Text
                  variant="bodyMedium"
                  numberOfLines={1}
                  testID="first-run-expense-group"
                  style={[styles.firstRunGroupLabel, { color: theme.colors.onSurfaceVariant }]}
                >
                  {firstRunGroupLabel}
                </Text>
              ) : null}
            </View>
          ) : null}
          {/* HERO AMOUNT SECTION */}
          <View
            style={[
              styles.heroAmountContainer,
              onSkipFirstRun && styles.firstRunHeroAmountContainer,
            ]}
            onLayout={(event) => {
              const nextWidth = event.nativeEvent.layout.width;
              setHeroAmountWidth((prev) => (prev === nextWidth ? prev : nextWidth));
            }}
          >
            <View {...guidance.block("AMOUNT_INVALID")} style={{ alignItems: "center", width: "100%" }}>
              <View style={styles.heroAmountInputRow}>
                <Text
                  variant="displayMedium"
                  style={[styles.heroAmountText, { color: theme.colors.onSurface }]}
                >
                  {getCurrencySymbol(currency)}
                </Text>
                <RNTextInput
                  editable={!loading}
                  ref={amountInputRef}
                  value={displayAmount}
                  onChangeText={(text) => {
                    if (submitting.current) return;
                    // Only allow numbers and one decimal point
                    const cleaned = text.replace(/[^0-9.]/g, '');
                    const parts = cleaned.split('.');
                    if (parts.length > 2) return;
                    if (parts[1]?.length > 2) return;
                    guidance.cancel();
                    setAmount(cleaned);
                    if (paidAmong.length) setPaidByError("");
                    if (effectiveSplitIds.length) setSplitAmongError("");
                    if (amountError) setAmountError("");
                  }}
                  keyboardType="decimal-pad"
                  placeholder="0"
                  placeholderTextColor={theme.colors.onSurfaceDisabled}
                  inputAccessoryViewID={
                    Platform.OS === "ios" ? AMOUNT_INPUT_ACCESSORY_ID : undefined
                  }
                  style={[
                    styles.heroAmountInput,
                    {
                      color: theme.colors.onSurface,
                    },
                    heroAmountInputSize,
                    webHeroAmountInputStyle,
                  ]}
                  testID="amount-input"
                  onFocus={() => {setAmountFocused(true);guidance.focus("AMOUNT_INVALID");}}
                  onBlur={() => {setAmountFocused(false);guidance.blur("AMOUNT_INVALID");}}
                  accessibilityLabel={[`Expense amount, ${currency}`, amountError].filter(Boolean).join(". ")}
                  autoFocus={!transaction}
                  selectTextOnFocus
                />
              </View>
              {amountError && (
                <Text variant="bodySmall" accessibilityLiveRegion="none" style={{ color: theme.colors.error, marginTop: 4 }}>
                  {amountError}
                </Text>
              )}

            </View>
            {/* Currency Chip */}
            <Chip 
              mode="flat"
              onPress={() => setShowCurrencyPicker(true)}
              style={styles.currencyChip}
              disabled={loading}
              testID="currency-chip"
            >
              {currency}
            </Chip>
            {groupSettings?.enabled && settlementCurrency && settlementCurrency !== currency ? (
              <ConvertedAmountHint
                amount={convertAmount(Number.parseFloat(amount) || 0, currency, settlementCurrency, rateBook) ?? 0}
                currency={settlementCurrency}
                quote={resolveRate(currency, settlementCurrency, rateBook)}
                onPressRate={() => setShowRateEditor(true)}
              />
            ) : null}
          </View>

          <View
            style={{marginBottom:20,alignSelf:"center",width:"80%",maxWidth:400}}
            onLayout={(event) => {
              const { y, height } = event.nativeEvent.layout;
              detailsCardLayoutRef.current = { y, height };
            }}
          >
              <View {...guidance.block("DESCRIPTION_INVALID")}>
                <TextInput
                  ref={descriptionInputRef}
                  onFocus={() => guidance.focus("DESCRIPTION_INVALID")}
                  testID="description-input"
                  accessibilityLabel={["Description", descriptionError].filter(Boolean).join(". ")}

                  value={description}
                  onChangeText={(text) => {
                    guidance.cancel();
                    setDescription(text);
                    if (descriptionError) setDescriptionError("");
                  }}
                  mode="flat"
                  disabled={loading}
                  error={!!descriptionError}
                  style={[styles.flatInput,{fontSize:20,textAlign:"center"}]}
                  contentStyle={Platform.OS === "web" ? {
                    outlineStyle: "solid", outlineWidth: guidance.ring === "DESCRIPTION_INVALID" ? 2 : 0,
                    outlineColor: theme.colors.primary,
                  } : undefined}
                  underlineColor={theme.colors.outlineVariant}
                  placeholder="What was it for?"
                  returnKeyType="done"
                  onSubmitEditing={Keyboard.dismiss}
                  onBlur={() => {
                    guidance.blur("DESCRIPTION_INVALID");
                    revealDetailsCardRef.current = false;
                  }}
                />
                {descriptionError && (
                  <Text variant="bodySmall" accessibilityLiveRegion="none" style={{ color: theme.colors.error, marginLeft: largeText ? 0 : 12 }}>
                    {descriptionError}
                  </Text>
                )}

              </View>
          </View>

          <Card mode="contained" style={[styles.card,{backgroundColor:theme.colors.surface,marginBottom:4}]}>
            <Card.Content>
              <Pressable accessibilityRole="button" disabled={!isGlobalAddExpense || loading}
                onPress={()=>setShowGroupPicker(true)} style={styles.summaryRow}>
                <Icon source="account-multiple-outline" size={24} color={theme.colors.onSurfaceVariant}/>
                <View style={{flex:1}}>
                <Text variant="titleMedium">Who's in?</Text>
                <Text variant="bodyLarge">{targetGroupName || createdName || others.map(p=>p.name).join(", ") || "Choose a group or people"}</Text>
                {!!effectiveGroupId && activeParticipants.length===1 && <Text>Just you so far</Text>}
                {!!effectiveGroupId && activeParticipants.length>1 && <Text>{activeParticipants.map(p=>p.user_id===user?.id?"You":p.full_name).join(", ")}</Text>}
                </View>
                {isGlobalAddExpense && <Icon source="chevron-right" size={22}/>}
              </Pressable>
              {waitingForDefaults && groupDefaultQuery.error && <>
                <Text>Couldn't load the usual split. Choose a split or reload group settings.</Text>
                <Button onPress={()=>void groupDefaultQuery.refetch()}>Reload group settings</Button>
              </>}
              {participantsError && effectiveGroupId ? <Button onPress={()=>void refreshParticipants()}>Try again</Button> : null}
              {groupPickError ? <Text style={{color:theme.colors.error}}>{groupPickError}</Text> : null}
              {isGroupExpense && <>
                <Divider/>
                <Pressable accessibilityRole="button" accessibilityState={{expanded}} disabled={loading}
                  onPress={()=>{Keyboard.dismiss();setExpanded(!expanded);}} style={styles.summaryRow}>
                  <Icon source="call-split" size={24} color={theme.colors.onSurfaceVariant}/>
                  <Text accessibilityLiveRegion="polite" variant="titleMedium" style={{flex:1}}>
                    Paid by {payerMode==="multiple" ? "several people" : paidBy===currentUserParticipantId ? "you" : paidByParticipant?.full_name} · split {splitMode==="equal"?"equally":splitMode==="shares"?"by shares":"by amounts"}
                  </Text>
                  <Icon source={expanded?"chevron-up":"chevron-down"} size={22}/>
                </Pressable>
              </>}
            </Card.Content>
          </Card>
          {isGroupExpense && expanded && (
            <Card style={styles.card} mode="outlined">
              <Card.Content>
                <View {...guidance.block("PAYERS_INVALID")}>
                  {payerMode === "single" ? (
                    <View style={styles.sectionHeaderWithAction}>
                      <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                        Paid by
                      </Text>
                      {availableParticipants.length > 1 ? (
                        <Button
                          mode="text"
                          compact
                          onPress={switchToMultiplePayers}
                          disabled={loading}
                          testID="paid-by-mode-toggle"
                        >
                          Multiple people
                        </Button>
                      ) : null}
                    </View>
                  ) : null}
                  {payerMode === "single" && sectionError("PAYERS_INVALID", paidByError)}

                  {payerMode === "multiple" ? (
                    <SplitAmongEditor
                      title="Paid by"
                      hideEqual
                      hideSelectAll
                      hideRowRemove
                      quietSummary
                      youIds={currentUserParticipantId ? [currentUserParticipantId] : []}
                      editorTestID="paid-by-editor"
                      remainingTestID="paid-by-remaining-label"
                      leftoverTestID="paid-by-leftover-button"
                      chipTestIDPrefix="paid-by-chip"
                      amountTestIDPrefix="paid-by-amount-input"
                      modeTestID="paid-by-mode-dropdown"
                      participants={availableParticipants}
                      selectedIds={paidAmong}
                      amounts={payerAmounts}
                      shares={payerShares}
                      mode={payerSplitMode === "equal" ? "unequal" : payerSplitMode}
                      totalAmount={parsedTotalAmount}
                      currency={currency}
                      validationMessage={sectionError("PAYERS_INVALID", paidByError)}
                      onAmountFocus={guidance.cancel}
                      disabled={loading}
                      areAllSelected={areAllPayersSelected}
                      onToggleMember={handleTogglePayer}
                      onToggleAll={handleToggleAllPayers}
                      onModeChange={handlePayerModeChange}
                      onAmountChange={handlePayerAmountChange}
                      onShareChange={handlePayerShareChange}
                      onSplitRemaining={handlePayerRemaining}
                      onSwitchToSingle={switchToSinglePayer}
                    />
                  ) : useInlineChipsForPaidBy ? (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      style={styles.chipScrollView}
                    >
                      {availableParticipants.map((p) => {
                        const isSelected = paidBy === p.id;
                        const displayName = resolveParticipantNameString({
                          currentUserId: user?.id,
                          participantId: p.id,
                          userId: p.user_id,
                          row: p,
                          participants: [p],
                        });
                        const isFormer = p.type === "former";
                        return (
                          <Chip
                            key={p.id}
                            selected={isSelected}
                            onPress={() => {
                              setPaidBy(p.id);
                              if (paidByError) setPaidByError("");
                            }}
                            style={[
                              styles.chip,
                              isFormer && styles.formerChip,
                              !isSelected && { backgroundColor: theme.colors.surfaceVariant },
                            ]}
                            theme={{
                              colors: {
                                secondaryContainer: theme.colors.primaryContainer,
                                onSecondaryContainer: theme.colors.onPrimaryContainer,
                              },
                            }}
                            disabled={loading}
                            showSelectedCheck={true}
                            testID={`paid-by-chip-${p.email || p.id}`}
                          >
                            {displayName}
                          </Chip>
                        );
                      })}
                    </ScrollView>
                  ) : (
                    <Button
                      mode="outlined"
                      onPress={() => setShowPaidByPicker(true)}
                      style={styles.paidByButton}
                      icon="account"
                      contentStyle={{ justifyContent: "flex-start" }}
                      disabled={loading}
                    >
                      {paidByParticipant
                        ? resolveParticipantNameString({
                          currentUserId: user?.id,
                          participantId: paidByParticipant.id,
                          userId: paidByParticipant.user_id,
                          row: paidByParticipant,
                          participants: [paidByParticipant],
                        })
                        : "Select who paid"}
                    </Button>
                  )}

                </View>
                <Divider style={styles.divider} />

                <View {...guidance.block("SPLITS_INVALID")}>
                  <SplitAmongEditor
                    participants={availableParticipants}
                    selectedIds={splitAmong}
                    amounts={splitAmounts}
                    excludedAmountIds={excludedAmountIds}
                    shares={splitShares}
                    mode={splitMode}
                    totalAmount={parsedTotalAmount}
                    currency={currency}
                    validationMessage={sectionError("SPLITS_INVALID", splitAmongError)}
                    onAmountFocus={guidance.cancel}
                    disabled={loading}
                    areAllSelected={areAllParticipantsSelected}
                    youIds={
                      currentUserParticipantId
                        ? [currentUserParticipantId]
                        : availableParticipants.length === 1
                          ? [availableParticipants[0].id]
                          : []
                    }
                    soloHint={
                      !transaction && availableParticipants.length === 1 && !soloGuardActive
                        ? FIRST_RUN_COPY.soloSplitHint
                        : undefined
                    }
                    notice={soloGuardActive ? <SoloGuardNotice /> : undefined}
                    onToggleMember={handleToggleSplitMember}
                    onToggleAll={handleToggleAllMembers}
                    onModeChange={handleSplitModeChange}
                    onAmountChange={handleSplitAmountChange}
                    onShareChange={handleShareChange}
                    onSplitRemaining={handleSplitRemaining}
                  />
                </View>
              <Divider style={styles.divider} />

              <View {...guidance.block("DATE_INVALID")}>
                {sectionError("DATE_INVALID", dateError)}
                <Pressable onPress={() => setShowDatePicker(true)} disabled={loading}>
                  <View style={styles.dateRow}>
                    <IconButton icon="calendar-outline" size={24} accessible={false} importantForAccessibility="no" />
                    <View style={{ flex: 1 }}>
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                        Date
                      </Text>
                      <Text variant="bodyLarge">
                        {formatDateForDisplay(date)}
                      </Text>
                    </View>
                    <IconButton icon="chevron-right" size={24} accessible={false} importantForAccessibility="no" />
                  </View>
                </Pressable>
              </View>

              <Divider style={styles.divider} />

              <Pressable
                onPress={() => setShowCategoryPicker(true)}
                disabled={loading}
              >
                <View style={styles.selectRow}>
                  <IconButton icon="tag-outline" size={24} accessible={false} importantForAccessibility="no" />
                  <View style={styles.selectRowContent}>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      Category
                    </Text>
                    <Text
                      variant="bodyLarge"
                      numberOfLines={1}
                      style={{
                        color: category.trim() || useCustomCategoryInput
                          ? theme.colors.onSurface
                          : theme.colors.onSurfaceVariant,
                      }}
                    >
                      {useCustomCategoryInput
                        ? category.trim() || "Custom"
                        : category.trim()
                          ? getCategoryDisplayLabel(category)
                          : "No category"}
                    </Text>
                  </View>
                  <IconButton icon="chevron-down" size={24} accessible={false} importantForAccessibility="no" />
                </View>
              </Pressable>

              {useCustomCategoryInput && (
                <TextInput
                  label="Custom category"
                  value={category}
                  onChangeText={setCategory}
                  mode="flat"
                  disabled={loading}
                  style={[styles.flatInput, styles.customCategoryInput]}
                  left={<TextInput.Icon icon="pencil-outline" />}
                  right={
                    category.trim() ? (
                      <TextInput.Icon icon="close" accessibilityLabel="Clear custom category" onPress={() => setCategory("")} />
                    ) : undefined
                  }
                  placeholder="Write your own category"
                />
              )}
              </Card.Content>
            </Card>
          )}
            <View style={{marginTop:8}} testID="expense-receipts-card">
                <ExpenseReceiptEditor
                  group={!!effectiveGroupId && !isHiddenLedger(groupKind ?? groupDefaultQuery.data?.kind)}
                  reserved={initialDraftRef.current?.unreadPhotos?.length ?? 0}
                  drafts={receiptDrafts}
                  disabled={loading}
                  onChange={(next) => {
                    const keptIds = new Set(
                      next.filter((draft) => draft.kind === "saved").map((draft) => draft.receipt.id),
                    );
                    const dropped = receiptDrafts
                      .filter((draft) => draft.kind === "saved" && !keptIds.has(draft.receipt.id))
                      .map((draft) => draft.kind === "saved" ? draft.receipt.id : "")
                      .filter(Boolean);
                    if (dropped.length > 0) {
                      setRemovedReceiptIds((current) => [...new Set([...current, ...dropped])]);
                    }
                    setReceiptDrafts(next);
                  }}
                />
            </View>

          </View>
        </ScrollView>

        {/* STICKY BOTTOM ACTION BAR */}
        {!guidance.hideBar && <Surface
          style={[
            styles.bottomBar,
            {
              bottom: keyboardLiftPx,
              paddingBottom: isKeyboardVisible ? 12 : insets.bottom + 16,
            }
          ]}
          elevation={2}
          onLayout={(event) => {
            const nextHeight = event.nativeEvent.layout.height;
            setBottomBarHeight((prev) => (prev === nextHeight ? prev : nextHeight));
          }}
        >
          {problem ? <View style={{paddingBottom:8}}>
            {kept && <Text variant="titleMedium">{confirmedBill.current ? "Bill saved · Check changes or photos" : "Not saved yet"}</Text>}
            <Text>{problem}</Text>
          </View> : null}
          {problem.includes("session has expired") ?
            <Button mode="contained" onPress={()=>{if (baseline.current!==fingerprint) setConfirm("signin");else void signOut();}}>Sign in</Button>
          : !effectiveGroupId && !others.length && groupPickError ?
            <Button mode="contained" onPress={()=>setShowGroupPicker(true)}>Add who shared it</Button>
          : needsGroup ? <>
            <Text>To split with two or more people, put them in a group.</Text>
            <Button mode="contained" onPress={()=>setShowGroupPicker(true)}>Create group</Button>
          </> : <ExpenseSaveActions
            retry={kept}
            soloGuardActive={soloGuardActive}
            isEditing={!!transaction}
            loading={loading}
            isSaveDisabled={isSaveDisabled}
            largeText={fontScale >= 1.5}
            onSave={(intentionalSolo) => void handleSave(intentionalSolo)}
            saveIntentionalSolo={saveIntentionalSolo}
            onAddWhoShared={effectiveGroupId ? handleAddWhoShared : ()=>setShowGroupPicker(true)}
          />}
        </Surface>}
      </View>

      {Platform.OS === "ios" ? (
        <InputAccessoryView nativeID={AMOUNT_INPUT_ACCESSORY_ID}>
          <View
            style={[
              styles.inputAccessoryBar,
              {
                backgroundColor: theme.colors.surface,
                borderTopColor: theme.colors.outlineVariant,
              },
            ]}
          >
            <Button
              mode="text"
              compact
              onPress={handleAmountNext}
              disabled={loading}
              testID="amount-keyboard-next"
            >
              Next
            </Button>
          </View>
        </InputAccessoryView>
      ) : null}

      {/* Date Picker */}
      {showDatePicker && (
        <>
          {Platform.OS === "ios" && (
            <Modal visible={showDatePicker} transparent animationType="slide">
              <TouchableOpacity 
                style={styles.modalOverlay} 
                activeOpacity={1} 
                onPress={() => setShowDatePicker(false)}
              >
                <View 
                  style={[styles.datePickerModal, { backgroundColor: theme.colors.surface }]}
                  onStartShouldSetResponder={() => true}
                >
                  <View style={styles.datePickerHeader}>
                    <Button onPress={() => setShowDatePicker(false)}>Cancel</Button>
                    <Text variant="titleMedium">Select Date</Text>
                    <Button
                      onPress={() => {
                        setDate(formatDateForInput(selectedDate));
                        setShowDatePicker(false);
                        if (dateError) setDateError("");
                      }}
                    >
                      Done
                    </Button>
                  </View>
                  <DateTimePicker
                    value={selectedDate}
                    mode="date"
                    display="spinner"
                    onChange={handleDateChange}
                    maximumDate={new Date()}
                    style={{ height: 200 }}
                  />
                </View>
              </TouchableOpacity>
            </Modal>
          )}
          {Platform.OS === "android" && (
            <DateTimePicker
              value={selectedDate}
              mode="date"
              display="default"
              onChange={handleDateChange}
              maximumDate={new Date()}
            />
          )}
          {Platform.OS === "web" && (
            <Modal visible={showDatePicker} transparent animationType="slide">
              <View style={styles.modalOverlay}>
                <Pressable
                  style={StyleSheet.absoluteFill}
                  onPress={() => setShowDatePicker(false)}
                />
                <View
                  style={[
                    styles.datePickerModal,
                    {
                      backgroundColor: theme.colors.surface,
                      zIndex: 1,
                    },
                  ]}
                >
                  <View style={styles.datePickerHeader}>
                    <Button onPress={() => setShowDatePicker(false)}>Cancel</Button>
                    <Text variant="titleMedium">Select Date</Text>
                    <Button
                      onPress={() => {
                        setDate(formatDateForInput(selectedDate));
                        setShowDatePicker(false);
                        if (dateError) setDateError("");
                      }}
                    >
                      Done
                    </Button>
                  </View>
                  <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
                    <TransactionWebDateField
                      value={formatDateForInput(selectedDate)}
                      max={formatDateForInput(new Date())}
                      onChange={(iso) => {
                        setSelectedDate(new Date(`${iso}T12:00:00`));
                      }}
                      textColor={theme.colors.onSurface}
                      outlineColor={theme.colors.outline}
                      backgroundColor={theme.colors.surface}
                    />
                  </View>
                </View>
              </View>
            </Modal>
          )}
        </>
      )}

      {/* Paid By Picker Modal (for > 5 participants) */}
      <Modal
        visible={showPaidByPicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPaidByPicker(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setShowPaidByPicker(false)}
        >
          <View
            style={[styles.pickerModal, { backgroundColor: theme.colors.surface }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.pickerHeader}>
              <Text variant="titleLarge">Who paid?</Text>
              <IconButton icon="close" accessibilityLabel="Close payer picker" onPress={() => setShowPaidByPicker(false)} />
            </View>
            <FlatList
              data={availableParticipants}
              keyExtractor={(item) => item.id}
              style={styles.pickerList}
              renderItem={({ item }) => {
                const isSelected = paidBy === item.id;
                const displayName = resolveParticipantNameString({
                  currentUserId: user?.id,
                  participantId: item.id,
                  userId: item.user_id,
                  row: item,
                  participants: [item],
                });
                return (
                  <TouchableOpacity
                    style={[
                      styles.pickerItem,
                      isSelected && { backgroundColor: theme.colors.primaryContainer },
                    ]}
                    onPress={() => {
                      setPaidBy(item.id);
                      setShowPaidByPicker(false);
                      if (paidByError) setPaidByError("");
                    }}
                  >
                    <Text variant="bodyLarge">
                      {displayName}
                    </Text>
                    {isSelected && (
                      <IconButton icon="check" size={20} iconColor={theme.colors.primary} accessible={false} importantForAccessibility="no" />
                    )}
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Category Picker Modal */}
      <Modal
        visible={showCategoryPicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowCategoryPicker(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setShowCategoryPicker(false)}
        >
          <View
            style={[styles.pickerModal, { backgroundColor: theme.colors.surface }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.pickerHeader}>
              <Text variant="titleLarge">Select Category</Text>
              <IconButton icon="close" accessibilityLabel="Close category picker" onPress={() => setShowCategoryPicker(false)} />
            </View>
            <FlatList
              data={categoryPickerItems}
              keyExtractor={(item) => item.key}
              style={styles.pickerList}
              contentContainerStyle={styles.categoryPickerListContent}
              renderItem={({ item }) => {
                const isSelected =
                  item.type === "custom"
                    ? useCustomCategoryInput
                    : item.type === "none"
                      ? !category.trim() && !useCustomCategoryInput
                      : !useCustomCategoryInput &&
                        category.trim().toLowerCase() === item.value.toLowerCase();

                return (
                  <TouchableOpacity
                    style={[
                      styles.pickerItem,
                      isSelected && { backgroundColor: theme.colors.primaryContainer },
                    ]}
                    onPress={() => {
                      if (item.type === "custom") {
                        setUseCustomCategoryInput(true);
                      } else {
                        setCategory(item.value);
                        setUseCustomCategoryInput(false);
                      }
                      setShowCategoryPicker(false);
                    }}
                  >
                    <View style={styles.pickerItemLabel}>
                      <IconButton
                        icon={item.icon}
                        accessible={false}
                        importantForAccessibility="no"
                        size={22}
                        iconColor={theme.colors.onSurfaceVariant}
                        style={styles.pickerItemIcon}
                      />
                      <Text variant="bodyLarge">{item.label}</Text>
                    </View>
                    {isSelected && (
                      <IconButton icon="check" size={20} iconColor={theme.colors.primary} accessible={false} importantForAccessibility="no" />
                    )}
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Currency Picker Modal */}
      <Modal
        visible={showCurrencyPicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowCurrencyPicker(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setShowCurrencyPicker(false)}
        >
          <View
            style={[styles.pickerModal, { backgroundColor: theme.colors.surface }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.pickerHeader}>
              <Text variant="titleLarge">Select Currency</Text>
              <IconButton icon="close" accessibilityLabel="Close currency picker" onPress={() => setShowCurrencyPicker(false)} />
            </View>
            <Searchbar
              placeholder="Search currencies"
              value={currencySearch}
              onChangeText={setCurrencySearch}
              style={styles.currencySearch}
              inputStyle={styles.currencySearchInput}
              autoCorrect={false}
              autoCapitalize="none"
            />
            <FlatList
              data={filteredCurrencies}
              keyExtractor={(item) => item.code}
              style={styles.pickerList}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text variant="bodyMedium" style={styles.currencyEmpty}>
                  No currencies match that search.
                </Text>
              }
              renderItem={({ item }) => {
                const isSelected = currency === item.code;
                return (
                  <TouchableOpacity
                    style={[
                      styles.pickerItem,
                      isSelected && { backgroundColor: theme.colors.primaryContainer },
                    ]}
                    onPress={() => {
                      currencyTouched.current=true; setCurrency(item.code);
                      setShowCurrencyPicker(false);
                    }}
                  >
                    <View style={styles.currencyPickerCopy}>
                      <Text variant="bodyLarge">
                        {item.code} ({item.symbol})
                      </Text>
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                        {item.name}
                      </Text>
                    </View>
                    {isSelected && (
                      <IconButton icon="check" size={20} iconColor={theme.colors.primary} accessible={false} importantForAccessibility="no" />
                    )}
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        </TouchableOpacity>
      </Modal>

      {effectiveGroupId && settlementCurrency ? (
        <ExchangeRateEditor
          visible={showRateEditor}
          from={currency}
          to={settlementCurrency}
          amount={Number.parseFloat(amount) || 1}
          rateBook={rateBook}
          onDismiss={() => setShowRateEditor(false)}
          onSave={(rate) => {
            void setGroupRate(effectiveGroupId, currency, settlementCurrency, rate, "expense");
            setShowRateEditor(false);
          }}
          onResetToMarket={() => {
            void clearGroupRate(effectiveGroupId, currency, settlementCurrency);
            setShowRateEditor(false);
          }}
        />
      ) : null}

      {showGroupPicker && user && <ExpensePeople selectionRef={selectionRef} userId={user.id} groups={selectableGroups} others={others}
        deferRefresh={deferRefresh} pendingRef={pendingCreation} onExpired={people=>void expireSolo(people)}
        multiple={multiple} onClose={cancelPicker}
        onPeople={people=>{
          pendingCreation.current=null;selectionRef.current=null;
          mapping.current=null;
          const ids=["me",...people.map(p=>p.key)];
          if (JSON.stringify(others)!==JSON.stringify(people)) ledgerRef.current=undefined;
          if (pickedGroupId) {setPayerMode("single");setSplitMode("equal");setSplitAmounts({});setSplitShares({});}
          setOthers(people); setPickedGroupId(undefined);setCreatedName("");
          setPaidBy(ids.includes(paidBy)?paidBy:"me");
          setPaidAmong(paidAmong.filter(id=>ids.includes(id)));
          // Keep the rounding order of an existing split. New members go last.
          setSplitAmong(pickerSplitOrder(splitAmong,allParticipantIds,ids));
          didDefaultSplitRef.current=true;
          setShowGroupPicker(false);setGroupPickError("");
        }}
        onGroup={(group,ids)=>{
          pendingCreation.current=null;
          if (group.id!==pickedGroupId) {
            mapping.current=null;
            if (!currencyTouched.current && !amount) setCurrency(getGroupFormDefaultCurrency(queryClient,group.id));
            ledgerRef.current=undefined;
            setPickedGroupId(group.id);setCreatedName(group.name);setOthers([]);
            if (ids) {
              mapping.current={ids,previous:allParticipantIds};
              if (others.length) setExpanded(true);
            } else {
              didDefaultSplitRef.current=false;
              setPaidBy("");setPayerMode("single");setPaidAmong([]);setPayerAmounts({});setPayerShares({});
              setSplitAmong([]);setSplitAmounts({});setSplitShares({});setSplitMode("equal");
            }
          }
          setShowGroupPicker(false);setGroupPickError("");
        }}/>}
      {(confirm || receiptRetry) && <Modal visible transparent onRequestClose={()=>{if (!loading) {if (receiptRetry) receiptRetry.done(); else setConfirm(null);}}}>
        <View style={styles.modalOverlay}>
          <Surface style={{padding:24,borderRadius:20,maxWidth:420,gap:12}}>
            {receiptRetry ? <>
              <Text variant="titleLarge">The bill is saved</Text>
              <Text>{receiptRetry.removal ? "Couldn't confirm receipt removal. Try again or check the saved bill." : "The receipt didn't upload. Try again, or add it later."}</Text>
              <Button mode="contained" disabled={loading} onPress={receiptRetry.retry}>Try again</Button>
              <Button disabled={loading} onPress={receiptRetry.done}>Done</Button>
            </> : <>
              <Text variant="titleLarge">{confirm==="delete"?"Delete this expense?":confirm==="signin"?"Discard your latest changes?":transaction?"Discard your changes?":"Discard this expense?"}</Text>
              <Text>{confirm==="delete"?"Balances will be recalculated. This cannot be undone.":confirm==="signin" && !transaction?"Your earlier draft stays on this phone. Changes since the last save attempt will be lost.":transaction?"The expense stays as it was.":"What you entered won't be saved."}</Text>
              <Button onPress={()=>setConfirm(null)}>{confirm==="delete"?"Cancel":"Keep editing"}</Button>
              <Button textColor={theme.colors.error} onPress={()=>{
                setConfirm(null);
                if (confirm==="delete") handleDelete(); else if (confirm==="signin") {discarded.current=true; void signOut();} else if (confirm) leave(confirm);
              }}>{confirm==="delete"?"Delete":confirm==="signin"?"Discard and sign in":"Discard"}</Button>
            </>}
          </Surface>
        </View>
      </Modal>}

      {/* Solo guard: who shared it, from the group's other people */}
      <Modal
        visible={showSoloPeoplePicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowSoloPeoplePicker(false)}
        onDismiss={handleSoloPickerDismissed}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setShowSoloPeoplePicker(false)}
          accessible={false}
        >
          <View
            style={[styles.pickerModal, { backgroundColor: theme.colors.surface }]}
            onStartShouldSetResponder={() => true}
            testID="solo-guard-people-picker"
          >
            <View style={styles.pickerHeader}>
              <Text variant="titleLarge" accessibilityRole="header" style={styles.soloPickerTitle}>
                {SOLO_GUARD_COPY.pickerTitle}
              </Text>
              <Button
                mode="text"
                style={styles.soloPickerDone}
                contentStyle={styles.soloPickerDone}
                onPress={() => setShowSoloPeoplePicker(false)}
                testID="solo-guard-people-done"
              >
                Done
              </Button>
            </View>
            <FlatList
              data={otherActiveParticipants}
              keyExtractor={(item) => item.id}
              style={styles.pickerList}
              renderItem={({ item }) => {
                const isSelected = splitAmong.includes(item.id);
                const displayName = resolveParticipantNameString({
                  currentUserId: user?.id,
                  participantId: item.id,
                  userId: item.user_id,
                  row: item,
                  participants: [item],
                });
                return (
                  <TouchableOpacity
                    style={[
                      styles.pickerItem,
                      isSelected && { backgroundColor: theme.colors.primaryContainer },
                    ]}
                    onPress={() => handleToggleSplitMember(item.id)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                    accessibilityLabel={displayName}
                    testID={`solo-guard-person-${item.email || item.id}`}
                  >
                    <Text variant="bodyLarge" style={styles.soloPickerName}>
                      {displayName}
                    </Text>
                    {isSelected ? (
                      <IconButton icon="check" size={20} iconColor={theme.colors.primary} accessible={false} importantForAccessibility="no" />
                    ) : null}
                  </TouchableOpacity>
                );
              }}
              ListFooterComponent={
                <TouchableOpacity
                  style={styles.pickerItem}
                  onPress={openSoloAddPerson}
                  accessibilityRole="button"
                  accessibilityLabel={SOLO_GUARD_COPY.addSomeoneNew}
                  testID="solo-guard-add-someone-new"
                >
                  <View style={styles.pickerItemLabel}>
                    <IconButton
                      icon="account-plus-outline"
                      size={20}
                      iconColor={theme.colors.primary}
                      style={styles.pickerItemIcon}
                      accessible={false}
                      importantForAccessibility="no"
                    />
                    <Text variant="bodyLarge" style={[styles.soloPickerName, { color: theme.colors.primary }]}>
                      {SOLO_GUARD_COPY.addSomeoneNew}
                    </Text>
                  </View>
                </TouchableOpacity>
              }
            />
          </View>
        </TouchableOpacity>
      </Modal>

      {showSoloAddPeople && effectiveGroupId ? (
        <AddMemberScreen
          visible={showSoloAddPeople}
          groupId={effectiveGroupId}
          groupName={targetGroupName || undefined}
          onEditorExpired={()=>void expireSolo()}
          onAddMember={handleSoloAddMember}
          onDismiss={() => setShowSoloAddPeople(false)}
          soloGuardEntry
        />
      ) : null}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    elevation: 0,
  },
  keyboardView: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
  },
  firstRunSkipContent: {
    minHeight: 44,
  },
  firstRunIntro: {
    marginBottom: 4,
  },
  firstRunStepLabel: {
    flex: 1,
    fontWeight: "600",
  },
  firstRunTitle: {
    fontWeight: "700",
    marginBottom: 4,
  },
  firstRunGroupLabel: {
    lineHeight: 22,
  },
  
  summaryRow:{flexDirection:"row",alignItems:"center",gap:12,minHeight:60},
  // Hero Amount
  heroAmountContainer: {
    alignItems: "center",
    alignSelf: "stretch",
    width: "100%",
    maxWidth: "100%",
    paddingVertical: 10,
    marginBottom: 8,
  },
  firstRunHeroAmountContainer: {
    paddingTop: 16,
    paddingBottom: 20,
  },
  heroAmountInputRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    maxWidth: "100%",
    flexShrink: 1,
  },
  heroAmountText: {
    fontWeight: "600",
    letterSpacing: HERO_AMOUNT_LETTER_SPACING,
    marginRight: 2,
    flexShrink: 0,
  },
  heroAmountInput: {
    fontSize: HERO_AMOUNT_FONT_SIZE,
    fontWeight: "600",
    letterSpacing: HERO_AMOUNT_LETTER_SPACING,
    textAlign: "left",
    padding: 0,
    margin: 0,
    flexShrink: 1,
    minWidth: HERO_AMOUNT_MIN_WIDTH,
    maxWidth: "100%",
  },
  currencyChip: {
    marginTop: 8,
  },

  // Cards
  card: {
    marginBottom: 16,
    borderRadius: 16,
  },
  flatInput: {
    backgroundColor: "transparent",
  },
  hiddenUnderline: {
    height: 0,
    opacity: 0,
  },
  divider: {
    marginVertical: 8,
  },
  
  // Date Row
  dateRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  selectRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  selectRowContent: {
    flex: 1,
    minWidth: 0,
  },
  customCategoryInput: {
    marginTop: 8,
  },

  // Section Headers
  sectionHeader: {
    marginBottom: 12,
  },
  sectionHeaderWithAction: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },

  // Chips
  chipScrollView: {
    marginBottom: 8,
  },
  chip: {
    marginRight: 8,
  },
  formerChip: {
    opacity: 0.7,
  },

  paidByButton: {
    marginBottom: 8,
  },

  // Type Row
  typeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 8,
  },
  typeChips: {
    flexDirection: "row",
    gap: 8,
  },
  typeChip: {
    // chipStyle
  },

  // Bottom Bar
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 16,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  inputAccessoryBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: 12,
    minHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  soloPickerTitle: {
    flex: 1,
    minWidth: 0,
  },
  soloPickerDone: {
    minHeight: 48,
    justifyContent: "center",
  },
  soloPickerName: {
    flex: 1,
    minWidth: 0,
  },

  // Modals
  modalOverlay: {
    flex: 1,
    width: "100%",
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "flex-end",
  },
  datePickerModal: {
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingBottom: 24,
  },
  datePickerHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(0,0,0,0.1)",
  },
  pickerModal: {
    width: "100%",
    maxWidth: WEB_MAX_WIDTH,
    alignSelf: "center",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: "80%",
  },
  currencySearch: {
    marginHorizontal: 16,
    marginBottom: 8,
  },
  currencySearchInput: {
    fontSize: 16,
  },
  currencyPickerCopy: {
    flex: 1,
    minWidth: 0,
  },
  currencyEmpty: {
    paddingHorizontal: 16,
    paddingVertical: 24,
    textAlign: "center",
    opacity: 0.7,
  },
  pickerHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(0,0,0,0.1)",
  },
  pickerList: {
    padding: 8,
  },
  categoryPickerListContent: {
    paddingBottom: 48,
  },
  pickerItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 16,
    borderRadius: 12,
  },
  pickerItemLabel: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  pickerItemIcon: {
    margin: 0,
    marginRight: 8,
  },
});
