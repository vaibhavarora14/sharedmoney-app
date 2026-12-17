import { personDisplayName } from "./memberDisplayName";
import { personInitials } from "./personInitials";

export interface DensePerson {
  key: string;
  name: string;
  avatarUrl: string | null;
  userId?: string | null;
}

type NamedPerson = {
  participant_id?: string | null;
  user_id?: string | null;
  id?: string | null;
  full_name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
};

function personKey(person: NamedPerson): string | null {
  return person.participant_id || person.user_id || person.id || null;
}

function personName(person: NamedPerson): string {
  const fullName = (person.full_name || "").trim();
  const isPronoun = fullName.toLowerCase() === "you";
  // The You pronoun yields to the email; it stays only when there is no email.
  return personDisplayName(
    { full_name: isPronoun ? "" : fullName, email: person.email },
    fullName,
  );
}

function pushUnique(people: DensePerson[], person: NamedPerson): void {
  const key = personKey(person);
  const name = personName(person);
  if (!key || !name) return;
  if (people.some((entry) => entry.key === key)) return;
  people.push({
    key,
    name,
    avatarUrl: person.avatar_url || null,
    userId: person.user_id || null,
  });
}

export function isViewerDensePerson(
  person: DensePerson,
  viewerUserId?: string | null,
): boolean {
  if (viewerUserId && person.userId && person.userId === viewerUserId) return true;
  return person.name.trim().toLowerCase() === "you";
}

export function dedupeDenseStackPeople(
  people: DensePerson[],
  viewerUserId?: string | null,
): DensePerson[] {
  const result: DensePerson[] = [];
  let viewerSeen = false;
  for (const person of people) {
    if (result.some((entry) => entry.key === person.key)) continue;
    if (isViewerDensePerson(person, viewerUserId)) {
      if (viewerSeen) continue;
      viewerSeen = true;
    }
    result.push(person);
  }
  return result;
}

export function viewerAvatarCollides(
  people: DensePerson[],
  viewerUserId?: string | null,
): boolean {
  const viewer = people.find((person) => isViewerDensePerson(person, viewerUserId));
  if (!viewer || viewer.name.trim().toLowerCase() === "you") return false;
  const initials = personInitials(viewer.name);
  return people.some((person) =>
    !isViewerDensePerson(person, viewerUserId)
    && personInitials(person.name) === initials
  );
}

/** Group / 1:1 list avatars from already-loaded balance rows. */
export function densePeopleFromBalances(
  balances: NamedPerson[] | undefined,
  options?: { excludeUserId?: string },
): DensePerson[] {
  const people: DensePerson[] = [];
  for (const row of balances ?? []) {
    if (options?.excludeUserId && row.user_id === options.excludeUserId) continue;
    pushUnique(people, row);
  }
  return people;
}

export function densePeopleFromParticipants(
  people: NamedPerson[] | undefined,
): DensePerson[] {
  const result: DensePerson[] = [];
  for (const person of people ?? []) {
    pushUnique(result, person);
  }
  return result;
}

export function fallbackDensePerson(key: string, name: string): DensePerson {
  return { key, name: name.trim() || "Group", avatarUrl: null };
}

type LedgerNameSource = {
  id?: string | null;
  participant_id?: string | null;
  user_id?: string | null;
  full_name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
};

function lookupPerson(
  participantId: string | null | undefined,
  userId: string | null | undefined,
  sources: LedgerNameSource[],
): LedgerNameSource | undefined {
  return sources.find((person) => {
    if (participantId && (person.id === participantId || person.participant_id === participantId)) {
      return true;
    }
    if (userId && person.user_id === userId) return true;
    return false;
  });
}

function personFromLookup(
  found: LedgerNameSource | undefined,
  fallbackKey: string,
  fallbackName: string,
): DensePerson {
  if (found) {
    const people: DensePerson[] = [];
    pushUnique(people, found);
    if (people[0]) return people[0];
  }
  return fallbackDensePerson(fallbackKey, fallbackName);
}

/**
 * The viewer's own face comes from their account, not from the name a
 * participant row was added under: after "invite claims a name" the row
 * keeps its placeholder name ("Ravi") but means "you".
 */
function withViewerAccount(
  person: DensePerson,
  viewerUserId: string | null | undefined,
  members: LedgerNameSource[] | undefined,
  participants?: LedgerNameSource[],
): DensePerson {
  if (!viewerUserId) return person;
  // Split rows may carry no user id; the group's participant row has it.
  const userId = person.userId
    || (participants ?? []).find((entry) => entry.id === person.key || entry.participant_id === person.key)?.user_id
    || null;
  if (userId !== viewerUserId) return person;
  const account = (members ?? []).find((member) => member.user_id === viewerUserId);
  if (!account) return person;
  const name = personName(account);
  if (!name) return person;
  return { ...person, name, avatarUrl: account.avatar_url || person.avatarUrl, userId };
}

function sameDensePerson(left: DensePerson, right: DensePerson): boolean {
  if (left.key && right.key && left.key === right.key) return true;
  if (left.userId && right.userId && left.userId === right.userId) return true;
  return false;
}

export function densePeopleForExpense(input: {
  payerName: string;
  paidByParticipantId?: string | null;
  paidByUserId?: string | null;
  payers?: Array<{
    participant_id: string;
    user_id?: string | null;
    full_name?: string | null;
    avatar_url?: string | null;
  }> | null;
  splits?: Array<{
    participant_id: string;
    user_id?: string | null;
    full_name?: string | null;
    avatar_url?: string | null;
  }> | null;
  participants?: LedgerNameSource[];
  members?: LedgerNameSource[];
  /** The signed-in user: their face uses their account name and photo. */
  viewerUserId?: string | null;
}): DensePerson[] {
  const viewerFace = (person: DensePerson) => withViewerAccount(person, input.viewerUserId, input.members, input.participants);
  const sources = [...(input.participants ?? []), ...(input.members ?? [])];
  const fromSplits = densePeopleFromBalances(input.splits ?? []);
  const payerSources: LedgerNameSource[] = [
    ...fromSplits.map((person) => ({
      id: person.key,
      participant_id: person.key,
      user_id: person.userId,
      full_name: person.name,
      avatar_url: person.avatarUrl,
    })),
    ...sources,
    ...(input.payers ?? []),
    ...(input.splits ?? []),
  ];
  // payerName belongs to one person, so with several payers a nameless row must
  // not borrow it (and paint someone else's initials).
  const sharedPayerName = (input.payers?.length ?? 0) > 1 ? "Someone" : input.payerName;
  const fromPayers = (input.payers ?? []).map((row) =>
    personFromLookup(
      lookupPerson(row.participant_id, row.user_id, payerSources),
      row.participant_id || row.user_id || "payer",
      row.full_name || sharedPayerName,
    )
  ).filter((person, index, list) =>
    list.findIndex((other) => sameDensePerson(person, other)) === index
  );
  // First face is the first payer. Two or more payers stay payer-only so the
  // +N chip matches the "Asha + 1 paid" subline.
  if (fromPayers.length >= 2) return fromPayers.map(viewerFace);
  const payer = fromPayers[0] ?? personFromLookup(
    lookupPerson(input.paidByParticipantId, input.paidByUserId, payerSources),
    input.paidByParticipantId || input.paidByUserId || "payer",
    input.payerName,
  );
  const rest = fromSplits.filter((person) => !sameDensePerson(person, payer));
  return [payer, ...rest].map(viewerFace);
}

export function densePeopleForPayment(input: {
  fromName: string;
  toName: string;
  fromParticipantId?: string | null;
  fromUserId?: string | null;
  toParticipantId?: string | null;
  toUserId?: string | null;
  viewerUserId?: string | null;
  participants?: LedgerNameSource[];
  members?: LedgerNameSource[];
}): DensePerson[] {
  const sources = [...(input.participants ?? []), ...(input.members ?? [])];
  const fromPerson = withViewerAccount(personFromLookup(
    lookupPerson(input.fromParticipantId, input.fromUserId, sources),
    input.fromParticipantId || input.fromUserId || "from",
    input.fromName,
  ), input.viewerUserId, input.members, input.participants);
  const toPerson = withViewerAccount(personFromLookup(
    lookupPerson(input.toParticipantId, input.toUserId, sources),
    input.toParticipantId || input.toUserId || "to",
    input.toName,
  ), input.viewerUserId, input.members, input.participants);
  return densePeopleForTransfer(fromPerson, toPerson, input.viewerUserId);
}

/** Settlement-plan pair: other person when the viewer is in it, else from + remaining. */
export function densePeopleForTransfer(
  from: DensePerson,
  to: DensePerson,
  viewerUserId?: string | null,
): DensePerson[] {
  const pair = dedupeDenseStackPeople([from, to], viewerUserId);
  const others = pair.filter((person) => !isViewerDensePerson(person, viewerUserId));
  return others.length > 0 ? others : pair;
}

function namesMatchRecent(personName: string, recentName: string): boolean {
  const person = personName.trim().toLowerCase();
  const recent = recentName.trim().toLowerCase();
  if (!person || !recent) return false;
  if (person === recent) return true;
  const personFirst = person.split(/\s+/)[0];
  const recentFirst = recent.split(/\s+/)[0];
  return personFirst === recentFirst;
}

/** Home rows: most recent other member first, then everyone else. */
export function densePeopleForHomeGroup(
  balances: NamedPerson[] | undefined,
  options?: { excludeUserId?: string; recentName?: string | null },
): DensePerson[] {
  const others = densePeopleFromBalances(balances, { excludeUserId: options?.excludeUserId });
  const recentName = options?.recentName?.trim();
  if (!recentName || others.length < 2) return others;
  const index = others.findIndex((person) => namesMatchRecent(person.name, recentName));
  if (index <= 0) return others;
  const chosen = others[index];
  return [chosen, ...others.filter((_, i) => i !== index)];
}
