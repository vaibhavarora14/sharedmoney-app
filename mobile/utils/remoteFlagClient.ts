import AsyncStorage from "@react-native-async-storage/async-storage";
import { fetchRemoteFlag, type RemoteFlagKey } from "./remoteFlags";

// Kept from the guest flag so existing installs keep the same PostHog bucket.
const FLAG_ID_KEY = "sharedmoney.guestFlagDistinctId";

async function distinctId(): Promise<string> {
  const existing = await AsyncStorage.getItem(FLAG_ID_KEY);
  if (existing) return existing;
  const created = `guest-flag-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  await AsyncStorage.setItem(FLAG_ID_KEY, created);
  return created;
}

/**
 * PostHog boolean flag. Missing key, network, or flag evaluates to false.
 */
export function evaluateRemoteFlag(key: RemoteFlagKey): Promise<boolean> {
  return fetchRemoteFlag(key, { fetchImpl: (url, init) => fetch(url, init), distinctId });
}
