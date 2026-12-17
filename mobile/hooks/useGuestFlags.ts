import { useRemoteFlag } from "./useRemoteFlag";

/** Guest entry and cleanup flags (both default off). */
export function useGuestFlags(): { entryEnabled: boolean; cleanupEnabled: boolean } {
  return {
    entryEnabled: useRemoteFlag("guest_mode"),
    cleanupEnabled: useRemoteFlag("guest_cleanup"),
  };
}
