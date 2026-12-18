/**
 * Remote flag answers for the whole app session, saved on the device so the
 * next launch can use them at once. Pure logic (no React Native imports) so
 * Deno tests cover cold start, warm start, the wait running out and account
 * switches; `remoteFlagClient.ts` wires AsyncStorage and `/flags`.
 *
 * Rules:
 * - Answers are kept per account (signed-out installs share one "anon" slot),
 *   so a saved answer for account A is never used for account B.
 * - Warm start: a saved answer for this account is used at once. PostHog is
 *   still asked; its answer is saved for the next launch.
 * - Cold start (no saved answer): wait for PostHog up to `waitMs`, then use
 *   the default (off). A late answer is saved for the next launch.
 * - Once an account's values are in use, they do not change for the rest of
 *   the session, so the screen never swaps from one layout to another.
 *   Signed-out screens are the exception: no layout depends on them, so a
 *   late PostHog answer still applies (for example the guest button).
 * - If the saved file cannot be read, nothing is written this session, so a
 *   passing storage error never wipes the other accounts' saved answers.
 */

import { REMOTE_FLAG_KEYS, type RemoteFlagKey, type RemoteFlagValues } from "./remoteFlags";

export const REMOTE_FLAG_CACHE_KEY = "sharedmoney.remoteFlags.v1";
/** Signed-in accounts kept on the device (the signed-out slot is extra); older ones are dropped. */
export const REMOTE_FLAG_CACHE_LIMIT = 5;
const ANON_SLOT = "anon";

export type RemoteFlagStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
};

export type RemoteFlagSnapshot = {
  /** True once this account's values are decided for the session. */
  ready: boolean;
  values: RemoteFlagValues;
  source: "cache" | "remote" | "default" | null;
};

type Saved = { flags: RemoteFlagValues; at: number };
type SavedFile = { last: string | null; users: Record<string, Saved> };

type Session = {
  ready: boolean;
  values: RemoteFlagValues;
  source: RemoteFlagSnapshot["source"];
  timer: unknown;
};

export type RemoteFlagStoreDeps = {
  storage: RemoteFlagStorage;
  /** One `/flags` request for this account; null when there is no usable answer. */
  fetchFlags: (userId: string | null) => Promise<RemoteFlagValues | null>;
  waitMs: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  now?: () => number;
};

export type RemoteFlagStore = ReturnType<typeof createRemoteFlagStore>;

const NOT_READY: RemoteFlagSnapshot = { ready: false, values: {}, source: null };

function slotFor(userId: string | null): string {
  return userId && userId.trim() ? `user:${userId}` : ANON_SLOT;
}

function cleanValues(raw: unknown): RemoteFlagValues | null {
  if (!raw || typeof raw !== "object") return null;
  const values: RemoteFlagValues = {};
  for (const key of REMOTE_FLAG_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "boolean") values[key] = value;
  }
  return values;
}

function parseSaved(text: string | null): SavedFile {
  const empty: SavedFile = { last: null, users: {} };
  if (!text) return empty;
  try {
    const raw = JSON.parse(text) as { last?: unknown; users?: unknown };
    const users: Record<string, Saved> = {};
    if (raw.users && typeof raw.users === "object") {
      for (const [slot, entry] of Object.entries(raw.users as Record<string, unknown>)) {
        const flags = cleanValues((entry as { flags?: unknown } | null)?.flags);
        const at = Number((entry as { at?: unknown } | null)?.at);
        if (flags) users[slot] = { flags, at: Number.isFinite(at) ? at : 0 };
      }
    }
    return { last: typeof raw.last === "string" ? raw.last : null, users };
  } catch {
    return empty;
  }
}

export function createRemoteFlagStore(deps: RemoteFlagStoreDeps) {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const now = deps.now ?? (() => Date.now());

  let saved: SavedFile | null = null;
  let hydrating: Promise<void> | null = null;
  let readFailed = false;
  const sessions = new Map<string, Session>();
  const listeners = new Set<() => void>();
  let writeChain: Promise<void> = Promise.resolve();

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  function persist() {
    if (!saved || readFailed) return;
    const accounts = Object.entries(saved.users)
      .filter(([slot]) => slot !== ANON_SLOT)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, REMOTE_FLAG_CACHE_LIMIT);
    const anon = saved.users[ANON_SLOT];
    const users = Object.fromEntries(anon ? [...accounts, [ANON_SLOT, anon]] : accounts);
    saved = { last: saved.last, users };
    const text = JSON.stringify(saved);
    writeChain = writeChain.then(() => deps.storage.setItem(REMOTE_FLAG_CACHE_KEY, text)).catch(() => {});
  }

  function hydrate(): Promise<void> {
    if (!hydrating) {
      hydrating = deps.storage.getItem(REMOTE_FLAG_CACHE_KEY)
        .then((text) => parseSaved(text), () => {
          readFailed = true;
          return parseSaved(null);
        })
        .then((file) => {
          saved = file;
          notify();
        });
    }
    return hydrating;
  }

  function settle(slot: string, values: RemoteFlagValues, source: RemoteFlagSnapshot["source"]) {
    const session = sessions.get(slot);
    if (!session) return;
    // Signed out, a late PostHog answer still replaces a guess (no layout depends on it).
    const lateSignedOutAnswer = slot === ANON_SLOT && source === "remote" && session.source !== "remote";
    if (session.ready && !lateSignedOutAnswer) return;
    if (session.timer !== null) clearTimer(session.timer);
    session.timer = null;
    session.ready = true;
    session.values = values;
    session.source = source;
    notify();
  }

  /** Start deciding this account's values (idempotent per account per session). */
  function ensure(userId: string | null): void {
    const slot = slotFor(userId);
    if (sessions.has(slot)) return;
    const session: Session = { ready: false, values: {}, source: null, timer: null };
    sessions.set(slot, session);

    session.timer = setTimer(() => {
      session.timer = null;
      const cached = saved?.users[slot]?.flags;
      settle(slot, cached ?? {}, cached ? "cache" : "default");
    }, deps.waitMs);

    void hydrate().then(() => {
      if (saved) {
        // The signed-out slot never becomes "last": a signed-out request that
        // answers late must not change the guess for the account that uses the app.
        // Save the switch at once, so a session that never gets an answer still
        // makes the next launch guess for this account, not the previous one.
        if (slot !== ANON_SLOT && saved.last !== slot) {
          saved.last = slot;
          // Keep the account in use from being the one dropped by the limit.
          const entry = saved.users[slot];
          if (entry) entry.at = now();
          persist();
        }
        const cached = saved.users[slot]?.flags;
        if (cached) settle(slot, cached, "cache");
      }
    });

    void deps.fetchFlags(userId).then(
      (values) => {
        if (!values) {
          // No usable answer: decide now with what we have instead of waiting out the timer.
          void hydrate().then(() => {
            const cached = saved?.users[slot]?.flags;
            settle(slot, cached ?? {}, cached ? "cache" : "default");
          });
          return;
        }
        // Use the fresh answer at once, even if reading saved answers is slow;
        // only saving it waits for the saved file.
        settle(slot, values, "remote");
        void hydrate().then(() => {
          if (saved) {
            saved.users[slot] = { flags: values, at: now() };
            if (slot !== ANON_SLOT) saved.last = slot;
            persist();
          }
        });
      },
      () => {
        void hydrate().then(() => {
          const cached = saved?.users[slot]?.flags;
          settle(slot, cached ?? {}, cached ? "cache" : "default");
        });
      },
    );
  }

  function snapshot(userId: string | null): RemoteFlagSnapshot {
    const session = sessions.get(slotFor(userId));
    if (!session || !session.ready) return NOT_READY;
    return { ready: true, values: session.values, source: session.source };
  }

  /**
   * Best guess, before the account is known, of a flag for whoever used the
   * app last (from the saved answers). null when nothing is saved yet.
   */
  function predicted(key: RemoteFlagKey): boolean | null {
    if (!saved?.last) return null;
    const value = saved.users[saved.last]?.flags[key];
    return typeof value === "boolean" ? value : null;
  }

  /** The saved answer for this account's flag, or null when none is saved yet. */
  function savedValue(userId: string | null, key: RemoteFlagKey): boolean | null {
    const value = saved?.users[slotFor(userId)]?.flags[key];
    return typeof value === "boolean" ? value : null;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    hydrate,
    ensure,
    snapshot,
    predicted,
    savedValue,
    subscribe,
    /** Test hook: wait for pending cache writes. */
    flushWrites: () => writeChain,
  };
}
