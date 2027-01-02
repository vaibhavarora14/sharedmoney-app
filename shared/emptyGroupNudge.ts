/**
 * Who gets the reminder to add a first expense to an empty group (#657).
 * One rule for the Home card (app) and the push (`empty_group_nudges` job).
 */
import { normalizeGroupKind } from "./groupKind.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const IST_OFFSET_MS = 5.5 * HOUR_MS;

export interface EmptyGroupNudgeGroup {
  id: string;
  kind?: string | null;
  created_by: string;
  created_at: string;
  /** The person's own membership in the group. */
  membership_status?: string | null;
  archived_at?: string | null;
  hidden_at?: string | null;
  expense_count: number;
  payment_count: number;
}

export interface EmptyGroupNudgePerson {
  id: string;
  /** When the person last added an expense in any group; null if never. */
  last_expense_at: string | null;
}

/**
 * Database times without a zone are UTC; JavaScript would read them as local.
 * Returns NaN for a value that is not a time.
 */
export function parseDatabaseTime(value: string): number {
  return Date.parse(/(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(value) ? value : `${value}Z`);
}

/** Every condition for the reminder except the push sending window. */
export function isEmptyGroupNudgeEligible(
  group: EmptyGroupNudgeGroup,
  person: EmptyGroupNudgePerson,
  now: Date,
): boolean {
  if (normalizeGroupKind(group.kind) !== "standard") return false;
  if (group.created_by !== person.id || group.membership_status !== "active") return false;
  // Groups can't be deleted; archiving or hiding one is how a person puts it away.
  if (group.archived_at || group.hidden_at) return false;
  if (group.expense_count !== 0 || group.payment_count !== 0) return false;

  const age = now.getTime() - parseDatabaseTime(group.created_at);
  // Written so that an unreadable time (NaN) is not eligible.
  if (!(age >= DAY_MS && age <= 7 * DAY_MS)) return false;

  if (person.last_expense_at === null) return true;
  return now.getTime() - parseDatabaseTime(person.last_expense_at) > 7 * DAY_MS;
}

/** The one group the Home card may show: the newest eligible, not dismissed. */
export function pickEmptyGroupForCard<T extends EmptyGroupNudgeGroup>(
  groups: readonly T[],
  person: EmptyGroupNudgePerson,
  dismissedGroupIds: ReadonlySet<string>,
  now: Date,
): T | null {
  let newest: T | null = null;
  for (const group of groups) {
    if (dismissedGroupIds.has(group.id) || !isEmptyGroupNudgeEligible(group, person, now)) continue;
    if (!newest || parseDatabaseTime(group.created_at) > parseDatabaseTime(newest.created_at)) {
      newest = group;
    }
  }
  return newest;
}

/** The push goes out 24 to 48 hours after creation, 10:00 to 20:00 India time. */
export function isEmptyGroupPushWindow(createdAt: string, now: Date): boolean {
  const age = now.getTime() - parseDatabaseTime(createdAt);
  return age >= DAY_MS && age < 2 * DAY_MS && isEmptyGroupPushHour(now);
}

export function isEmptyGroupPushHour(now: Date): boolean {
  const hour = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return hour >= 10 && hour < 20;
}
