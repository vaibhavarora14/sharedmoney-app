/**
 * Person status (redesign slice 5): the one place that decides whether a
 * person is "Joined", "Invited" or "Name only". People home rows and the
 * Person screen both read it, so the two never disagree.
 *
 * "Asked" from the mockup (they asked a question about a bill) has no data
 * source in the app yet, so it is not a state here.
 */
import type { PersonBalances, PersonGroupBalance } from "./peopleBalances";

export type PersonAccountStatus = "joined" | "invited" | "name_only";

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * The person's account (user) ID, or null when they have none.
 *
 * A balances row for someone without an account carries their participant ID
 * in `user_id` as well (the row needs a key). That value is not an account:
 * there is no profile and no UPI ID behind it. Participant IDs are generated
 * separately from account IDs, so equal values only come from that fallback.
 */
export function accountUserId(
  person: { user_id?: string | null; participant_id?: string | null } | null | undefined,
): string | null {
  if (!person || !hasText(person.user_id)) return null;
  if (hasText(person.participant_id) && person.user_id === person.participant_id) return null;
  return person.user_id;
}

/**
 * Linked account, an email invite without an account yet, or a name only.
 * `userId` alone is not trusted: for people without an account it can be
 * their participant ID (see `accountUserId`), so it is checked against the
 * participant IDs in their settle lines.
 */
export function personAccountStatus(
  person: Pick<PersonBalances, "userId" | "email"> & { groups?: Pick<PersonGroupBalance, "lines">[] },
): PersonAccountStatus {
  const others = (person.groups ?? []).flatMap((group) => group.lines.map((line) => line.other));
  const participantIds = new Set(others.map((other) => other.participant_id).filter(hasText));
  const linked = others.some((other) => accountUserId(other) !== null)
    || (hasText(person.userId) && !participantIds.has(person.userId));
  if (linked) return "joined";
  if (hasText(person.email)) return "invited";
  return "name_only";
}

export type PersonStatusText = {
  /** Short chip label: "Joined", "Invited", "Name only". */
  chip: string;
  /** Longer line for the Person screen: "On SharedMoney". */
  detail: string;
  /** Material Community icon, so the state never relies on colour alone. */
  icon: string;
  /** Filled chip (joined) or outlined chip (not on SharedMoney yet). */
  tone: "filled" | "outlined";
};

export function personAccountStatusText(status: PersonAccountStatus): PersonStatusText {
  if (status === "joined") {
    return { chip: "Joined", detail: "On SharedMoney", icon: "account-check-outline", tone: "filled" };
  }
  if (status === "invited") {
    return { chip: "Invited", detail: "Hasn't joined yet", icon: "email-outline", tone: "outlined" };
  }
  return { chip: "Name only", detail: "Not on SharedMoney", icon: "account-outline", tone: "outlined" };
}

/** Status for a People home row or the Person screen, in one call. */
export function personStatus(
  person: Parameters<typeof personAccountStatus>[0],
): PersonStatusText & { status: PersonAccountStatus } {
  const status = personAccountStatus(person);
  return { status, ...personAccountStatusText(status) };
}
