import { isAuthSessionMissingError } from "./authErrors";
import type { PushTokenCleanupResult } from "./pushTokenCleanup";

export type LogoutFailureStage = "push-cleanup" | "local-sign-out";

export type LocalLogoutResult = {
  cleanupResult?: PushTokenCleanupResult;
  failureStages: LogoutFailureStage[];
};

export type LocalLogoutDependencies = {
  cleanupPushToken: () => Promise<PushTokenCleanupResult>;
  signOut: (options: {
    scope: "local";
  }) => Promise<{ error: unknown | null }>;
  clearAuthState: () => void;
  /**
   * #818: persist the signed-out choice before push cleanup. When given, the
   * trailing local sign-out and state clear run only while that tombstone is
   * still the latest choice, so a newer sign-in made meanwhile survives.
   */
  commitTombstone?: () => Promise<{ epoch: number }>;
  isTombstoneCurrent?: (epoch: number) => Promise<boolean>;
};

export async function performLocalLogout(
  dependencies: LocalLogoutDependencies,
): Promise<LocalLogoutResult> {
  const failureStages: LogoutFailureStage[] = [];
  let cleanupResult: PushTokenCleanupResult | undefined;
  let tombstoneEpoch: number | null = null;

  if (dependencies.commitTombstone) {
    try {
      tombstoneEpoch = (await dependencies.commitTombstone()).epoch;
    } catch {
      // Storage unavailable: fall back to the unscoped local sign-out below.
      tombstoneEpoch = null;
    }
  }

  try {
    cleanupResult = await dependencies.cleanupPushToken();
  } catch {
    failureStages.push("push-cleanup");
  }

  if (tombstoneEpoch !== null && dependencies.isTombstoneCurrent) {
    let current = false;
    try {
      current = await dependencies.isTombstoneCurrent(tombstoneEpoch);
    } catch {
      current = false;
    }
    if (!current) {
      // A newer choice replaced this sign-out while cleanup ran: leave it be.
      return { cleanupResult, failureStages };
    }
  }

  try {
    const { error } = await dependencies.signOut({ scope: "local" });
    if (error && !isAuthSessionMissingError(error)) {
      failureStages.push("local-sign-out");
    }
  } catch (error) {
    if (!isAuthSessionMissingError(error)) {
      failureStages.push("local-sign-out");
    }
  } finally {
    dependencies.clearAuthState();
  }

  return { cleanupResult, failureStages };
}
