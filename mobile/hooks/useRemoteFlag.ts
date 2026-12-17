import { useEffect, useState } from "react";
import { evaluateRemoteFlag } from "../utils/remoteFlagClient";
import {
  REMOTE_FLAG_WAIT_MS,
  remoteFlagOverride,
  remoteFlagState,
  resolveRemoteFlag,
  type RemoteFlagKey,
  type RemoteFlagState,
} from "../utils/remoteFlags";

/**
 * A PostHog boolean flag with an `EXPO_PUBLIC_*` override. Off until the
 * remote answer arrives, and off on any failure. With an override set, no
 * request is made.
 */
export function useRemoteFlag(key: RemoteFlagKey): boolean {
  const envOverride = remoteFlagOverride(key);
  const [remote, setRemote] = useState<{ key: RemoteFlagKey; enabled: boolean } | null>(null);

  useEffect(() => {
    if (envOverride !== null) return;
    let cancelled = false;
    void evaluateRemoteFlag(key).then((enabled) => {
      if (!cancelled) setRemote({ key, enabled });
    });
    return () => {
      cancelled = true;
    };
  }, [key, envOverride]);

  return resolveRemoteFlag({
    envOverride,
    remoteEnabled: remote?.key === key && remote.enabled,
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
  const [remote, setRemote] = useState<{ key: RemoteFlagKey; enabled: boolean } | null>(null);
  const [waitedOut, setWaitedOut] = useState<RemoteFlagKey | null>(null);

  useEffect(() => {
    if (envOverride !== null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setWaitedOut(key);
    }, REMOTE_FLAG_WAIT_MS);
    const settle = (enabled: boolean) => {
      clearTimeout(timer);
      if (!cancelled) setRemote({ key, enabled });
    };
    evaluateRemoteFlag(key).then(settle, () => settle(false));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, envOverride]);

  return remoteFlagState({
    envOverride,
    remoteEnabled: remote?.key === key ? remote.enabled : null,
    waitedOut: waitedOut === key,
  });
}
