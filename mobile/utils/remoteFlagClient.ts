import AsyncStorage from "@react-native-async-storage/async-storage";
import { isSeedAuthUserId } from "./posthogIdentity";
import {
  fetchRemoteFlag,
  getRemoteFlagUserId,
  resolveFlagDistinctId,
  type RemoteFlagKey,
} from "./remoteFlags";

// Kept from the guest flag so signed-out installs keep the same PostHog bucket.
const FLAG_ID_KEY = "sharedmoney.guestFlagDistinctId";

async function installId(): Promise<string> {
  const existing = await AsyncStorage.getItem(FLAG_ID_KEY);
  if (existing) return existing;
  const created = `guest-flag-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  await AsyncStorage.setItem(FLAG_ID_KEY, created);
  return created;
}

/**
 * PostHog boolean flag for the signed-in account (or this install when
 * signed out). Missing key, network, or flag evaluates to false.
 */
export function evaluateRemoteFlag(key: RemoteFlagKey, userId: string | null = getRemoteFlagUserId()): Promise<boolean> {
  return fetchRemoteFlag(key, {
    fetchImpl: (url, init) => fetch(url, init),
    distinctId: () => resolveFlagDistinctId({ userId, isSeedUserId: isSeedAuthUserId, installId }),
  });
}
