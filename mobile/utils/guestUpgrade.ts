import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Session } from "@supabase/supabase-js";
import {
  createIsolatedAuthClient,
  isolatedSeedFor,
  sessionCoordinator,
  supabase,
} from "../supabase";
import { fetchWithAuth } from "./api";
import { guestUpgradePath, type GuestUpgradePath } from "./guestMode";
import {
  GuestRecoveryUnavailableError,
  GuestReturnStaleError,
  GuestReturnTransientError,
  OAUTH_LEASE_MS,
  runFencedSignIn,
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
  const ticket = await sessionCoordinator.beginIntent({
    intent: "replace-recovery",
    expectedUserId: session.user.id,
  });
  let minted: MintResult;
  try {
    minted = await postGuestAccount({ action: "token" }) as MintResult;
  } catch (error) {
    await sessionCoordinator.cancelIntent(ticket);
    throw error;
  }
  const stashed: StashedGuestUpgrade = {
    guestUserId: session.user.id,
    refreshToken: session.refresh_token,
    token: minted.token,
    groupCount: minted.group_count ?? 0,
    expenseCount: minted.expense_count ?? 0,
  };
  const saved = await sessionCoordinator.commitStashIfCurrent(ticket, JSON.stringify(stashed));
  return saved ? stashed : null;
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

function isTransientAuthFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { name?: unknown; status?: unknown };
  if (record.name === "AuthRetryableFetchError") return true;
  if (record.name === "TypeError" || record.name === "AbortError") return true;
  return typeof record.status === "number" && (record.status === 0 || record.status >= 500);
}

async function stashStillIntact(stash: StashedGuestUpgrade): Promise<boolean> {
  try {
    const current = await readStashedGuestUpgrade();
    return !!current &&
      current.guestUserId === stash.guestUserId &&
      current.token === stash.token &&
      current.refreshToken === stash.refreshToken;
  } catch {
    return false;
  }
}

/**
 * Return to the saved guest. Commits only if no newer choice began meanwhile.
 * Throws GuestReturnStaleError (a newer choice won: abort silently),
 * GuestRecoveryUnavailableError (stash missing, invalid or for another user)
 * or GuestReturnTransientError (network trouble, stash verified intact).
 */
export async function restoreStashedGuestSession(stash: StashedGuestUpgrade): Promise<void> {
  if (!stash?.guestUserId || !stash.refreshToken || !stash.token) {
    throw new GuestRecoveryUnavailableError();
  }
  const outcome = await runFencedSignIn({
    coordinator: sessionCoordinator,
    intent: "guest-return",
    state: "guest-return",
    expectedUserId: stash.guestUserId,
    stashRef: stashRefOf(stash),
    createClient: (attemptId) => createIsolatedAuthClient(attemptId),
    run: async (client) => {
      const { data, error } = await client.refreshSession({ refresh_token: stash.refreshToken });
      return { session: (data?.session ?? null) as StoredSession | null, error: error ?? null };
    },
  });
  if (outcome.status === "committed") return;
  if (outcome.status !== "error") throw new GuestReturnStaleError();
  if (outcome.error instanceof GuestRecoveryUnavailableError) throw outcome.error;
  if (isTransientAuthFailure(outcome.error) && await stashStillIntact(stash)) {
    throw new GuestReturnTransientError(outcome.error);
  }
  throw new GuestRecoveryUnavailableError();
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

type SameIdentityScope = {
  userId: string;
  session: StoredSession;
  client: ReturnType<typeof createIsolatedAuthClient>;
  ticket: Awaited<ReturnType<typeof sessionCoordinator.beginIntent>>;
};

/** Open a link scope: a pending intent plus an isolated client acting as the current user. */
async function beginSameIdentityScope(): Promise<SameIdentityScope | null> {
  const session = await sessionCoordinator.readActiveSession();
  if (!session?.user?.id) return null;
  const ticket = await sessionCoordinator.beginIntent({
    intent: "link",
    expectedUserId: session.user.id,
  });
  const client = createIsolatedAuthClient(
    ticket.attemptId,
    isolatedSeedFor(ticket.attemptId, JSON.stringify(session)),
  );
  return { userId: session.user.id, session, client, ticket };
}

/** Commit the scope's result; null when a newer choice replaced this identity. */
async function commitSameIdentityScope(scope: SameIdentityScope): Promise<StoredSession | null> {
  const { data } = await scope.client.getSession();
  const next = (data?.session ?? null) as StoredSession | null;
  if (!next) {
    await sessionCoordinator.cancelIntent(scope.ticket);
    return null;
  }
  const committed = await sessionCoordinator.commitSameIdentityIfCurrent(
    scope.ticket,
    { userId: scope.userId, startingRefreshToken: scope.session.refresh_token ?? null },
    next,
    "link",
  );
  return committed.ok ? committed.session : null;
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
  const scope = await beginSameIdentityScope();
  // No current identity: nothing to link, no error UI.
  if (!scope) return "failed";
  const linked: { error: LinkError | null } = { error: null };
  try {
    linked.error = (await (scope.client as unknown as LinkAuth).linkIdentity({
      provider: input.provider,
      token: input.token,
      nonce: input.nonce,
    })).error;
  } catch (thrown) {
    await sessionCoordinator.cancelIntent(scope.ticket);
    throw thrown;
  }
  const error = linked.error;
  if (!error) {
    const committed = await commitSameIdentityScope(scope);
    // A newer choice replaced this identity: drop the result, no error UI.
    if (!committed) return "failed";
    return guestUpgradePath({
      sameUserId: true,
      stillAnonymous: committed.user.is_anonymous === true,
    });
  }
  await sessionCoordinator.cancelIntent(scope.ticket);
  return guestUpgradePath({
    errorCode: error.code ?? null,
    errorMessage: error.message ?? null,
    sameUserId: true,
    stillAnonymous: true,
  });
}

export async function linkGuestEmail(email: string, password: string): Promise<GuestUpgradePath> {
  const scope = await beginSameIdentityScope();
  if (!scope) return "failed";
  const updated: { error: Error | null } = { error: null };
  try {
    updated.error = (await scope.client.updateUser({ email, password })).error;
  } catch (thrown) {
    await sessionCoordinator.cancelIntent(scope.ticket);
    throw thrown;
  }
  const error = updated.error;
  if (!error) {
    const committed = await commitSameIdentityScope(scope);
    if (!committed) return "failed";
    const user = committed.user as { is_anonymous?: boolean; email?: string };
    return guestUpgradePath({
      sameUserId: true,
      stillAnonymous: user.is_anonymous !== false && !user.email,
    });
  }
  await sessionCoordinator.cancelIntent(scope.ticket);
  return guestUpgradePath({
    errorCode: (error as LinkError).code ?? null,
    errorMessage: error.message,
    sameUserId: false,
    stillAnonymous: true,
  });
}
