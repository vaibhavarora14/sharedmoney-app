/**
 * One-off bill fast path (redesign slice 8, split_fast_path flag): Split →
 * Who's in → The bill. Pure helpers only (no React Native), so Deno tests
 * cover routing, the same-name block, the ledger payloads and the expense
 * payload. Money math is the existing equal split; nothing here is new math.
 */
import { getOptionalEmailFormatError } from "./emailValidation";
import { isBenignConnectivityError } from "./networkErrors";
import {
  DEFAULT_PHONE_COUNTRY_CODE,
  PHONE_FORMAT_ERROR,
  normalizePhoneToE164,
} from "./phoneValidation";
import { type ExistingPerson, existingPersonLabel } from "./peoplePicker";
import { formatShareCurrency } from "./settleShareMessage";
import { calculateEqualSplits, parseAmountInput } from "./splits";

/** Someone on the bill other than you. */
export type FastPathPerson = {
  /** Stable key on this phone: `u:<user id>`, `p:<directory id>` or `t:<n>` for a typed name. */
  key: string;
  name: string;
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Picked from people you know, or typed as a name. */
  source: "known" | "typed";
};

export type LedgerRoute = "solo" | "direct" | "oneoff";

/** Matches create_oneoff_group: 2 to 20 other people. */
export const ONEOFF_MAX_OTHERS = 20;
export const PERSON_NAME_MAX = 80;
export const VIEWER_KEY = "me";

/** Key for someone picked from people you know. */
export function knownPersonKey(person: Pick<ExistingPerson, "id" | "user_id">): string {
  return person.user_id ? `u:${person.user_id}` : `p:${person.id}`;
}

export function personFromKnown(person: ExistingPerson): FastPathPerson {
  return {
    key: knownPersonKey(person),
    name: existingPersonLabel(person) || person.full_name,
    userId: person.user_id || null,
    email: person.email ? person.email.trim().toLowerCase() : null,
    phone: person.phone || null,
    source: "known",
  };
}

/** People you know, without you. */
export function knownPeopleForPicker(people: readonly ExistingPerson[] | undefined, viewerUserId: string): ExistingPerson[] {
  return (people ?? []).filter((person) => person.user_id !== viewerUserId);
}

/** 0 others: solo guard. 1 other: the direct ledger. 2+: a one-off ledger. */
export function routeByHeadcount(others: readonly unknown[]): LedgerRoute {
  if (others.length === 0) return "solo";
  if (others.length === 1) return "direct";
  return "oneoff";
}

/** Same rule as the server roster token: trimmed, inner spaces collapsed, lower case. */
export function normalizePersonName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

function contactKey(person: Pick<FastPathPerson, "email" | "phone">): string {
  return `${(person.email || "").trim().toLowerCase()}|${(person.phone || "").trim()}`;
}

/**
 * Two people without an account who share a normalized name and contact
 * would be saved as one person, so the second one is blocked with copy that
 * says how to tell them apart. Two typed names with no contact may be two
 * different people, so the copy asks for a last initial or a contact; a clash
 * with someone picked from people you know, or with the same contact, is the
 * same person already in this bill.
 */
export function duplicatePersonError(
  people: readonly FastPathPerson[],
  candidate: Pick<FastPathPerson, "name" | "email" | "phone" | "userId"> & { source?: FastPathPerson["source"] },
): string | null {
  if (candidate.userId) return null;
  const name = normalizePersonName(candidate.name);
  if (!name) return null;
  const clash = people.find((person) => (
    !person.userId
    && normalizePersonName(person.name) === name
    && contactKey(person) === contactKey(candidate)
  ));
  if (!clash) return null;
  const shown = cleanName(clash.name);
  const picked = clash.source === "known" || candidate.source === "known";
  if (!picked && !candidate.email && !candidate.phone) {
    return `You already have someone called ${shown} with no email or phone. Add a last initial, like ${shown} K., or add their email or phone.`;
  }
  return `${shown} is already in this bill.`;
}

/**
 * Live same-name check while typing on Who's in: the block message, or null.
 * Input that does not pass validation yet is not blocked here (its own error
 * shows when Add is pressed).
 */
export function typedPersonBlock(
  people: readonly FastPathPerson[],
  input: TypedPersonInput,
  countryCode: string = DEFAULT_PHONE_COUNTRY_CODE,
): string | null {
  if (!(input.name || "").trim()) return null;
  const checked = validateTypedPerson(input, countryCode);
  if (!checked.ok) return null;
  return duplicatePersonError(people, { ...checked.person, source: "typed" });
}

/** Who else is on a kept bill: "with Asha", "with Asha and Dev", "with Asha, Dev and 2 more". */
export function fastPathPeopleLabel(others: ReadonlyArray<{ name: string }>): string {
  const names = others.map((person) => cleanName(person.name || "")).filter(Boolean);
  if (names.length === 0) return "";
  if (names.length <= 3) return `with ${joinNames(names)}`;
  return `with ${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

export type TypedPersonInput = { name: string; email?: string; phone?: string };

export type TypedPersonResult =
  | { ok: true; person: Omit<FastPathPerson, "key" | "source"> }
  | { ok: false; field: "name" | "email" | "phone"; error: string };

/** Typed name with optional email or phone, checked the way the app already checks them. */
export function validateTypedPerson(
  input: TypedPersonInput,
  countryCode: string = DEFAULT_PHONE_COUNTRY_CODE,
): TypedPersonResult {
  const name = cleanName(input.name || "");
  if (!name) return { ok: false, field: "name", error: "Enter a name" };
  if (name.length > PERSON_NAME_MAX) {
    return { ok: false, field: "name", error: `Use ${PERSON_NAME_MAX} characters or fewer` };
  }
  const emailRaw = (input.email || "").trim();
  const emailError = getOptionalEmailFormatError(emailRaw);
  if (emailError) return { ok: false, field: "email", error: emailError };
  const phoneRaw = (input.phone || "").trim();
  let phone: string | null = null;
  if (phoneRaw) {
    phone = normalizePhoneToE164(phoneRaw, countryCode);
    if (!phone) return { ok: false, field: "phone", error: PHONE_FORMAT_ERROR };
  }
  return {
    ok: true,
    person: { name, email: emailRaw ? emailRaw.toLowerCase() : null, phone },
  };
}

/** p_people for create_oneoff_group: the other people, never the caller. */
export function oneoffPeoplePayload(others: readonly FastPathPerson[]): Array<Record<string, string>> {
  return others.map((person) => {
    const entry: Record<string, string> = {};
    if (person.userId) entry.user_id = person.userId;
    const name = cleanName(person.name || "");
    if (name) entry.name = name.slice(0, PERSON_NAME_MAX);
    if (person.email) entry.email = person.email.trim().toLowerCase();
    if (person.phone) entry.phone = person.phone.trim();
    return entry;
  });
}

/** Input for createOrGetDirectGroup when one other person is on the bill. */
export function directGroupInput(other: FastPathPerson): {
  counterpartyUserId: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
} {
  return {
    counterpartyUserId: other.userId || null,
    name: cleanName(other.name || "") || null,
    email: other.email ? other.email.trim().toLowerCase() : null,
    phone: other.phone ? other.phone.trim() : null,
  };
}

/** The server's auto name: first names of the first two people, then " +N". */
export function oneoffAutoName(others: readonly FastPathPerson[]): string {
  const labels = others.slice(0, 2).map((person) => cleanName(person.name).split(" ")[0] || "Someone");
  const extra = others.length > 2 ? ` +${others.length - 2}` : "";
  return `${labels.join(", ")}${extra}`;
}

export type LedgerParticipant = {
  id: string;
  user_id?: string | null;
  email?: string | null;
  phone?: string | null;
  full_name?: string | null;
  type?: string | null;
};

export type LedgerParticipantIds = {
  viewerParticipantId: string;
  /** Participant id per FastPathPerson.key. */
  byKey: Record<string, string>;
};

/**
 * Finds each person's participant in a one-off ledger (create_oneoff_group
 * returns only the group id). Accounts match by user id; people without an
 * account by name and contact, the same way the server keyed them. Throws
 * when anyone is missing so a bill is never saved without them.
 */
export function matchOneoffParticipants(
  participants: readonly LedgerParticipant[],
  viewerUserId: string,
  others: readonly FastPathPerson[],
): LedgerParticipantIds {
  const active = participants.filter((participant) => participant.type !== "former");
  const used = new Set<string>();
  const take = (predicate: (participant: LedgerParticipant) => boolean): string => {
    const hit = active.find((participant) => !used.has(participant.id) && predicate(participant));
    if (!hit) throw new Error("Could not find everyone on this bill");
    used.add(hit.id);
    return hit.id;
  };
  const viewerParticipantId = take((participant) => participant.user_id === viewerUserId);
  const byKey: Record<string, string> = {};
  for (const person of others) {
    byKey[person.key] = person.userId
      ? take((participant) => participant.user_id === person.userId)
      : take((participant) => (
          !participant.user_id
          && normalizePersonName(participant.full_name || "") === normalizePersonName(person.name)
          && contactKey(participant) === contactKey(person)
        ));
  }
  return { viewerParticipantId, byKey };
}

/** Equal shares for everyone on the bill (you plus the others). */
export function equalShares(amount: number, headcount: number): number[] {
  if (!(amount > 0) || headcount < 1) return [];
  const ids = Array.from({ length: headcount }, (_, index) => String(index));
  return calculateEqualSplits(amount, ids).map((split) => split.amount);
}

/** "₹300 each" with Indian grouping and no .00; "₹33.34 or ₹33.33 each" when cents do not divide. */
export function equalSharePreview(amount: number, headcount: number, currency: string): string | null {
  const shares = equalShares(amount, headcount);
  if (shares.length === 0 || shares.some((share) => share <= 0)) return null;
  const high = Math.max(...shares);
  const low = Math.min(...shares);
  if (high === low) return `${formatShareCurrency(high, currency)} each`;
  return `${formatShareCurrency(high, currency)} or ${formatShareCurrency(low, currency)} each`;
}

/** Per-person preview rows ("You ₹300 · Asha ₹300 · Dev ₹300"). */
export function equalShareRows(
  amount: number,
  people: ReadonlyArray<{ key: string; name: string }>,
  currency: string,
): Array<{ key: string; name: string; amount: string }> {
  const shares = equalShares(amount, people.length);
  if (shares.length !== people.length) return [];
  return people.map((person, index) => ({
    key: person.key,
    name: person.name,
    amount: formatShareCurrency(shares[index], currency),
  }));
}

/** Save is enabled only with a positive amount that splits to positive shares, and a description. */
export function billSaveState(input: {
  amount: string;
  description: string;
  headcount: number;
  currency: string;
}): { ready: boolean; label: string; amount: number | null } {
  const amount = parseAmountInput(input.amount);
  if (input.headcount < 2) return { ready: false, label: "Add who shared it", amount };
  if (!amount || amount <= 0) return { ready: false, label: "Type an amount to save", amount: null };
  const preview = equalSharePreview(amount, input.headcount, input.currency);
  if (!preview) return { ready: false, label: "Type a larger amount", amount };
  if (!input.description.trim()) return { ready: false, label: "Add what it was for", amount };
  return { ready: true, label: `Save · ${preview}`, amount };
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] || "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
}

/** The short "Saved · …" line shown back on People (screen 10). */
export function fastPathSavedMessage(input: {
  amount: number;
  currency: string;
  others: ReadonlyArray<{ key: string; name: string }>;
  payerKey: string;
}): string {
  const headcount = input.others.length + 1;
  const shares = equalShares(input.amount, headcount);
  if (shares.length === 0) return "Saved";
  const share = (index: number) => formatShareCurrency(shares[index], input.currency);
  if (input.payerKey === VIEWER_KEY) {
    const names = input.others.map((person) => person.name);
    const otherShares = shares.slice(1);
    const same = otherShares.every((amount) => amount === otherShares[0]);
    if (names.length === 1) return `Saved · ${names[0]} owes you ${share(1)}`;
    return same
      ? `Saved · ${joinNames(names)} owe you ${share(1)} each`
      : `Saved · ${joinNames(names)} owe you their shares`;
  }
  const payer = input.others.find((person) => person.key === input.payerKey);
  return payer ? `Saved · You owe ${payer.name} ${share(0)}` : "Saved";
}

export type FastPathExpenseInput = {
  groupId: string;
  ledger: "direct" | "oneoff";
  amount: number;
  description: string;
  currency: string;
  date: string;
  payerParticipantId: string;
  participantIds: string[];
  clientRequestId: string;
};

/**
 * The same create payload the expense form sends for an equal split, plus a
 * client_request_id so a retry can never save twice. Analytics carry only
 * fast_path and the ledger kind (no amounts, names or contacts).
 */
export function buildFastPathExpense(input: FastPathExpenseInput) {
  return {
    group_id: input.groupId,
    description: input.description.trim(),
    amount: input.amount,
    date: input.date,
    type: "expense" as const,
    currency: input.currency,
    paid_by_participant_id: input.payerParticipantId,
    payers: [{ participant_id: input.payerParticipantId, amount: input.amount }],
    split_among_participant_ids: [...new Set(input.participantIds)],
    splits: undefined,
    client_request_id: input.clientRequestId,
    analytics: { split_type: "equal", fast_path: true, ledger: input.ledger },
  };
}

/** Offline (screen 31) or any other failure (screen 33). */
export function fastPathFailureKind(error: unknown, online?: boolean | null): "offline" | "failed" {
  if (online === false) return "offline";
  return isBenignConnectivityError(error) ? "offline" : "failed";
}

/** Local calendar date, the format the expense form saves (YYYY-MM-DD). */
export function localDateString(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** UUID v4 for client_request_id (the transactions function requires a UUID). */
export function newClientRequestId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
