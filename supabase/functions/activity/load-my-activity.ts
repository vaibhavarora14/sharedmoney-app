import { activityPersonName } from "../_shared/activityDescriptions.ts";
import { ACTIVITY_FEED_CONFIG } from "../_shared/constants.ts";
import { isValidUUID } from "../_shared/validation.ts";
import {
  type ActivityItem,
  mapsFromActivityLookups,
  type Participant,
  transformHistoryToActivity,
  type TransactionHistory,
} from "./load-activity.ts";

/**
 * Activity across groups (GET /activity without group_id).
 * One RPC: the caller's active, not hidden groups, keyset paged, newest first.
 */
export const GET_MY_ACTIVITY_PAGE_RPC = "get_my_activity_page";

export const MY_ACTIVITY_KINDS = ["all", "bills", "payments"] as const;
export type MyActivityKind = typeof MY_ACTIVITY_KINDS[number];

export interface MyActivityCursor {
  /** transaction_history.changed_at exactly as stored (timestamp, no zone). */
  changed_at: string;
  id: string;
}

/** One side of a payment, named the way the group feed names people. */
export interface MyActivityPaymentParty {
  user_id: string | null;
  name: string;
}

/**
 * Structured parts of a payment row, so the client can say "Bob paid you"
 * without parsing the description. `method` is the payment note as typed.
 */
export interface MyActivityPayment {
  from: MyActivityPaymentParty;
  to: MyActivityPaymentParty;
  amount: number;
  currency: string;
  method: string | null;
}

export interface MyActivityItem extends ActivityItem {
  group_name: string | null;
  group_kind: string | null;
  /** Set on payment rows only. */
  payment: MyActivityPayment | null;
}

export interface MyActivityEnvelope {
  activities: MyActivityItem[];
  has_more: boolean;
  next_cursor: string | null;
}

export type LoadMyActivityResult =
  | { kind: "ok"; body: MyActivityEnvelope }
  | { kind: "unavailable" }
  | { kind: "error"; error: unknown; context: string };

type ProfileRow = { id: string; full_name: string | null; avatar_url: string | null };
type EmailRow = { id: string; email: string | null };
type GroupNameRow = { id: string; name: string | null; kind: string | null };

export interface MyActivityPageRpcRow {
  has_more: boolean;
  history: TransactionHistory[] | string;
  group_names: GroupNameRow[] | string;
  participants: Participant[] | string;
  profiles: ProfileRow[] | string;
  emails: EmailRow[] | string;
}

export interface MyActivityRpcArgs {
  p_limit: number;
  p_before_changed_at: string | null;
  p_before_id: string | null;
  p_kind: MyActivityKind;
}

// Postgres `timestamp` rendered by to_jsonb / PostgREST: no zone, up to µs.
const CHANGED_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;

function toBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
      "===".slice((value.length + 3) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Opaque cursor for the next page: the last row's (changed_at, id). */
export function encodeMyActivityCursor(cursor: MyActivityCursor): string {
  return toBase64Url(JSON.stringify([cursor.changed_at, cursor.id]));
}

/** Returns null for anything that is not a cursor this endpoint issued. */
export function decodeMyActivityCursor(raw: string): MyActivityCursor | null {
  if (raw.length === 0 || raw.length > 200) return null;
  const json = fromBase64Url(raw);
  if (json == null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return null;
  const [changedAt, id] = parsed;
  if (typeof changedAt !== "string" || !CHANGED_AT_PATTERN.test(changedAt)) return null;
  if (Number.isNaN(Date.parse(`${changedAt}Z`))) return null;
  if (typeof id !== "string" || !isValidUUID(id)) return null;
  return { changed_at: changedAt, id };
}

/** Missing means "all"; anything outside all | bills | payments is rejected. */
export function parseMyActivityKind(raw: string | null): MyActivityKind | null {
  if (raw == null || raw === "") return "all";
  return (MY_ACTIVITY_KINDS as readonly string[]).includes(raw) ? raw as MyActivityKind : null;
}

/** Missing means the default; non-integers are rejected; the rest is clamped to 1..MAX. */
export function parseMyActivityLimit(raw: string | null): number | null {
  if (raw == null || raw === "") return ACTIVITY_FEED_CONFIG.DEFAULT_LIMIT;
  if (!/^\d{1,6}$/.test(raw)) return null;
  return Math.max(1, Math.min(Number(raw), ACTIVITY_FEED_CONFIG.MAX_LIMIT));
}

export type MyActivityQuery = {
  limit: number;
  cursor: MyActivityCursor | null;
  kind: MyActivityKind;
};

export type ParseMyActivityQueryResult =
  | { ok: true; query: MyActivityQuery }
  | { ok: false; message: string };

export function parseMyActivityQuery(params: URLSearchParams): ParseMyActivityQueryResult {
  const limit = parseMyActivityLimit(params.get("limit"));
  if (limit == null) return { ok: false, message: "Invalid limit. Expected a whole number." };
  const kind = parseMyActivityKind(params.get("kind"));
  if (kind == null) return { ok: false, message: "Invalid kind. Expected all, bills or payments." };
  const rawCursor = params.get("before");
  let cursor: MyActivityCursor | null = null;
  if (rawCursor != null) {
    cursor = decodeMyActivityCursor(rawCursor);
    if (cursor == null) return { ok: false, message: "Invalid before cursor." };
  }
  return { ok: true, query: { limit, cursor, kind } };
}

function firstRpcRow<T>(data: T | T[] | null | undefined): T | null {
  if (data == null) return null;
  return Array.isArray(data) ? (data[0] ?? null) : data;
}

function asArray<T>(value: T[] | string | null | undefined): T[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed as T[] : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * The function is missing (edge deployed before the migration): PostgREST
 * PGRST202 "could not find the function", or Postgres 42883.
 */
export function isMissingRpcError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "PGRST202" || code === "42883";
}

type SettlementParts = {
  amount?: number | string | null;
  currency?: string | null;
  notes?: string | null;
  from_participant_id?: string | null;
  to_participant_id?: string | null;
  from_user_id?: string | null;
  to_user_id?: string | null;
};

function paymentParty(
  participantId: string | null | undefined,
  userId: string | null | undefined,
  groupId: string,
  participantMap: Map<string, Participant>,
  emailMap: Map<string, string>,
): MyActivityPaymentParty {
  let participant = participantId ? participantMap.get(participantId) : undefined;
  if (!participant && userId) {
    // Legacy rows carry only user ids: match within the row's own group.
    for (const candidate of participantMap.values()) {
      if (candidate.user_id === userId && candidate.group_id === groupId) {
        participant = candidate;
        break;
      }
    }
  }
  if (participant) {
    return { user_id: participant.user_id ?? null, name: activityPersonName(participant) };
  }
  if (userId) {
    return { user_id: userId, name: activityPersonName({ email: emailMap.get(userId) ?? null }) };
  }
  return { user_id: null, name: activityPersonName(null) };
}

/** Payment parts for a settlement row; null for bills or when the snapshot is missing. */
export function myActivityPayment(
  activity: ActivityItem,
  participantMap: Map<string, Participant>,
  emailMap: Map<string, string>,
): MyActivityPayment | null {
  if (!activity.type.startsWith("settlement")) return null;
  const settlement = activity.details?.settlement as SettlementParts | undefined;
  if (!settlement) return null;
  const amount = Number(settlement.amount ?? 0);
  const method = typeof settlement.notes === "string" ? settlement.notes.trim() : "";
  return {
    from: paymentParty(
      settlement.from_participant_id,
      settlement.from_user_id,
      activity.group_id,
      participantMap,
      emailMap,
    ),
    to: paymentParty(
      settlement.to_participant_id,
      settlement.to_user_id,
      activity.group_id,
      participantMap,
      emailMap,
    ),
    amount: Number.isFinite(amount) ? amount : 0,
    currency: (settlement.currency ?? "").trim().toUpperCase() || "USD",
    method: method || null,
  };
}

export function assembleMyActivityFeed(input: {
  history: TransactionHistory[];
  groupNames: GroupNameRow[];
  emails: EmailRow[];
  profiles: ProfileRow[];
  participants: Participant[];
  currentUserId: string;
  currentUserEmail: string | null;
  hasMore: boolean;
}): MyActivityEnvelope {
  const { emailMap, profileMap, participantMap } = mapsFromActivityLookups(input);
  const groups = new Map<string, GroupNameRow>();
  for (const group of input.groupNames) {
    if (group?.id) groups.set(group.id, group);
  }
  const activities = input.history.map((row): MyActivityItem => {
    const group = groups.get(row.group_id);
    const activity = transformHistoryToActivity(row, emailMap, profileMap, participantMap);
    return {
      ...activity,
      group_name: group?.name ?? null,
      group_kind: group?.kind ?? null,
      payment: myActivityPayment(activity, participantMap, emailMap),
    };
  });
  const last = input.history[input.history.length - 1];
  return {
    activities,
    has_more: input.hasMore && !!last,
    next_cursor: input.hasMore && last
      ? encodeMyActivityCursor({ changed_at: last.changed_at, id: last.id })
      : null,
  };
}

export async function loadMyActivityFeed(
  supabase: {
    rpc: (
      fn: string,
      args: MyActivityRpcArgs,
    ) => PromiseLike<{ data: MyActivityPageRpcRow | MyActivityPageRpcRow[] | null; error: unknown }>;
  },
  user: { id: string; email: string | null },
  query: MyActivityQuery,
): Promise<LoadMyActivityResult> {
  const { data, error } = await supabase.rpc(GET_MY_ACTIVITY_PAGE_RPC, {
    p_limit: query.limit,
    p_before_changed_at: query.cursor?.changed_at ?? null,
    p_before_id: query.cursor?.id ?? null,
    p_kind: query.kind,
  });
  if (error) {
    if (isMissingRpcError(error)) return { kind: "unavailable" };
    return { kind: "error", error, context: "fetching activity across groups" };
  }
  const page = firstRpcRow(data);
  if (!page) {
    return { kind: "ok", body: { activities: [], has_more: false, next_cursor: null } };
  }
  return {
    kind: "ok",
    body: assembleMyActivityFeed({
      history: asArray<TransactionHistory>(page.history),
      groupNames: asArray<GroupNameRow>(page.group_names),
      emails: asArray<EmailRow>(page.emails),
      profiles: asArray<ProfileRow>(page.profiles),
      participants: asArray<Participant>(page.participants),
      currentUserId: user.id,
      currentUserEmail: user.email,
      hasMore: page.has_more === true,
    }),
  };
}
