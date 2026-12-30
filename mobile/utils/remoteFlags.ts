/**
 * Remote feature flags: a PostHog boolean flag per key, with an
 * `EXPO_PUBLIC_*` env override. Pure logic only (no React Native imports) so
 * it runs under Deno tests; `remoteFlagClient.ts` wires storage and fetch.
 *
 * Every flag defaults OFF. A missing PostHog key, a network failure, a
 * non-2xx response, an evaluation error or a missing flag all mean off.
 * Precedence: env override ("true"/"1" or "false"/"0") > remote > off.
 */

import { readFlagOverride } from "./guestMode";

export const REMOTE_FLAG_KEYS = [
  "guest_mode",
  "guest_cleanup",
  // People-first redesign (approved 17 Dec 2026): People home and the floating nav shell.
  "people_home",
  "split_fast_path",
  "solo_guard",
  "invite_claim",
] as const;

export type RemoteFlagKey = (typeof REMOTE_FLAG_KEYS)[number];

/** Env var that overrides each flag. */
export const REMOTE_FLAG_ENV: Readonly<Record<RemoteFlagKey, string>> = {
  guest_mode: "EXPO_PUBLIC_GUEST_MODE",
  guest_cleanup: "EXPO_PUBLIC_GUEST_CLEANUP",
  people_home: "EXPO_PUBLIC_PEOPLE_HOME",
  split_fast_path: "EXPO_PUBLIC_SPLIT_FAST_PATH",
  solo_guard: "EXPO_PUBLIC_SOLO_GUARD",
  invite_claim: "EXPO_PUBLIC_INVITE_CLAIM",
};

export const DEFAULT_FLAG_HOST = "https://us.i.posthog.com";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Expo only inlines `process.env.EXPO_PUBLIC_*` when each name is written
 * out literally, so the override env is read here with static accesses.
 */
export function bundledFlagEnv(): Env {
  return {
    EXPO_PUBLIC_GUEST_MODE: process.env.EXPO_PUBLIC_GUEST_MODE,
    EXPO_PUBLIC_GUEST_CLEANUP: process.env.EXPO_PUBLIC_GUEST_CLEANUP,
    EXPO_PUBLIC_PEOPLE_HOME: process.env.EXPO_PUBLIC_PEOPLE_HOME,
    EXPO_PUBLIC_SPLIT_FAST_PATH: process.env.EXPO_PUBLIC_SPLIT_FAST_PATH,
    EXPO_PUBLIC_SOLO_GUARD: process.env.EXPO_PUBLIC_SOLO_GUARD,
    EXPO_PUBLIC_INVITE_CLAIM: process.env.EXPO_PUBLIC_INVITE_CLAIM,
    EXPO_PUBLIC_POSTHOG_KEY: process.env.EXPO_PUBLIC_POSTHOG_KEY,
    EXPO_PUBLIC_POSTHOG_HOST: process.env.EXPO_PUBLIC_POSTHOG_HOST,
  };
}

export function remoteFlagOverride(key: RemoteFlagKey, env: Env = bundledFlagEnv()): boolean | null {
  return readFlagOverride(env[REMOTE_FLAG_ENV[key]]);
}

/** Env override wins; otherwise only a remote `true` turns the flag on. */
export function resolveRemoteFlag(input: { envOverride: boolean | null; remoteEnabled: boolean }): boolean {
  if (input.envOverride === true) return true;
  if (input.envOverride === false) return false;
  return input.remoteEnabled === true;
}

/**
 * How long startup (and any step gated on a flag) waits for PostHog on a
 * device with no saved answer for this account. After it, the saved or
 * default (off) value is used for the rest of the session.
 */
export const REMOTE_FLAG_WAIT_MS = 1500;

/** A flag plus whether its answer is known yet. */
export type RemoteFlagState = { enabled: boolean; resolved: boolean };

/**
 * Known once the env override is set, the remote answer arrived (on or off,
 * including any failure), or the wait ran out. Until the remote answer
 * arrives the flag is off, as with `resolveRemoteFlag`.
 */
export function remoteFlagState(input: {
  envOverride: boolean | null;
  remoteEnabled: boolean | null;
  waitedOut: boolean;
}): RemoteFlagState {
  return {
    enabled: resolveRemoteFlag({ envOverride: input.envOverride, remoteEnabled: input.remoteEnabled === true }),
    resolved: input.envOverride !== null || input.remoteEnabled !== null || input.waitedOut,
  };
}

export type RemoteFlagDeps = {
  env?: Env;
  fetchImpl: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
    ok: boolean;
    json: () => Promise<unknown>;
  }>;
  distinctId: () => Promise<string>;
  /**
   * The app's platform (`Platform.OS`: "web", "ios" or "android"), sent as
   * the `platform` person property so flags can target one platform (#804:
   * `guest_mode` is limited to web). Omitted means no platform is sent.
   */
  platform?: string;
};

/** Every flag's answer from one `/flags` request. Missing flags are off. */
export type RemoteFlagValues = Partial<Record<RemoteFlagKey, boolean>>;

/**
 * Ask PostHog `/flags` once for every flag. Never throws. Returns null when
 * the answer is unusable (network, non-2xx, bad JSON, evaluation errors), so
 * callers can tell "PostHog said off" from "no answer". No key means every
 * flag is off (an answer, not a failure).
 */
export async function fetchRemoteFlags(deps: RemoteFlagDeps): Promise<RemoteFlagValues | null> {
  const env = deps.env ?? bundledFlagEnv();
  const token = env.EXPO_PUBLIC_POSTHOG_KEY?.trim();
  if (!token) return {};
  const host = (env.EXPO_PUBLIC_POSTHOG_HOST?.trim() || DEFAULT_FLAG_HOST).replace(/\/$/, "");
  try {
    const response = await deps.fetchImpl(`${host}/flags?v=2`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: token,
        distinct_id: await deps.distinctId(),
        person_properties: deps.platform ? { platform: deps.platform } : {},
      }),
    });
    if (!response.ok) return null;
    const payload = await response.json() as {
      errorsWhileComputingFlags?: boolean;
      flags?: Record<string, { enabled?: unknown } | undefined>;
    } | null;
    if (!payload || payload.errorsWhileComputingFlags) return null;
    const values: RemoteFlagValues = {};
    for (const key of REMOTE_FLAG_KEYS) values[key] = payload.flags?.[key]?.enabled === true;
    return values;
  } catch {
    return null;
  }
}

/** Ask PostHog `/flags` for one boolean flag. Never throws; any failure is false. */
export async function fetchRemoteFlag(key: RemoteFlagKey, deps: RemoteFlagDeps): Promise<boolean> {
  const values = await fetchRemoteFlags(deps);
  return values?.[key] === true;
}

/**
 * The signed-in account a flag is asked for. Set from auth; null when signed
 * out. With an account set, PostHog sees the same distinct_id as analytics,
 * so cohort and person conditions (such as an internal tester cohort) match.
 */
let flagUserId: string | null = null;
const flagUserListeners = new Set<() => void>();

export function getRemoteFlagUserId(): string | null {
  return flagUserId;
}

export function setRemoteFlagUserId(userId: string | null): void {
  const next = userId && userId.trim() ? userId : null;
  if (next === flagUserId) return;
  flagUserId = next;
  for (const listener of [...flagUserListeners]) listener();
}

export function subscribeRemoteFlagUserId(listener: () => void): () => void {
  flagUserListeners.add(listener);
  return () => {
    flagUserListeners.delete(listener);
  };
}

/**
 * distinct_id for a flag request: the account id when signed in (seed and
 * test accounts excluded), otherwise this install's stored random id.
 */
export async function resolveFlagDistinctId(input: {
  userId: string | null;
  isSeedUserId: (userId: string) => boolean;
  installId: () => Promise<string>;
}): Promise<string> {
  if (input.userId && !input.isSeedUserId(input.userId)) return input.userId;
  return input.installId();
}
