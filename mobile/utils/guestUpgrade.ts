import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Session } from "@supabase/supabase-js";
import {
  createIsolatedAuthClient,
  sessionCoordinator,
  supabase,
} from "../supabase";
import { fetchWithAuth } from "./api";
import { guestUpgradePath, type GuestUpgradePath } from "./guestMode";
import {
  OAUTH_LEASE_MS,
  replaceRecoveryStash,
  returnToStashedGuest,
  runFencedSignIn,
  runSameIdentityChange,
  type StashRef,
  type StoredSession,
} from "./sessionCoordinator";

const STASH_KEY = "sharedmoney.guestUpgrade";

export interface StashedGuestUpgrade {
  guestUserId: string;
  refreshToken: string;
  token: string;
  groupCount: number;
  expenseCount: number;
}

interface MintResult {
  token: string;
  group_count: number;
  expense_count: number;
}

export interface GuestMergePreview {
  groups: Array<{ id?: string; name: string; renamed?: boolean; note?: string | null }>;
  group_count: number;
  expense_count: number;
  payment_count: number;
}

export async function readStashedGuestUpgrade(): Promise<StashedGuestUpgrade | null> {
  const raw = await AsyncStorage.getItem(STASH_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StashedGuestUpgrade;
    if (!parsed.guestUserId || !parsed.token || !parsed.refreshToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function stashRefOf(stash: StashedGuestUpgrade): StashRef {
  return { guestUserId: stash.guestUserId, token: stash.token };
}

/**
 * Clear the recovery stash only if it still is the one this flow used, so a
 * late completion never erases a replacement stash.
 */
export async function clearStashedGuestUpgrade(stashRef: StashRef): Promise<void> {
  await sessionCoordinator.clearStashIfMatches(stashRef);
}

async function postGuestAccount(body: Record<string, unknown>): Promise<unknown> {
  const response = await fetchWithAuth("/guest-account", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.json();
}

/**
 * Mint and save a replacement recovery stash. Returns null if a newer choice
 * replaced the guest meanwhile; the stash is then left as it was.
 */
export async function mintAndStashGuestUpgrade(session: Session): Promise<StashedGuestUpgrade | null> {
  return await replaceRecoveryStash({
    coordinator: sessionCoordinator,
    session,
    mint: async () => await postGuestAccount({ action: "token" }) as MintResult,
  });
}

export async function previewGuestMerge(stash: StashedGuestUpgrade): Promise<GuestMergePreview> {
  return await postGuestAccount({
    action: "preview",
    guest_user_id: stash.guestUserId,
    token: stash.token,
  }) as GuestMergePreview;
}

export async function mergeStashedGuest(stash: StashedGuestUpgrade): Promise<void> {
  await postGuestAccount({
    action: "merge",
    guest_user_id: stash.guestUserId,
    token: stash.token,
  });
}

export async function discardStashedGuest(stash: StashedGuestUpgrade): Promise<void> {
  await postGuestAccount({
    action: "discard",
    guest_user_id: stash.guestUserId,
    token: stash.token,
  });
}

export async function deleteOwnGuestData(): Promise<void> {
  await postGuestAccount({ action: "delete" });
}

/**
 * Return to the saved guest. Commits only if no newer choice began meanwhile,
 * then clears the stash only if it still matches (spec A1).
 * Throws GuestReturnStaleError (a newer choice won: abort silently),
 * GuestRecoveryUnavailableError (stash missing, invalid or for another user)
 * or GuestReturnTransientError (network trouble, stash verified intact).
 */
export async function restoreStashedGuestSession(stash: StashedGuestUpgrade): Promise<void> {
  await returnToStashedGuest({
    coordinator: sessionCoordinator,
    stash,
    createClient: (attemptId) => createIsolatedAuthClient(attemptId),
    refresh: async (client, refreshToken) => {
      const { data, error } = await client.refreshSession({ refresh_token: refreshToken });
      return { session: (data?.session ?? null) as StoredSession | null, error: error ?? null };
    },
    readStash: () => AsyncStorage.getItem(STASH_KEY),
  });
}

/**
 * Sign into the existing account after a link conflict. Runs on an isolated
 * client and commits only if no newer choice began meanwhile.
 */
export async function signInExistingAccountWithIdToken(input: {
  provider: "google" | "apple";
  token: string;
  nonce?: string;
}): Promise<"committed" | "stale" | "error"> {
  const outcome = await runFencedSignIn({
    coordinator: sessionCoordinator,
    intent: "signed-in",
    state: "signed-in",
    createClient: (attemptId) => createIsolatedAuthClient(attemptId),
    run: async (client) => {
      const { data, error } = await client.signInWithIdToken(input);
      return { session: (data?.session ?? null) as StoredSession | null, error: error ?? null };
    },
  });
  return outcome.status === "committed" ? "committed" : outcome.status === "error" ? "error" : "stale";
}

type IsolatedClient = ReturnType<typeof createIsolatedAuthClient>;

/**
 * A same-identity change on an isolated client acting as the current user;
 * commits only if this identity is still the confirmed one.
 */
function sameIdentityChange(run: (client: IsolatedClient) => Promise<{ error: unknown | null }>) {
  return runSameIdentityChange<IsolatedClient>({
    coordinator: sessionCoordinator,
    createClient: (attemptId, seed) => createIsolatedAuthClient(attemptId, seed),
    run,
    readSession: async (client) => ((await client.getSession()).data?.session ?? null) as StoredSession | null,
    state: "link",
  });
}

interface LinkError {
  message?: string;
  code?: string;
}

/**
 * Attach Google or Apple to the current anonymous user.
 * A conflict does not switch sessions; the caller signs into the existing account next.
 */
export async function linkGuestProvider(input: {
  provider: "google" | "apple";
  token?: string;
  nonce?: string;
  redirectTo?: string;
}): Promise<GuestUpgradePath> {
  type LinkAuth = {
    linkIdentity: (credentials: Record<string, unknown>) => Promise<{ error: LinkError | null }>;
  };
  if (!input.token) {
    // Browser link: the result returns through the redirect callback, which
    // commits only if no newer choice began since the redirect left.
    const ticket = await sessionCoordinator.beginIntent({ intent: "link", leaseMs: OAUTH_LEASE_MS });
    sessionCoordinator.rememberRedirectBase(ticket);
    const started: { error: LinkError | null } = { error: null };
    try {
      started.error = (await (supabase.auth as unknown as LinkAuth).linkIdentity({
        provider: input.provider,
        options: { redirectTo: input.redirectTo, skipBrowserRedirect: false },
      })).error;
    } catch (thrown) {
      await sessionCoordinator.cancelIntent(ticket);
      throw thrown;
    }
    if (!started.error) {
      const { data } = await supabase.auth.getSession();
      return guestUpgradePath({
        sameUserId: true,
        stillAnonymous: data.session?.user.is_anonymous === true,
      });
    }
    await sessionCoordinator.cancelIntent(ticket);
    return guestUpgradePath({
      errorCode: started.error.code ?? null,
      errorMessage: started.error.message ?? null,
      sameUserId: true,
      stillAnonymous: true,
    });
  }
  const outcome = await sameIdentityChange(async (client) => ({
    error: (await (client as unknown as LinkAuth).linkIdentity({
      provider: input.provider,
      token: input.token,
      nonce: input.nonce,
    })).error,
  }));
  if (outcome.status === "committed") {
    return guestUpgradePath({
      sameUserId: true,
      stillAnonymous: outcome.session.user.is_anonymous === true,
    });
  }
  // No current identity, or a newer choice replaced it: drop the result, no error UI.
  if (outcome.status !== "error") return "failed";
  const error = outcome.error as LinkError;
  return guestUpgradePath({
    errorCode: error.code ?? null,
    errorMessage: error.message ?? null,
    sameUserId: true,
    stillAnonymous: true,
  });
}

export async function linkGuestEmail(email: string, password: string): Promise<GuestUpgradePath> {
  const outcome = await sameIdentityChange(async (client) => ({
    error: (await client.updateUser({ email, password })).error,
  }));
  if (outcome.status === "committed") {
    const user = outcome.session.user as { is_anonymous?: boolean; email?: string };
    return guestUpgradePath({
      sameUserId: true,
      stillAnonymous: user.is_anonymous !== false && !user.email,
    });
  }
  if (outcome.status !== "error") return "failed";
  const error = outcome.error as Error & LinkError;
  return guestUpgradePath({
    errorCode: error.code ?? null,
    errorMessage: error.message,
    sameUserId: false,
    stillAnonymous: true,
  });
}
