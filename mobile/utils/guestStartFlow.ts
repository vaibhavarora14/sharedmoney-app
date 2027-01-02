/**
 * Joins guest start recovery (#817) to the session coordinator (#818) for the
 * web guest start (#809).
 *
 * The guest session is first installed on an isolated client and becomes the
 * app's session only when the coordinator commits it. So the server is told
 * the attempt is done only after that commit: if the commit is lost, the
 * attempt can still be looked up instead of creating a second guest.
 *
 * Pure: no React Native imports, so Deno tests can run it.
 */
import {
  GUEST_START_TIMEOUT_MS,
  GuestStartError,
  startGuestSession,
  type GuestStartFlowResult,
  type GuestStartRecovery,
  type GuestStartTokens,
  type SavedGuest,
} from "./guestStart";

type StartDeps = Parameters<typeof startGuestSession>[0];

/** What the session step of a start reads: id, guest flag and both tokens. */
export function toSavedGuest(session: unknown): SavedGuest | null {
  const s = session as
    | { access_token?: unknown; refresh_token?: unknown; user?: { id?: unknown; is_anonymous?: unknown } }
    | null
    | undefined;
  if (!s) return null;
  return {
    access_token: typeof s.access_token === "string" ? s.access_token : "",
    refresh_token: typeof s.refresh_token === "string" ? s.refresh_token : "",
    user: {
      id: typeof s.user?.id === "string" ? s.user.id : "",
      is_anonymous: s.user?.is_anonymous === true,
    },
  };
}

export interface RecoverableGuestStart {
  start(): Promise<GuestStartFlowResult>;
  /** Call once the coordinator has committed the session. Never throws. */
  settle(): Promise<void>;
}

export function recoverableGuestStart(input: Omit<StartDeps, "recovery"> & {
  /**
   * Builds the adapter around `readSession`, which reads the isolated client
   * during the start and the committed session afterwards. Null where
   * recovery can't run (no local storage or WebCrypto): a plain start runs.
   */
  createRecovery: (readSession: () => Promise<SavedGuest | null>) => GuestStartRecovery | null;
  readIsolated: () => Promise<SavedGuest | null>;
  readCommitted: () => Promise<SavedGuest | null>;
}): RecoverableGuestStart {
  const { createRecovery, readIsolated, readCommitted, ...deps } = input;
  let read = readIsolated;
  const recovery = createRecovery(() => read());
  if (!recovery) return { start: () => startGuestSession(deps), settle: async () => {} };
  let started: string | null = null;
  let proof: string | undefined;
  let unsupported = false;

  const deferred: GuestStartRecovery = {
    ...recovery,
    claim: async (signal) => {
      try {
        return await recovery.claim(signal);
      } catch (error) {
        // 404: recovery (or guest start) is off on the server. Nothing was
        // created or journaled, and the browser check is still unused.
        if (error instanceof GuestStartError && error.status === 404) unsupported = true;
        throw error;
      }
    },
    create: async (id, token, signal) => {
      const receipt = await recovery.create(id, token, signal);
      started = id;
      return receipt;
    },
    lookup: async (id, signal) => {
      const result = await recovery.lookup(id, signal);
      if (result.status === "created") started = id;
      return result;
    },
    finish: async (id, signal) => {
      if (id !== started) await recovery.finish(id, signal);
    },
  };

  return {
    async start() {
      const result = await startGuestSession({
        ...deps,
        recovery: deferred,
        getCaptchaToken: async () => (proof = await deps.getCaptchaToken()),
      });
      if (!unsupported) return result;
      return await startGuestSession({ ...deps, getCaptchaToken: async () => proof });
    },

    async settle() {
      const id = started;
      if (!id) return;
      started = null;
      read = readCommitted;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GUEST_START_TIMEOUT_MS);
      try {
        await recovery.finish(id, controller.signal);
      } catch {
        // The session is saved, so the local record has done its job. The
        // server drops its copy by itself after 15 minutes.
        await recovery.forget?.(id).catch(() => undefined);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export type { GuestStartTokens };
