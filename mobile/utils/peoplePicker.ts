import { personDisplayName } from "./memberDisplayName";

export interface ExistingPerson {
  id: string;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  avatar_url?: string | null;
  user_id?: string | null;
}

interface RemovablePerson {
  id: string;
  type: "member" | "invited" | "former";
  user_id?: string | null;
}

export interface MemberRowActions {
  /** Owner can send an email invitation (requires email). */
  canInvite: boolean;
  /** Owner can link this placeholder to an existing account via email or phone. */
  canConnect: boolean;
  /** Owner can change this person's name / email / phone (unlinked only). */
  canEditContact: boolean;
  /** Owner can block this linked member app-wide. */
  canBlock: boolean;
}

export function memberRowActions(
  person: {
    type: string;
    user_id?: string | null;
    email?: string | null;
    phone?: string | null;
  },
  options: {
    canManageMembers: boolean;
    currentUserId?: string;
    canBlock: boolean;
  },
): MemberRowActions {
  const isCurrentUser = person.user_id === options.currentUserId;
  const isActive = person.type !== "former";
  const isUnlinkedActive = options.canManageMembers && !person.user_id && isActive;
  const hasEmail = !!person.email?.trim();
  const hasPhone = !!person.phone?.trim();

  return {
    canInvite: isUnlinkedActive && hasEmail,
    canConnect: isUnlinkedActive && (hasEmail || hasPhone),
    canEditContact: isUnlinkedActive,
    canBlock: options.canBlock && !!person.user_id && !isCurrentUser,
  };
}

export function memberRowShowsMenu(
  person: {
    type: string;
    user_id?: string | null;
    email?: string | null;
    phone?: string | null;
  },
  options: {
    canManageMembers: boolean;
    currentUserId?: string;
    canBlock: boolean;
  },
): boolean {
  const actions = memberRowActions(person, options);
  return (
    actions.canInvite ||
    actions.canConnect ||
    actions.canEditContact ||
    actions.canBlock
  );
}

/** An unlinked, non-invited person can be removed by a member who manages people. */
export function canRemovePerson(
  person: RemovablePerson,
  options: { canManageMembers: boolean; currentUserId?: string },
): boolean {
  if (person.type !== "member") return false;
  if (!person.user_id) return options.canManageMembers;
  return options.canManageMembers || person.user_id === options.currentUserId;
}

function normalizeEmail(email?: string | null): string {
  return (email ?? "").trim().toLocaleLowerCase();
}

function normalizeName(name: string): string {
  return name.trim().toLocaleLowerCase();
}

export function existingPersonLabel(person: ExistingPerson): string {
  return personDisplayName(person, "");
}

function identityKey(person: ExistingPerson): string {
  if (person.user_id) return `user:${person.user_id}`;
  const email = normalizeEmail(person.email);
  if (email) return `email:${email}`;
  return `name:${normalizeName(person.full_name)}`;
}

function richness(person: ExistingPerson): number {
  return (person.user_id ? 2 : 0) + (normalizeEmail(person.email) ? 1 : 0);
}

/**
 * One row per person: same account, same email, or the same name-only
 * placeholder must not appear twice.
 */
export function dedupeExistingPeople(
  people: ExistingPerson[],
): ExistingPerson[] {
  const chosen = new Map<string, ExistingPerson>();

  for (const person of people) {
    if (!existingPersonLabel(person)) continue;
    const key = identityKey(person);
    const existing = chosen.get(key);
    if (!existing || richness(person) > richness(existing)) {
      chosen.set(key, person);
    }
  }

  return Array.from(chosen.values());
}

/**
 * Search by name or email and sort the unique directory.
 */
export function filterAndSortExistingPeople(
  people: ExistingPerson[],
  search: string,
): ExistingPerson[] {
  const normalizedSearch = search.trim().toLocaleLowerCase();

  return dedupeExistingPeople(people)
    .filter((person) => {
      const label = existingPersonLabel(person);
      return !normalizedSearch ||
        label.toLocaleLowerCase().includes(normalizedSearch) ||
        normalizeEmail(person.email).includes(normalizedSearch);
    })
    .sort((left, right) => {
      const nameOrder = existingPersonLabel(left).localeCompare(
        existingPersonLabel(right),
      );
      return nameOrder !== 0
        ? nameOrder
        : normalizeEmail(left.email).localeCompare(normalizeEmail(right.email));
    });
}
