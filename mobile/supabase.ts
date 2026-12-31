import AsyncStorage from '@react-native-async-storage/async-storage';
import { AuthClient, createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';
import {
  ISOLATED_STORAGE_PREFIX,
  isolatedAuthClientOptions,
  SessionCoordinator,
  type LockManagerLike,
  type SyncStorageLike,
} from './utils/sessionCoordinator';

// Supabase configuration from environment variables
// Expo requires the EXPO_PUBLIC_ prefix for environment variables to be accessible in the app
// Create a .env file in the mobile directory with:
// EXPO_PUBLIC_SUPABASE_URL=your_supabase_url
// EXPO_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || SUPABASE_URL === 'YOUR_SUPABASE_URL' || !SUPABASE_ANON_KEY || SUPABASE_ANON_KEY === 'YOUR_SUPABASE_ANON_KEY') {
  throw new Error(
    'Missing Supabase credentials!\n\n' +
    'Please create a .env file in the mobile directory with:\n' +
    'EXPO_PUBLIC_SUPABASE_URL=your_supabase_url\n' +
    'EXPO_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key\n\n' +
    'Note: The EXPO_PUBLIC_ prefix is required for Expo to expose these variables.\n' +
    'Get these values from: Supabase Dashboard > Settings > API'
  );
}

/** Same key supabase-js derives by default, so existing sessions stay readable. */
export const AUTH_STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`;

type BrowserGlobals = {
  localStorage?: SyncStorageLike;
  sessionStorage?: SyncStorageLike;
  navigator?: { locks?: LockManagerLike };
};

function browserGlobal<K extends keyof BrowserGlobals>(key: K): BrowserGlobals[K] | null {
  if (Platform.OS !== 'web') return null;
  try {
    return (globalThis as BrowserGlobals)[key] ?? null;
  } catch {
    return null;
  }
}

const webStorage = browserGlobal('localStorage');
const webLocks = browserGlobal('navigator')?.locks ?? null;

/**
 * #818: the one owner of session choices. Web uses synchronous localStorage
 * (the same raw keys AsyncStorage uses on web) under a Web Lock; native uses
 * AsyncStorage under an in-process FIFO.
 */
export const sessionCoordinator = new SessionCoordinator({
  storageKey: AUTH_STORAGE_KEY,
  mode: webStorage ? 'web' : 'native',
  syncStorage: webStorage,
  asyncStorage: webStorage ? null : AsyncStorage,
  locks: webLocks,
  sessionStore: browserGlobal('sessionStorage'),
});

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storageKey: AUTH_STORAGE_KEY,
    // Fenced: writes for a replaced identity throw, confirmed sessions are never removed.
    storage: sessionCoordinator.storageAdapter(),
    // Refreshes are app-owned (refresh controller) so a pending choice never holds one.
    autoRefreshToken: false,
    persistSession: true,
    // OAuth callbacks are completed by AuthContext through the coordinator.
    detectSessionInUrl: false,
  },
});

/**
 * A non-persisting auth client for one sign-in attempt. It can never write
 * the primary auth keys; results commit through the coordinator.
 */
export function createIsolatedAuthClient(
  attemptId: string,
  seed?: Record<string, string>,
): InstanceType<typeof AuthClient> {
  const isolated = isolatedAuthClientOptions({
    url: `${SUPABASE_URL}/auth/v1`,
    anonKey: SUPABASE_ANON_KEY!,
    attemptId,
    seed,
  });
  return new AuthClient(isolated.options);
}

/** Seed for an isolated client that acts as the current identity (link, metadata). */
export function isolatedSeedFor(attemptId: string, sessionJson: string): Record<string, string> {
  return { [`${ISOLATED_STORAGE_PREFIX}${attemptId}`]: sessionJson };
}
