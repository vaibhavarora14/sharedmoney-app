import { useEffect, useState } from "react";
import {
  formatSignInBackoffLabel,
  signInBackoff,
  type SignInBackoffMethod,
} from "../utils/signInBackoff";

const METHODS: readonly SignInBackoffMethod[] = ["guest", "google", "apple"];
/** Re-render often enough that the m:ss label changes on each second. */
const TICK_MS = 250;

export type SignInBackoffView = {
  blocked: boolean;
  /** "Try again in 0:04" while waiting, otherwise null (use the normal label). */
  label: string | null;
};

function viewFor(method: SignInBackoffMethod): SignInBackoffView {
  const remaining = signInBackoff.remainingSeconds(method);
  return remaining > 0
    ? { blocked: true, label: formatSignInBackoffLabel(remaining) }
    : { blocked: false, label: null };
}

/**
 * Per-button sign-in wait for the auth screen (#804). State is read from the
 * app-wide in-memory tracker on every render; this hook only re-renders while
 * a wait is running. It never retries a sign-in.
 */
export function useSignInBackoff() {
  const [, setTick] = useState(0);

  useEffect(
    () => signInBackoff.subscribe(() => setTick((tick) => tick + 1)),
    [],
  );

  const views = {
    guest: viewFor("guest"),
    google: viewFor("google"),
    apple: viewFor("apple"),
  } satisfies Record<SignInBackoffMethod, SignInBackoffView>;
  const anyBlocked = METHODS.some((method) => views[method].blocked);

  useEffect(() => {
    if (!anyBlocked) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [anyBlocked]);

  return {
    ...views,
    recordResult: (method: SignInBackoffMethod, result: { error: unknown }) =>
      signInBackoff.recordResult(method, result),
    recordFailure: (method: SignInBackoffMethod) =>
      signInBackoff.recordFailure(method),
  };
}
