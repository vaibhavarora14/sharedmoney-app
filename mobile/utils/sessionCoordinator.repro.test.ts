/**
 * #818 reproduction tests. Written against unchanged main first: each case
 * runs the real code path (real auth-js client, real shell scripts, real
 * logout/401 helpers) and fails there for the real reason. When the
 * coordinator module exists the same cases run through it and must pass.
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { AuthClient } from "@supabase/supabase-js";
import { performLocalLogout } from "./logoutFlow.ts";
import { handleUnauthorizedResponse } from "./authenticatedFetchPolicy.ts";
import { shouldApplyAuthEvent } from "./authSessionRecovery.ts";
import {
  rememberWebProfileLabel,
  webProfileShellHeadScript,
  webProfileShellNameScript,
} from "./webProfileShell.ts";
import { webAuthShellBootstrapScript } from "./webAuthShell.ts";
import { webJoinShellHeadScript } from "./webJoinShell.ts";
import {
  ANON_KEY,
  AUTH_URL,
  FakeAuthServer,
  fakeDocument,
  fakeSession,
  fakeUser,
  journalValue,
  MemoryStorage,
  runShellScript,
  STORAGE_KEY,
  tick,
} from "./sessionCoordinatorHarness.test.ts";

// deno-lint-ignore no-explicit-any
type AnyModule = any;
type Client = InstanceType<typeof AuthClient>;
const coord: AnyModule = await import("./sessionCoordinator.ts").catch(() => null);

const JOIN_PATH = "/app/join/" + "a".repeat(64);
const PROFILE_PATH = "/app/profile";

function primaryClient(server: FakeAuthServer, storage: unknown) {
  return new AuthClient({
    url: AUTH_URL,
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
    storageKey: STORAGE_KEY,
    // deno-lint-ignore no-explicit-any
    storage: storage as any,
    persistSession: true,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    fetch: server.fetch,
  });
}

function storedUserId(storage: MemoryStorage): string | null {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return null;
  return (JSON.parse(raw) as { user?: { id?: string } }).user?.id ?? null;
}

Deno.test("B2 repro: a late guest start in tab A never overwrites tab B's newer sign-in", async () => {
  const server = new FakeAuthServer();
  server.addUser(fakeUser("user-B"));
  const guest = server.addUser(fakeUser("guest-A", { anonymous: true }));
  const guestTokens = server.issue(guest.id);
  const shared = new MemoryStorage();
  const releaseGuestUser = server.gate(/^GET \/user$/);

  if (coord) {
    const tabA = new coord.SessionCoordinator({ storageKey: STORAGE_KEY, mode: "web", syncStorage: shared, runtimeOrigin: "tab-A" });
    const tabB = new coord.SessionCoordinator({ storageKey: STORAGE_KEY, mode: "web", syncStorage: shared, runtimeOrigin: "tab-B" });
    await tabA.adoptIfMissing();
    const isolated = (id: string) => {
      const iso = coord.isolatedAuthClientOptions({ url: AUTH_URL, anonKey: ANON_KEY, attemptId: id, fetch: server.fetch });
      return new AuthClient(iso.options);
    };
    const guestRun = coord.runFencedSignIn({
      coordinator: tabA, intent: "guest-start", state: "guest-start", createClient: isolated,
      run: async (client: Client) => {
        const { data, error } = await client.setSession(guestTokens);
        return { session: data.session, error };
      },
    });
    await tick(5);
    const signIn = await coord.runFencedSignIn({
      coordinator: tabB, intent: "signed-in", state: "signed-in", createClient: isolated,
      run: async (client: Client) => {
        const { data, error } = await client.signInWithPassword({ email: "user-B@example.invalid", password: "x" });
        return { session: data.session, error };
      },
    });
    assertEquals(signIn.status, "committed");
    releaseGuestUser();
    const late = await guestRun;
    assertEquals(late.status, "stale");
  } else {
    const tabA = primaryClient(server, shared);
    const tabB = primaryClient(server, shared);
    const guestRun = tabA.setSession(guestTokens);
    await tick(5);
    await tabB.signInWithPassword({ email: "user-B@example.invalid", password: "x" });
    releaseGuestUser();
    await guestRun;
  }
  assertEquals(storedUserId(shared), "user-B");
});

Deno.test("C4 repro: sign-out's trailing local clear never removes a newer sign-in", async () => {
  const shared = new MemoryStorage();
  shared.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
  let journalEpoch = 1;
  let journalState = "signed-in";
  let signOutCalls = 0;
  let releaseCleanup!: () => void;
  const cleanupGate = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });
  const logout = performLocalLogout({
    cleanupPushToken: async () => {
      await cleanupGate;
      return { status: "skipped" } as never;
    },
    signOut: async () => {
      signOutCalls += 1;
      shared.removeItem(STORAGE_KEY);
      return { error: null };
    },
    clearAuthState: () => undefined,
    commitTombstone: async () => {
      journalEpoch += 1;
      journalState = "signed-out";
      return { epoch: journalEpoch };
    },
    isTombstoneCurrent: async (epoch: number) => journalState === "signed-out" && journalEpoch === epoch,
  } as never);
  await tick(1);
  // Another tab signs in as user-B while push cleanup is still running.
  journalEpoch += 1;
  journalState = "signed-in";
  shared.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-B"))));
  releaseCleanup();
  await logout;
  assertEquals(signOutCalls, 0);
  assertEquals(storedUserId(shared), "user-B");
});

async function guardFor(identityUserId: string, sentToken: string, storage: MemoryStorage, journal: string) {
  if (!coord) return async () => false;
  storage.setItem(coord.SESSION_JOURNAL_KEY, journal);
  const c = new coord.SessionCoordinator({ storageKey: STORAGE_KEY, mode: "web", syncStorage: storage });
  return async () => (await c.commitSignOutIfCurrent({ identity: { userId: identityUserId, epoch: 1 }, sentAccessToken: sentToken })).ok;
}

Deno.test("E3 repro: a late 401 from user-A never signs out user-B", async () => {
  const storage = new MemoryStorage();
  const b = fakeSession(fakeUser("user-B"));
  storage.setItem(STORAGE_KEY, JSON.stringify(b));
  const guard = await guardFor("user-A", "token-of-A", storage, journalValue({ state: "signed-in", userId: "user-B", epoch: 2 }));
  let signOutCalls = 0;
  const call = (handleUnauthorizedResponse as unknown as (...args: unknown[]) => Promise<never>)(
    "sign-out-local",
    async () => {
      signOutCalls += 1;
      storage.removeItem(STORAGE_KEY);
      return { error: null };
    },
    guard,
  );
  let message = "";
  try {
    await call;
  } catch (error) {
    message = (error as Error).message;
  }
  assertEquals(message, "Unauthorized");
  assertEquals(signOutCalls, 0);
  assertEquals(storedUserId(storage), "user-B");
});

Deno.test("D5(iii) repro: a 401 for a token the client already rotated does not sign out", async () => {
  const storage = new MemoryStorage();
  const rotated = fakeSession(fakeUser("user-A"));
  storage.setItem(STORAGE_KEY, JSON.stringify(rotated));
  const guard = await guardFor("user-A", "access-before-rotation", storage, journalValue({ state: "signed-in", userId: "user-A", epoch: 1 }));
  let signOutCalls = 0;
  try {
    await (handleUnauthorizedResponse as unknown as (...args: unknown[]) => Promise<never>)(
      "sign-out-local",
      async () => {
        signOutCalls += 1;
        return { error: null };
      },
      guard,
    );
  } catch {
    // expected Unauthorized
  }
  assertEquals(signOutCalls, 0);
});

function profileStorage(label: string | null) {
  const storage = new MemoryStorage();
  storage.setItem("sharedmoney.sessionCoordinator", journalValue({ state: "signed-in", userId: "user-B", epoch: 3 }));
  storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-B", { name: "Name B" }))));
  if (label !== null) storage.setItem("sharedmoney.profileLabel", label);
  return storage;
}

function paintProfileName(storage: MemoryStorage): string {
  const document = fakeDocument();
  runShellScript(webProfileShellHeadScript(), { pathname: PROFILE_PATH, storage, document });
  runShellScript(webProfileShellNameScript(), { pathname: PROFILE_PATH, storage, document });
  return document.element("sm-profile-name").textContent;
}

Deno.test("E2(e) repro: the profile shell never paints user-A's saved label for confirmed user-B", () => {
  assertEquals(paintProfileName(profileStorage("Name A")), "Name B");
  assertEquals(paintProfileName(profileStorage(JSON.stringify({ v: 1, userId: "user-A", label: "Name A" }))), "Name B");
});

Deno.test("E2(e) repro: a late profile fetch for user-A never writes the label while user-B is confirmed", async () => {
  const storage = profileStorage(null);
  const scope = globalThis as { localStorage?: unknown };
  const previous = scope.localStorage;
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  try {
    await (rememberWebProfileLabel as unknown as (name: string, userId: string) => unknown)("Name A", "user-A");
    await tick(1);
  } finally {
    Object.defineProperty(globalThis, "localStorage", { value: previous, configurable: true, writable: true });
  }
  assertEquals(storage.getItem("sharedmoney.profileLabel"), null);
});

function shellAttrs(storage: MemoryStorage) {
  const auth = fakeDocument();
  runShellScript(webAuthShellBootstrapScript(), { pathname: "/app", storage, document: auth });
  const profile = fakeDocument();
  runShellScript(webProfileShellHeadScript(), { pathname: PROFILE_PATH, storage, document: profile });
  const join = fakeDocument();
  runShellScript(webJoinShellHeadScript(), { pathname: JOIN_PATH, storage, document: join });
  return {
    auth: auth.attrs.get("data-sm-auth-shell"),
    profile: profile.attrs.get("data-sm-profile-shell"),
    join: join.attrs.get("data-sm-join-shell"),
  };
}

Deno.test("E2(a) repro: leftover auth keys under a signed-out tombstone paint the signed-out shells", () => {
  const storage = new MemoryStorage();
  storage.setItem("sharedmoney.sessionCoordinator", journalValue({ state: "signed-out", userId: null, epoch: 4 }));
  storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
  assertEquals(shellAttrs(storage), { auth: "1", profile: "0", join: "1" });
});

Deno.test("E2(b) repro: a corrupt journal withholds the session in the shells", () => {
  const storage = new MemoryStorage();
  storage.setItem("sharedmoney.sessionCoordinator", "{not json");
  storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
  assertEquals(shellAttrs(storage), { auth: "1", profile: "0", join: "1" });
});

Deno.test("D3 repro: a stale SIGNED_IN for user-A after user-B is ignored", () => {
  const storage = profileStorage(null);
  const decision = coord
    ? coord.decideAuthEvent(
      coord.decideSessionView([
        { key: coord.SESSION_JOURNAL_KEY, value: storage.getItem(coord.SESSION_JOURNAL_KEY) },
        { key: STORAGE_KEY, value: storage.getItem(STORAGE_KEY) },
      ]),
      "user-A",
      "SIGNED_IN",
    )
    : shouldApplyAuthEvent("SIGNED_IN", { user: { id: "user-A" } }, true) ? "apply-view" : "ignore";
  assert(decision === "ignore", `stale SIGNED_IN was ${decision}`);
});
