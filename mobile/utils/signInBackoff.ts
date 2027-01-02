/**
 * Per-button wait after a failed sign-in start (#804 step 3).
 *
 * Applies to guest start (web), Continue with Google and Continue with Apple.
 * After each consecutive failure of one button, that button waits
 * 1, 2, 4, 8, 16, then 30 seconds. Nothing is retried automatically: when the
 * wait ends the button is simply tappable again. Counts live in memory only,
 * so reopening the app starts fresh; a successful sign-in resets them.
 *
 * Pure: no React Native imports, so Deno tests can run it.
 */
import { formatTryAgainCountdown } from "./phoneDisplay";
import { readSocialAuthKind } from "./socialAuth";

export type SignInBackoffMethod = "guest" | "google" | "apple";

export const SIGN_IN_BACKOFF_STEPS_SECONDS = [1, 2, 4, 8, 16, 30] as const;

/** Wait in seconds after `consecutiveFailures` failures in a row (0 for none). */
export function signInBackoffSeconds(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures < 1) return 0;
  const steps = SIGN_IN_BACKOFF_STEPS_SECONDS;
  const index = Math.min(Math.floor(consecutiveFailures), steps.length) - 1;
  return steps[index];
}

/** e.g. 4 → "Try again in 0:04" (same words as the app's other countdowns). */
export function formatSignInBackoffLabel(remainingSeconds: number): string {
  return formatTryAgainCountdown(remainingSeconds);
}

/**
 * True when a sign-in result should count as a failure. `null` covers both
 * success and a cancel (AuthContext.handleSocialAuthFailure returns
 * `{ error: null }` when the person closes the Google or Apple sheet). A
 * classified cancel error is ignored too, defensively.
 */
export function isSignInFailure(error: unknown): boolean {
  if (!error) return false;
  return readSocialAuthKind(error) !== "cancelled";
}

type Entry = { failures: number; blockedUntilMs: number };

export interface SignInBackoffTracker {
  /** Count a failure now and return the wait in seconds. */
  recordFailure(method: SignInBackoffMethod, minimumSeconds?: number): number;
  /** Count `result.error` only if it is a real failure. Returns the wait (0 if none). */
  recordResult(method: SignInBackoffMethod, result: { error: unknown }): number;
  /** Seconds left before `method` can be tapped again (0 when free). */
  remainingSeconds(method: SignInBackoffMethod): number;
  failureCount(method: SignInBackoffMethod): number;
  /** Forget all counts (successful sign-in). */
  reset(): void;
  /** Hear failures and resets. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export function createSignInBackoffTracker(
  now: () => number = () => Date.now(),
): SignInBackoffTracker {
  const entries = new Map<SignInBackoffMethod, Entry>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const tracker: SignInBackoffTracker = {
    recordFailure(method, minimumSeconds = 0) {
      const failures = (entries.get(method)?.failures ?? 0) + 1;
      const wait = Math.max(signInBackoffSeconds(failures), minimumSeconds);
      entries.set(method, { failures, blockedUntilMs: now() + wait * 1000 });
      notify();
      return wait;
    },
    recordResult(method, result) {
      if (!isSignInFailure(result?.error)) return 0;
      const delay = method === "guest" ? (result.error as { retryAfterSeconds?: number }).retryAfterSeconds : undefined;
      return tracker.recordFailure(method, delay && Number.isSafeInteger(delay) && delay > 0 ? delay : 0);
    },
    remainingSeconds(method) {
      const entry = entries.get(method);
      if (!entry) return 0;
      const leftMs = entry.blockedUntilMs - now();
      return leftMs > 0 ? Math.ceil(leftMs / 1000) : 0;
    },
    failureCount(method) {
      return entries.get(method)?.failures ?? 0;
    },
    reset() {
      entries.clear();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return tracker;
}

/** App-wide, in-memory tracker (survives auth screen remounts, not app restarts). */
export const signInBackoff = createSignInBackoffTracker();
