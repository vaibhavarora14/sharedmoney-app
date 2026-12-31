import { Platform } from "react-native";
import { useRemoteFlag } from "./useRemoteFlag";

/** Guest entry and cleanup flags (both default off). */
export function useGuestFlags(): { entryEnabled: boolean; cleanupEnabled: boolean } {
  const legacy = useRemoteFlag("guest_mode");
  const capable = useRemoteFlag("guest_entry_v2");
  // Preserve web entry during migration. Phones must never trust a cached
  // legacy answer. AuthScreen separately checks verification capability.
  return {
    entryEnabled: capable || (Platform.OS === "web" && legacy),
    cleanupEnabled: useRemoteFlag("guest_cleanup"),
  };
}
