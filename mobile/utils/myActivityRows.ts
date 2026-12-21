import { differenceInCalendarDays, format, isValid, parseISO } from "date-fns";
import type { MyActivityItem, MyActivityPayment, MyActivityPaymentParty } from "../types";
import { getUserDisplayName } from "./activityDescriptions";
import { INVITED_MEMBER_FALLBACK } from "./memberDisplayName";
import { formatShareCurrency } from "./settleShareMessage";

/** Badge on the actor avatar: what kind of change the row is. */
export type MyActivityBadge = "bill" | "payment" | "edit" | "delete";

/** Which way a payment went for the viewer: in (to you), out (from you) or between others. */
export type MyActivityPaymentDirection = "in" | "out" | "other";

export const MY_ACTIVITY_BADGE_ICONS: Record<MyActivityBadge, string> = {
  bill: "receipt-text-outline",
  payment: "arrow-right",
  edit: "pencil-outline",
  delete: "delete-outline",
};

/** Payment badges point the way the money went, as in the mock. */
export const MY_ACTIVITY_PAYMENT_ICONS: Record<MyActivityPaymentDirection, string> = {
  in: "arrow-bottom-left",
  out: "arrow-top-right",
  other: "arrow-right",
};

/** " · " with non-breaking spaces, between a bill title and its amount. */
export const TITLE_AMOUNT_JOINER = "\u00A0·\u00A0";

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

/** A one-off (hidden) ledger without a name: a bill shared with a few people. */
export const ONEOFF_BILL_LABEL = "Shared bill";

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
  // A one-off ledger is a shared bill, not a group: its name lists the people.
  if (activity.group_kind === "oneoff") return name ? `Bill with ${name}` : ONEOFF_BILL_LABEL;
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
  /** Payment rows only: which way the money went for the viewer. */
  paymentDirection: MyActivityPaymentDirection | null;
  badgeIcon: string;
  /** "You added Cab home · ₹300", "Bob paid you ₹25,000". */
  title: string;
  /** Payment method (the payment note as typed), when there is one. */
  method: string | null;
  groupLabel: string;
  /** "UPI · Goa trip": the part that shrinks with an ellipsis. */
  place: string;
  time: string;
  /** Full subtitle for plain-text use: "UPI · Goa trip · 5:16 PM". */
  subtitle: string;
  accessibilityLabel: string;
};

type Verb = "added" | "edited" | "deleted";

function verbFor(activity: Pick<MyActivityItem, "type">): Verb {
  if (activity.type.endsWith("_deleted")) return "deleted";
  if (activity.type.endsWith("_updated")) return "edited";
  return "added";
}

function amountText(amount: unknown, currency: unknown): string | null {
  const value = typeof amount === "string" ? Number.parseFloat(amount) : amount;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const code = typeof currency === "string" && currency.trim() ? currency.trim().toUpperCase() : null;
  if (!code) return null;
  return formatShareCurrency(Math.abs(value), code);
}

function partyName(
  party: MyActivityPaymentParty,
  currentUserId: string | undefined,
  sentenceStart: boolean,
): string {
  if (currentUserId && party.user_id === currentUserId) return sentenceStart ? "You" : "you";
  return party.name?.trim() || INVITED_MEMBER_FALLBACK;
}

export function myActivityPaymentDirection(
  payment: MyActivityPayment,
  currentUserId: string | undefined,
): MyActivityPaymentDirection {
  if (currentUserId && payment.to.user_id === currentUserId) return "in";
  if (currentUserId && payment.from.user_id === currentUserId) return "out";
  return "other";
}

/** "Bob paid you ₹25,000" / "You paid Bob ₹25,000" / "Diana paid Charlie ₹9,375". */
export function myActivityPaymentPhrase(
  payment: MyActivityPayment,
  currentUserId: string | undefined,
  sentenceStart = true,
): string {
  const from = partyName(payment.from, currentUserId, sentenceStart);
  const to = partyName(payment.to, currentUserId, false);
  const amount = amountText(payment.amount, payment.currency);
  return amount ? `${from} paid ${to} ${amount}` : `${from} paid ${to}`;
}

/** Row title: the actor first ("You" for the viewer), then what they did. */
export function myActivityTitle(activity: MyActivityItem, currentUserId: string | undefined): string {
  const actor = activity.changed_by ?? { id: "", email: "" };
  const actorName = getUserDisplayName(actor.id, actor.email ?? "", currentUserId, actor.full_name);
  const verb = verbFor(activity);
  if (activity.type.startsWith("settlement")) {
    const payment = activity.payment;
    if (!payment) {
      return verb === "added" ? `${actorName} recorded a payment` : `${actorName} ${verb} a payment`;
    }
    if (verb === "added") return myActivityPaymentPhrase(payment, currentUserId);
    return `${actorName} ${verb} a payment: ${myActivityPaymentPhrase(payment, currentUserId, false)}`;
  }
  const transaction = activity.details?.transaction;
  const name = transaction?.description?.trim();
  const amount = transaction ? amountText(transaction.amount, transaction.currency) : null;
  const what = `${actorName} ${verb} ${name || "a bill"}`;
  // Non-breaking spaces keep "home · ₹300" together, so a narrow row never
  // starts its second line with the dot.
  return amount ? `${what}${TITLE_AMOUNT_JOINER}${amount}` : what;
}

export function myActivityRowModel(
  activity: MyActivityItem,
  currentUserId: string | undefined,
  now: Date = new Date(),
): MyActivityRowModel {
  const actor = activity.changed_by ?? { id: "", email: "" };
  const actorName = getUserDisplayName(actor.id, actor.email ?? "", currentUserId, actor.full_name);
  const avatarName = getUserDisplayName(actor.id, actor.email ?? "", undefined, actor.full_name);
  const badge = myActivityBadge(activity);
  const payment = activity.type.startsWith("settlement") ? activity.payment ?? null : null;
  const paymentDirection = payment ? myActivityPaymentDirection(payment, currentUserId) : null;
  const badgeIcon = badge === "payment" && paymentDirection
    ? MY_ACTIVITY_PAYMENT_ICONS[paymentDirection]
    : MY_ACTIVITY_BADGE_ICONS[badge];
  const groupLabel = myActivityGroupLabel(activity);
  const time = myActivityTime(activity.changed_at);
  const title = myActivityTitle(activity, currentUserId);
  const method = payment?.method?.trim() || null;
  const place = method ? `${method} · ${groupLabel}` : groupLabel;
  const subtitle = time ? `${place} · ${time}` : place;
  const when = time ? `${myActivityDateLabel(activity.changed_at, now)} at ${time}` : "";
  const accessibilityLabel = [
    `${BADGE_WORDS[badge]}: ${title.replace(/[ \u00A0]·[ \u00A0]/g, ", ")}`,
    method,
    activity.group_kind === "direct"
      ? "Direct, between the two of you"
      : activity.group_kind === "oneoff"
        ? groupLabel
        : `Group ${groupLabel}`,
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
    paymentDirection,
    badgeIcon,
    title,
    method,
    groupLabel,
    place,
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
