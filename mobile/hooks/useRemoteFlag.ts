import { useEffect, useState } from "react";
import { evaluateRemoteFlag } from "../utils/remoteFlagClient";
import {
  getRemoteFlagUserId,
  REMOTE_FLAG_WAIT_MS,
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

/**
 * A PostHog boolean flag with an `EXPO_PUBLIC_*` override. Off until the
 * remote answer arrives, and off on any failure. With an override set, no
 * request is made.
 */
export function useRemoteFlag(key: RemoteFlagKey): boolean {
  const envOverride = remoteFlagOverride(key);
  const userId = useFlagUserId();
  const [remote, setRemote] = useState<{ key: RemoteFlagKey; userId: string | null; enabled: boolean } | null>(null);

  useEffect(() => {
    if (envOverride !== null) return;
    let cancelled = false;
    void evaluateRemoteFlag(key, userId).then((enabled) => {
      if (!cancelled) setRemote({ key, userId, enabled });
    });
    return () => {
      cancelled = true;
    };
  }, [key, envOverride, userId]);

  return resolveRemoteFlag({
    envOverride,
    remoteEnabled: remote?.key === key && remote.userId === userId && remote.enabled,
  });
}

/**
 * Like `useRemoteFlag`, plus whether the answer is known. Use it where a step
 * must wait for the flag (for example a join link). Known at once with an env
 * override; otherwise when PostHog answers or fails, or after
 * `REMOTE_FLAG_WAIT_MS`, when it counts as off.
 */
export function useRemoteFlagState(key: RemoteFlagKey): RemoteFlagState {
  const envOverride = remoteFlagOverride(key);
  const userId = useFlagUserId();
  const [remote, setRemote] = useState<{ key: RemoteFlagKey; userId: string | null; enabled: boolean } | null>(null);
  const [waitedOut, setWaitedOut] = useState<{ key: RemoteFlagKey; userId: string | null } | null>(null);

  useEffect(() => {
    if (envOverride !== null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setWaitedOut({ key, userId });
    }, REMOTE_FLAG_WAIT_MS);
    const settle = (enabled: boolean) => {
      clearTimeout(timer);
      if (!cancelled) setRemote({ key, userId, enabled });
    };
    evaluateRemoteFlag(key, userId).then(settle, () => settle(false));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, envOverride, userId]);

  return remoteFlagState({
    envOverride,
    remoteEnabled: remote?.key === key && remote.userId === userId ? remote.enabled : null,
    waitedOut: waitedOut?.key === key && waitedOut.userId === userId,
  });
}
