import React, { useEffect, useRef, useState } from "react";
import {
  BillStep,
  FastPathSaveProblem,
  type KeptDraftSummary,
  WhosInStep,
} from "../components/SplitFastPath";
import { useBillSplitPeople } from "../hooks/useBillSplit";
import type { ExistingPerson } from "../utils/peoplePicker";
import { formatShareCurrency } from "../utils/settleShareMessage";
import {
  duplicatePersonError,
  fastPathPeopleLabel,
  fastPathSavedMessage,
  type FastPathPerson,
  knownPeopleForPicker,
  knownPersonKey,
  localDateString,
  newClientRequestId,
  ONEOFF_MAX_OTHERS,
  oneoffAutoName,
  personFromKnown,
  typedPersonBlock,
  validateTypedPerson,
  VIEWER_KEY,
} from "../utils/splitFastPath";
import {
  clearFastPathDraft,
  type FastPathDraft,
  type FastPathLedger,
  type FastPathSaveDeps,
  type KeyValueStorage,
  listFastPathDrafts,
  saveFastPathDraft,
} from "../utils/splitFastPathDraft";
import { parseAmountInput, sanitizeAmountInput } from "../utils/splits";

export type FastPathSavedResult = {
  message: string;
  ledger: FastPathLedger;
  autoName: string;
};

export type FastPathPrefill = {
  clientRequestId: string;
  amount: string;
  description: string;
  currency: string;
  /**
   * The confirmation to show if the server says this bill was already saved
   * (the first attempt reached it). Only set once the ledger had opened.
   */
  ifAlreadySaved?: FastPathSavedResult;
};

function savedResultFor(draft: FastPathDraft, ledger: FastPathLedger): FastPathSavedResult {
  return {
    message: fastPathSavedMessage({
      amount: parseAmountInput(draft.amount) ?? 0,
      currency: draft.currency,
      others: draft.others,
      payerKey: draft.payerKey,
    }),
    ledger,
    autoName: oneoffAutoName(draft.others),
  };
}

export type SplitFastPathScreenProps = {
  viewerUserId: string;
  defaultCurrency: string;
  storage: KeyValueStorage;
  openLedger: FastPathSaveDeps["openLedger"];
  createExpense: FastPathSaveDeps["createExpense"];
  onClose: () => void;
  onSaved: (result: FastPathSavedResult) => void;
  /** "Pick a group instead": the existing expense form, prefilled. */
  onPickGroup: (prefill: FastPathPrefill) => void;
};

function draftSummary(draft: FastPathDraft): KeptDraftSummary {
  const amount = parseAmountInput(draft.amount);
  return {
    clientRequestId: draft.clientRequestId,
    title: draft.description.trim() || "Bill",
    detail: amount ? formatShareCurrency(amount, draft.currency) : "No amount",
    people: fastPathPeopleLabel(draft.others),
  };
}

/**
 * Split → Who's in → The bill (split_fast_path flag, with people_home).
 * Routes by headcount: 1 other → direct ledger, 2+ → one-off ledger, nobody
 * else → the solo guard. The bill is kept on this phone until it saves.
 */
export function SplitFastPathScreen(props: SplitFastPathScreenProps) {
  const knownQuery = useBillSplitPeople({ withAccounts: true });
  const [step, setStep] = useState<"who" | "bill">("who");
  const [others, setOthers] = useState<FastPathPerson[]>([]);
  const [search, setSearch] = useState("");
  const [contactOpen, setContactOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [currency, setCurrency] = useState(props.defaultCurrency);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [currencySearch, setCurrencySearch] = useState("");
  const [payerKey, setPayerKey] = useState(VIEWER_KEY);
  const [clientRequestId] = useState(newClientRequestId);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ kind: "offline" | "failed"; draft: FastPathDraft } | null>(null);
  const [keptDrafts, setKeptDrafts] = useState<FastPathDraft[]>([]);
  const typedCounter = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void listFastPathDrafts(props.storage, props.viewerUserId)
      .then((drafts) => {
        if (!cancelled) setKeptDrafts(drafts);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, [props.storage, props.viewerUserId]);

  const knownPeople = knownPeopleForPicker(knownQuery.data, props.viewerUserId);

  const resetTyped = () => {
    setSearch("");
    setEmail("");
    setPhone("");
    setContactOpen(false);
  };

  const addTyped = () => {
    if (others.length >= ONEOFF_MAX_OTHERS) return;
    const result = validateTypedPerson({ name: search, email, phone });
    if (!result.ok) {
      if (result.field !== "name") setContactOpen(true);
      setPeopleError(result.error);
      return;
    }
    // Blocked live under the field (Add is off); never add a same-name duplicate.
    if (duplicatePersonError(others, { ...result.person, source: "typed" })) return;
    typedCounter.current += 1;
    setOthers([...others, { ...result.person, key: `t:${typedCounter.current}`, source: "typed" }]);
    setPeopleError(null);
    resetTyped();
  };

  const toggleKnown = (person: ExistingPerson) => {
    const key = knownPersonKey(person);
    if (others.some((other) => other.key === key)) {
      setOthers(others.filter((other) => other.key !== key));
      if (payerKey === key) setPayerKey(VIEWER_KEY);
      setPeopleError(null);
      return;
    }
    if (others.length >= ONEOFF_MAX_OTHERS) return;
    const next = personFromKnown(person);
    const duplicate = duplicatePersonError(others, next);
    if (duplicate) {
      setPeopleError(duplicate);
      return;
    }
    setOthers([...others, next]);
    setPeopleError(null);
    setSearch("");
  };

  const removePerson = (key: string) => {
    setOthers(others.filter((other) => other.key !== key));
    if (payerKey === key) setPayerKey(VIEWER_KEY);
    setPeopleError(null);
  };

  const currentDraft = (): FastPathDraft => ({
    version: 1,
    clientRequestId,
    userId: props.viewerUserId,
    updatedAt: new Date().toISOString(),
    others,
    amount,
    description: description.trim(),
    currency,
    date: localDateString(),
    payerKey: others.some((other) => other.key === payerKey) ? payerKey : VIEWER_KEY,
  });

  const runSave = async (draft: FastPathDraft) => {
    if (saving) return;
    setSaving(true);
    const result = await saveFastPathDraft(draft, {
      storage: props.storage,
      openLedger: props.openLedger,
      createExpense: props.createExpense,
    });
    if (!mounted.current) return;
    setSaving(false);
    if (result.ok) {
      props.onSaved(savedResultFor(result.draft, result.ledger));
      return;
    }
    setProblem({ kind: result.kind, draft: result.draft });
    setKeptDrafts((drafts) => [result.draft, ...drafts.filter((d) => d.clientRequestId !== result.draft.clientRequestId)]);
  };

  const typedBlock = typedPersonBlock(others, { name: search, email, phone });

  const keptDraft = keptDrafts.find((draft) => draft.clientRequestId !== problem?.draft.clientRequestId) ?? null;

  if (problem) {
    const amountValue = parseAmountInput(problem.draft.amount);
    return (
      <FastPathSaveProblem
        kind={problem.kind}
        title={problem.draft.description || "Bill"}
        amountLabel={amountValue ? formatShareCurrency(amountValue, problem.draft.currency) : ""}
        people={fastPathPeopleLabel(problem.draft.others)}
        retrying={saving}
        onRetry={() => void runSave(problem.draft)}
        onPickGroup={() => props.onPickGroup({
          clientRequestId: problem.draft.clientRequestId,
          amount: problem.draft.amount,
          description: problem.draft.description,
          currency: problem.draft.currency,
          ...(problem.draft.ledger
            ? { ifAlreadySaved: savedResultFor(problem.draft, problem.draft.ledger) }
            : {}),
        })}
        onClose={props.onClose}
      />
    );
  }

  if (step === "bill") {
    return (
      <BillStep
        others={others}
        amount={amount}
        onAmountChange={(text) => {
          const next = sanitizeAmountInput(text);
          if (next !== null) setAmount(next);
        }}
        description={description}
        onDescriptionChange={setDescription}
        currency={currency}
        currencyOpen={currencyOpen}
        onToggleCurrency={() => setCurrencyOpen(!currencyOpen)}
        currencySearch={currencySearch}
        onCurrencySearchChange={setCurrencySearch}
        onPickCurrency={(code) => {
          setCurrency(code);
          setCurrencyOpen(false);
          setCurrencySearch("");
        }}
        payerKey={payerKey}
        onPayerChange={setPayerKey}
        saving={saving}
        onSave={() => void runSave(currentDraft())}
        onAddPeople={() => setStep("who")}
        onBack={() => setStep("who")}
      />
    );
  }

  return (
    <WhosInStep
      others={others}
      knownPeople={knownPeople}
      search={search}
      onSearchChange={(text) => {
        setSearch(text);
        setPeopleError(null);
      }}
      contactOpen={contactOpen}
      onToggleContact={() => setContactOpen(!contactOpen)}
      email={email}
      onEmailChange={(text) => {
        setEmail(text);
        setPeopleError(null);
      }}
      phone={phone}
      onPhoneChange={(text) => {
        setPhone(text);
        setPeopleError(null);
      }}
      error={peopleError}
      blocked={typedBlock}
      onAddTyped={addTyped}
      onToggleKnown={toggleKnown}
      onRemove={removePerson}
      onNext={() => setStep("bill")}
      onClose={props.onClose}
      keptDraft={keptDraft ? draftSummary(keptDraft) : null}
      onResumeDraft={keptDraft ? () => {
        setProblem({ kind: keptDraft.lastFailure ?? "failed", draft: keptDraft });
        void runSave(keptDraft);
      } : undefined}
      onDiscardDraft={keptDraft ? () => {
        setKeptDrafts((drafts) => drafts.filter((d) => d.clientRequestId !== keptDraft.clientRequestId));
        void clearFastPathDraft(props.storage, keptDraft.clientRequestId).catch(() => {});
      } : undefined}
    />
  );
}
