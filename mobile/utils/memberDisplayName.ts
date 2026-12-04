/**
 * Shared member display name for lists, rows, and avatars.
 * A member with no display name shows the part before the @ of their email,
 * never the whole address.
 */
const EMAIL_ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const INVITED_MEMBER_FALLBACK = "Invited member";

/**
 * The part of an email before the @, without a "+tag":
 * `rentalscout+tag@example.com` -> `rentalscout`. Empty when there is nothing usable.
 */
export function emailLocalPart(email?: string | null): string {
  return (email ?? "").split("@")[0].split("+")[0].trim();
}

export function personDisplayName(
  person: { full_name?: string | null; email?: string | null },
  fallback = "Someone",
): string {
  const name = (person.full_name ?? "").trim();
  // Some rows carry the address in the name field. That is not a display name.
  const nameIsEmail = EMAIL_ADDRESS.test(name);
  if (name && !nameIsEmail) return name;
  const email = (person.email ?? "").trim() || (nameIsEmail ? name : "");
  return emailLocalPart(email) || fallback;
}

/** Fields used to resolve a name on money screens (splits, payers, balances, activity). */
export type PersonNameSource = {
  id?: string | null;
  participant_id?: string | null;
  user_id?: string | null;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  type?: string | null;
  status?: string | null;
};

export type ResolvedParticipantName = {
  name: string;
  /** "Invited" for pending invitees; otherwise null. */
  hint: string | null;
  isViewer: boolean;
};

function recordIds(person: PersonNameSource): string[] {
  const ids: string[] = [];
  if (person.id) ids.push(person.id);
  if (person.participant_id) ids.push(person.participant_id);
  return ids;
}

function findPerson(
  list: PersonNameSource[] | null | undefined,
  participantId?: string | null,
  userId?: string | null,
): PersonNameSource | undefined {
  if (!list?.length) return undefined;
  if (participantId) {
    const byId = list.find((person) => recordIds(person).includes(participantId));
    if (byId) return byId;
  }
  if (userId) {
    const byUser = list.find((person) => (
      (person.user_id && person.user_id === userId)
      || ((!person.user_id || person.user_id.trim() === "")
        && (person.type === "invited" || person.status === "invited")
        && recordIds(person).includes(userId))
    ));
    if (byUser) return byUser;
  }
  return undefined;
}

function firstFilled(values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

function mergeSources(
  ...sources: Array<PersonNameSource | null | undefined>
): PersonNameSource {
  const merged: PersonNameSource = {};
  for (const source of sources) {
    if (!source) continue;
    merged.id = merged.id ?? source.id ?? null;
    merged.participant_id = merged.participant_id ?? source.participant_id ?? null;
    merged.user_id = merged.user_id ?? source.user_id ?? null;
    merged.full_name = firstFilled([merged.full_name, source.full_name]);
    merged.email = firstFilled([merged.email, source.email]);
    merged.phone = firstFilled([merged.phone, source.phone]);
    merged.type = merged.type ?? source.type ?? null;
    merged.status = merged.status ?? source.status ?? null;
  }
  return merged;
}

function isViewerOf(
  person: PersonNameSource,
  input: {
    currentUserId?: string | null;
    currentParticipantId?: string | null;
    participantId?: string | null;
  },
): boolean {
  if (input.currentUserId && person.user_id && person.user_id === input.currentUserId) {
    return true;
  }
  if (input.currentParticipantId) {
    const current = input.currentParticipantId;
    return recordIds(person).includes(current) || input.participantId === current;
  }
  return false;
}

/**
 * Shared display-name resolver for expense detail, the split editor,
 * balances, Settle, and Activity.
 *
 * Fallback order: "You" for the viewer, then profile / invited full name,
 * then email local part (no +tag), then "Invited member". Never "Unknown".
 * Former members get a " (Former)" suffix. Pending invitees also get hint
 * "Invited".
 */
export function resolveParticipantDisplayName(input: {
  currentUserId?: string | null;
  currentParticipantId?: string | null;
  participantId?: string | null;
  userId?: string | null;
  row?: PersonNameSource | null;
  participants?: PersonNameSource[] | null;
  members?: PersonNameSource[] | null;
}): ResolvedParticipantName {
  const fromParticipants = findPerson(
    input.participants,
    input.participantId,
    input.userId,
  );
  const fromMembers = findPerson(input.members, input.participantId, input.userId);
  const person = mergeSources(
    fromParticipants,
    fromMembers,
    input.row,
    {
      id: input.participantId,
      user_id: input.userId,
    },
  );

  const isViewer = isViewerOf(person, input);
  const isFormer = person.type === "former" || person.status === "left";
  const base = isViewer
    ? "You"
    : personDisplayName(
      { full_name: person.full_name, email: person.email },
      INVITED_MEMBER_FALLBACK,
    );
  const name = isFormer ? `${base} (Former)` : base;
  const hint = !isViewer && !isFormer
    && (person.type === "invited" || person.status === "invited")
    ? "Invited"
    : null;

  return { name, hint, isViewer };
}

export function resolveParticipantNameString(
  input: Parameters<typeof resolveParticipantDisplayName>[0],
): string {
  return resolveParticipantDisplayName(input).name;
}
