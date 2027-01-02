/**
 * App-level session coordinator (#818).
 *
 * The last confirmed sign-in choice is kept in a small token-free journal
 * (`sharedmoney.sessionCoordinator`). Every session-changing action takes an
 * epoch and a pending record before its network call, and commits onto the
 * primary auth storage only if no newer choice has begun or completed since.
 * Same-identity token refreshes never take an epoch and are never held by a
 * pending choice; they are only fenced by the confirmed identity.
 *
 * Pure: no React Native or Supabase imports, so Deno tests can drive it with
 * the real auth client and in-memory storage.
 */

export const SESSION_JOURNAL_KEY = "sharedmoney.sessionCoordinator";
export const PROFILE_LABEL_KEY = "sharedmoney.profileLabel";
export const GUEST_STASH_KEY = "sharedmoney.guestUpgrade";
/** sessionStorage: epoch and attempt of a web redirect sign-in in this tab. */
export const BASE_CONFIRMED_EPOCH_KEY = "sharedmoney.sessionCoordinator.base";
export const OAUTH_LEASE_MS = 120_000;
export const RPC_LEASE_MS = 30_000;
/**
 * Guest start is an in-process RPC, not a redirect, but it has up to three
 * 20 s stages (browser check, claim, start), so it outlives one RPC lease.
 */
export const GUEST_START_LEASE_MS = 90_000;
/** Longest a scoped sign-out waits for in-flight refreshes before re-checking. */
export const REFRESH_SETTLE_WAIT_MS = 10_000;
export const COMMIT_LOCK_NAME = "sharedmoney:session-commit";

export function pendingLockName(attemptId: string): string {
  return `sharedmoney:pending:${attemptId}`;
}

/**
 * `withheld`: the journal was unreadable when a new choice began. No user is
 * confirmed and nothing may be deleted; every surface withholds until a
 * choice commits, the user signs out, or a preserved guest is adopted. Only
 * an explicit sign-out or delete ever writes `signed-out`.
 */
export type ConfirmedState =
  | "signed-out"
  | "withheld"
  | "signed-in"
  | "guest-start"
  | "guest-return"
  | "link";

/** States a committed identity choice may record. */
export type CommittedState = Exclude<ConfirmedState, "signed-out" | "withheld">;

/** True for the two states that carry no user. */
function isUserlessState(state: ConfirmedState | string): boolean {
  return state === "signed-out" || state === "withheld";
}

export type PendingIntent =
  | "signed-in"
  | "guest-start"
  | "guest-return"
  | "link"
  | "replace-recovery";

export interface StashRef {
  guestUserId: string;
  token: string;
}

export interface ConfirmedRecord {
  state: ConfirmedState;
  userId: string | null;
  isAnonymous: boolean | null;
  epoch: number;
  ownerOrigin: string;
  updatedAt: number;
}

export interface PendingRecord {
  epoch: number;
  attemptId: string;
  ownerOrigin: string;
  intent: PendingIntent;
  status: "pending" | "cancelled";
  expectedUserId: string | null;
  stashRef: StashRef | null;
  startedAt: number;
  expiresAt: number;
}

export interface SessionJournal {
  v: 1;
  epoch: number;
  confirmed: ConfirmedRecord;
  pending: PendingRecord | null;
}

export type JournalRead =
  | { status: "missing" }
  | { status: "corrupt" }
  | { status: "ok"; journal: SessionJournal };

// ---------------------------------------------------------------------------
// Errors

/** A write for a superseded choice. Deliberately not an AuthError. */
export class StaleSessionWriteError extends Error {
  readonly supersededSession = true;
  constructor(message = "A newer sign-in choice replaced this one.") {
    super(message);
    this.name = "StaleSessionWriteError";
  }
}

export class GuestReturnStaleError extends Error {
  readonly code = "stale_choice";
  readonly supersededSession = true;
  constructor() {
    super("A newer sign-in choice replaced this guest return.");
    this.name = "GuestReturnStaleError";
  }
}

export class GuestRecoveryUnavailableError extends Error {
  readonly code = "recovery_unavailable";
  constructor() {
    super("The saved guest session is not available.");
    this.name = "GuestRecoveryUnavailableError";
  }
}

export class GuestReturnTransientError extends Error {
  readonly code = "transient_with_verified_stash";
  readonly transientCause: unknown;
  constructor(cause?: unknown) {
    super("The guest session could not be restored right now.");
    this.name = "GuestReturnTransientError";
    this.transientCause = cause;
  }
}

/** True for any rejection caused by coordination rather than by the request. */
export function isSupersededSessionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { name?: unknown; supersededSession?: unknown };
  return (
    record.supersededSession === true ||
    record.name === "StaleSessionWriteError" ||
    record.name === "AuthRefreshDiscardedError"
  );
}

/**
 * Query retry policy (D3/H): a superseded read retries once under the winning
 * identity, so it never reaches the winner's screen as an error. Every other
 * failure keeps the library default of three retries.
 */
export function supersededAwareRetry(failureCount: number, error: unknown): boolean {
  return isSupersededSessionError(error) ? failureCount < 1 : failureCount < 3;
}

// ---------------------------------------------------------------------------
// Parsing

const CONFIRMED_STATES: readonly string[] = [
  "signed-out",
  "withheld",
  "signed-in",
  "guest-start",
  "guest-return",
  "link",
];
const PENDING_INTENTS: readonly string[] = [
  "signed-in",
  "guest-start",
  "guest-return",
  "link",
  "replace-recovery",
];

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parsePending(value: unknown): PendingRecord | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return undefined;
  const p = value as Record<string, unknown>;
  if (!isFiniteNumber(p.epoch) || typeof p.attemptId !== "string" || !p.attemptId) return undefined;
  if (typeof p.intent !== "string" || !PENDING_INTENTS.includes(p.intent)) return undefined;
  if (p.status !== "pending" && p.status !== "cancelled") return undefined;
  if (!isFiniteNumber(p.expiresAt)) return undefined;
  const stash = p.stashRef as Record<string, unknown> | null | undefined;
  const stashRef = stash && typeof stash === "object" &&
      typeof stash.guestUserId === "string" && typeof stash.token === "string"
    ? { guestUserId: stash.guestUserId, token: stash.token }
    : null;
  return {
    epoch: p.epoch,
    attemptId: p.attemptId,
    ownerOrigin: typeof p.ownerOrigin === "string" ? p.ownerOrigin : "",
    intent: p.intent as PendingIntent,
    status: p.status,
    expectedUserId: typeof p.expectedUserId === "string" ? p.expectedUserId : null,
    stashRef,
    startedAt: isFiniteNumber(p.startedAt) ? p.startedAt : 0,
    expiresAt: p.expiresAt,
  };
}

export function parseJournal(raw: string | null | undefined): JournalRead {
  if (raw === null || raw === undefined) return { status: "missing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: "corrupt" };
  }
  if (!parsed || typeof parsed !== "object") return { status: "corrupt" };
  const j = parsed as Record<string, unknown>;
  if (j.v !== 1 || !isFiniteNumber(j.epoch)) return { status: "corrupt" };
  const c = j.confirmed as Record<string, unknown> | null | undefined;
  if (!c || typeof c !== "object") return { status: "corrupt" };
  if (typeof c.state !== "string" || !CONFIRMED_STATES.includes(c.state)) return { status: "corrupt" };
  if (!isFiniteNumber(c.epoch)) return { status: "corrupt" };
  if (!isUserlessState(c.state) && (typeof c.userId !== "string" || !c.userId)) {
    return { status: "corrupt" };
  }
  const pending = parsePending(j.pending);
  if (pending === undefined) return { status: "corrupt" };
  return {
    status: "ok",
    journal: {
      v: 1,
      epoch: j.epoch,
      confirmed: {
        state: c.state as ConfirmedState,
        userId: isUserlessState(c.state) ? null : (c.userId as string),
        isAnonymous: typeof c.isAnonymous === "boolean" ? c.isAnonymous : null,
        epoch: c.epoch,
        ownerOrigin: typeof c.ownerOrigin === "string" ? c.ownerOrigin : "",
        updatedAt: isFiniteNumber(c.updatedAt) ? c.updatedAt : 0,
      },
      pending,
    },
  };
}

export interface StoredUser {
  id: string;
  is_anonymous?: boolean;
  updated_at?: string;
  email?: string | null;
  user_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface StoredSession {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  user: StoredUser;
  [key: string]: unknown;
}

export function parseStoredSession(raw: string | null | undefined): StoredSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const session = (parsed.currentSession && typeof parsed.currentSession === "object"
      ? parsed.currentSession
      : parsed) as Record<string, unknown>;
    if (typeof session.access_token !== "string" || !session.access_token) return null;
    const user = session.user as Record<string, unknown> | null | undefined;
    if (!user || typeof user !== "object" || typeof user.id !== "string" || !user.id) return null;
    return session as unknown as StoredSession;
  } catch {
    return null;
  }
}

/** The local guest pre-check: a complete anonymous session. */
export function isPreservedGuestSession(session: StoredSession | null): boolean {
  return !!session &&
    session.user.is_anonymous === true &&
    !!session.user.id &&
    !!session.access_token &&
    typeof session.refresh_token === "string" &&
    !!session.refresh_token;
}

// ---------------------------------------------------------------------------
// Shared decision table (bootstrap and the three pre-mount web shells)

export interface StorageEntry {
  key: string;
  value: string | null;
}

export type SessionViewState = "active" | "signed-out" | "withhold";

export interface SessionView {
  state: SessionViewState;
  reason:
    | "legacy-adopt"
    | "confirmed"
    | "no-journal-no-token"
    | "tombstone"
    | "no-token"
    | "corrupt-journal"
    | "withheld"
    | "mismatch";
  /** The confirmed user (journal), or the token user for a legacy adopt. */
  userId: string | null;
  tokenUserId: string | null;
  journal: "missing" | "ok" | "corrupt";
  tokenKey: string | null;
}

function tokenUserIdOf(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { user?: { id?: unknown }; currentSession?: { user?: { id?: unknown } } };
    const id = parsed?.user?.id ?? parsed?.currentSession?.user?.id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/**
 * One table for every pre-mount surface:
 * - token: first key containing "auth-token" whose value contains "access_token"
 * - no journal: active if a token exists (one-time legacy adopt), else signed out
 * - unreadable journal: withhold (nothing is deleted)
 * - confirmed withheld (a choice began over an unreadable journal): withhold
 * - confirmed signed-out: signed out, leftover keys are never adopted
 * - no token: signed out
 * - token user differs from the confirmed user: withhold
 * - otherwise active. `pending` never changes the view.
 */
export function decideSessionView(
  entries: readonly StorageEntry[],
  readError = false,
): SessionView {
  let tokenKey: string | null = null;
  let tokenRaw: string | null = null;
  let journalRaw: string | null | undefined = undefined;
  for (const entry of entries) {
    if (entry.key === SESSION_JOURNAL_KEY) {
      if (journalRaw === undefined) journalRaw = entry.value;
      continue;
    }
    if (
      tokenKey === null &&
      entry.key.includes("auth-token") &&
      typeof entry.value === "string" &&
      entry.value.includes("access_token")
    ) {
      tokenKey = entry.key;
      tokenRaw = entry.value;
    }
  }
  const tokenUserId = tokenRaw ? tokenUserIdOf(tokenRaw) : null;
  const base = { tokenUserId, tokenKey };
  if (readError) {
    return { ...base, state: "withhold", reason: "corrupt-journal", userId: null, journal: "corrupt" };
  }
  const read = parseJournal(journalRaw ?? null);
  if (read.status === "missing") {
    return tokenRaw
      ? { ...base, state: "active", reason: "legacy-adopt", userId: tokenUserId, journal: "missing" }
      : { ...base, state: "signed-out", reason: "no-journal-no-token", userId: null, journal: "missing" };
  }
  if (read.status === "corrupt") {
    return { ...base, state: "withhold", reason: "corrupt-journal", userId: null, journal: "corrupt" };
  }
  const confirmed = read.journal.confirmed;
  if (confirmed.state === "withheld") {
    return { ...base, state: "withhold", reason: "withheld", userId: null, journal: "ok" };
  }
  if (confirmed.state === "signed-out") {
    return { ...base, state: "signed-out", reason: "tombstone", userId: null, journal: "ok" };
  }
  if (!tokenRaw) {
    return { ...base, state: "signed-out", reason: "no-token", userId: confirmed.userId, journal: "ok" };
  }
  if (tokenUserId !== confirmed.userId) {
    return { ...base, state: "withhold", reason: "mismatch", userId: confirmed.userId, journal: "ok" };
  }
  return { ...base, state: "active", reason: "confirmed", userId: confirmed.userId, journal: "ok" };
}

/**
 * ES5 copy of `decideSessionView` for the inline shell scripts (no imports,
 * no eval on Hermes). Parity is asserted by sessionCoordinator.test.ts.
 * Defines `smSessionView()` returning {state, userId, tokenUserId, journal, tokenRaw}.
 */
export const SESSION_VIEW_INLINE_JS =
  `function smSessionView(){var tokenRaw=null,journalRaw=null,hasJournal=false;` +
  `try{for(var i=0;i<localStorage.length;i++){var key=localStorage.key(i);if(!key)continue;` +
  `if(key===${JSON.stringify(SESSION_JOURNAL_KEY)}){if(!hasJournal){hasJournal=true;journalRaw=localStorage.getItem(key);}continue;}` +
  `if(tokenRaw===null&&key.indexOf("auth-token")!==-1){var raw=localStorage.getItem(key);if(raw&&raw.indexOf("access_token")!==-1)tokenRaw=raw;}}}` +
  `catch(err){return {state:"withhold",userId:null,tokenUserId:null,journal:"corrupt",tokenRaw:null};}` +
  `var tokenUserId=null;if(tokenRaw){try{var t=JSON.parse(tokenRaw);var u=(t&&t.user)||(t&&t.currentSession&&t.currentSession.user);if(u&&typeof u.id==="string"&&u.id)tokenUserId=u.id;}catch(err){}}` +
  `if(!hasJournal||journalRaw===null){return tokenRaw?{state:"active",userId:tokenUserId,tokenUserId:tokenUserId,journal:"missing",tokenRaw:tokenRaw}:{state:"signed-out",userId:null,tokenUserId:tokenUserId,journal:"missing",tokenRaw:null};}` +
  `var j=null;try{j=JSON.parse(journalRaw);}catch(err){j=null;}` +
  `var states={"signed-out":1,"withheld":1,"signed-in":1,"guest-start":1,"guest-return":1,"link":1};` +
  `var intents={"signed-in":1,"guest-start":1,"guest-return":1,"link":1,"replace-recovery":1};` +
  `function num(n){return typeof n==="number"&&isFinite(n);}` +
  `var c=j&&typeof j==="object"?j.confirmed:null;var ok=!!(j&&typeof j==="object"&&j.v===1&&num(j.epoch)&&c&&typeof c==="object"&&typeof c.state==="string"&&states.hasOwnProperty(c.state)&&num(c.epoch)&&(c.state==="signed-out"||c.state==="withheld"||(typeof c.userId==="string"&&c.userId)));` +
  `if(ok&&j.pending!==null&&j.pending!==undefined){var p=j.pending;ok=typeof p==="object"&&num(p.epoch)&&typeof p.attemptId==="string"&&!!p.attemptId&&typeof p.intent==="string"&&intents.hasOwnProperty(p.intent)&&(p.status==="pending"||p.status==="cancelled")&&num(p.expiresAt);}` +
  `if(!ok)return {state:"withhold",userId:null,tokenUserId:tokenUserId,journal:"corrupt",tokenRaw:null};` +
  `if(c.state==="withheld")return {state:"withhold",userId:null,tokenUserId:tokenUserId,journal:"ok",tokenRaw:null};` +
  `if(c.state==="signed-out")return {state:"signed-out",userId:null,tokenUserId:tokenUserId,journal:"ok",tokenRaw:null};` +
  `if(!tokenRaw)return {state:"signed-out",userId:c.userId,tokenUserId:null,journal:"ok",tokenRaw:null};` +
  `if(tokenUserId!==c.userId)return {state:"withhold",userId:c.userId,tokenUserId:tokenUserId,journal:"ok",tokenRaw:null};` +
  `return {state:"active",userId:c.userId,tokenUserId:tokenUserId,journal:"ok",tokenRaw:tokenRaw};}`;

// ---------------------------------------------------------------------------
// User-bound profile label

export const PROFILE_LABEL_FALLBACK = "Your Profile";

export interface BoundProfileLabel {
  v: 1;
  userId: string;
  label: string;
}

export function normalizeLabel(value: string | null | undefined): string {
  if (!value) return PROFILE_LABEL_FALLBACK;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return PROFILE_LABEL_FALLBACK;
  return collapsed.slice(0, 80);
}

export function parseBoundLabel(raw: string | null | undefined): BoundProfileLabel | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || parsed.v !== 1) return null;
    if (typeof parsed.userId !== "string" || typeof parsed.label !== "string") return null;
    return { v: 1, userId: parsed.userId, label: parsed.label };
  } catch {
    return null;
  }
}

function isWrappedLabelShape(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    return !!parsed && typeof parsed === "object" && parsed.v === 1;
  } catch {
    return false;
  }
}

/** Value written for a profile name. A blank name keeps `label: ""`. */
export function boundLabelValue(userId: string, fullName: string | null | undefined): string {
  const trimmed = (fullName ?? "").trim();
  return JSON.stringify({ v: 1, userId, label: trimmed ? normalizeLabel(fullName) : "" });
}

function metadataName(tokenRaw: string | null): string | null {
  if (!tokenRaw) return null;
  try {
    const parsed = JSON.parse(tokenRaw) as { user?: { user_metadata?: Record<string, unknown> } };
    const meta = parsed.user?.user_metadata;
    if (!meta) return null;
    for (const key of ["full_name", "name"] as const) {
      const candidate = meta[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

/** Name painted by the pre-mount profile shell for the given storage. */
export function decideProfileLabel(entries: readonly StorageEntry[]): string {
  const view = decideSessionView(entries);
  if (view.state !== "active") return PROFILE_LABEL_FALLBACK;
  const labelEntry = entries.find((entry) => entry.key === PROFILE_LABEL_KEY);
  const tokenRaw = view.tokenKey
    ? entries.find((entry) => entry.key === view.tokenKey)?.value ?? null
    : null;
  if (labelEntry && labelEntry.value !== null) {
    if (isWrappedLabelShape(labelEntry.value)) {
      const bound = parseBoundLabel(labelEntry.value);
      if (bound && bound.userId === view.userId && view.userId === view.tokenUserId) {
        return normalizeLabel(bound.label);
      }
    } else if (view.journal === "missing") {
      return normalizeLabel(labelEntry.value);
    }
  }
  return normalizeLabel(metadataName(tokenRaw));
}

/** ES5 copy of `decideProfileLabel`; needs SESSION_VIEW_INLINE_JS. Defines `smProfileLabel()`. */
export const PROFILE_LABEL_INLINE_JS =
  `function smProfileLabel(){var fb=${JSON.stringify(PROFILE_LABEL_FALLBACK)};function norm(v){return (v||"").replace(/\\s+/g," ").trim().slice(0,80)||fb;}` +
  `var view=smSessionView();if(view.state!=="active")return fb;var saved=null;try{saved=localStorage.getItem(${JSON.stringify(PROFILE_LABEL_KEY)});}catch(err){saved=null;}` +
  `if(saved!==null&&saved!==undefined){var w=null;try{w=JSON.parse(saved);}catch(err){w=null;}` +
  `if(w&&typeof w==="object"&&w.v===1){if(typeof w.userId==="string"&&typeof w.label==="string"&&w.userId===view.userId&&view.userId===view.tokenUserId)return norm(w.label);}` +
  `else if(view.journal==="missing"){return norm(saved);}}` +
  `try{var t=JSON.parse(view.tokenRaw);var meta=t&&t.user&&t.user.user_metadata;if(meta){var keys=["full_name","name"];for(var k=0;k<keys.length;k++){var cand=meta[keys[k]];if(typeof cand==="string"&&cand.trim())return norm(cand);}}}catch(err){}return fb;}`;

// ---------------------------------------------------------------------------
// Pure ordering helpers

/** Tie-break for the no-locks fallback: higher epoch, later updatedAt, greater ownerOrigin. */
export function compareJournals(a: SessionJournal, b: SessionJournal): number {
  if (a.epoch !== b.epoch) return a.epoch - b.epoch;
  if (a.confirmed.updatedAt !== b.confirmed.updatedAt) {
    return a.confirmed.updatedAt - b.confirmed.updatedAt;
  }
  if (a.confirmed.ownerOrigin === b.confirmed.ownerOrigin) return 0;
  return a.confirmed.ownerOrigin > b.confirmed.ownerOrigin ? 1 : -1;
}

/** Keep a linked (non-anonymous) or newer user record over an older one. */
export function mergeStoredUser(stored: StoredUser | undefined, incoming: StoredUser): StoredUser {
  if (!stored || stored.id !== incoming.id) return incoming;
  if (stored.is_anonymous === false && incoming.is_anonymous === true) return stored;
  const storedAt = stored.updated_at ? Date.parse(stored.updated_at) : NaN;
  const incomingAt = incoming.updated_at ? Date.parse(incoming.updated_at) : NaN;
  if (Number.isFinite(storedAt) && Number.isFinite(incomingAt) && storedAt > incomingAt) return stored;
  return incoming;
}

/**
 * Auth events the provider listener may act on. Rejected events are
 * ignored entirely (no state, analytics or flag side effects).
 */
export function decideAuthEvent(
  view: SessionView,
  eventUserId: string | null,
  event: string,
): "apply-view" | "ignore" {
  if (event === "SIGNED_OUT") return view.state === "active" ? "ignore" : "apply-view";
  if (view.state !== "active") return "ignore";
  if (eventUserId !== null && eventUserId !== view.userId) return "ignore";
  return "apply-view";
}

// ---------------------------------------------------------------------------
// Coordinator

export interface SyncStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

export interface AsyncStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface LockManagerLike {
  request(
    name: string,
    callbackOrOptions: unknown,
    callback?: (lock: unknown) => Promise<unknown> | unknown,
  ): Promise<unknown>;
  query?(): Promise<{ held?: Array<{ name?: string }>; pending?: Array<{ name?: string }> }>;
}

export interface SessionCoordinatorOptions {
  storageKey: string;
  mode: "web" | "native";
  /** Web: synchronous localStorage. */
  syncStorage?: SyncStorageLike | null;
  /** Native: AsyncStorage. */
  asyncStorage?: AsyncStorageLike | null;
  locks?: LockManagerLike | null;
  sessionStore?: SyncStorageLike | null;
  now?: () => number;
  randomId?: () => string;
  runtimeOrigin?: string;
}

export interface IntentTicket {
  epoch: number;
  /** The confirmed choice's epoch when this attempt began (redirect base). */
  confirmedEpoch: number;
  attemptId: string;
  intent: PendingIntent;
  release(): void;
}

export interface CapturedIdentity {
  epoch: number;
  userId: string;
}

/** Where a web redirect sign-in left from (see `rememberRedirectBase`). */
export interface RedirectBase {
  confirmedEpoch: number;
  attemptId: string | null;
}

/** Who a scoped sign-out may sign out (see `commitSignOutIfCurrent`). */
export interface SignOutTarget {
  identity: CapturedIdentity;
  /** 401: the access token the request sent must still be stored. */
  sentAccessToken?: string | null;
  /** Fatal refresh: the refresh token the refresh started from must still be stored. */
  startingRefreshToken?: string | null;
}

function signOutTargetsCurrent(read: JournalRead, stored: StoredSession | null, input: SignOutTarget): boolean {
  if (read.status === "missing") {
    if (!stored || stored.user.id !== input.identity.userId || input.identity.epoch !== 0) return false;
  } else if (read.status !== "ok") {
    return false;
  } else {
    const c = read.journal.confirmed;
    if (c.state === "signed-out" || c.userId !== input.identity.userId || c.epoch !== input.identity.epoch) {
      return false;
    }
  }
  if (!stored || stored.user.id !== input.identity.userId) return false;
  if (input.sentAccessToken !== undefined && stored.access_token !== input.sentAccessToken) return false;
  if (input.startingRefreshToken !== undefined && stored.refresh_token !== input.startingRefreshToken) return false;
  return true;
}

export type CommitResult =
  | { ok: true; session: StoredSession }
  | { ok: false; reason: "stale" | "storage" | "mismatch" };

interface Tx {
  read(key: string): string | null;
  write(key: string, value: string | null): void;
}

class StorageReadError extends Error {}
class StorageWriteError extends Error {}

function defaultRandomId(): string {
  const cryptoLike = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoLike?.randomUUID) return cryptoLike.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** True when the stored recovery stash is still the one `ref` names. */
function stashMatches(raw: string | null, ref: StashRef): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { guestUserId?: unknown; token?: unknown };
    return parsed.guestUserId === ref.guestUserId && parsed.token === ref.token;
  } catch {
    return false;
  }
}

function isSameStashReturn(pending: PendingRecord | null | undefined, ref: StashRef): pending is PendingRecord {
  return !!pending && pending.intent === "guest-return" && !!pending.stashRef &&
    pending.stashRef.guestUserId === ref.guestUserId && pending.stashRef.token === ref.token;
}

function expiresSoon(session: StoredSession, nowMs: number): boolean {
  return typeof session.expires_at === "number" && session.expires_at * 1000 <= nowMs;
}

export type CoordinatorListener = (view: SessionView) => void;

export class SessionCoordinator {
  readonly storageKey: string;
  readonly mode: "web" | "native";
  readonly runtimeOrigin: string;
  /** Removals the SDK asked for that would have deleted a confirmed session. */
  blockedRemovals = 0;

  private readonly sync: SyncStorageLike | null;
  private readonly async: AsyncStorageLike | null;
  private readonly locks: LockManagerLike | null;
  private readonly sessionStore: SyncStorageLike | null;
  private readonly now: () => number;
  private readonly randomId: () => string;
  private tail: Promise<unknown> = Promise.resolve();
  private inMemoryEpoch = 0;
  private readonly memoryFallback = new Map<string, string | null>();
  private readonly retiredRefreshTokens = new Set<string>();
  private readonly listeners = new Set<CoordinatorListener>();
  private refreshesInFlight = 0;
  private refreshWaiters: Array<() => void> = [];

  constructor(options: SessionCoordinatorOptions) {
    this.storageKey = options.storageKey;
    this.mode = options.mode;
    this.sync = options.syncStorage ?? null;
    this.async = options.asyncStorage ?? null;
    this.locks = options.locks ?? null;
    this.sessionStore = options.sessionStore ?? null;
    this.now = options.now ?? Date.now;
    this.randomId = options.randomId ?? defaultRandomId;
    this.runtimeOrigin = options.runtimeOrigin ?? this.randomId();
  }

  get userKey(): string {
    return `${this.storageKey}-user`;
  }

  private isPrimaryAuthKey(key: string): boolean {
    if (key === this.storageKey || key === this.userKey) return true;
    return key.startsWith(`${this.storageKey}-`) && key.endsWith("code-verifier");
  }

  // ---- raw storage ------------------------------------------------------

  private async rawGet(key: string): Promise<string | null> {
    if (this.sync) {
      if (!this.isPrimaryAuthKey(key) && this.memoryFallback.has(key)) {
        return this.memoryFallback.get(key)!;
      }
      try {
        return this.sync.getItem(key);
      } catch {
        throw new StorageReadError("storage unreadable");
      }
    }
    if (this.async) return await this.async.getItem(key);
    return null;
  }

  private async rawSet(key: string, value: string): Promise<void> {
    if (this.sync) {
      try {
        this.sync.setItem(key, value);
        this.memoryFallback.delete(key);
      } catch {
        if (this.isPrimaryAuthKey(key)) throw new StorageWriteError("storage unwritable");
        this.memoryFallback.set(key, value);
      }
      return;
    }
    if (this.async) await this.async.setItem(key, value);
  }

  private async rawRemove(key: string): Promise<void> {
    if (this.sync) {
      try {
        this.sync.removeItem(key);
        this.memoryFallback.delete(key);
      } catch {
        if (this.isPrimaryAuthKey(key)) throw new StorageWriteError("storage unwritable");
        this.memoryFallback.set(key, null);
      }
      return;
    }
    if (this.async) await this.async.removeItem(key);
  }

  private trackEpoch(read: JournalRead): void {
    if (read.status !== "ok") return;
    const j = read.journal;
    this.inMemoryEpoch = Math.max(this.inMemoryEpoch, j.epoch, j.confirmed.epoch, j.pending?.epoch ?? 0);
  }

  private nextEpoch(read: JournalRead): number {
    if (read.status === "ok") {
      const j = read.journal;
      return Math.max(j.epoch, j.confirmed.epoch, j.pending?.epoch ?? 0, this.inMemoryEpoch) + 1;
    }
    if (read.status === "corrupt") {
      // Overwriting an unreadable journal: stay above anything another tab wrote.
      return Math.max(this.inMemoryEpoch + 1, this.now());
    }
    return Math.max(this.inMemoryEpoch + 1, 1);
  }

  /**
   * Serialized read-decide-write. Web: under `sharedmoney:session-commit`
   * (or an in-tab FIFO when locks are missing) around synchronous storage.
   * Native: an in-process FIFO (`commitTail`) around AsyncStorage. Never held
   * across a network call.
   */
  private transact<T>(keys: readonly string[], decide: (tx: Tx) => T): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.sync) {
        const body = () => this.runSync(decide);
        if (this.locks) {
          return await this.locks.request(COMMIT_LOCK_NAME, async () => body()) as T;
        }
        return body();
      }
      const snapshot = new Map<string, string | null>();
      for (const key of keys) {
        try {
          snapshot.set(key, await this.rawGet(key));
        } catch {
          throw new StorageReadError("storage unreadable");
        }
      }
      const writes = new Map<string, string | null>();
      const tx: Tx = {
        read: (key) => (writes.has(key) ? writes.get(key)! : snapshot.has(key) ? snapshot.get(key)! : null),
        write: (key, value) => {
          writes.set(key, value);
        },
      };
      const result = decide(tx);
      const ordered = [...writes.entries()].sort(([a], [b]) =>
        a === SESSION_JOURNAL_KEY ? -1 : b === SESSION_JOURNAL_KEY ? 1 : 0
      );
      for (const [key, value] of ordered) {
        if (value === null) await this.rawRemove(key);
        else await this.rawSet(key, value);
      }
      return result;
    };
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private runSync<T>(decide: (tx: Tx) => T): T {
    const storage = this.sync!;
    const writes = new Map<string, string | null>();
    let prevJournal: string | null | undefined = undefined;
    const tx: Tx = {
      read: (key) => {
        if (writes.has(key)) return writes.get(key)!;
        try {
          const value = storage.getItem(key);
          if (key === SESSION_JOURNAL_KEY && prevJournal === undefined) {
            prevJournal = value;
          }
          return value;
        } catch {
          throw new StorageReadError("storage unreadable");
        }
      },
      write: (key, value) => {
        writes.set(key, value);
      },
    };
    const result = decide(tx);
    const journalWrite = writes.get(SESSION_JOURNAL_KEY);
    let journalLanded = false;
    if (journalWrite !== undefined && journalWrite !== null) {
      if (prevJournal === undefined) {
        try {
          prevJournal = storage.getItem(SESSION_JOURNAL_KEY);
        } catch {
          prevJournal = undefined;
        }
      }
      try {
        storage.setItem(SESSION_JOURNAL_KEY, journalWrite);
        this.memoryFallback.delete(SESSION_JOURNAL_KEY);
        journalLanded = true;
      } catch {
        // Nothing landed in real storage; fail loudly without partial writes.
        throw new StorageWriteError("storage unwritable");
      }
      if (!this.locks) {
        // No cross-tab lock: if another tab's journal landed with a higher
        // (epoch, updatedAt, ownerOrigin), it wins and our other writes drop.
        let after: JournalRead | null = null;
        try {
          after = parseJournal(storage.getItem(SESSION_JOURNAL_KEY));
        } catch {
          // Our journal write already landed; continue with paired writes so
          // real storage stays consistent (rollback runs if a paired write fails).
          after = null;
        }
        const mine = parseJournal(journalWrite);
        if (
          after &&
          after.status === "ok" && mine.status === "ok" &&
          compareJournals(after.journal, mine.journal) > 0
        ) {
          throw new StaleSessionWriteError();
        }
      }
    }
    const rollbackJournal = () => {
      if (!journalLanded || typeof prevJournal !== "string") return;
      try {
        storage.setItem(SESSION_JOURNAL_KEY, prevJournal);
      } catch {
        // Best-effort rollback only; never delete the journal key.
      }
    };
    for (const [key, value] of writes) {
      if (key === SESSION_JOURNAL_KEY) continue;
      if (value === null) {
        try {
          storage.removeItem(key);
          this.memoryFallback.delete(key);
        } catch {
          rollbackJournal();
          throw new StorageWriteError("storage unwritable");
        }
      } else {
        try {
          storage.setItem(key, value);
          this.memoryFallback.delete(key);
        } catch {
          rollbackJournal();
          throw new StorageWriteError("storage unwritable");
        }
      }
    }
    return result;
  }

  private writeJournal(tx: Tx, journal: SessionJournal): void {
    tx.write(SESSION_JOURNAL_KEY, JSON.stringify(journal));
    this.trackEpoch({ status: "ok", journal });
  }

  private confirmedRecord(
    state: ConfirmedState,
    userId: string | null,
    isAnonymous: boolean | null,
    epoch: number,
  ): ConfirmedRecord {
    return { state, userId, isAnonymous, epoch, ownerOrigin: this.runtimeOrigin, updatedAt: this.now() };
  }

  private get journalKeys(): string[] {
    return [SESSION_JOURNAL_KEY, this.storageKey, this.userKey, PROFILE_LABEL_KEY, GUEST_STASH_KEY];
  }

  // ---- reads ------------------------------------------------------------

  async readJournal(): Promise<JournalRead> {
    let raw: string | null;
    try {
      raw = await this.rawGet(SESSION_JOURNAL_KEY);
    } catch {
      return { status: "corrupt" };
    }
    const read = parseJournal(raw);
    this.trackEpoch(read);
    return read;
  }

  async readView(): Promise<SessionView> {
    let journal: string | null;
    let token: string | null;
    try {
      journal = await this.rawGet(SESSION_JOURNAL_KEY);
      token = await this.rawGet(this.storageKey);
    } catch {
      return decideSessionView([], true);
    }
    const entries: StorageEntry[] = [];
    if (journal !== null) entries.push({ key: SESSION_JOURNAL_KEY, value: journal });
    if (token !== null) entries.push({ key: this.storageKey, value: token });
    return decideSessionView(entries);
  }

  /** The stored session if the view is active for it, else null. Never deletes. */
  async readActiveSession(): Promise<StoredSession | null> {
    const view = await this.readView();
    if (view.state !== "active") return null;
    try {
      return parseStoredSession(await this.rawGet(this.storageKey));
    } catch {
      return null;
    }
  }

  /** The stored session for `userId` if it is still the confirmed identity. */
  async readStoredSessionFor(userId: string): Promise<StoredSession | null> {
    const session = await this.readActiveSession();
    return session && session.user.id === userId ? session : null;
  }

  async captureIdentity(): Promise<CapturedIdentity | null> {
    const read = await this.readJournal();
    if (read.status === "ok") {
      const c = read.journal.confirmed;
      if (c.state === "signed-out" || !c.userId) return null;
      const view = await this.readView();
      if (view.state !== "active") return null;
      return { epoch: c.epoch, userId: c.userId };
    }
    if (read.status === "missing") {
      const session = await this.readActiveSession();
      return session ? { epoch: 0, userId: session.user.id } : null;
    }
    return null;
  }

  async isIdentityCurrent(identity: CapturedIdentity): Promise<boolean> {
    const current = await this.captureIdentity();
    return !!current && current.userId === identity.userId && current.epoch === identity.epoch;
  }

  /**
   * Same user still confirmed, whatever the epoch. A same-identity save
   * (link, guest save, metadata) moves the epoch but keeps the user, so
   * reads in flight for that user stay valid.
   */
  async isSameUserCurrent(identity: CapturedIdentity): Promise<boolean> {
    const current = await this.captureIdentity();
    return !!current && current.userId === identity.userId;
  }

  // ---- listeners --------------------------------------------------------

  subscribe(listener: CoordinatorListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async notifyExternalChange(): Promise<void> {
    const view = await this.readView();
    for (const listener of [...this.listeners]) {
      try {
        listener(view);
      } catch {
        // A listener failure must not block other listeners.
      }
    }
  }

  // ---- bootstrap --------------------------------------------------------

  /** One-time adopt of a pre-#818 install. Wraps a legacy plain label once. */
  async adoptIfMissing(): Promise<SessionView> {
    try {
      await this.transact(this.journalKeys, (tx) => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (read.status !== "missing") return;
        const session = parseStoredSession(tx.read(this.storageKey));
        const epoch = this.nextEpoch(read);
        const confirmed = session
          ? this.confirmedRecord(
            session.user.is_anonymous ? "guest-start" : "signed-in",
            session.user.id,
            session.user.is_anonymous === true,
            epoch,
          )
          : this.confirmedRecord("signed-out", null, null, epoch);
        this.writeJournal(tx, { v: 1, epoch, confirmed, pending: null });
        const label = tx.read(PROFILE_LABEL_KEY);
        if (session && label !== null && !isWrappedLabelShape(label)) {
          tx.write(PROFILE_LABEL_KEY, boundLabelValue(session.user.id, label));
        }
      });
    } catch {
      // Unreadable storage: the view below withholds.
    }
    return await this.readView();
  }

  /** Drop a pending record whose owner is gone or whose lease ran out. */
  async clearInactivePending(options: { keepAttemptId?: string | null } = {}): Promise<void> {
    const read = await this.readJournal();
    if (read.status !== "ok" || !read.journal.pending) return;
    const pending = read.journal.pending;
    if (options.keepAttemptId && pending.attemptId === options.keepAttemptId) return;
    if (await this.isPendingActive(pending)) return;
    try {
      await this.transact(this.journalKeys, (tx) => {
        const again = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (again.status !== "ok" || again.journal.pending?.attemptId !== pending.attemptId) return;
        this.writeJournal(tx, { ...again.journal, pending: null });
      });
    } catch {
      // Leave it; an inactive pending never blocks a refresh.
    }
  }

  async isPendingActive(pending: PendingRecord): Promise<boolean> {
    if (pending.status !== "pending") return false;
    const now = this.now();
    if (now >= pending.expiresAt) return false;
    if (this.mode === "native") return pending.ownerOrigin === this.runtimeOrigin;
    if (pending.ownerOrigin === this.runtimeOrigin) return true;
    if (this.locks?.query) {
      try {
        const state = await this.locks.query();
        const name = pendingLockName(pending.attemptId);
        return !!state.held?.some((lock) => lock.name === name);
      } catch {
        return now < pending.expiresAt;
      }
    }
    return now < pending.expiresAt;
  }

  // ---- intents ----------------------------------------------------------

  async beginIntent(input: {
    intent: PendingIntent;
    leaseMs?: number;
    expectedUserId?: string | null;
    stashRef?: StashRef | null;
  }): Promise<IntentTicket> {
    // A guest return is single-flight per stash: a second tap or tab joins
    // as `stale_choice` instead of spending the same refresh token again.
    let inactiveSameStash: string | null = null;
    if (input.intent === "guest-return" && input.stashRef) {
      const current = await this.readJournal();
      if (current.status === "ok" && isSameStashReturn(current.journal.pending, input.stashRef)) {
        if (await this.isPendingActive(current.journal.pending)) throw new GuestReturnStaleError();
        inactiveSameStash = current.journal.pending.attemptId;
      }
    }
    const attemptId = this.randomId();
    const leaseMs = input.leaseMs ?? RPC_LEASE_MS;
    let releaseLock: () => void = () => undefined;
    if (this.mode === "web" && this.locks) {
      const held = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      void this.locks.request(pendingLockName(attemptId), () => held).catch(() => undefined);
    }
    const epochs = await this.transact(this.journalKeys, (tx) => {
      let read: JournalRead;
      try {
        read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
      } catch {
        read = { status: "corrupt" };
      }
      if (input.intent === "guest-return" && input.stashRef) {
        // The stash changed (replaced, merged, discarded) or this guest is
        // already the confirmed choice: nothing to return to.
        if (!stashMatches(tx.read(GUEST_STASH_KEY), input.stashRef)) throw new GuestReturnStaleError();
        if (read.status === "ok") {
          const c = read.journal.confirmed;
          const p = read.journal.pending;
          if (c.state !== "signed-out" && c.userId === input.stashRef.guestUserId) throw new GuestReturnStaleError();
          if (
            isSameStashReturn(p, input.stashRef) && p.status === "pending" &&
            this.now() < p.expiresAt && p.attemptId !== inactiveSameStash
          ) {
            throw new GuestReturnStaleError();
          }
        }
      }
      const nextEpoch = this.nextEpoch(read);
      let confirmed: ConfirmedRecord;
      if (read.status === "ok") {
        confirmed = read.journal.confirmed;
      } else if (read.status === "missing") {
        const session = parseStoredSession(tx.read(this.storageKey));
        confirmed = session
          ? this.confirmedRecord(
            session.user.is_anonymous ? "guest-start" : "signed-in",
            session.user.id,
            session.user.is_anonymous === true,
            nextEpoch - 1,
          )
          : this.confirmedRecord("signed-out", null, null, nextEpoch - 1);
      } else {
        // Unreadable journal: record an explicit withheld state, never a
        // tombstone. A cancel, failure or lease expiry leaves the view
        // withheld and the stored keys untouched; only an explicit sign-out
        // or delete writes signed-out.
        confirmed = this.confirmedRecord("withheld", null, null, nextEpoch - 1);
      }
      const now = this.now();
      this.writeJournal(tx, {
        v: 1,
        epoch: nextEpoch,
        confirmed,
        pending: {
          epoch: nextEpoch,
          attemptId,
          ownerOrigin: this.runtimeOrigin,
          intent: input.intent,
          status: "pending",
          expectedUserId: input.expectedUserId ?? null,
          stashRef: input.stashRef ?? null,
          startedAt: now,
          expiresAt: now + leaseMs,
        },
      });
      return { epoch: nextEpoch, confirmedEpoch: confirmed.epoch };
    }).catch((error) => {
      releaseLock();
      throw error;
    });
    void this.notifyExternalChange();
    return {
      epoch: epochs.epoch,
      confirmedEpoch: epochs.confirmedEpoch,
      attemptId,
      intent: input.intent,
      release: releaseLock,
    };
  }

  async cancelIntent(ticket: IntentTicket): Promise<void> {
    try {
      await this.transact(this.journalKeys, (tx) => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (read.status !== "ok" || read.journal.pending?.attemptId !== ticket.attemptId) return;
        this.writeJournal(tx, { ...read.journal, pending: null });
      });
    } finally {
      ticket.release();
    }
  }

  private isTicketCurrent(read: JournalRead, ticket: { epoch: number; attemptId: string }): read is {
    status: "ok";
    journal: SessionJournal;
  } {
    return read.status === "ok" &&
      read.journal.epoch === ticket.epoch &&
      read.journal.pending?.attemptId === ticket.attemptId &&
      read.journal.pending.status === "pending";
  }

  /**
   * The single fenced commit for a new identity choice. Writes the session
   * to the primary storage key only if this attempt is still the newest.
   */
  async commitSessionIfCurrent(
    ticket: IntentTicket,
    session: StoredSession,
    state: CommittedState,
  ): Promise<CommitResult> {
    try {
      let tokenToRetire: string | null = null;
      const result = await this.transact(this.journalKeys, (tx): CommitResult => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (!this.isTicketCurrent(read, ticket)) return { ok: false, reason: "stale" };
        const expected = read.journal.pending!.expectedUserId;
        if (expected && expected !== session.user.id) return { ok: false, reason: "mismatch" };
        // A guest return commits only while its stash is still the saved one
        // (a merge, discard or replacement chosen meanwhile wins).
        const ref = read.journal.pending!.stashRef;
        if (ref && !stashMatches(tx.read(GUEST_STASH_KEY), ref)) return { ok: false, reason: "stale" };
        const stored = parseStoredSession(tx.read(this.storageKey));
        if (stored?.refresh_token && stored.refresh_token !== session.refresh_token) {
          tokenToRetire = stored.refresh_token;
        }
        tx.write(this.storageKey, JSON.stringify(session));
        this.writeJournal(tx, {
          v: 1,
          epoch: read.journal.epoch,
          confirmed: this.confirmedRecord(state, session.user.id, session.user.is_anonymous === true, ticket.epoch),
          pending: null,
        });
        return { ok: true, session };
      });
      if (result.ok) {
        if (tokenToRetire) this.retiredRefreshTokens.add(tokenToRetire);
        void this.notifyExternalChange();
      }
      return result;
    } catch (error) {
      if (error instanceof StaleSessionWriteError) return { ok: false, reason: "stale" };
      return { ok: false, reason: "storage" };
    } finally {
      ticket.release();
    }
  }

  /**
   * Same-identity commit for link, guest save and metadata updates. Keeps a
   * refreshed pair that landed meanwhile and takes the newest user record.
   */
  async commitSameIdentityIfCurrent(
    ticket: IntentTicket,
    input: { userId: string; startingRefreshToken: string | null },
    session: StoredSession,
    state: CommittedState = "link",
  ): Promise<CommitResult> {
    try {
      let tokenToRetire: string | null = null;
      const result = await this.transact(this.journalKeys, (tx): CommitResult => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (!this.isTicketCurrent(read, ticket)) return { ok: false, reason: "stale" };
        const confirmed = read.journal.confirmed;
        if (
          confirmed.state === "signed-out" ||
          confirmed.userId !== input.userId ||
          session.user.id !== input.userId
        ) {
          return { ok: false, reason: "stale" };
        }
        const stored = parseStoredSession(tx.read(this.storageKey));
        if (!stored || stored.user.id !== input.userId) return { ok: false, reason: "stale" };
        const keepStoredPair = stored.refresh_token !== input.startingRefreshToken ||
          (!!session.refresh_token && this.retiredRefreshTokens.has(session.refresh_token));
        const user = mergeStoredUser(stored.user, session.user);
        const next: StoredSession = keepStoredPair
          ? { ...stored, user: session.user.is_anonymous === false ? session.user : user }
          : { ...session, user: session.user.is_anonymous === false ? session.user : user };
        if (!keepStoredPair && stored.refresh_token && stored.refresh_token !== next.refresh_token) {
          tokenToRetire = stored.refresh_token;
        }
        tx.write(this.storageKey, JSON.stringify(next));
        this.writeJournal(tx, {
          v: 1,
          epoch: read.journal.epoch,
          confirmed: this.confirmedRecord(state, input.userId, next.user.is_anonymous === true, ticket.epoch),
          pending: null,
        });
        return { ok: true, session: next };
      });
      if (result.ok) {
        if (tokenToRetire) this.retiredRefreshTokens.add(tokenToRetire);
        void this.notifyExternalChange();
      }
      return result;
    } catch (error) {
      if (error instanceof StaleSessionWriteError) return { ok: false, reason: "stale" };
      return { ok: false, reason: "storage" };
    } finally {
      ticket.release();
    }
  }

  /** Commit a recovery-stash replacement (`replace-recovery`): confirmed is untouched. */
  async commitStashIfCurrent(ticket: IntentTicket, stashValue: string): Promise<boolean> {
    try {
      return await this.transact(this.journalKeys, (tx) => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (!this.isTicketCurrent(read, ticket)) return false;
        const expected = read.journal.pending!.expectedUserId;
        if (expected && read.journal.confirmed.userId !== expected) return false;
        tx.write(GUEST_STASH_KEY, stashValue);
        this.writeJournal(tx, { ...read.journal, pending: null });
        return true;
      });
    } catch {
      return false;
    } finally {
      ticket.release();
    }
  }

  /** Clear the recovery stash only if it still is the one this flow used. */
  async clearStashIfMatches(stashRef: StashRef): Promise<boolean> {
    try {
      return await this.transact(this.journalKeys, (tx) => {
        if (!stashMatches(tx.read(GUEST_STASH_KEY), stashRef)) return false;
        tx.write(GUEST_STASH_KEY, null);
        return true;
      });
    } catch {
      return false;
    }
  }

  // ---- redirects (web OAuth) -------------------------------------------

  /**
   * Remember, for this tab, the confirmed choice a redirect sign-in left
   * from. The callback commits only while that is still the confirmed choice.
   */
  rememberRedirectBase(ticket: IntentTicket): void {
    try {
      this.sessionStore?.setItem(
        BASE_CONFIRMED_EPOCH_KEY,
        JSON.stringify({ confirmedEpoch: ticket.confirmedEpoch, attemptId: ticket.attemptId }),
      );
    } catch {
      // Blocked sessionStorage: the callback falls back to the journal.
    }
  }

  /**
   * Read and clear this tab's redirect base. Without one (a new tab, or
   * blocked sessionStorage) the base is the journal's current confirmed
   * epoch and pending attempt.
   */
  async takeRedirectBase(): Promise<RedirectBase | null> {
    let raw: string | null = null;
    try {
      raw = this.sessionStore?.getItem(BASE_CONFIRMED_EPOCH_KEY) ?? null;
    } catch {
      raw = null;
    }
    try {
      this.sessionStore?.removeItem(BASE_CONFIRMED_EPOCH_KEY);
    } catch {
      // Blocked sessionStorage remove: keep going with the read value or journal fallback.
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { confirmedEpoch?: unknown; attemptId?: unknown };
        if (isFiniteNumber(parsed.confirmedEpoch)) {
          return {
            confirmedEpoch: parsed.confirmedEpoch,
            attemptId: typeof parsed.attemptId === "string" ? parsed.attemptId : null,
          };
        }
      } catch {
        // fall through
      }
    }
    const read = await this.readJournal();
    if (read.status !== "ok") return null;
    return {
      confirmedEpoch: read.journal.confirmed.epoch,
      attemptId: read.journal.pending?.attemptId ?? null,
    };
  }

  /**
   * Commit a redirect result only if (a) the confirmed choice is still the
   * one the redirect left from, and (b) no newer attempt is still live. A
   * cancelled or failed attempt raises the journal epoch but leaves the
   * confirmed choice unchanged, so it never drops a legitimate callback.
   */
  async commitRedirectSession(
    base: RedirectBase,
    session: StoredSession,
  ): Promise<CommitResult> {
    const before = await this.readJournal();
    const foreign = before.status === "ok" && before.journal.pending &&
        before.journal.pending.attemptId !== base.attemptId
      ? before.journal.pending
      : null;
    const foreignInactive = foreign ? !(await this.isPendingActive(foreign)) : false;
    try {
      let tokenToRetire: string | null = null;
      const result = await this.transact(this.journalKeys, (tx): CommitResult => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (read.status !== "ok" || read.journal.confirmed.epoch !== base.confirmedEpoch) {
          return { ok: false, reason: "stale" };
        }
        const pending = read.journal.pending;
        if (
          pending && pending.attemptId !== base.attemptId && pending.status === "pending" &&
          this.now() < pending.expiresAt &&
          !(foreignInactive && foreign && pending.attemptId === foreign.attemptId)
        ) {
          return { ok: false, reason: "stale" };
        }
        const epoch = this.nextEpoch(read);
        const confirmed = read.journal.confirmed;
        const state: ConfirmedState = confirmed.state !== "signed-out" && confirmed.userId === session.user.id
          ? "link"
          : "signed-in";
        const stored = parseStoredSession(tx.read(this.storageKey));
        if (stored?.refresh_token && stored.refresh_token !== session.refresh_token) {
          tokenToRetire = stored.refresh_token;
        }
        tx.write(this.storageKey, JSON.stringify(session));
        this.writeJournal(tx, {
          v: 1,
          epoch,
          confirmed: this.confirmedRecord(state, session.user.id, session.user.is_anonymous === true, epoch),
          pending: null,
        });
        return { ok: true, session };
      });
      if (result.ok) {
        if (tokenToRetire) this.retiredRefreshTokens.add(tokenToRetire);
        void this.notifyExternalChange();
      }
      return result;
    } catch (error) {
      if (error instanceof StaleSessionWriteError) return { ok: false, reason: "stale" };
      return { ok: false, reason: "storage" };
    }
  }

  // ---- sign-out ---------------------------------------------------------

  /**
   * Persist the signed-out choice before any cleanup or revoke. Auth keys are
   * left for the SDK's local sign-out, which runs only while this is current.
   */
  async commitTombstone(): Promise<{ epoch: number; previous: StoredSession | null }> {
    const result = await this.transact(this.journalKeys, (tx) => {
      let read: JournalRead;
      try {
        read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
      } catch {
        read = { status: "corrupt" };
      }
      const epoch = this.nextEpoch(read);
      const previous = read.status === "corrupt" ? null : parseStoredSession(tx.read(this.storageKey));
      this.writeJournal(tx, {
        v: 1,
        epoch,
        confirmed: this.confirmedRecord("signed-out", null, null, epoch),
        pending: null,
      });
      return { epoch, previous };
    });
    void this.notifyExternalChange();
    return result;
  }

  async isTombstoneCurrent(epoch: number): Promise<boolean> {
    const read = await this.readJournal();
    return read.status === "ok" &&
      read.journal.confirmed.state === "signed-out" &&
      read.journal.confirmed.epoch === epoch;
  }

  /**
   * Scoped sign-out after a 401 or a server-confirmed fatal refresh. Only if
   * the captured identity is still confirmed, no same-identity refresh is in
   * flight, and (for a 401) the sent token is the one stored now.
   */
  async commitSignOutIfCurrent(input: SignOutTarget & {
    /** Bound on the wait for in-flight refreshes (never a deadlock). */
    settleTimeoutMs?: number;
  }): Promise<{ ok: true; epoch: number } | { ok: false }> {
    await this.whenRefreshesSettled(input.settleTimeoutMs ?? REFRESH_SETTLE_WAIT_MS);
    try {
      const result = await this.transact(this.journalKeys, (tx) => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        const stored = parseStoredSession(tx.read(this.storageKey));
        if (!signOutTargetsCurrent(read, stored, input)) return null;
        // A refresh still running may yet succeed: never sign out under it.
        if (this.refreshesInFlight > 0) return null;
        const epoch = this.nextEpoch(read);
        this.writeJournal(tx, {
          v: 1,
          epoch,
          confirmed: this.confirmedRecord("signed-out", null, null, epoch),
          pending: null,
        });
        return epoch;
      });
      if (result === null) return { ok: false };
      void this.notifyExternalChange();
      return { ok: true, epoch: result };
    } catch {
      return { ok: false };
    }
  }

  /**
   * Whether a scoped sign-out would still target the current identity and
   * pair (the checks of `commitSignOutIfCurrent` without the in-flight one).
   */
  async isSignOutTargetCurrent(input: SignOutTarget): Promise<boolean> {
    try {
      return await this.transact(this.journalKeys, (tx) =>
        signOutTargetsCurrent(
          parseJournal(tx.read(SESSION_JOURNAL_KEY)),
          parseStoredSession(tx.read(this.storageKey)),
          input,
        )
      );
    } catch {
      return false;
    }
  }

  // ---- refresh tracking -------------------------------------------------

  /** Count an app-owned refresh so a 401 never signs out while it runs. */
  async trackRefresh<T>(run: () => Promise<T>): Promise<T> {
    this.refreshesInFlight += 1;
    try {
      return await run();
    } finally {
      this.refreshesInFlight -= 1;
      if (this.refreshesInFlight === 0) {
        const waiters = this.refreshWaiters;
        this.refreshWaiters = [];
        for (const resolve of waiters) resolve();
      }
    }
  }

  /**
   * Resolves once no counted refresh is running, or after `timeoutMs` if
   * given (the caller then re-checks and never signs out under a refresh).
   */
  whenRefreshesSettled(timeoutMs?: number): Promise<void> {
    if (this.refreshesInFlight === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        resolve();
      };
      this.refreshWaiters.push(done);
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          timer = null;
          this.refreshWaiters = this.refreshWaiters.filter((waiter) => waiter !== done);
          resolve();
        }, timeoutMs);
      }
    });
  }

  get refreshInFlightCount(): number {
    return this.refreshesInFlight;
  }

  // ---- guest pre-check --------------------------------------------------

  /**
   * Only while withheld or with no journal (never under a signed-out
   * tombstone): adopt a complete anonymous session already in storage.
   */
  async adoptPreservedGuest(): Promise<
    | { status: "adopted"; session: StoredSession }
    | { status: "registered" }
    | { status: "none" }
  > {
    try {
      return await this.transact(this.journalKeys, (tx) => {
        let read: JournalRead;
        try {
          read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        } catch {
          return { status: "none" as const };
        }
        const rawSession = tx.read(this.storageKey);
        const entries: StorageEntry[] = [];
        const journalRaw = tx.read(SESSION_JOURNAL_KEY);
        if (journalRaw !== null) entries.push({ key: SESSION_JOURNAL_KEY, value: journalRaw });
        if (rawSession !== null) entries.push({ key: this.storageKey, value: rawSession });
        const view = decideSessionView(entries);
        const eligible = read.status === "missing" || view.state === "withhold";
        if (!eligible) return { status: "none" as const };
        const session = parseStoredSession(rawSession);
        if (!session) return { status: "none" as const };
        if (!isPreservedGuestSession(session)) {
          return session.user.is_anonymous === true ? { status: "none" as const } : { status: "registered" as const };
        }
        const epoch = this.nextEpoch(read);
        this.writeJournal(tx, {
          v: 1,
          epoch,
          confirmed: this.confirmedRecord("guest-start", session.user.id, true, epoch),
          pending: null,
        });
        return { status: "adopted" as const, session };
      }).then((result) => {
        if (result.status === "adopted") void this.notifyExternalChange();
        return result;
      });
    } catch {
      return { status: "none" };
    }
  }

  // ---- profile label ----------------------------------------------------

  /** Write the profile label only for the confirmed, non-signed-out user. */
  async rememberProfileLabel(userId: string, fullName: string | null | undefined): Promise<boolean> {
    try {
      return await this.transact(this.journalKeys, (tx) => {
        const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
        if (read.status !== "ok") return false;
        const c = read.journal.confirmed;
        if (c.state === "signed-out" || c.userId !== userId) return false;
        tx.write(PROFILE_LABEL_KEY, boundLabelValue(userId, fullName));
        return true;
      });
    } catch {
      return false;
    }
  }

  // ---- storage adapter for the primary auth client ---------------------

  /**
   * Fenced storage for the primary client. Reads expose the session only
   * when the journal's view is active. Writes for another identity or under
   * a tombstone throw `StaleSessionWriteError`. Removals of a confirmed
   * session are silent no-ops (throwing inside auth-js's refresh catch would
   * leave concurrent refresh waiters unsettled).
   */
  storageAdapter(): AsyncStorageLike & { isServer?: boolean } {
    return {
      getItem: async (key: string) => {
        let raw: string | null;
        try {
          raw = await this.rawGet(key);
        } catch {
          return this.isPrimaryAuthKey(key) ? null : (this.memoryFallback.get(key) ?? null);
        }
        if (key !== this.storageKey) return raw;
        if (raw === null) return null;
        const view = await this.readView();
        return view.state === "active" ? raw : null;
      },
      setItem: async (key: string, value: string) => {
        if (key !== this.storageKey) {
          try {
            await this.rawSet(key, value);
          } catch (error) {
            if (error instanceof StorageWriteError) throw new StaleSessionWriteError();
            throw error;
          }
          return;
        }
        let outcome: "stale" | "kept" | "written";
        let tokenToRetire: string | null = null;
        try {
          outcome = await this.transact(this.journalKeys, (tx) => {
            const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
            const incoming = parseStoredSession(value);
            const stored = parseStoredSession(tx.read(this.storageKey));
            if (!incoming) return "stale" as const;
            if (read.status === "ok") {
              const c = read.journal.confirmed;
              if (c.state === "signed-out" || c.userId !== incoming.user.id) return "stale" as const;
              if (stored && stored.user.id !== incoming.user.id) return "stale" as const;
            } else if (read.status === "missing") {
              if (!stored || stored.user.id !== incoming.user.id) return "stale" as const;
            } else {
              return "stale" as const;
            }
            // Token-pair regression guard: never write back a rotated-away pair.
            if (
              stored && incoming.refresh_token && incoming.refresh_token !== stored.refresh_token &&
              this.retiredRefreshTokens.has(incoming.refresh_token)
            ) {
              tx.write(this.storageKey, JSON.stringify({ ...stored, user: mergeStoredUser(stored.user, incoming.user) }));
              return "kept" as const;
            }
            if (stored?.refresh_token && stored.refresh_token !== incoming.refresh_token) {
              tokenToRetire = stored.refresh_token;
            }
            tx.write(
              this.storageKey,
              JSON.stringify({ ...incoming, user: mergeStoredUser(stored?.user, incoming.user) }),
            );
            return "written" as const;
          });
        } catch (error) {
          if (error instanceof StorageReadError || error instanceof StorageWriteError) {
            throw new StaleSessionWriteError();
          }
          throw error;
        }
        if (outcome === "stale") throw new StaleSessionWriteError();
        if (tokenToRetire) this.retiredRefreshTokens.add(tokenToRetire);
      },
      removeItem: async (key: string) => {
        if (!this.isPrimaryAuthKey(key)) {
          try {
            await this.rawRemove(key);
          } catch (error) {
            if (error instanceof StorageWriteError) return;
            throw error;
          }
          return;
        }
        const allowed = await this.transact(this.journalKeys, (tx) => {
          const read = parseJournal(tx.read(SESSION_JOURNAL_KEY));
          if (read.status === "ok") return read.journal.confirmed.state === "signed-out";
          if (read.status === "corrupt") return false;
          const stored = parseStoredSession(tx.read(this.storageKey));
          return !stored || expiresSoon(stored, this.now());
        }).catch(() => false);
        if (!allowed) {
          this.blockedRemovals += 1;
          return;
        }
        try {
          await this.rawRemove(key);
        } catch (error) {
          if (error instanceof StorageWriteError) return;
          throw error;
        }
      },
    };
  }

  /** Remove the primary PKCE verifier after a successful fenced commit. */
  async removePrimaryVerifier(): Promise<void> {
    await this.rawRemove(`${this.storageKey}-code-verifier`).catch(() => undefined);
  }

  async readPrimaryVerifier(): Promise<string | null> {
    try {
      return await this.rawGet(`${this.storageKey}-code-verifier`);
    } catch {
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Isolated auth client

export interface IsolatedClientInput {
  url: string;
  anonKey: string;
  attemptId: string;
  /** Pre-seeded storage entries (current session for link, PKCE verifier). */
  seed?: Record<string, string>;
  fetch?: typeof fetch;
}

export const ISOLATED_STORAGE_PREFIX = "sharedmoney-isolated-";

/**
 * Options for a non-persisting auth client. Its storage is an in-memory map
 * under a per-attempt key, so it can never write primary keys; it never
 * auto-refreshes and never reads the URL.
 */
export function isolatedAuthClientOptions(input: IsolatedClientInput) {
  const map = new Map<string, string>(Object.entries(input.seed ?? {}));
  const storageKey = `${ISOLATED_STORAGE_PREFIX}${input.attemptId}`;
  return {
    storageKey,
    map,
    options: {
      url: input.url,
      headers: { apikey: input.anonKey, Authorization: `Bearer ${input.anonKey}` },
      storageKey,
      storage: {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => {
          map.set(key, value);
        },
        removeItem: (key: string) => {
          map.delete(key);
        },
      },
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      // Same flow as the primary client (auth-js default), so redirects and
      // email links behave exactly as before.
      flowType: "implicit" as const,
      fetch: input.fetch,
    },
  };
}

/** Run a coordinated new-identity choice on an isolated client. */
export async function runFencedSignIn<C>(input: {
  coordinator: SessionCoordinator;
  intent: Exclude<PendingIntent, "replace-recovery" | "link">;
  state: CommittedState;
  leaseMs?: number;
  expectedUserId?: string | null;
  stashRef?: StashRef | null;
  createClient: (attemptId: string) => C;
  run: (client: C) => Promise<{ session: StoredSession | null; error: unknown | null }>;
  /** Sign-up with email confirmation: no session and no error is a success that commits nothing. */
  allowNoSession?: boolean;
}): Promise<
  | { status: "committed"; session: StoredSession }
  | { status: "no-session" }
  | { status: "stale" }
  | { status: "error"; error: unknown }
> {
  let ticket: IntentTicket;
  try {
    ticket = await input.coordinator.beginIntent({
      intent: input.intent,
      leaseMs: input.leaseMs,
      expectedUserId: input.expectedUserId,
      stashRef: input.stashRef,
    });
  } catch (error) {
    if (error instanceof GuestReturnStaleError) return { status: "stale" };
    return { status: "error", error };
  }
  let outcome: { session: StoredSession | null; error: unknown | null };
  try {
    outcome = await input.run(input.createClient(ticket.attemptId));
  } catch (error) {
    outcome = { session: null, error };
  }
  if (input.allowNoSession && !outcome.error && !outcome.session) {
    await input.coordinator.cancelIntent(ticket);
    return { status: "no-session" };
  }
  if (outcome.error || !outcome.session) {
    const read = await input.coordinator.readJournal();
    const stillMine = read.status === "ok" && read.journal.pending?.attemptId === ticket.attemptId;
    await input.coordinator.cancelIntent(ticket);
    if (!stillMine) return { status: "stale" };
    return { status: "error", error: outcome.error ?? new Error("No session returned") };
  }
  const committed = await input.coordinator.commitSessionIfCurrent(ticket, outcome.session, input.state);
  if (committed.ok) return { status: "committed", session: committed.session };
  if (committed.reason === "mismatch") {
    await input.coordinator.cancelIntent(ticket);
    return { status: "error", error: new GuestRecoveryUnavailableError() };
  }
  return { status: "stale" };
}

/**
 * Start (or adopt) a guest (AuthContext.signInAnonymously). A preserved
 * guest is adopted first; otherwise the guest start runs as a fenced choice
 * with its own in-process lease (captcha + claim + server start).
 */
export async function startGuestChoice<Cl>(input: {
  coordinator: SessionCoordinator;
  createClient: (attemptId: string) => Cl;
  run: (client: Cl) => Promise<{ session: StoredSession | null; error: unknown | null }>;
}): Promise<
  | { status: "adopted"; session: StoredSession }
  | { status: "registered" }
  | { status: "committed"; session: StoredSession }
  | { status: "no-session" }
  | { status: "stale" }
  | { status: "error"; error: unknown }
> {
  const preserved = await input.coordinator.adoptPreservedGuest();
  if (preserved.status === "adopted") return { status: "adopted", session: preserved.session };
  if (preserved.status === "registered") return { status: "registered" };
  return runFencedSignIn({
    coordinator: input.coordinator,
    intent: "guest-start",
    state: "guest-start",
    leaseMs: GUEST_START_LEASE_MS,
    createClient: input.createClient,
    run: input.run,
  });
}

/** Log an error unless it only means a newer sign-in choice replaced this one. */
export function logUnlessSuperseded<Ctx>(
  error: unknown,
  log: (error: unknown, context: Ctx) => void,
  context: Ctx,
): boolean {
  if (isSupersededSessionError(error)) return false;
  log(error, context);
  return true;
}

// ---------------------------------------------------------------------------
// Shared flows. The app modules (supabase.ts, guestUpgrade.ts,
// useDeleteAccount.ts) import react-native and cannot load under Deno, so
// their decision logic lives here and both the modules and the tests call it.

/** Options for the primary auth client (supabase.ts). */
export function primaryAuthOptions(coordinator: SessionCoordinator) {
  return {
    storageKey: coordinator.storageKey,
    // Fenced: writes for a replaced identity throw, confirmed sessions are never removed.
    storage: coordinator.storageAdapter(),
    // Refreshes are app-owned (refresh controller) so a pending choice never holds one.
    autoRefreshToken: false,
    persistSession: true,
    // OAuth callbacks are completed by AuthContext through the coordinator.
    detectSessionInUrl: false,
  };
}

/** Seed for an isolated client that acts as the current identity (link, metadata). */
export function isolatedSeedFor(attemptId: string, sessionJson: string): Record<string, string> {
  return { [`${ISOLATED_STORAGE_PREFIX}${attemptId}`]: sessionJson };
}

/** Network trouble (not a rejected token) while returning to the saved guest. */
export function isTransientAuthFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { name?: unknown; status?: unknown };
  if (record.name === "AuthRetryableFetchError") return true;
  if (record.name === "TypeError" || record.name === "AbortError") return true;
  return typeof record.status === "number" && (record.status === 0 || record.status >= 500);
}

/** The persisted recovery stash (guestUpgrade's `StashedGuestUpgrade`). */
export interface GuestRecoveryStash {
  guestUserId: string;
  refreshToken: string;
  token: string;
  groupCount: number;
  expenseCount: number;
}

function stashStillIntact(raw: string | null, stash: Pick<GuestRecoveryStash, "guestUserId" | "token" | "refreshToken">) {
  if (!raw) return false;
  try {
    const current = JSON.parse(raw) as Partial<GuestRecoveryStash> | null;
    return !!current &&
      current.guestUserId === stash.guestUserId &&
      current.token === stash.token &&
      current.refreshToken === stash.refreshToken;
  } catch {
    return false;
  }
}

/**
 * Return to the saved guest (guestUpgrade.restoreStashedGuestSession). The
 * return commits only if no newer choice began meanwhile and the stash is
 * still the saved one; after a commit the stash is cleared only if it still
 * matches (spec A1: "stash cleared with matching stashRef"). Throws
 * GuestReturnStaleError (a newer choice won: abort silently),
 * GuestRecoveryUnavailableError (stash missing, invalid or for another user)
 * or GuestReturnTransientError (network trouble, stash verified intact).
 */
export async function returnToStashedGuest<Cl>(input: {
  coordinator: SessionCoordinator;
  stash: Pick<GuestRecoveryStash, "guestUserId" | "token" | "refreshToken"> | null | undefined;
  createClient: (attemptId: string) => Cl;
  refresh: (client: Cl, refreshToken: string) => Promise<{ session: StoredSession | null; error: unknown | null }>;
  /** Raw persisted stash, read when classifying a failure. */
  readStash: () => Promise<string | null>;
  /** Test seam: runs after the commit, before the stash clear. */
  afterCommit?: () => Promise<void>;
}): Promise<void> {
  const { stash, coordinator } = input;
  if (!stash?.guestUserId || !stash.refreshToken || !stash.token) {
    throw new GuestRecoveryUnavailableError();
  }
  const ref: StashRef = { guestUserId: stash.guestUserId, token: stash.token };
  const outcome = await runFencedSignIn({
    coordinator,
    intent: "guest-return",
    state: "guest-return",
    expectedUserId: stash.guestUserId,
    stashRef: ref,
    createClient: input.createClient,
    run: (client) => input.refresh(client, stash.refreshToken),
  });
  if (outcome.status === "committed") {
    await input.afterCommit?.();
    // The stash's refresh token is spent and the guest is now the active
    // choice; a later sign-in from the guest mints a fresh stash.
    await coordinator.clearStashIfMatches(ref);
    return;
  }
  if (outcome.status !== "error") throw new GuestReturnStaleError();
  if (outcome.error instanceof GuestRecoveryUnavailableError) throw outcome.error;
  if (isTransientAuthFailure(outcome.error)) {
    const raw = await input.readStash().catch(() => null);
    if (stashStillIntact(raw, stash)) throw new GuestReturnTransientError(outcome.error);
  }
  throw new GuestRecoveryUnavailableError();
}

/**
 * Mint and save a replacement recovery stash (guestUpgrade.mintAndStashGuestUpgrade).
 * Returns null if a newer choice replaced the guest meanwhile; the stash is
 * then left as it was. A failed mint cancels the attempt and rethrows.
 */
export async function replaceRecoveryStash(input: {
  coordinator: SessionCoordinator;
  session: { user: { id: string }; refresh_token?: string | null };
  mint: () => Promise<{ token: string; group_count?: number | null; expense_count?: number | null }>;
}): Promise<GuestRecoveryStash | null> {
  const { coordinator, session } = input;
  const ticket = await coordinator.beginIntent({
    intent: "replace-recovery",
    expectedUserId: session.user.id,
  });
  let minted: Awaited<ReturnType<typeof input.mint>>;
  try {
    minted = await input.mint();
  } catch (error) {
    await coordinator.cancelIntent(ticket);
    throw error;
  }
  const stashed: GuestRecoveryStash = {
    guestUserId: session.user.id,
    refreshToken: session.refresh_token ?? "",
    token: minted.token,
    groupCount: minted.group_count ?? 0,
    expenseCount: minted.expense_count ?? 0,
  };
  const saved = await coordinator.commitStashIfCurrent(ticket, JSON.stringify(stashed));
  return saved ? stashed : null;
}

/**
 * A same-identity change (link, email save) on an isolated client seeded
 * with the current session. Commits only if this identity is still the
 * confirmed one; a thrown error cancels the attempt and rethrows.
 */
export async function runSameIdentityChange<Cl>(input: {
  coordinator: SessionCoordinator;
  createClient: (attemptId: string, seed: Record<string, string>) => Cl;
  run: (client: Cl) => Promise<{ error: unknown | null }>;
  readSession: (client: Cl) => Promise<StoredSession | null>;
  state?: CommittedState;
}): Promise<
  | { status: "no-identity" }
  | { status: "error"; error: unknown }
  | { status: "stale" }
  | { status: "committed"; session: StoredSession }
> {
  const { coordinator } = input;
  const session = await coordinator.readActiveSession();
  if (!session?.user?.id) return { status: "no-identity" };
  const userId = session.user.id;
  const ticket = await coordinator.beginIntent({ intent: "link", expectedUserId: userId });
  const client = input.createClient(ticket.attemptId, isolatedSeedFor(ticket.attemptId, JSON.stringify(session)));
  let error: unknown | null;
  try {
    ({ error } = await input.run(client));
  } catch (thrown) {
    await coordinator.cancelIntent(ticket);
    throw thrown;
  }
  if (error) {
    await coordinator.cancelIntent(ticket);
    return { status: "error", error };
  }
  const next = await input.readSession(client);
  if (!next) {
    await coordinator.cancelIntent(ticket);
    return { status: "stale" };
  }
  const committed = await coordinator.commitSameIdentityIfCurrent(
    ticket,
    { userId, startingRefreshToken: session.refresh_token ?? null },
    next,
    input.state ?? "link",
  );
  return committed.ok ? { status: "committed", session: committed.session } : { status: "stale" };
}

/**
 * After the server deleted the account (useDeleteAccount.onSuccess): record
 * the signed-out choice before the remote revoke, so no tab or process can
 * keep using the account, then clear local auth only while that choice is
 * still current. A failed revoke never blocks the sign-out.
 */
export async function finishAccountDeletion(input: {
  coordinator: SessionCoordinator;
  revokeGlobal: (accessToken: string) => Promise<unknown>;
  signOut: (options?: { scope: "local" }) => Promise<unknown>;
}): Promise<void> {
  const { coordinator } = input;
  const outgoing = await coordinator.readActiveSession().catch(() => null);
  const tombstone = await coordinator.commitTombstone().catch(() => null);
  if (outgoing?.access_token) {
    await input.revokeGlobal(outgoing.access_token).catch(() => undefined);
  }
  if (!tombstone) {
    // Local only: the server already deleted the account, and a global
    // sign-out would be a second, coordination-blind remote call.
    await input.signOut({ scope: "local" }).catch(() => undefined);
    return;
  }
  const current = await coordinator.isTombstoneCurrent(tombstone.epoch).catch(() => false);
  if (current) await input.signOut({ scope: "local" }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Coordinated token access (getAuthToken / refresh controller)

export interface RefreshDeps {
  coordinator: SessionCoordinator;
  getSession: () => Promise<{ data: { session: StoredSession | null }; error?: unknown }>;
  refreshSession: () => Promise<{ data: { session: StoredSession | null }; error: unknown | null }>;
  isFatalRefreshFailure: (error: unknown) => boolean;
  /** Runs the SDK's local clear once the scoped sign-out committed. */
  signOutLocal: () => Promise<unknown>;
  nowSeconds?: () => number;
  refreshBufferSeconds?: number;
  /** Bound on each wait for other refreshes before a fatal sign-out (tests shorten it). */
  settleTimeoutMs?: number;
}

/**
 * After a server-confirmed fatal refresh for `identity` (AC8: keeps today's
 * prompt sign-out): commit the scoped sign-out while the identity and the
 * refresh token the refresh started from are still current, then run the
 * SDK's local clear. The commit notifies the coordinator's subscribers, so
 * the AuthContext gate re-runs and drops the signed-in UI.
 *
 * If the commit is declined only because another refresh is in flight, wait
 * (bounded) for it and retry once: that refresh may still rotate the pair,
 * in which case the target is no longer current and nobody is signed out.
 * - "signed-out": committed and cleared.
 * - "moved-on": a newer choice or a rotated pair replaced the dead one.
 * - "declined": still the dead pair but a refresh is still running; the
 *   caller yields no token, and the next call completes the sign-out.
 */
async function signOutAfterFatalRefresh(
  deps: Pick<RefreshDeps, "coordinator" | "signOutLocal" | "settleTimeoutMs">,
  identity: CapturedIdentity,
  startingRefreshToken: string | null,
): Promise<"signed-out" | "moved-on" | "declined"> {
  const { coordinator } = deps;
  const settleTimeoutMs = deps.settleTimeoutMs ?? REFRESH_SETTLE_WAIT_MS;
  const target = { identity, startingRefreshToken };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const committed = await coordinator.commitSignOutIfCurrent({ ...target, settleTimeoutMs });
    if (committed.ok) {
      try {
        await deps.signOutLocal();
      } catch {
        // The tombstone is already persisted.
      }
      return "signed-out";
    }
    if (!(await coordinator.isSignOutTargetCurrent(target))) return "moved-on";
    if (attempt === 0) await coordinator.whenRefreshesSettled(settleTimeoutMs);
  }
  return "declined";
}

/**
 * Refresh the current identity. A pending choice never holds it. A result
 * for a superseded identity is dropped without signing anyone out. Only a
 * server-confirmed fatal for the still-current identity signs out.
 */
export async function refreshCurrentIdentity(
  deps: Omit<RefreshDeps, "getSession">,
): Promise<{ session: StoredSession | null; error: unknown | null; signedOut: boolean }> {
  const { coordinator } = deps;
  const identity = await coordinator.captureIdentity();
  if (!identity) return { session: null, error: null, signedOut: false };
  const starting = await coordinator.readStoredSessionFor(identity.userId);
  const startingRefreshToken = starting?.refresh_token ?? null;
  let result: { data: { session: StoredSession | null }; error: unknown | null };
  try {
    result = await coordinator.trackRefresh(() => deps.refreshSession());
  } catch (error) {
    if (isSupersededSessionError(error)) {
      return { session: await coordinator.readStoredSessionFor(identity.userId), error: null, signedOut: false };
    }
    return { session: null, error, signedOut: false };
  }
  if (!result.error) return { session: result.data.session, error: null, signedOut: false };
  if (isSupersededSessionError(result.error)) {
    return { session: await coordinator.readStoredSessionFor(identity.userId), error: null, signedOut: false };
  }
  if (deps.isFatalRefreshFailure(result.error)) {
    const outcome = await signOutAfterFatalRefresh(deps, identity, startingRefreshToken);
    if (outcome === "signed-out") return { session: null, error: result.error, signedOut: true };
    // Never hand back the dead pair as a success.
    if (outcome === "declined") return { session: null, error: result.error, signedOut: false };
    return { session: await coordinator.readStoredSessionFor(identity.userId), error: null, signedOut: false };
  }
  return { session: null, error: result.error, signedOut: false };
}

// ---------------------------------------------------------------------------
// Authenticated API responses (fetchWithAuth)

/**
 * Decide what an authenticated API response means once the session may have
 * changed while it was in flight.
 * - A read (GET/HEAD) answered after a switch to another user rejects as
 *   superseded, so it retries once under the winner. A same-identity save
 *   (same user, newer epoch) never fails it.
 * - A 401 always rejects with today's error from `handleUnauthorized` (a
 *   plain `Error("Unauthorized")`). When the request's user is no longer
 *   confirmed it never signs out and the error is marked superseded, so the
 *   query retry policy never shows it on the winner's screen. Otherwise the
 *   scoped sign-out runs only if the identity, epoch and sent token are all
 *   still current.
 */
export async function settleAuthenticatedResponse(input: {
  status: number;
  method?: string;
  identity: CapturedIdentity | null;
  sentAccessToken: string | null;
  coordinator: Pick<SessionCoordinator, "isSameUserCurrent" | "commitSignOutIfCurrent">;
  handleUnauthorized: (shouldSignOut: () => Promise<boolean>) => Promise<never>;
}): Promise<void> {
  const { identity, coordinator } = input;
  const method = (input.method ?? "GET").toUpperCase();
  const sameUser = async () =>
    identity ? await coordinator.isSameUserCurrent(identity).catch(() => true) : true;
  if (input.status !== 401) {
    if (identity && (method === "GET" || method === "HEAD") && !(await sameUser())) {
      throw new StaleSessionWriteError("A newer sign-in choice replaced this request.");
    }
    return;
  }
  const superseded = !(await sameUser());
  try {
    await input.handleUnauthorized(
      superseded ? async () => false : async () => {
        if (!identity) return false;
        const result = await coordinator.commitSignOutIfCurrent({
          identity,
          sentAccessToken: input.sentAccessToken,
        });
        return result.ok;
      },
    );
  } catch (error) {
    if (superseded && error instanceof Error) {
      Object.assign(error, { supersededSession: true });
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Web OAuth callback (page reload after a redirect)

export type RedirectCallback =
  | { status: "tokens"; accessToken: string; refreshToken: string }
  | { status: "code"; code: string };

interface RedirectClient {
  setSession(tokens: { access_token: string; refresh_token: string }): Promise<{
    data: { session: unknown };
    error: unknown;
  }>;
  exchangeCodeForSession(code: string): Promise<{ data: { session: unknown }; error: unknown }>;
}

/**
 * Complete a web redirect on an isolated client and commit it only if no
 * newer choice began since the redirect left. The primary PKCE verifier is
 * copied in, and removed only after a successful commit; a stale or failed
 * result leaves it untouched.
 */
export async function completeOAuthRedirect<C extends RedirectClient>(input: {
  coordinator: SessionCoordinator;
  callback: RedirectCallback;
  attemptId: string;
  createClient: (attemptId: string, seed: Record<string, string>) => C;
}): Promise<
  | { status: "committed"; session: StoredSession }
  | { status: "stale" }
  | { status: "error"; error: unknown }
> {
  const { coordinator } = input;
  await coordinator.adoptIfMissing();
  const base = await coordinator.takeRedirectBase();
  await coordinator.clearInactivePending({ keepAttemptId: base?.attemptId ?? null });
  if (!base) return { status: "error", error: new Error("Session choice unavailable") };
  const seed: Record<string, string> = {};
  if (input.callback.status === "code") {
    const verifier = await coordinator.readPrimaryVerifier();
    if (verifier) seed[`${ISOLATED_STORAGE_PREFIX}${input.attemptId}-code-verifier`] = verifier;
  }
  const client = input.createClient(input.attemptId, seed);
  let result: { data: { session: unknown }; error: unknown };
  try {
    result = input.callback.status === "tokens"
      ? await client.setSession({
        access_token: input.callback.accessToken,
        refresh_token: input.callback.refreshToken,
      })
      : await client.exchangeCodeForSession(input.callback.code);
  } catch (error) {
    return { status: "error", error };
  }
  const session = result.data?.session as StoredSession | null;
  if (result.error || !session) return { status: "error", error: result.error ?? new Error("No session returned") };
  const committed = await coordinator.commitRedirectSession(base, session);
  if (!committed.ok) return { status: "stale" };
  if (input.callback.status === "code") await coordinator.removePrimaryVerifier();
  return { status: "committed", session: committed.session };
}

// ---------------------------------------------------------------------------
// Serialized event gate (AuthContext)

export interface SessionGate {
  /** Re-derive app state from the journal. Calls are serialized. */
  run(): Promise<void>;
}

/**
 * One serialized gate for every auth signal (SDK events, coordinator
 * commits, other tabs, foreground). It re-reads the journal after every
 * await and only applies a session that is still the confirmed one, so a
 * stale event can never change app state, analytics or flags.
 */
export function createSessionGate(deps: {
  coordinator: SessionCoordinator;
  apply: (session: StoredSession | null, view: SessionView) => void;
  /** Runs after each apply (AuthContext re-ticks the refresh ticker on a new session). */
  afterApply?: (session: StoredSession | null) => void;
  isActive?: () => boolean;
}): SessionGate {
  let tail: Promise<void> = Promise.resolve();
  const once = async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (deps.isActive && !deps.isActive()) return;
      const view = await deps.coordinator.readView();
      if (view.state !== "active" || !view.userId) {
        const again = await deps.coordinator.readView();
        if (again.state !== view.state || again.userId !== view.userId) continue;
        if (deps.isActive && !deps.isActive()) return;
        deps.apply(null, again);
        deps.afterApply?.(null);
        return;
      }
      const session = await deps.coordinator.readStoredSessionFor(view.userId);
      const after = await deps.coordinator.readView();
      if (after.state !== "active" || after.userId !== view.userId || !session) continue;
      if (deps.isActive && !deps.isActive()) return;
      deps.apply(session, after);
      deps.afterApply?.(session);
      return;
    }
  };
  return {
    run() {
      const next = tail.then(once, once);
      tail = next.catch(() => undefined);
      return next;
    },
  };
}

/**
 * App-owned refresh ticker replacing the SDK's auto-refresh, so every
 * refresh is counted (`trackRefresh`) and fenced. Ticks every 30 s and
 * refreshes when the access token expires within the margin.
 */
export function createRefreshTicker(deps: {
  getExpiresAt: () => number | null | undefined;
  refresh: () => Promise<unknown>;
  nowSeconds?: () => number;
  tickMs?: number;
  marginSeconds?: number;
  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}): { start(): void; stop(): void; tick(): Promise<void> } {
  const tickMs = deps.tickMs ?? 30_000;
  const margin = deps.marginSeconds ?? 90;
  const setI = deps.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const clearI = deps.clearIntervalFn ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
  let handle: unknown = null;
  let running = false;
  const tick = async () => {
    if (running) return;
    const expiresAt = deps.getExpiresAt();
    if (!expiresAt) return;
    const now = deps.nowSeconds?.() ?? Math.floor(Date.now() / 1000);
    if (expiresAt - now > margin) return;
    running = true;
    try {
      await deps.refresh();
    } catch {
      // The controller's foreground path and the next tick retry.
    } finally {
      running = false;
    }
  };
  return {
    start() {
      if (handle !== null) return;
      handle = setI(() => void tick(), tickMs);
      void tick();
    },
    stop() {
      if (handle === null) return;
      clearI(handle);
      handle = null;
    },
    tick,
  };
}

export async function getCoordinatedAccessToken(deps: RefreshDeps): Promise<string | null> {
  const { coordinator } = deps;
  const identity = await coordinator.captureIdentity();
  const startingRefreshToken = identity
    ? (await coordinator.readStoredSessionFor(identity.userId))?.refresh_token ?? null
    : null;
  let session: StoredSession | null;
  let sessionError: unknown = null;
  try {
    const result = await coordinator.trackRefresh(() => deps.getSession());
    session = result.data.session;
    sessionError = result.error ?? null;
  } catch (error) {
    if (!isSupersededSessionError(error)) throw error;
    session = identity ? await coordinator.readStoredSessionFor(identity.userId) : null;
  }
  if (!session) {
    // The SDK's margin refresh inside getSession hit a server-confirmed dead
    // refresh token; its own local removal is skipped by the fenced adapter,
    // so sign the still-current identity out here (AC8). Transient,
    // superseded and coordination errors never sign out.
    if (
      identity && sessionError && !isSupersededSessionError(sessionError) &&
      deps.isFatalRefreshFailure(sessionError)
    ) {
      await signOutAfterFatalRefresh(deps, identity, startingRefreshToken);
    }
    return null;
  }
  const now = deps.nowSeconds?.() ?? Math.floor(Date.now() / 1000);
  const buffer = deps.refreshBufferSeconds ?? 60;
  const expiresAt = session.expires_at || 0;
  if (expiresAt && expiresAt < now + buffer) {
    const refreshed = await refreshCurrentIdentity(deps);
    if (refreshed.session) return refreshed.session.access_token;
    if (refreshed.signedOut || refreshed.error) return null;
    return null;
  }
  return session.access_token;
}
