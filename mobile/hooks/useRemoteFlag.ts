import { useEffect, useState } from "react";
import { evaluateRemoteFlag } from "../utils/remoteFlagClient";
import { remoteFlagOverride, resolveRemoteFlag, type RemoteFlagKey } from "../utils/remoteFlags";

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
