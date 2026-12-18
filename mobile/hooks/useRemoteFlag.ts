import { useEffect, useState } from "react";
import { remoteFlagStore } from "../utils/remoteFlagClient";
import {
  getRemoteFlagUserId,
  remoteFlagOverride,
  remoteFlagState,
  resolveRemoteFlag,
  subscribeRemoteFlagUserId,
  type RemoteFlagKey,
  type RemoteFlagState,
} from "../utils/remoteFlags";

/** The signed-in account flags are asked for; re-renders when it changes. */
function useFlagUserId(): string | null {
  const [userId, setUserId] = useState<string | null>(getRemoteFlagUserId());
  useEffect(() => {
    const sync = () => setUserId(getRemoteFlagUserId());
    sync();
    return subscribeRemoteFlagUserId(sync);
  }, []);
  return userId;
}

/** Re-render when the flag store decides an account's values or loads saved ones. */
function useStoreVersion(userId: string | null): void {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const unsubscribe = remoteFlagStore.subscribe(() => setVersion((v) => v + 1));
    // Catch anything the store decided between the first render and subscribing.
    setVersion((v) => v + 1);
    remoteFlagStore.ensure(userId);
    return unsubscribe;
  }, [userId]);
}

/**
 * A PostHog boolean flag with an `EXPO_PUBLIC_*` override. Uses this
 * account's saved answer at once when there is one; otherwise off until the
 * answer arrives or the short wait runs out. Fixed for the rest of the
 * session once decided, so screens never swap layouts.
 */
export function useRemoteFlag(key: RemoteFlagKey): boolean {
  const envOverride = remoteFlagOverride(key);
  const userId = useFlagUserId();
  useStoreVersion(userId);
  const snapshot = remoteFlagStore.snapshot(userId);
  return resolveRemoteFlag({ envOverride, remoteEnabled: snapshot.values[key] === true });
}

/**
 * Like `useRemoteFlag`, plus whether the answer is known. Use it where a step
 * must wait for the flag (for example a join link). Known at once with an env
 * override or a saved answer; otherwise when PostHog answers or fails, or
 * after `REMOTE_FLAG_WAIT_MS`, when it counts as off.
 */
export function useRemoteFlagState(key: RemoteFlagKey): RemoteFlagState {
  const envOverride = remoteFlagOverride(key);
  const userId = useFlagUserId();
  useStoreVersion(userId);
  const snapshot = remoteFlagStore.snapshot(userId);
  return remoteFlagState({
    envOverride,
    remoteEnabled: snapshot.ready ? snapshot.values[key] === true : null,
    waitedOut: false,
  });
}

/**
 * Startup gate for the app shell. `ready` is true once the flags for
 * `sessionUserId` are decided (saved answer, PostHog answer, or the wait ran
 * out); it stays false while the flag account still differs from the
 * session's, so account B never sees account A's values.
 * `predictedPeopleHome` picks the loading screen before that: the saved
 * People home answer for this account (or, before sign-in is known, for
 * whoever used the app last); null when nothing is saved.
 */
export function useRemoteFlagsBoot(sessionUserId: string | null): {
  ready: boolean;
  predictedPeopleHome: boolean | null;
} {
  const userId = useFlagUserId();
  useStoreVersion(userId);
  const ready = userId === sessionUserId && remoteFlagStore.snapshot(userId).ready;
  const saved = sessionUserId
    ? remoteFlagStore.savedValue(sessionUserId, "people_home")
    : remoteFlagStore.predicted("people_home");
  return { ready, predictedPeopleHome: remoteFlagOverride("people_home") ?? saved };
}
