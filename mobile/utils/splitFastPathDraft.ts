/**
 * Drafts for the one-off bill fast path (screens 31 and 33). A bill is kept on
 * this phone before it is sent, one draft per client_request_id, and cleared
 * only after the server confirms the save. "Try again" sends the same
 * client_request_id, and a second tap while a save is running joins that save,
 * so a bill is never saved twice. No background sync: the user retries.
 * Storage is injected (AsyncStorage in the app, a fake in tests).
 */
import {
  buildFastPathExpense,
  directGroupInput,
  fastPathFailureKind,
  type FastPathPerson,
  type LedgerParticipant,
  type LedgerParticipantIds,
  matchOneoffParticipants,
  oneoffPeoplePayload,
  routeByHeadcount,
  VIEWER_KEY,
} from "./splitFastPath";
import { parseAmountInput } from "./splits";

export const FAST_PATH_DRAFTS_KEY = "sharedmoney.splitFastPath.drafts.v1";

export type KeyValueStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

export type FastPathLedger = LedgerParticipantIds & {
  groupId: string;
  kind: "direct" | "oneoff";
};

export type FastPathDraft = {
  version: 1;
  clientRequestId: string;
  /** Drafts belong to the account that wrote them. */
  userId: string;
  updatedAt: string;
  others: FastPathPerson[];
  amount: string;
  description: string;
  currency: string;
  date: string;
  /** VIEWER_KEY ("me") or a FastPathPerson.key. */
  payerKey: string;
  /** Set once the ledger is open, so a retry sends the same bill to the same place. */
  ledger?: FastPathLedger;
  lastFailure?: "offline" | "failed";
};

type DraftFile = Record<string, FastPathDraft>;

function isDraft(value: unknown): value is FastPathDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<FastPathDraft>;
  return draft.version === 1
    && typeof draft.clientRequestId === "string"
    && typeof draft.userId === "string"
    && Array.isArray(draft.others)
    && typeof draft.amount === "string";
}

async function readFile(storage: KeyValueStorage): Promise<DraftFile> {
  try {
    const raw = await storage.getItem(FAST_PATH_DRAFTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const file: DraftFile = {};
    for (const [id, draft] of Object.entries(parsed as Record<string, unknown>)) {
      if (isDraft(draft) && draft.clientRequestId === id) file[id] = draft;
    }
    return file;
  } catch {
    return {};
  }
}

async function writeFile(storage: KeyValueStorage, file: DraftFile): Promise<void> {
  if (Object.keys(file).length === 0) {
    await storage.removeItem(FAST_PATH_DRAFTS_KEY);
    return;
  }
  await storage.setItem(FAST_PATH_DRAFTS_KEY, JSON.stringify(file));
}

/** Keeps (or replaces) the draft for its client_request_id. */
export async function keepFastPathDraft(storage: KeyValueStorage, draft: FastPathDraft): Promise<void> {
  const file = await readFile(storage);
  file[draft.clientRequestId] = { ...draft, updatedAt: new Date().toISOString() };
  await writeFile(storage, file);
}

export async function clearFastPathDraft(storage: KeyValueStorage, clientRequestId: string): Promise<void> {
  const file = await readFile(storage);
  if (!(clientRequestId in file)) return;
  delete file[clientRequestId];
  await writeFile(storage, file);
}

/**
 * This account's kept drafts, newest first. Drafts another account left on
 * this phone are removed, so a shared phone never shows someone else's bill.
 */
export async function listFastPathDrafts(storage: KeyValueStorage, userId: string): Promise<FastPathDraft[]> {
  const file = await readFile(storage);
  const mine = Object.values(file).filter((draft) => draft.userId === userId);
  if (mine.length !== Object.keys(file).length) {
    await writeFile(storage, Object.fromEntries(mine.map((draft) => [draft.clientRequestId, draft])));
  }
  return mine.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export type FastPathSaveDeps = {
  storage: KeyValueStorage;
  /** create_or_get_direct_group or create_oneoff_group, then the participant ids. */
  openLedger: (draft: FastPathDraft) => Promise<FastPathLedger>;
  /** The existing create path (useCreateTransaction). */
  createExpense: (payload: ReturnType<typeof buildFastPathExpense>) => Promise<unknown>;
  online?: () => boolean | null | undefined;
};

export type FastPathSaveResult =
  | { ok: true; draft: FastPathDraft; ledger: FastPathLedger; saved: unknown }
  | { ok: false; draft: FastPathDraft; kind: "offline" | "failed"; error: unknown };

/** Payload for a draft whose ledger is open. */
export function draftExpensePayload(draft: FastPathDraft, ledger: FastPathLedger) {
  const amount = parseAmountInput(draft.amount);
  if (!amount) throw new Error("Type an amount to save");
  const payerParticipantId = draft.payerKey === VIEWER_KEY
    ? ledger.viewerParticipantId
    : ledger.byKey[draft.payerKey];
  const others = draft.others.map((person) => ledger.byKey[person.key]);
  if (!payerParticipantId || others.some((id) => !id)) {
    throw new Error("Could not find everyone on this bill");
  }
  return buildFastPathExpense({
    groupId: ledger.groupId,
    ledger: ledger.kind,
    amount,
    description: draft.description,
    currency: draft.currency,
    date: draft.date,
    payerParticipantId,
    participantIds: [ledger.viewerParticipantId, ...others],
    clientRequestId: draft.clientRequestId,
  });
}

export type LedgerDeps = {
  viewerUserId: string;
  openDirect: (input: ReturnType<typeof directGroupInput>) => Promise<{
    groupId: string;
    viewerParticipantId: string;
    counterpartyParticipantId: string;
  }>;
  openOneoff: (people: ReturnType<typeof oneoffPeoplePayload>) => Promise<{ groupId: string }>;
  fetchParticipants: (groupId: string) => Promise<LedgerParticipant[]>;
};

/** 1 other: the direct ledger. 2+: a one-off ledger. Nobody else: never saved. */
export async function openFastPathLedger(
  others: readonly FastPathPerson[],
  deps: LedgerDeps,
): Promise<FastPathLedger> {
  const route = routeByHeadcount(others);
  if (route === "solo") throw new Error("Add who shared it");
  if (route === "direct") {
    const [other] = others;
    const direct = await deps.openDirect(directGroupInput(other));
    return {
      kind: "direct",
      groupId: direct.groupId,
      viewerParticipantId: direct.viewerParticipantId,
      byKey: { [other.key]: direct.counterpartyParticipantId },
    };
  }
  const { groupId } = await deps.openOneoff(oneoffPeoplePayload(others));
  const participants = await deps.fetchParticipants(groupId);
  return { kind: "oneoff", groupId, ...matchOneoffParticipants(participants, deps.viewerUserId, others) };
}

const inFlight = new Map<string, Promise<FastPathSaveResult>>();

/**
 * Keeps the draft, opens the ledger, creates the expense with the draft's
 * client_request_id, then clears the draft. A failure keeps the draft (with
 * the ledger, if it opened) and says whether it looked offline.
 */
export function saveFastPathDraft(draft: FastPathDraft, deps: FastPathSaveDeps): Promise<FastPathSaveResult> {
  const running = inFlight.get(draft.clientRequestId);
  if (running) return running;
  const run = (async (): Promise<FastPathSaveResult> => {
    let current: FastPathDraft = { ...draft, lastFailure: undefined };
    try {
      await keepFastPathDraft(deps.storage, current);
      const ledger = current.ledger ?? await deps.openLedger(current);
      if (!current.ledger) {
        current = { ...current, ledger };
        await keepFastPathDraft(deps.storage, current);
      }
      const saved = await deps.createExpense(draftExpensePayload(current, ledger));
      await clearFastPathDraft(deps.storage, current.clientRequestId);
      return { ok: true, draft: current, ledger, saved };
    } catch (error) {
      const kind = fastPathFailureKind(error, deps.online?.());
      current = { ...current, lastFailure: kind };
      try {
        await keepFastPathDraft(deps.storage, current);
      } catch {
        // The bill is still in memory on this screen; Try again keeps it.
      }
      return { ok: false, draft: current, kind, error };
    }
  })();
  inFlight.set(draft.clientRequestId, run);
  void run.finally(() => inFlight.delete(draft.clientRequestId));
  return run;
}
