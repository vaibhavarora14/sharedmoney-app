import { differenceInCalendarDays, format, isValid, parseISO } from "date-fns";
import type { MyActivityItem } from "../types";
import { getUserDisplayName } from "./activityDescriptions";

/** Badge on the actor avatar: what kind of change the row is. */
export type MyActivityBadge = "bill" | "payment" | "edit" | "delete";

export const MY_ACTIVITY_BADGE_ICONS: Record<MyActivityBadge, string> = {
  bill: "receipt-text-outline",
  payment: "handshake-outline",
  edit: "pencil-outline",
  delete: "delete-outline",
};

const BADGE_WORDS: Record<MyActivityBadge, string> = {
  bill: "Bill",
  payment: "Payment",
  edit: "Edited",
  delete: "Deleted",
};

/**
 * Direct (one-to-one) ledgers have an internal group name the user never chose,
 * so rows show "Direct" instead, matching the People settle-up list.
 */
export const DIRECT_GROUP_LABEL = "Direct";

/** History timestamps are stored without a zone; they are UTC. */
export function parseActivityTimestamp(value: string): Date | null {
  if (!value) return null;
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`;
  const date = parseISO(zoned);
  return isValid(date) ? date : null;
}

/** "Today", "Yesterday", then "Tue 15 Dec" (year added when it is not this year). */
export function myActivityDateLabel(changedAt: string, now: Date = new Date()): string {
  const date = parseActivityTimestamp(changedAt);
  if (!date) return "Earlier";
  const days = differenceInCalendarDays(now, date);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.getFullYear() === now.getFullYear()
    ? format(date, "EEE d MMM")
    : format(date, "EEE d MMM yyyy");
}

export function myActivityTime(changedAt: string): string {
  const date = parseActivityTimestamp(changedAt);
  return date ? format(date, "h:mm a") : "";
}

export function myActivityBadge(activity: Pick<MyActivityItem, "type">): MyActivityBadge {
  if (activity.type.endsWith("_deleted")) return "delete";
  if (activity.type.endsWith("_updated")) return "edit";
  return activity.type.startsWith("settlement") ? "payment" : "bill";
}

export function myActivityGroupLabel(activity: Pick<MyActivityItem, "group_kind" | "group_name">): string {
  if (activity.group_kind === "direct") return DIRECT_GROUP_LABEL;
  const name = activity.group_name?.trim();
  return name ? name : "Group";
}

export type MyActivityRowModel = {
  id: string;
  groupId: string;
  actorName: string;
  /** Name for the avatar initials and colour; never "You". */
  avatarName: string;
  avatarUri: string | null;
  actorKey: string;
  badge: MyActivityBadge;
  badgeWord: string;
  title: string;
  groupLabel: string;
  time: string;
  subtitle: string;
  accessibilityLabel: string;
};

export function myActivityRowModel(
  activity: MyActivityItem,
  currentUserId: string | undefined,
  now: Date = new Date(),
): MyActivityRowModel {
  const actor = activity.changed_by ?? { id: "", email: "" };
  const actorName = getUserDisplayName(actor.id, actor.email ?? "", currentUserId, actor.full_name);
  const avatarName = getUserDisplayName(actor.id, actor.email ?? "", undefined, actor.full_name);
  const badge = myActivityBadge(activity);
  const groupLabel = myActivityGroupLabel(activity);
  const time = myActivityTime(activity.changed_at);
  const title = activity.description?.trim() || BADGE_WORDS[badge];
  const subtitle = time ? `${groupLabel} · ${time}` : groupLabel;
  const when = time ? `${myActivityDateLabel(activity.changed_at, now)} at ${time}` : "";
  const accessibilityLabel = [
    `${actorName}. ${BADGE_WORDS[badge]}: ${title}`,
    activity.group_kind === "direct" ? "Direct, between the two of you" : `Group ${groupLabel}`,
    when,
  ]
    .filter(Boolean)
    .join(". ");
  return {
    id: activity.id,
    groupId: activity.group_id,
    actorName,
    avatarName,
    avatarUri: actor.avatar_url ?? null,
    actorKey: actor.id || actor.email || activity.id,
    badge,
    badgeWord: BADGE_WORDS[badge],
    title,
    groupLabel,
    time,
    subtitle,
    accessibilityLabel,
  };
}

export type MyActivityEntry =
  | { kind: "header"; key: string; title: string }
  | { kind: "item"; key: string; activity: MyActivityItem };

/** Insert a date header whenever the day changes; rows keep the server order. */
export function buildMyActivityEntries(items: MyActivityItem[], now: Date = new Date()): MyActivityEntry[] {
  const entries: MyActivityEntry[] = [];
  const seen = new Set<string>();
  let lastTitle: string | null = null;
  for (const activity of items) {
    if (seen.has(activity.id)) continue;
    seen.add(activity.id);
    const title = myActivityDateLabel(activity.changed_at, now);
    if (title !== lastTitle) {
      entries.push({ kind: "header", key: `header-${title}-${activity.id}`, title });
      lastTitle = title;
    }
    entries.push({ kind: "item", key: `activity-${activity.id}`, activity });
  }
  return entries;
}
