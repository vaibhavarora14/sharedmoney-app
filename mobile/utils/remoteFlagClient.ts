import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { isSeedAuthUserId } from "./posthogIdentity";
import { createRemoteFlagStore } from "./remoteFlagStore";
import { fetchRemoteFlags, REMOTE_FLAG_WAIT_MS, resolveFlagDistinctId } from "./remoteFlags";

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
 * The app's PostHog flags: one `/flags` request per account (the signed-in
 * account, or this install when signed out), saved on the device and used at
 * once on the next launch. Missing key, network, or flag means off.
 */
export const remoteFlagStore = createRemoteFlagStore({
  storage: AsyncStorage,
  fetchFlags: (userId) =>
    fetchRemoteFlags({
      fetchImpl: (url, init) => fetch(url, init),
      distinctId: () => resolveFlagDistinctId({ userId, isSeedUserId: isSeedAuthUserId, installId }),
      platform: Platform.OS,
    }),
  waitMs: REMOTE_FLAG_WAIT_MS,
});

// Read saved answers as early as possible so the first frames can use them.
void remoteFlagStore.hydrate();
