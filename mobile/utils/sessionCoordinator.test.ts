/**
 * #818 session coordinator: scenario tests. Each test name starts with its
 * scenario ID from the reviewed spec. Synthetic data only: fake ids, fake
 * JWT-shaped strings, a stubbed auth server and in-memory storage. The real
 * @supabase/auth-js client runs against the stub (zero provider calls).
 *
 * Modules that import react-native (supabase.ts, guestUpgrade.ts,
 * AuthContext, api.ts, useDeleteAccount) cannot load under Deno. Their
 * decision logic lives in sessionCoordinator.ts (`primaryAuthOptions`,
 * `returnToStashedGuest`, `replaceRecoveryStash`, `runSameIdentityChange`,
 * `finishAccountDeletion`, `settleAuthenticatedResponse`, `startGuestChoice`,
 * `logUnlessSuperseded`) and logoutFlow.ts, and both the modules and these
 * tests call those same functions. The few remaining sequences
 * (GuestSessionHost's trailing stash clears, React effect wiring) are listed
 * with reasons in the evidence scenario map.
 */
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { AuthClient } from "@supabase/supabase-js";
import { QueryClient } from "@tanstack/query-core";
import * as C from "./sessionCoordinator.ts";
import { performLocalLogout } from "./logoutFlow.ts";
import { handleUnauthorizedResponse } from "./authenticatedFetchPolicy.ts";
import { isFatalRefreshFailure } from "./authSessionRecovery.ts";
import {
  injectWebAuthShell,
  shouldPaintWebAuthShell,
  webAuthShellBootstrapScript,
} from "./webAuthShell.ts";
import {
  injectWebProfileShell,
  shouldPaintWebProfileShell,
  webProfileShellHeadScript,
  webProfileShellNameScript,
} from "./webProfileShell.ts";
import { injectWebJoinShell, shouldPaintWebJoinShell, webJoinShellHeadScript } from "./webJoinShell.ts";
import {
  ANON_KEY,
  AUTH_URL,
  DelayedAsyncStorage,
  EXPO_INDEX,
  FakeAuthServer,
  fakeDocument,
  fakeJwt,
  fakeSession,
  fakeUser,
  FakeLocks,
  journalValue,
  MemoryStorage,
  nowSeconds,
  runShellScript,
  sha256,
  STORAGE_KEY,
  stripScripts,
  tick,
} from "./sessionCoordinatorHarness.test.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
type Client = InstanceType<typeof AuthClient>;
type Mode = "web-locks" | "web-nolocks" | "native";

const MODES: Mode[] = ["web-locks", "web-nolocks", "native"];
const JOIN_PATH = "/app/join/" + "a".repeat(64);
const PROFILE_PATH = "/app/profile";

// ---------------------------------------------------------------------------
// World: one shared storage (localStorage or AsyncStorage), one stub server,
// tabs (web) or the app process (native).

interface Tab {
  world: World;
  origin: string;
  coord: C.SessionCoordinator;
  primary: Client;
  /** User ids the serialized AuthContext gate applied, in order. */
  applied: Array<string | null>;
  gate: C.SessionGate;
  sessionStore: MemoryStorage;
}

interface World {
  mode: Mode;
  server: FakeAuthServer;
  storage: MemoryStorage;
  locks: FakeLocks;
  tabs: Tab[];
}

function makeWorld(mode: Mode): World {
  return { mode, server: new FakeAuthServer(), storage: new MemoryStorage(), locks: new FakeLocks(), tabs: [] };
}

function makeCoordinator(w: World, origin: string, sessionStore: MemoryStorage, now?: () => number) {
  return new C.SessionCoordinator({
    storageKey: STORAGE_KEY,
    mode: w.mode === "native" ? "native" : "web",
    syncStorage: w.mode === "native" ? null : w.storage,
    asyncStorage: w.mode === "native" ? new DelayedAsyncStorage(w.storage, 0) : null,
    locks: w.mode === "web-locks" ? w.locks : null,
    sessionStore,
    runtimeOrigin: origin,
    now,
  });
}

async function openTab(w: World, origin: string, sessionStore = new MemoryStorage(), now?: () => number): Promise<Tab> {
  const coord = makeCoordinator(w, origin, sessionStore, now);
  // The same auth options supabase.ts gives the primary client.
  const options = C.primaryAuthOptions(coord);
  const primary = new AuthClient({
    url: AUTH_URL,
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
    ...options,
    storage: options.storage as Any,
    fetch: w.server.fetch,
  });
  await primary.initialize();
  const applied: Array<string | null> = [];
  const gate = C.createSessionGate({
    coordinator: coord,
    apply: (session) => applied.push(session ? session.user.id : null),
  });
  coord.subscribe(() => void gate.run());
  await coord.adoptIfMissing();
  const tab: Tab = { world: w, origin, coord, primary, applied, gate, sessionStore };
  w.tabs.push(tab);
  return tab;
}

/** Deliver a storage change to every tab (the browser `storage` event). */
async function broadcast(w: World) {
  await tick(2);
  for (const tab of w.tabs) await tab.coord.notifyExternalChange();
  for (const tab of w.tabs) await tab.gate.run();
}

function isolated(w: World, fetchImpl: typeof fetch = w.server.fetch) {
  return (attemptId: string) =>
    new AuthClient(C.isolatedAuthClientOptions({ url: AUTH_URL, anonKey: ANON_KEY, attemptId, fetch: fetchImpl }).options);
}

function journalOf(w: World): C.SessionJournal {
  const read = C.parseJournal(w.storage.getItem(C.SESSION_JOURNAL_KEY));
  assert(read.status === "ok", `journal ${read.status}`);
  return read.journal;
}

function storedUser(w: World): string | null {
  return C.parseStoredSession(w.storage.getItem(STORAGE_KEY))?.user.id ?? null;
}

async function until(predicate: () => boolean, label: string, ms = 3000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${label}`);
    await tick(1);
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// ---------------------------------------------------------------------------
// Flow mirrors (the real modules import react-native)

function signInAs(tab: Tab, userId: string) {
  return C.runFencedSignIn({
    coordinator: tab.coord,
    intent: "signed-in",
    state: "signed-in",
    createClient: isolated(tab.world),
    run: async (client: Client) => {
      const { data, error } = await client.signInWithPassword({ email: `${userId}@example.invalid`, password: "x" });
      return { session: data.session as Any, error };
    },
  });
}

/**
 * Guest start (AuthContext.signInAnonymously): the shared `startGuestChoice`
 * (local pre-check first, then the new guest). `run` stands in for the
 * existing captcha + server start: the server creates a new guest.
 */
async function startGuest(tab: Tab, newGuestId: string, onRun?: () => void) {
  const outcome = await C.startGuestChoice({
    coordinator: tab.coord,
    createClient: isolated(tab.world),
    run: async (client: Client) => {
      onRun?.();
      const user = tab.world.server.users.get(newGuestId) ??
        tab.world.server.addUser(fakeUser(newGuestId, { anonymous: true }));
      const { data, error } = await client.setSession(tab.world.server.issue(user.id));
      return { session: data.session as Any, error };
    },
  });
  if (outcome.status === "adopted") return { status: "adopted" as const, userId: outcome.session.user.id };
  if (outcome.status === "registered") return { status: "failed-closed" as const, userId: null };
  return { status: outcome.status, userId: outcome.status === "committed" ? outcome.session.user.id : null };
}

interface Stash {
  guestUserId: string;
  refreshToken: string;
  token: string;
  groupCount: number;
  expenseCount: number;
}

function seedStash(w: World, guestId: string, token: string): Stash {
  if (!w.server.users.has(guestId)) w.server.addUser(fakeUser(guestId, { anonymous: true }));
  const session = w.server.issue(guestId);
  const stash = { guestUserId: guestId, refreshToken: session.refresh_token, token, groupCount: 1, expenseCount: 2 };
  w.storage.setItem(C.GUEST_STASH_KEY, JSON.stringify(stash));
  return stash;
}

function refOf(stash: Stash): C.StashRef {
  return { guestUserId: stash.guestUserId, token: stash.token };
}

/**
 * guestUpgrade.restoreStashedGuestSession: the same shared
 * `returnToStashedGuest` (including the matching-stash clear after a commit).
 * Hooks pause at the spec's stages.
 */
async function guestReturn(
  tab: Tab,
  stash: Stash,
  hooks: {
    afterSave?: () => Promise<void>;
    beforeCommit?: () => Promise<void>;
    afterCommit?: () => Promise<void>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<void> {
  await C.returnToStashedGuest({
    coordinator: tab.coord,
    stash,
    createClient: isolated(tab.world, hooks.fetchImpl),
    refresh: async (client: Client, refreshToken: string) => {
      await hooks.afterSave?.();
      const { data, error } = await client.refreshSession({ refresh_token: refreshToken });
      if (error) return { session: null, error };
      await hooks.beforeCommit?.();
      return { session: data.session as Any, error: null };
    },
    readStash: async () => tab.world.storage.getItem(C.GUEST_STASH_KEY),
    afterCommit: hooks.afterCommit,
  });
}

/** guestUpgrade.mintAndStashGuestUpgrade (shared `replaceRecoveryStash`) with a synthetic minted token. */
async function replaceStash(tab: Tab, token: string) {
  const session = await tab.coord.readActiveSession();
  assert(session, "replace needs an active session");
  const saved = await C.replaceRecoveryStash({
    coordinator: tab.coord,
    session,
    mint: async () => ({ token, group_count: 0, expense_count: 0 }),
  });
  return saved !== null;
}

/** Mirror of AuthContext.signOut through logoutFlow. */
async function logout(tab: Tab, cleanupGate?: Promise<void>) {
  return await performLocalLogout({
    cleanupPushToken: async () => {
      await cleanupGate;
      return { status: "skipped" } as Any;
    },
    signOut: (options) => tab.primary.signOut(options),
    clearAuthState: () => undefined,
    commitTombstone: () => tab.coord.commitTombstone(),
    isTombstoneCurrent: (epoch) => tab.coord.isTombstoneCurrent(epoch),
  });
}

/** useDeleteAccount.onSuccess after `queryClient.clear()`: the shared `finishAccountDeletion`. */
async function deleteAccount(tab: Tab, revoke: (token: string) => Promise<void>) {
  await C.finishAccountDeletion({
    coordinator: tab.coord,
    revokeGlobal: revoke,
    signOut: (options) => tab.primary.signOut(options),
  });
}

function refreshDeps(tab: Tab, overrides: Partial<C.RefreshDeps> = {}): C.RefreshDeps {
  return {
    coordinator: tab.coord,
    getSession: () => tab.primary.getSession() as Any,
    refreshSession: () => tab.primary.refreshSession() as Any,
    isFatalRefreshFailure: (error: unknown) =>
      !!error && typeof error === "object" && (error as { code?: unknown }).code === "refresh_token_not_found",
    signOutLocal: () => tab.primary.signOut({ scope: "local" }),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 12 gated orderings x 3 storage modes

type Stage = "save" | "lookup" | "install" | "clear";
type Action = "switch" | "logout" | "replace";

for (const mode of MODES) {
  for (const stage of ["save", "lookup", "install", "clear"] as Stage[]) {
    for (const action of ["switch", "logout", "replace"] as Action[]) {
      Deno.test(`matrix [${mode}] guest return paused at ${stage}, then ${action}`, async () => {
        const w = makeWorld(mode);
        w.server.addUser(fakeUser("user-A"));
        w.server.addUser(fakeUser("user-B"));
        const tabA = await openTab(w, "tab-A");
        const tabB = mode === "native" ? tabA : await openTab(w, "tab-B");
        assertEquals((await signInAs(tabA, "user-A")).status, "committed");
        const stash = seedStash(w, "guest-G", "first");
        const stashBefore = w.storage.getItem(C.GUEST_STASH_KEY);
        await broadcast(w);

        const competing = async () => {
          if (action === "switch") assertEquals((await signInAs(tabB, "user-B")).status, "committed");
          if (action === "logout") await logout(tabB);
          if (action === "replace") assert(await replaceStash(tabB, "second"));
          await broadcast(w);
        };

        let returned: Promise<void>;
        if (stage === "lookup") {
          const release = w.server.gate(/grant_type=refresh_token/);
          returned = guestReturn(tabA, stash);
          await until(() => w.server.calls.some((c) => c.includes("grant_type=refresh_token")), "refresh call");
          await competing();
          release();
        } else {
          returned = guestReturn(tabA, stash, {
            afterSave: stage === "save" ? competing : undefined,
            beforeCommit: stage === "install" ? competing : undefined,
            afterCommit: stage === "clear" ? competing : undefined,
          });
        }

        if (stage !== "clear") {
          await assertRejects(() => returned, C.GuestReturnStaleError);
          await broadcast(w);
          for (const tab of w.tabs) assert(!tab.applied.includes("guest-G"), `${tab.origin} applied the guest`);
          assert(!w.storage.writes.some((x) => x.key === STORAGE_KEY && storedUser(w) === "guest-G"));
          const j = journalOf(w).confirmed;
          if (action === "switch") {
            assertEquals([j.state, j.userId, storedUser(w)], ["signed-in", "user-B", "user-B"]);
            assertEquals(w.storage.getItem(C.GUEST_STASH_KEY), stashBefore);
          } else if (action === "logout") {
            assertEquals([j.state, storedUser(w)], ["signed-out", null]);
            assertEquals(w.storage.getItem(C.GUEST_STASH_KEY), stashBefore);
          } else {
            assertEquals([j.userId, storedUser(w)], ["user-A", "user-A"]);
            assertEquals(JSON.parse(w.storage.getItem(C.GUEST_STASH_KEY)!).token, "second");
          }
        } else {
          await returned;
          await broadcast(w);
          const confirmed = journalOf(w).confirmed;
          if (action === "switch") {
            assertEquals([confirmed.userId, storedUser(w)], ["user-B", "user-B"]);
            assertEquals(w.storage.getItem(C.GUEST_STASH_KEY), null);
          } else if (action === "logout") {
            assertEquals([confirmed.state, storedUser(w)], ["signed-out", null]);
          } else {
            // The return committed first; its trailing clear never removes the replacement.
            assertEquals([confirmed.userId, storedUser(w)], ["guest-G", "guest-G"]);
            assertEquals(JSON.parse(w.storage.getItem(C.GUEST_STASH_KEY)!).token, "second");
          }
        }
        // SDK read agrees with storage and the journal in every tab.
        for (const tab of w.tabs) {
          const { data } = await tab.primary.getSession();
          assertEquals(data.session?.user.id ?? null, storedUser(w));
          assertEquals(tab.applied.at(-1) ?? null, storedUser(w));
        }
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Scenario IDs

for (const mode of MODES) {
  Deno.test(`A1 [${mode}] one return commits once, then clears its own stash`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    const before = journalOf(w).epoch;
    await guestReturn(tab, stash);
    const j = journalOf(w);
    assertEquals([j.confirmed.state, j.confirmed.userId, storedUser(w)], ["guest-return", "guest-G", "guest-G"]);
    assertEquals(j.confirmed.epoch, before + 1);
    assertEquals(w.storage.getItem(C.GUEST_STASH_KEY), null);
    // A second tap after the first finished is stale: the stash is gone.
    await assertRejects(() => guestReturn(tab, stash), C.GuestReturnStaleError);
    assertEquals(storedUser(w), "guest-G");
  });

  Deno.test(`A1/A2 [${mode}] a rapid double tap or two tabs: one commit, one stale_choice, one refresh`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab1 = await openTab(w, "tab-1");
    const tab2 = mode === "native" ? tab1 : await openTab(w, "tab-2");
    await signInAs(tab1, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    const release = w.server.gate(/grant_type=refresh_token/);
    const first = guestReturn(tab1, stash);
    await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "first refresh");
    const second = guestReturn(tab2, stash);
    await assertRejects(() => second, C.GuestReturnStaleError);
    release();
    await first;
    await broadcast(w);
    assertEquals(w.server.calls.filter((c) => c.includes("grant_type=refresh_token")).length, 1);
    assertEquals(storedUser(w), "guest-G");
    for (const tab of w.tabs) assertEquals(tab.applied.at(-1), "guest-G");
    const err = new C.GuestReturnStaleError();
    assertEquals(err.code, "stale_choice");
  });

  Deno.test(`B1/B2 [${mode}] a stale return never writes, notifies or requests as the guest`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    const notified: Array<string | null> = [];
    tab.coord.subscribe((view) => notified.push(view.userId));
    await assertRejects(
      () => guestReturn(tab, stash, { beforeCommit: async () => void await signInAs(tab, "user-B") }),
      C.GuestReturnStaleError,
    );
    await tick(5);
    assert(!notified.includes("guest-G"));
    assertEquals(storedUser(w), "user-B");
    // Fenced storage: a late SDK write for the guest throws before writing.
    const guestSession = fakeSession(fakeUser("guest-G", { anonymous: true }));
    await assertRejects(
      () => tab.coord.storageAdapter().setItem(STORAGE_KEY, JSON.stringify(guestSession)),
      C.StaleSessionWriteError,
    );
    assertEquals(storedUser(w), "user-B");
    // The guest's id never reaches an authenticated request after the switch.
    assertEquals((await tab.coord.captureIdentity())?.userId, "user-B");
  });
}

Deno.test("B3 two tabs: tab 1 paused in lookup, tab 2 switches, both stay on B", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  w.server.addUser(fakeUser("user-B"));
  const tab1 = await openTab(w, "tab-1");
  const tab2 = await openTab(w, "tab-2");
  await signInAs(tab1, "user-A");
  await broadcast(w);
  const stash = seedStash(w, "guest-G", "first");
  const release = w.server.gate(/grant_type=refresh_token/);
  const ret = guestReturn(tab1, stash);
  await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
  await signInAs(tab2, "user-B");
  await broadcast(w);
  release();
  await assertRejects(() => ret, C.GuestReturnStaleError);
  await broadcast(w);
  assertEquals(tab1.applied.filter((id) => id === "guest-G").length, 0);
  assertEquals(tab2.applied.filter((id) => id === "guest-G").length, 0);
  assertEquals([tab1.applied.at(-1), tab2.applied.at(-1)], ["user-B", "user-B"]);
});

for (const mode of MODES) {
  Deno.test(`C1 [${mode}] delete account during a paused return: tombstone before a failing revoke`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    const stateAtRevoke: string[] = [];
    const release = w.server.gate(/grant_type=refresh_token/);
    const ret = guestReturn(tab, stash);
    await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
    await deleteAccount(tab, async () => {
      stateAtRevoke.push(journalOf(w).confirmed.state);
      throw new Error("revoke failed");
    });
    release();
    await assertRejects(() => ret, C.GuestReturnStaleError);
    assertEquals(stateAtRevoke, ["signed-out"]);
    assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
    // Cold restart: a fresh process/tab stays signed out.
    const fresh = await openTab(w, "restart");
    assertEquals((await fresh.coord.readView()).state, "signed-out");
  });
}

for (const mode of MODES) {
  Deno.test(`C2 [${mode}] return paused at install, sign-out completes: signed out after a cold restart`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    const stashBytes = w.storage.getItem(C.GUEST_STASH_KEY);
    const events: Array<string | null> = [];
    tab.coord.subscribe((view) => events.push(view.userId));
    await assertRejects(
      () => guestReturn(tab, stash, { beforeCommit: async () => void await logout(tab) }),
      C.GuestReturnStaleError,
    );
    await broadcast(w);
    assert(!events.includes("guest-G"));
    assert(!tab.applied.includes("guest-G"));
    assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
    assertEquals(w.storage.getItem(C.GUEST_STASH_KEY), stashBytes);
    const restart = await openTab(w, "restart");
    assertEquals((await restart.coord.readView()).state, "signed-out");
    assertEquals((await restart.primary.getSession()).data.session, null);
  });
}

Deno.test("C3 two tabs: tab 1 paused in a guest return, tab 2 signs out, both stay signed out", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  const tab1 = await openTab(w, "tab-1");
  const tab2 = await openTab(w, "tab-2");
  await signInAs(tab1, "user-A");
  await broadcast(w);
  const stash = seedStash(w, "guest-G", "first");
  const release = w.server.gate(/grant_type=refresh_token/);
  const ret = guestReturn(tab1, stash);
  await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
  await logout(tab2);
  await broadcast(w);
  release();
  await assertRejects(() => ret, C.GuestReturnStaleError);
  await broadcast(w);
  assertEquals([tab1.applied.at(-1), tab2.applied.at(-1)], [null, null]);
  assert(!tab1.applied.includes("guest-G") && !tab2.applied.includes("guest-G"));
  assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
  const reload = await openTab(w, "tab-1-reload");
  assertEquals((await reload.coord.readView()).state, "signed-out");
});

Deno.test("C3 two tabs: tab 1 paused in a rotating refresh, tab 2 signs out, both stay signed out", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  const tab1 = await openTab(w, "tab-1");
  const tab2 = await openTab(w, "tab-2");
  await signInAs(tab1, "user-A");
  await broadcast(w);
  const release = w.server.gate(/grant_type=refresh_token/);
  const refresh = C.refreshCurrentIdentity(refreshDeps(tab1));
  await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
  await logout(tab2);
  await broadcast(w);
  release();
  const result = await refresh;
  await broadcast(w);
  assertEquals(result.signedOut, false);
  assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
  assertEquals([tab1.applied.at(-1), tab2.applied.at(-1)], [null, null]);
  const reload = await openTab(w, "tab-1-reload");
  assertEquals((await reload.coord.readView()).state, "signed-out");
});

for (const mode of MODES) {
  Deno.test(`C4 [${mode}] sign-out paused in push cleanup never clears a newer sign-in`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-B"));
    const tabA = await openTab(w, "tab-A");
    const tabB = mode === "native" ? tabA : await openTab(w, "tab-B");
    await signInAs(tabA, "user-A");
    const cleanup = deferred();
    const out = logout(tabA, cleanup.promise);
    await until(() => journalOf(w).confirmed.state === "signed-out", "tombstone");
    assertEquals((await signInAs(tabB, "user-B")).status, "committed");
    cleanup.resolve();
    await out;
    await broadcast(w);
    assertEquals(storedUser(w), "user-B");
    assertEquals(journalOf(w).confirmed.userId, "user-B");
    for (const tab of w.tabs) assertEquals(tab.applied.at(-1), "user-B");
  });

  Deno.test(`D1 [${mode}] a replacement during save wins; a stale clear keeps it`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    await assertRejects(
      () => guestReturn(tab, stash, { afterSave: async () => void await replaceStash(tab, "second") }),
      C.GuestReturnStaleError,
    );
    assertEquals(JSON.parse(w.storage.getItem(C.GUEST_STASH_KEY)!).token, "second");
    // A late clear with the old ref never erases the replacement.
    assertEquals(await tab.coord.clearStashIfMatches(refOf(stash)), false);
    assertEquals(JSON.parse(w.storage.getItem(C.GUEST_STASH_KEY)!).token, "second");
  });

  Deno.test(`D2 [${mode}] a replacement during lookup/install: old guest never installed`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    await assertRejects(
      () => guestReturn(tab, stash, { beforeCommit: async () => void await replaceStash(tab, "second") }),
      C.GuestReturnStaleError,
    );
    assertEquals(storedUser(w), "user-A");
    assertEquals(JSON.parse(w.storage.getItem(C.GUEST_STASH_KEY)!).token, "second");
  });

  Deno.test(`D3 [${mode}] overlapping sign-in methods: the newest choice wins, earlier ones are fenced`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-email"));
    w.server.addUser(fakeUser("user-google"));
    w.server.addUser(fakeUser("user-apple", { name: "Apple Name" }));
    w.server.addUser(fakeUser("user-whatsapp"));
    const tab = await openTab(w, "tab-1");
    const tab2 = mode === "native" ? tab : await openTab(w, "tab-2");
    const releasePassword = w.server.gate(/grant_type=password/);
    const releaseIdToken = w.server.gate(/grant_type=id_token/);
    const releaseUser = w.server.gate(/^GET \/user$/);
    const email = signInAs(tab, "user-email");
    await until(() => w.server.calls.some((c) => c.includes("password")), "email");
    const google = C.runFencedSignIn({
      coordinator: tab2.coord,
      intent: "signed-in",
      state: "signed-in",
      createClient: isolated(w),
      run: async (client: Client) => {
        const { data, error } = await client.signInWithIdToken({
          provider: "google",
          token: fakeJwt({ sub: "user-google", exp: nowSeconds() + 600 }),
        });
        return { session: data.session as Any, error };
      },
    });
    await until(() => w.server.calls.some((c) => c.includes("id_token")), "google");
    // Apple: id-token sign-in then the name update on the same isolated client.
    const apple = C.runFencedSignIn({
      coordinator: tab.coord,
      intent: "signed-in",
      state: "signed-in",
      createClient: isolated(w),
      run: async (client: Client) => {
        const { error } = await client.signInWithIdToken({
          provider: "apple",
          token: fakeJwt({ sub: "user-apple", exp: nowSeconds() + 600 }),
        });
        if (error) return { session: null, error };
        await client.updateUser({ data: { full_name: "Apple Name" } });
        const { data } = await client.getSession();
        return { session: data.session as Any, error: null };
      },
    });
    await tick(5);
    const whatsappTokens = w.server.issue("user-whatsapp");
    const whatsapp = C.runFencedSignIn({
      coordinator: tab2.coord,
      intent: "signed-in",
      state: "signed-in",
      createClient: isolated(w),
      run: async (client: Client) => {
        const { data, error } = await client.setSession(whatsappTokens);
        return { session: data.session as Any, error };
      },
    });
    await until(() => w.server.calls.filter((c) => c === "GET /user").length >= 1, "whatsapp");
    // Release out of order: the newest (WhatsApp) completes first.
    releaseUser();
    assertEquals((await whatsapp).status, "committed");
    releaseIdToken();
    releasePassword();
    assertEquals((await email).status, "stale");
    assertEquals((await google).status, "stale");
    assertEquals((await apple).status, "stale");
    await broadcast(w);
    assertEquals(storedUser(w), "user-whatsapp");
    assertEquals(journalOf(w).pending, null);
    for (const t of w.tabs) {
      assert(!t.applied.some((id) => id && id !== "user-whatsapp"), `${t.origin}: ${t.applied}`);
    }
  });

  Deno.test(`D3 [${mode}] a late guest start loses to a newer sign-up with confirmation`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const releaseUser = w.server.gate(/^GET \/user$/);
    const guest = startGuest(tab, "guest-new");
    await until(() => w.server.calls.includes("GET /user"), "guest start");
    // Sign-up with email confirmation: success, no session, nothing committed.
    const signUp = await C.runFencedSignIn({
      coordinator: tab.coord,
      intent: "signed-in",
      state: "signed-in",
      allowNoSession: true,
      createClient: isolated(w),
      run: () => Promise.resolve({ session: null, error: null }),
    });
    assertEquals(signUp.status, "no-session");
    releaseUser();
    // The sign-up replaced the guest's pending choice: the guest is fenced out.
    assertEquals((await guest).status, "stale");
    assertEquals([journalOf(w).confirmed.userId, storedUser(w), journalOf(w).pending], ["user-A", "user-A", null]);
  });
}

Deno.test("D3/H a superseded query rejects at most once and never surfaces an error", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: C.supersededAwareRetry, retryDelay: 0 } },
  });
  let calls = 0;
  const data = await client.fetchQuery({
    queryKey: ["groups", "winner"],
    queryFn: () => {
      calls += 1;
      if (calls === 1) return Promise.reject(new C.StaleSessionWriteError());
      return Promise.resolve(["winner-group"]);
    },
  });
  assertEquals(data, ["winner-group"]);
  assertEquals(calls, 2);
  const state = client.getQueryState(["groups", "winner"]);
  assertEquals(state?.error, null);
  assertEquals(state?.status, "success");
  // A second superseded rejection is final and still typed as superseded,
  // so screens treat it as "replaced", never as an error state.
  assertEquals(C.supersededAwareRetry(1, new C.StaleSessionWriteError()), false);
  assertEquals(C.supersededAwareRetry(2, new Error("network")), true);
  assertEquals(C.supersededAwareRetry(3, new Error("network")), false);
  assert(C.isSupersededSessionError(new C.GuestReturnStaleError()));
  assert(!C.isSupersededSessionError(new C.GuestRecoveryUnavailableError()));
  client.clear();
});

Deno.test("D4a OAuth tokens callback after a newer switch is fenced; PKCE verifier untouched", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  w.server.addUser(fakeUser("user-B"));
  w.server.addUser(fakeUser("user-oauth"));
  const tabStore = new MemoryStorage();
  const tab1 = await openTab(w, "tab-1", tabStore);
  const tab2 = await openTab(w, "tab-2");
  await signInAs(tab1, "user-A");
  // Tab 1 leaves for Google.
  const ticket = await tab1.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
  tab1.coord.rememberRedirectBase(ticket);
  w.storage.setItem(`${STORAGE_KEY}-code-verifier`, "verifier-synthetic");
  ticket.release(); // the page unloads
  // Meanwhile tab 2 switches to B.
  await signInAs(tab2, "user-B");
  // Tab 1 reloads on the callback (new origin, same sessionStorage).
  const reloaded = makeCoordinator(w, "tab-1-reload", tabStore);
  const tokens = w.server.issue("user-oauth");
  const result = await C.completeOAuthRedirect({
    coordinator: reloaded,
    callback: { status: "tokens", accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
    attemptId: "callback-1",
    createClient: (id, seed) =>
      new AuthClient(C.isolatedAuthClientOptions({ url: AUTH_URL, anonKey: ANON_KEY, attemptId: id, seed, fetch: w.server.fetch }).options),
  });
  assertEquals(result.status, "stale");
  assertEquals(storedUser(w), "user-B");
  assertEquals(w.storage.getItem(`${STORAGE_KEY}-code-verifier`), "verifier-synthetic");
});

Deno.test("D4a PKCE code callback under a tombstone is fenced; a current one commits and drops the verifier", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-oauth"));
  const stub = (seen: Record<string, string>[]) => (_id: string, seed: Record<string, string>) => {
    seen.push(seed);
    return {
      setSession: () => Promise.resolve({ data: { session: null }, error: new Error("unused") }),
      exchangeCodeForSession: () => Promise.resolve({ data: { session: w.server.issue("user-oauth") }, error: null }),
    };
  };
  // (1) A sign-out landed after the redirect left: stale, verifier kept.
  const store1 = new MemoryStorage();
  const tab = await openTab(w, "tab-1", store1);
  const t1 = await tab.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
  tab.coord.rememberRedirectBase(t1);
  t1.release();
  w.storage.setItem(`${STORAGE_KEY}-code-verifier`, "verifier-1");
  await tab.coord.commitTombstone();
  const seeds: Record<string, string>[] = [];
  const stale = await C.completeOAuthRedirect({
    coordinator: makeCoordinator(w, "reload-1", store1),
    callback: { status: "code", code: "code-1" },
    attemptId: "cb-1",
    createClient: stub(seeds),
  });
  assertEquals(stale.status, "stale");
  assertEquals(w.storage.getItem(`${STORAGE_KEY}-code-verifier`), "verifier-1");
  assertEquals(storedUser(w), null);
  assertEquals(Object.values(seeds[0]), ["verifier-1"]);
  // (2) Nothing newer: commits, verifier removed after the commit.
  const store2 = new MemoryStorage();
  const tab2 = await openTab(w, "tab-2", store2);
  const t2 = await tab2.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
  tab2.coord.rememberRedirectBase(t2);
  t2.release();
  const ok = await C.completeOAuthRedirect({
    coordinator: makeCoordinator(w, "reload-2", store2),
    callback: { status: "code", code: "code-2" },
    attemptId: "cb-2",
    createClient: stub([]),
  });
  assertEquals(ok.status, "committed");
  assertEquals(storedUser(w), "user-oauth");
  assertEquals(w.storage.getItem(`${STORAGE_KEY}-code-verifier`), null);
});

function redirectClient(w: World) {
  return (id: string, seed?: Record<string, string>) =>
    new AuthClient(C.isolatedAuthClientOptions({ url: AUTH_URL, anonKey: ANON_KEY, attemptId: id, seed, fetch: w.server.fetch }).options);
}

for (const mode of ["web-locks", "web-nolocks"] as Mode[]) {
  Deno.test(`D4a [${mode}] sign-up confirmation in a new tab after a cancelled attempt signs in`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-new"));
    const tab1 = await openTab(w, "tab-1");
    // Sign-up that needs email confirmation: begin, then no session (cancelled).
    const signUp = await C.runFencedSignIn({
      coordinator: tab1.coord,
      intent: "signed-in",
      state: "signed-in",
      allowNoSession: true,
      createClient: isolated(w),
      run: () => Promise.resolve({ session: null, error: null }),
    });
    assertEquals(signUp.status, "no-session");
    assert(journalOf(w).epoch > journalOf(w).confirmed.epoch, "the cancelled attempt raised the journal epoch");
    // The confirmation link opens in a brand-new tab: no saved redirect base.
    const tokens = w.server.issue("user-new");
    const result = await C.completeOAuthRedirect({
      coordinator: makeCoordinator(w, "tab-new", new MemoryStorage()),
      callback: { status: "tokens", accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
      attemptId: "callback-new",
      createClient: redirectClient(w),
    });
    assertEquals(result.status, "committed");
    assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["user-new", "user-new"]);
    assertEquals(journalOf(w).pending, null);
  });

  Deno.test(`D4a [${mode}] another tab cancelled an attempt during a same-tab redirect; the callback still signs in`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-oauth"));
    const tabStore = new MemoryStorage();
    const tab1 = await openTab(w, "tab-1", tabStore);
    const tab2 = await openTab(w, "tab-2");
    await signInAs(tab1, "user-A");
    const ticket = await tab1.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
    tab1.coord.rememberRedirectBase(ticket);
    ticket.release(); // tab 1 leaves for Google
    // Tab 2 starts a choice and cancels it while tab 1 is away.
    const other = await tab2.coord.beginIntent({ intent: "signed-in", leaseMs: C.RPC_LEASE_MS });
    await tab2.coord.cancelIntent(other);
    const tokens = w.server.issue("user-oauth");
    const result = await C.completeOAuthRedirect({
      coordinator: makeCoordinator(w, "tab-1-reload", tabStore),
      callback: { status: "tokens", accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
      attemptId: "callback-1",
      createClient: redirectClient(w),
    });
    assertEquals(result.status, "committed");
    assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["user-oauth", "user-oauth"]);
  });

  Deno.test(`D4a [${mode}] a newer live attempt in another tab fences a same-tab redirect`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-oauth"));
    const tabStore = new MemoryStorage();
    const tab1 = await openTab(w, "tab-1", tabStore);
    const tab2 = await openTab(w, "tab-2");
    await signInAs(tab1, "user-A");
    const ticket = await tab1.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
    tab1.coord.rememberRedirectBase(ticket);
    ticket.release();
    const live = await tab2.coord.beginIntent({ intent: "signed-in", leaseMs: C.RPC_LEASE_MS });
    const tokens = w.server.issue("user-oauth");
    const result = await C.completeOAuthRedirect({
      coordinator: makeCoordinator(w, "tab-1-reload", tabStore),
      callback: { status: "tokens", accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
      attemptId: "callback-1",
      createClient: redirectClient(w),
    });
    assertEquals(result.status, "stale");
    assertEquals(storedUser(w), "user-A");
    assertEquals(journalOf(w).pending?.attemptId, live.attemptId);
    await tab2.coord.cancelIntent(live);
  });
}

Deno.test("D4b web: a closed redirect tab leaves an orphaned pending that never blocks refresh or new choices", async () => {
  for (const startAs of ["signed-out", "guest"] as const) {
    const w = makeWorld("web-locks");
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    if (startAs === "guest") assertEquals((await startGuest(tab, "guest-G")).status, "committed");
    const before = journalOf(w).confirmed;
    const t = await tab.coord.beginIntent({ intent: startAs === "guest" ? "link" : "signed-in", leaseMs: C.OAUTH_LEASE_MS });
    t.release(); // Back / tab closed: the Web Lock is gone.
    const reload = await openTab(w, "tab-1-reload");
    assert(journalOf(w).pending, "orphan present before cleanup");
    assertEquals(await reload.coord.isPendingActive(journalOf(w).pending!), false);
    assertEquals(journalOf(w).confirmed, before);
    assertEquals((await reload.coord.readView()).userId, before.userId);
    if (startAs === "guest") {
      // Refresh with the orphan still present: not held, no sign-out.
      const r = await C.refreshCurrentIdentity(refreshDeps(reload));
      assertEquals([r.signedOut, r.session?.user.id], [false, "guest-G"]);
    }
    await reload.coord.clearInactivePending();
    assertEquals(journalOf(w).pending, null);
    assertEquals((await signInAs(reload, "user-B")).status, "committed");
    assertEquals(reload.coord.blockedRemovals >= 0, true);
  }
});

Deno.test("D4c native: the app killed mid-OAuth; a cold start sees the orphan, refreshes and signs in", async () => {
  const w = makeWorld("native");
  w.server.addUser(fakeUser("user-A"));
  w.server.addUser(fakeUser("user-B"));
  const first = await openTab(w, "process-1");
  await signInAs(first, "user-A");
  const orphan = await first.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
  // The process dies. Cold restart with a fresh runtime origin.
  const second = await openTab(w, "process-2");
  assertEquals(await second.coord.isPendingActive(journalOf(w).pending!), false);
  assertEquals((await second.coord.readView()).userId, "user-A");
  const r = await C.refreshCurrentIdentity(refreshDeps(second));
  assertEquals([r.signedOut, r.session?.user.id], [false, "user-A"]);
  await second.coord.clearInactivePending();
  assertEquals((await signInAs(second, "user-B")).status, "committed");
  // A late completion from the dead process could never commit.
  const late = await first.coord.commitSessionIfCurrent(orphan, w.server.issue("user-A") as Any, "signed-in");
  assertEquals(late.ok, false);
  assertEquals(storedUser(w), "user-B");
});

for (const mode of MODES) {
  Deno.test(`D5(i)/(ii) [${mode}] refresh runs while a live or dead pending exists; no epoch, no sign-out`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    const other = mode === "native" ? tab : await openTab(w, "tab-2");
    await signInAs(tab, "user-A");
    // (i) live pending from another choice
    const live = await other.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
    const epochBefore = journalOf(w).epoch;
    const rtBefore = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.refresh_token;
    const r1 = await C.refreshCurrentIdentity(refreshDeps(tab));
    assertEquals([r1.signedOut, r1.error, r1.session?.user.id], [false, null, "user-A"]);
    assertEquals(journalOf(w).epoch, epochBefore);
    assertEquals(journalOf(w).confirmed.userId, "user-A");
    const rtAfter = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.refresh_token;
    assert(rtAfter !== rtBefore, "rotated tokens committed");
    // (ii) the same pending cancelled
    await other.coord.cancelIntent(live);
    const r2 = await C.refreshCurrentIdentity(refreshDeps(tab));
    assertEquals([r2.signedOut, r2.session?.user.id], [false, "user-A"]);
    assertEquals(journalOf(w).epoch, epochBefore);
  });

  Deno.test(`D5(iii) [${mode}] getAuthToken inside the buffer during a live intent: never null, never regressed`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    // Make the stored token expire within the 60 s buffer.
    const stored = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!;
    w.storage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, expires_at: nowSeconds() + 20 }));
    const stashBefore = seedStash(w, "guest-G", "first");
    const stashBytes = w.storage.getItem(C.GUEST_STASH_KEY);
    const ticket = await tab.coord.beginIntent({ intent: "link", leaseMs: C.RPC_LEASE_MS });
    const token = await C.getCoordinatedAccessToken(refreshDeps(tab));
    assert(token, "token during a live intent");
    assert(token !== stored.access_token, "refreshed");
    const afterRefresh = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!;
    // (a) the intent is cancelled: same account, no sign-out, latest pair kept, stash identical.
    await tab.coord.cancelIntent(ticket);
    assertEquals(storedUser(w), "user-A");
    assertEquals(C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.refresh_token, afterRefresh.refresh_token);
    assertEquals(w.storage.getItem(C.GUEST_STASH_KEY), stashBytes);
    assertEquals(stashBefore.token, "first");
    // The rotated-away pair can never be written back (regression guard).
    await tab.coord.storageAdapter().setItem(STORAGE_KEY, JSON.stringify({ ...stored, expires_at: nowSeconds() + 3600 }));
    assertEquals(C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.refresh_token, afterRefresh.refresh_token);
    assertEquals(journalOf(w).confirmed.state, "signed-in");
  });

  Deno.test(`D5(iii) [${mode}] (b) the intent commits: the earlier identity's late refresh and 401 are dropped`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const identityA = (await tab.coord.captureIdentity())!;
    const sentA = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.access_token;
    const release = w.server.gate(/grant_type=refresh_token/);
    const refreshA = C.refreshCurrentIdentity(refreshDeps(tab));
    await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
    assertEquals((await signInAs(tab, "user-B")).status, "committed");
    release();
    const r = await refreshA;
    assertEquals(r.signedOut, false);
    assertEquals(storedUser(w), "user-B");
    assertEquals((await tab.coord.commitSignOutIfCurrent({ identity: identityA, sentAccessToken: sentA })).ok, false);
    assertEquals(journalOf(w).confirmed.userId, "user-B");
  });
}

Deno.test("D5(iii)/AC8 a 401 arriving during a refresh waits for it and never signs out", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  const tab = await openTab(w, "tab-1");
  await signInAs(tab, "user-A");
  const identity = (await tab.coord.captureIdentity())!;
  const sent = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.access_token;
  const release = w.server.gate(/grant_type=refresh_token/);
  const refresh = C.refreshCurrentIdentity(refreshDeps(tab));
  await until(() => tab.coord.refreshInFlightCount === 1 && w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
  let signOutCalls = 0;
  const unauthorized = handleUnauthorizedResponse(
    "sign-out-local",
    () => {
      signOutCalls += 1;
      return Promise.resolve({ error: null });
    },
    async () => (await tab.coord.commitSignOutIfCurrent({ identity, sentAccessToken: sent })).ok,
  ).catch((error: Error) => error.message);
  await tick(5);
  release();
  await refresh;
  assertEquals(await unauthorized, "Unauthorized");
  assertEquals(signOutCalls, 0);
  assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-in", "user-A"]);
});

Deno.test("D5 a fatal refresh signs out only when the server confirms it for the current identity", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  const tab = await openTab(w, "tab-1");
  await signInAs(tab, "user-A");
  // Transient (network) failure: never a sign-out.
  const transient = await C.refreshCurrentIdentity(
    refreshDeps(tab, { refreshSession: () => Promise.resolve({ data: { session: null }, error: { name: "AuthRetryableFetchError", status: 0 } }) }),
  );
  assertEquals(transient.signedOut, false);
  assertEquals(journalOf(w).confirmed.state, "signed-in");
  // Server-confirmed fatal for the still-current identity: scoped sign-out.
  const rt = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.refresh_token!;
  w.server.fatalRefresh.add(rt);
  const fatal = await C.refreshCurrentIdentity(refreshDeps(tab));
  assertEquals(fatal.signedOut, true);
  assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
});

// ---------------------------------------------------------------------------
// AC8 through getAuthToken (review r2): a server-confirmed dead refresh token
// signs the current identity out promptly; a transient failure never does.

/** Store the current pair with an access token that has already expired. */
function expireStoredAccessToken(w: World): C.StoredSession {
  const stored = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!;
  const expired = { ...stored, expires_at: nowSeconds() - 10 };
  w.storage.setItem(STORAGE_KEY, JSON.stringify(expired));
  return expired;
}

/** getAuthToken's deps (api.ts): the real fatal classifier. */
function tokenDeps(tab: Tab, overrides: Partial<C.RefreshDeps> = {}): C.RefreshDeps {
  return refreshDeps(tab, { isFatalRefreshFailure, ...overrides });
}

/** Rejects instead of hanging, and clears its timer either way. */
async function within<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`deadlock: ${label}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * auth-js retries a network failure with 200 ms, 400 ms, ... back-off for up
 * to 30 s. Run those sleeps at once on a virtual clock so the transient case
 * stays fast; nothing else about the retry changes.
 */
async function withFastBackoff<T>(run: () => Promise<T>): Promise<T> {
  const realSetTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  let offset = 0;
  const isBackoff = (ms: number) => ms >= 200 && Number.isInteger(Math.log2(ms / 200));
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (typeof ms === "number" && isBackoff(ms)) {
      offset += ms;
      ms = 0;
    }
    return realSetTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  Date.now = () => realNow() + offset;
  try {
    return await run();
  } finally {
    globalThis.setTimeout = realSetTimeout;
    Date.now = realNow;
  }
}

for (const mode of MODES) {
  Deno.test(`AC8 [${mode}] getAuthToken: an expired token and a dead refresh token sign out at once, with no further refresh`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    await tab.gate.run();
    const dead = expireStoredAccessToken(w);
    w.server.fatalRefresh.add(dead.refresh_token!);
    const token = await C.getCoordinatedAccessToken(tokenDeps(tab));
    assertEquals(token, null);
    // Today's behavior: the confirmed identity is signed out and its pair cleared...
    assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
    // ...and the gate (AuthContext) is woken without waiting for a ticker.
    await until(() => tab.applied.at(-1) === null, "gate applied the sign-out");
    const refreshCalls = w.server.calls.filter((c) => c.includes("grant_type=refresh_token")).length;
    assertEquals(refreshCalls, 1);
    // No further refresh: the next call has nothing to refresh.
    assertEquals(await C.getCoordinatedAccessToken(tokenDeps(tab)), null);
    assertEquals(w.server.calls.filter((c) => c.includes("grant_type=refresh_token")).length, refreshCalls);
  });

  Deno.test(`AC8 [${mode}] getAuthToken: a transient refresh failure never signs out`, async () => {
    for (const failure of ["network", 429] as const) {
      const w = makeWorld(mode);
      w.server.addUser(fakeUser("user-A"));
      const tab = await openTab(w, "tab-1");
      await signInAs(tab, "user-A");
      await tab.gate.run();
      const appliedBefore = tab.applied.length;
      assertEquals(tab.applied.at(-1), "user-A");
      const expired = expireStoredAccessToken(w);
      const epoch = journalOf(w).epoch;
      w.server.refreshFailure = failure;
      const token = await withFastBackoff(() => C.getCoordinatedAccessToken(tokenDeps(tab)));
      assertEquals(token, null, `${failure}: no token while the server is unreachable`);
      assert(w.server.calls.some((c) => c.includes("grant_type=refresh_token")), `${failure}: refresh tried`);
      assertEquals(
        [journalOf(w).confirmed.state, journalOf(w).confirmed.userId, journalOf(w).epoch, storedUser(w)],
        ["signed-in", "user-A", epoch, "user-A"],
        `${failure}: still signed in`,
      );
      assertEquals(C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.refresh_token, expired.refresh_token);
      await tick(5);
      assertEquals(tab.applied.slice(appliedBefore).includes(null), false, `${failure}: the gate never applied a sign-out`);
    }
  });

  Deno.test(`AC8 [${mode}] the refresh ticker checks as soon as the gate applies the first session`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    let current: C.StoredSession | null = null;
    let refreshes = 0;
    const ticker = C.createRefreshTicker({
      getExpiresAt: () => current?.expires_at ?? null,
      refresh: async () => {
        refreshes += 1;
        return await C.refreshCurrentIdentity(tokenDeps(tab));
      },
      // No interval: only the start tick and the gate's re-tick can refresh.
      setIntervalFn: () => 1,
      clearIntervalFn: () => undefined,
    });
    // AuthContext order: the ticker effect starts before any session is applied.
    ticker.start();
    await tick(2);
    assertEquals(refreshes, 0);
    const gate = C.createSessionGate({
      coordinator: tab.coord,
      apply: (session) => {
        current = session;
      },
      afterApply: (session) => {
        if (session) void ticker.tick();
      },
    });
    await signInAs(tab, "user-A");
    const stored = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!;
    w.storage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, expires_at: nowSeconds() + 20 }));
    await gate.run();
    await until(() => refreshes === 1, "refresh on the first applied session");
    await until(
      () => C.parseStoredSession(w.storage.getItem(STORAGE_KEY))?.refresh_token !== stored.refresh_token,
      "rotated pair",
    );
    assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-in", "user-A"]);
    // A fresh session applied later does not refresh early.
    await gate.run();
    await tick(5);
    assertEquals(refreshes, 1);
    ticker.stop();
  });

  Deno.test(`AC8 [${mode}] a fatal sign-out declined by a refresh that started meanwhile waits for it and retries once`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const dead = expireStoredAccessToken(w);
    w.server.fatalRefresh.add(dead.refresh_token!);
    // A same-identity refresh (for example another getAuthToken) starts
    // between the settle wait and the commit, so the first commit declines.
    const held = deferred();
    const original = tab.coord.whenRefreshesSettled.bind(tab.coord);
    let injected = 0;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    tab.coord.whenRefreshesSettled = async (timeoutMs?: number) => {
      await original(timeoutMs);
      if (injected === 0) {
        injected += 1;
        void tab.coord.trackRefresh(() => held.promise);
        releaseTimer = setTimeout(() => held.resolve(), 30);
      }
    };
    try {
      const result = await within(C.refreshCurrentIdentity(tokenDeps(tab)), 3000, "declined retry");
      assertEquals(injected, 1);
      // Never the dead pair as a success: the retry after the refresh settled signs out.
      assertEquals([result.signedOut, result.session], [true, null]);
      assert(result.error, "fatal error reported");
      assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
      assertEquals(tab.coord.refreshInFlightCount, 0);
    } finally {
      held.resolve();
      clearTimeout(releaseTimer);
    }
  });

  Deno.test(`AC8 [${mode}] a refresh still running past the bounded wait: no token, no sign-out under it, then the sign-out completes`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const dead = expireStoredAccessToken(w);
    w.server.fatalRefresh.add(dead.refresh_token!);
    const held = deferred();
    const holding = tab.coord.trackRefresh(() => held.promise);
    try {
      const result = await within(
        C.refreshCurrentIdentity(tokenDeps(tab, { settleTimeoutMs: 50 })),
        3000,
        "bounded settle wait",
      );
      // Resolved while the other refresh is still held: no dead pair handed
      // back, and no sign-out caused by (or under) the held refresh.
      assertEquals(tab.coord.refreshInFlightCount, 1);
      assertEquals([result.signedOut, result.session], [false, null]);
      assert(result.error, "fatal error reported");
      assertEquals([journalOf(w).confirmed.state, journalOf(w).confirmed.userId, storedUser(w)], ["signed-in", "user-A", "user-A"]);
    } finally {
      held.resolve();
      await holding;
    }
    // Once it settles, the next getAuthToken completes the fatal path.
    assertEquals(await within(C.getCoordinatedAccessToken(tokenDeps(tab, { settleTimeoutMs: 50 })), 3000, "after release"), null);
    assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
  });

  Deno.test(`AC8 nit [${mode}] guest start holds the 30 s in-process lease; OAuth keeps 120 s`, async () => {
    const w = makeWorld(mode);
    const tab = await openTab(w, "tab-1");
    let lease = -1;
    const started = await startGuest(tab, "guest-new", () => {
      const pending = journalOf(w).pending!;
      assertEquals(pending.intent, "guest-start");
      lease = pending.expiresAt - pending.startedAt;
    });
    assertEquals([started.status, started.userId], ["committed", "guest-new"]);
    assertEquals(lease, 30_000);
    assertEquals([C.GUEST_START_LEASE_MS, C.RPC_LEASE_MS, C.OAUTH_LEASE_MS], [30_000, 30_000, 120_000]);
  });

  Deno.test(`AC8 nit [${mode}] a failed tombstone after account deletion falls back to a local-only sign-out`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    tab.coord.commitTombstone = () => Promise.reject(new Error("storage unavailable"));
    const scopes: Array<string | undefined> = [];
    const revoked: string[] = [];
    const callsBefore = w.server.calls.length;
    await C.finishAccountDeletion({
      coordinator: tab.coord,
      revokeGlobal: async (accessToken) => {
        revoked.push(accessToken);
      },
      signOut: (options) => {
        scopes.push(options?.scope);
        return tab.primary.signOut(options);
      },
    });
    assertEquals(revoked.length, 1);
    assertEquals(scopes, ["local"]);
    // Local only: no second, global sign-out request after the server deleted the account.
    assertEquals(w.server.calls.slice(callsBefore).filter((c) => c.includes("/logout") && !c.includes("scope=local")), []);
  });

  Deno.test(`AC8 nit [${mode}] a superseded profile save is not logged as an error; a real failure still is`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const identityA = (await tab.coord.captureIdentity())!;
    const sentA = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.access_token;
    await signInAs(tab, "user-B");
    // A's profile save answered 401 after the switch: superseded.
    const superseded = await C.settleAuthenticatedResponse({
      status: 401,
      method: "PUT",
      identity: identityA,
      sentAccessToken: sentA,
      coordinator: tab.coord,
      handleUnauthorized: (shouldSignOut) =>
        handleUnauthorizedResponse("sign-out-local", () => Promise.resolve({ error: null }), shouldSignOut),
    }).then(() => null, (e: unknown) => e);
    assert(superseded instanceof Error);
    const logged: Array<{ error: unknown; context: { context: string } }> = [];
    const log = (error: unknown, context: { context: string }) => logged.push({ error, context });
    const ctx = { context: "Profile update" };
    assertEquals(C.logUnlessSuperseded(superseded, log, ctx), false);
    assertEquals(C.logUnlessSuperseded(new C.StaleSessionWriteError("replaced"), log, ctx), false);
    assertEquals(logged.length, 0);
    const real = new Error("Failed to update profile: 500");
    assertEquals(C.logUnlessSuperseded(real, log, ctx), true);
    assertEquals(logged, [{ error: real, context: ctx }]);
    assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["user-B", "user-B"]);
  });
}

for (const mode of MODES) {
  Deno.test(`E1 [${mode}] offline return: transient with a verified stash, zero writes`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    const authBytes = w.storage.getItem(STORAGE_KEY);
    const stashBytes = w.storage.getItem(C.GUEST_STASH_KEY);
    const offline: typeof fetch = () => Promise.reject(new TypeError("Failed to fetch"));
    const err = await assertRejects(() => guestReturn(tab, stash, { fetchImpl: offline }), C.GuestReturnTransientError);
    assertEquals(err.code, "transient_with_verified_stash");
    assertEquals(w.storage.getItem(STORAGE_KEY), authBytes);
    assertEquals(w.storage.getItem(C.GUEST_STASH_KEY), stashBytes);
    assertEquals(journalOf(w).pending, null);
    assertEquals(journalOf(w).confirmed.userId, "user-A");
  });

  Deno.test(`E1 [${mode}] a dead or foreign stash: recovery_unavailable, current choice stands`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const dead = seedStash(w, "guest-G", "first");
    w.server.fatalRefresh.add(dead.refreshToken);
    const e1 = await assertRejects(() => guestReturn(tab, dead), C.GuestRecoveryUnavailableError);
    assertEquals(e1.code, "recovery_unavailable");
    // A stash whose token belongs to another user (mismatch) never installs it.
    const foreign = seedStash(w, "guest-G", "foreign");
    const otherTokens = w.server.issue("user-A");
    const forged: Stash = { ...foreign, refreshToken: otherTokens.refresh_token };
    w.storage.setItem(C.GUEST_STASH_KEY, JSON.stringify(forged));
    await assertRejects(() => guestReturn(tab, forged), C.GuestRecoveryUnavailableError);
    assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["user-A", "user-A"]);
  });
}

function shellAttrs(storage: MemoryStorage) {
  const auth = fakeDocument();
  runShellScript(webAuthShellBootstrapScript(), { pathname: "/app", storage, document: auth });
  const profile = fakeDocument();
  runShellScript(webProfileShellHeadScript(), { pathname: PROFILE_PATH, storage, document: profile });
  runShellScript(webProfileShellNameScript(), { pathname: PROFILE_PATH, storage, document: profile });
  const join = fakeDocument();
  runShellScript(webJoinShellHeadScript(), { pathname: JOIN_PATH, storage, document: join });
  return {
    auth: auth.attrs.get("data-sm-auth-shell") === "1",
    profile: profile.attrs.get("data-sm-profile-shell") === "1",
    join: join.attrs.get("data-sm-join-shell") === "1",
    name: profile.element("sm-profile-name").textContent,
  };
}

for (const mode of MODES) {
  Deno.test(`E2(a) [${mode}] tombstone plus leftover keys: bootstrap and shells stay signed out`, async () => {
    const w = makeWorld(mode);
    w.storage.setItem(C.SESSION_JOURNAL_KEY, journalValue({ state: "signed-out", userId: null, epoch: 4 }));
    w.storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A", { name: "Name A" }))));
    w.storage.setItem(C.PROFILE_LABEL_KEY, JSON.stringify({ v: 1, userId: "user-A", label: "Name A" }));
    const tab = await openTab(w, "restart");
    assertEquals((await tab.coord.readView()).state, "signed-out");
    assertEquals((await tab.primary.getSession()).data.session, null);
    assertEquals(await tab.coord.captureIdentity(), null);
    if (mode !== "native") {
      const attrs = shellAttrs(w.storage);
      assertEquals([attrs.auth, attrs.profile, attrs.join], [true, false, true]);
      assert(attrs.name !== "Name A");
    }
  });

  Deno.test(`E2(a) guest [${mode}] a leftover guest under a tombstone is never adopted; a new guest starts`, async () => {
    const w = makeWorld(mode);
    w.storage.setItem(C.SESSION_JOURNAL_KEY, journalValue({ state: "signed-out", userId: null, epoch: 4 }));
    const leftover = fakeSession(fakeUser("guest-left", { anonymous: true }));
    w.storage.setItem(STORAGE_KEY, JSON.stringify(leftover));
    const tab = await openTab(w, "restart");
    const started = await startGuest(tab, "guest-new");
    assertEquals(started.status, "committed");
    assertEquals(started.userId, "guest-new");
    assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["guest-new", "guest-new"]);
  });

  Deno.test(`E2(b)/(c) [${mode}] corrupt or mismatched journal: non-destructive withhold`, async () => {
    for (const journal of ["{not json", journalValue({ state: "signed-in", userId: "user-other", epoch: 3 })]) {
      const w = makeWorld(mode);
      w.storage.setItem(C.SESSION_JOURNAL_KEY, journal);
      w.storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
      w.storage.setItem(`${STORAGE_KEY}-user`, JSON.stringify({ user: fakeUser("user-A") }));
      w.storage.setItem(`${STORAGE_KEY}-code-verifier`, "verifier-synthetic");
      w.storage.setItem(C.GUEST_STASH_KEY, JSON.stringify({ guestUserId: "guest-G", refreshToken: "rt", token: "t" }));
      const before = w.storage.snapshot();
      const tab = await openTab(w, "restart");
      await tab.coord.clearInactivePending();
      await tab.primary.getSession();
      await tab.gate.run();
      assertEquals((await tab.coord.readView()).state, "withhold");
      assertEquals(tab.applied.at(-1), null);
      assertEquals(w.storage.snapshot(), before);
      assertEquals(w.storage.writes.filter((x) => x.op === "remove").length, 0);
      if (mode !== "native") {
        const attrs = shellAttrs(w.storage);
        assertEquals([attrs.auth, attrs.profile, attrs.join], [true, false, true]);
      }
    }
  });

  Deno.test(`E2(b) guest [${mode}] withheld guest: "try without an account" restores the same guest locally`, async () => {
    const w = makeWorld(mode);
    w.storage.setItem(C.SESSION_JOURNAL_KEY, "{not json");
    const guest = fakeSession(fakeUser("guest-kept", { anonymous: true }));
    w.storage.setItem(STORAGE_KEY, JSON.stringify(guest));
    const tab = await openTab(w, "restart");
    const callsBefore = w.server.calls.length;
    const started = await startGuest(tab, "guest-new");
    assertEquals([started.status, started.userId], ["adopted", "guest-kept"]);
    assertEquals(w.server.calls.length, callsBefore);
    assertEquals(journalOf(w).confirmed.userId, "guest-kept");
    assertEquals(w.storage.getItem(STORAGE_KEY), JSON.stringify(guest));
    // A registered session fails closed, untouched.
    const w2 = makeWorld(mode);
    w2.storage.setItem(C.SESSION_JOURNAL_KEY, "{not json");
    w2.storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
    const before = w2.storage.snapshot();
    const tab2 = await openTab(w2, "restart");
    assertEquals((await startGuest(tab2, "guest-new")).status, "failed-closed");
    assertEquals(w2.storage.snapshot(), before);
  });

  for (const kind of ["corrupt", "mismatched"] as const) {
    for (const ending of ["cancel", "lease expiry"] as const) {
      Deno.test(`E2(b)/(c) [${mode}] ${kind} journal + preserved guest: begin then ${ending} returns to withhold, nothing deleted`, async () => {
        const w = makeWorld(mode);
        let clock = Date.now();
        w.storage.setItem(
          C.SESSION_JOURNAL_KEY,
          kind === "corrupt" ? "{not json" : journalValue({ state: "signed-in", userId: "user-other", epoch: 3 }),
        );
        const guest = fakeSession(fakeUser("guest-kept", { anonymous: true }));
        w.storage.setItem(STORAGE_KEY, JSON.stringify(guest));
        w.storage.setItem(`${STORAGE_KEY}-user`, JSON.stringify({ user: guest.user }));
        w.storage.setItem(`${STORAGE_KEY}-code-verifier`, "verifier-synthetic");
        w.storage.setItem(C.GUEST_STASH_KEY, JSON.stringify({ guestUserId: "guest-kept", refreshToken: "rt", token: "t" }));
        const keys = [STORAGE_KEY, `${STORAGE_KEY}-user`, `${STORAGE_KEY}-code-verifier`, C.GUEST_STASH_KEY];
        const bytes = () => keys.map((key) => w.storage.getItem(key));
        const before = bytes();
        const tab = await openTab(w, "restart", new MemoryStorage(), () => clock);
        assertEquals((await tab.coord.readView()).state, "withhold");
        // The user starts Google or email sign-in, which is cancelled or never returns.
        const ticket = await tab.coord.beginIntent({ intent: "signed-in", leaseMs: C.OAUTH_LEASE_MS });
        if (ending === "cancel") {
          await tab.coord.cancelIntent(ticket);
        } else {
          ticket.release();
          clock += C.OAUTH_LEASE_MS + 1;
          await tab.coord.clearInactivePending();
        }
        assertEquals((await tab.coord.readView()).state, "withhold");
        assertEquals(await tab.coord.captureIdentity(), null);
        // The SDK may ask to remove the auth keys; the adapter refuses while withheld.
        const adapter = tab.coord.storageAdapter();
        for (const key of keys.slice(0, 3)) await adapter.removeItem(key);
        await tab.primary.getSession();
        await tab.gate.run();
        assertEquals(tab.applied.at(-1) ?? null, null);
        assertEquals(bytes(), before);
        assertEquals(w.storage.writes.filter((x) => x.op === "remove").length, 0);
        if (mode !== "native") {
          const attrs = shellAttrs(w.storage);
          assertEquals([attrs.auth, attrs.profile, attrs.join], [true, false, true]);
        }
        // "Try it without an account" still restores the same guest locally.
        const callsBefore = w.server.calls.length;
        const started = await startGuest(tab, "guest-new");
        assertEquals([started.status, started.userId], ["adopted", "guest-kept"]);
        assertEquals(w.server.calls.length, callsBefore);
        assertEquals([journalOf(w).confirmed.state, journalOf(w).confirmed.userId], ["guest-start", "guest-kept"]);
        assertEquals(bytes(), before);
      });
    }
  }

  Deno.test(`E2(d) [${mode}] upgrade from an older build: adopt once at epoch 1 and wrap the plain label once`, async () => {
    const w = makeWorld(mode);
    w.storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
    w.storage.setItem(C.PROFILE_LABEL_KEY, "Legacy Name");
    const tab = await openTab(w, "upgrade");
    const j = journalOf(w);
    assertEquals([j.epoch, j.confirmed.epoch, j.confirmed.userId, j.confirmed.state], [1, 1, "user-A", "signed-in"]);
    assertEquals(JSON.parse(w.storage.getItem(C.PROFILE_LABEL_KEY)!), { v: 1, userId: "user-A", label: "Legacy Name" });
    await tab.coord.adoptIfMissing();
    assertEquals(journalOf(w).epoch, 1);
    assertEquals(JSON.parse(w.storage.getItem(C.PROFILE_LABEL_KEY)!).label, "Legacy Name");
    assertEquals((await tab.primary.getSession()).data.session?.user.id, "user-A");
    if (mode !== "native") assertEquals(shellAttrs(w.storage).name, "Legacy Name");
  });
}

Deno.test("E2(e) label binding: a late fetch for A never labels B; blank name paints the fallback", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  w.server.addUser(fakeUser("user-B"));
  const tab = await openTab(w, "tab-1");
  await signInAs(tab, "user-B");
  assertEquals(await tab.coord.rememberProfileLabel("user-A", "Name A"), false);
  assertEquals(w.storage.getItem(C.PROFILE_LABEL_KEY), null);
  assertEquals(await tab.coord.rememberProfileLabel("user-B", "   "), true);
  assertEquals(JSON.parse(w.storage.getItem(C.PROFILE_LABEL_KEY)!), { v: 1, userId: "user-B", label: "" });
  assertEquals(shellAttrs(w.storage).name, C.PROFILE_LABEL_FALLBACK);
  w.storage.setItem(C.PROFILE_LABEL_KEY, "Unkeyed Legacy");
  assertEquals(shellAttrs(w.storage).name, C.PROFILE_LABEL_FALLBACK);
  w.storage.setItem(C.PROFILE_LABEL_KEY, C.boundLabelValue("user-B", "Name B"));
  assertEquals(shellAttrs(w.storage).name, "Name B");
  await logout(tab);
  assertEquals(await tab.coord.rememberProfileLabel("user-B", "Name B"), false);
});

for (const mode of MODES) {
  Deno.test(`E3 [${mode}] a late 401 or fatal refresh from A after a switch to B never signs B out`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const identityA = (await tab.coord.captureIdentity())!;
    const a = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!;
    w.server.fatalRefresh.add(a.refresh_token!);
    const release = w.server.gate(/grant_type=refresh_token/);
    const refresh = C.refreshCurrentIdentity(refreshDeps(tab));
    await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
    await signInAs(tab, "user-B");
    release();
    const r = await refresh;
    assertEquals(r.signedOut, false);
    let signOutCalls = 0;
    const msg = await handleUnauthorizedResponse(
      "sign-out-local",
      () => {
        signOutCalls += 1;
        return Promise.resolve({ error: null });
      },
      async () => (await tab.coord.commitSignOutIfCurrent({ identity: identityA, sentAccessToken: a.access_token })).ok,
    ).catch((error: Error) => error.message);
    assertEquals(msg, "Unauthorized");
    assertEquals(signOutCalls, 0);
    assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["user-B", "user-B"]);
  });

  Deno.test(`E3 [${mode}] the API call for A after a switch to B rejects "Unauthorized", is superseded, and never signs out`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const identityA = (await tab.coord.captureIdentity())!;
    const sentA = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.access_token;
    await signInAs(tab, "user-B");
    let signOutCalls = 0;
    const signOutLocal = () => {
      signOutCalls += 1;
      return Promise.resolve({ error: null });
    };
    for (const method of ["GET", "POST"]) {
      const error = await C.settleAuthenticatedResponse({
        status: 401,
        method,
        identity: identityA,
        sentAccessToken: sentA,
        coordinator: tab.coord,
        handleUnauthorized: (shouldSignOut) => handleUnauthorizedResponse("sign-out-local", signOutLocal, shouldSignOut),
      }).then(() => null, (e: unknown) => e);
      // Today's error: a plain Error whose message is "Unauthorized"...
      assert(error instanceof Error, `${method} rejects`);
      assertEquals([error.name, error.message], ["Error", "Unauthorized"]);
      // ...that query retry recognises as superseded, so it retries once under
      // B and never reaches B's screen as an error.
      assert(C.isSupersededSessionError(error));
      assertEquals([C.supersededAwareRetry(0, error), C.supersededAwareRetry(1, error)], [true, false]);
    }
    assertEquals(signOutCalls, 0);
    assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["user-B", "user-B"]);
    // A genuine 401 for B's own stored token still signs out and is not superseded.
    const identityB = (await tab.coord.captureIdentity())!;
    const sentB = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!.access_token;
    const own = await C.settleAuthenticatedResponse({
      status: 401,
      method: "GET",
      identity: identityB,
      sentAccessToken: sentB,
      coordinator: tab.coord,
      handleUnauthorized: (shouldSignOut) =>
        handleUnauthorizedResponse("sign-out-local", () => tab.primary.signOut({ scope: "local" }), shouldSignOut),
    }).then(() => null, (e: unknown) => e as Error);
    assertEquals(own?.message, "Unauthorized");
    assert(!C.isSupersededSessionError(own));
    assertEquals([journalOf(w).confirmed.state, storedUser(w)], ["signed-out", null]);
  });

  Deno.test(`D3/H [${mode}] a same-identity save never fails a read in flight for the same user; a switch still does`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    assertEquals((await startGuest(tab, "guest-U1")).status, "committed");
    const identity = (await tab.coord.captureIdentity())!;
    const current = (await tab.coord.readActiveSession())!;
    // The guest saves the account (link) while a read is in flight.
    const ticket = await tab.coord.beginIntent({ intent: "link", expectedUserId: "guest-U1" });
    const saved = await tab.coord.commitSameIdentityIfCurrent(
      ticket,
      { userId: "guest-U1", startingRefreshToken: current.refresh_token ?? null },
      { ...current, user: { ...current.user, is_anonymous: false } },
    );
    assert(saved.ok);
    assert((await tab.coord.captureIdentity())!.epoch !== identity.epoch, "the save advanced the epoch");
    const settle = (status: number, method: string) =>
      C.settleAuthenticatedResponse({
        status,
        method,
        identity,
        sentAccessToken: current.access_token,
        coordinator: tab.coord,
        handleUnauthorized: (shouldSignOut) =>
          handleUnauthorizedResponse("sign-out-local", () => Promise.resolve({ error: null }), shouldSignOut),
      });
    await settle(200, "GET");
    await settle(200, "HEAD");
    // A real switch to another person still fails the in-flight read once.
    assertEquals((await signInAs(tab, "user-B")).status, "committed");
    await assertRejects(() => settle(200, "GET"), C.StaleSessionWriteError);
    // Writes are never failed after the fact.
    await settle(200, "POST");
  });

  Deno.test(`E4 [${mode}] linkIdentity and updateUser keep U1, flip is_anonymous, drop a stale SIGNED_OUT`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-B"));
    const tab = await openTab(w, "tab-1");
    assertEquals((await startGuest(tab, "guest-U1")).status, "committed");
    const stash = seedStash(w, "guest-U1", "link-stash");
    // linkIdentity (id token) through the shared runSameIdentityChange that
    // guestUpgrade.linkGuestProvider / linkGuestEmail call.
    const isolated = (attemptId: string, seed: Record<string, string>) =>
      new AuthClient(
        C.isolatedAuthClientOptions({ url: AUTH_URL, anonKey: ANON_KEY, attemptId, seed, fetch: w.server.fetch })
          .options,
      );
    const readSession = async (client: Client) => (await client.getSession()).data.session as Any;
    const committed = await C.runSameIdentityChange({
      coordinator: tab.coord,
      createClient: isolated,
      run: (client) =>
        client.linkIdentity({
          provider: "google",
          token: fakeJwt({ sub: "guest-U1", exp: nowSeconds() + 600 }),
        } as Any),
      readSession,
    });
    assertEquals(committed.status, "committed");
    const stored = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!;
    assertEquals([stored.user.id, stored.user.is_anonymous], ["guest-U1", false]);
    assertEquals(journalOf(w).confirmed.state, "link");
    assert(await tab.coord.clearStashIfMatches(refOf(stash)));
    // A stale SIGNED_OUT delivered after the confirm is rejected.
    assertEquals(C.decideAuthEvent(await tab.coord.readView(), null, "SIGNED_OUT"), "ignore");
    assertEquals(C.decideAuthEvent(await tab.coord.readView(), "guest-U1", "USER_UPDATED"), "apply-view");
    // updateUser (email save) on a seeded isolated client, then a stale one after a switch.
    const late = await C.runSameIdentityChange({
      coordinator: tab.coord,
      createClient: isolated,
      run: async (client) => {
        const result = await client.updateUser({ data: { full_name: "Saved Name" } });
        await signInAs(tab, "user-B");
        return result;
      },
      readSession,
    });
    assertEquals(late.status, "stale");
    assertEquals(storedUser(w), "user-B");
  });
}

Deno.test("E4 same-identity rotation fence keeps a pair rotated meanwhile", async () => {
  const w = makeWorld("web-locks");
  const tab = await openTab(w, "tab-1");
  await startGuest(tab, "guest-U1");
  const start = (await tab.coord.readActiveSession())!;
  const ticket = await tab.coord.beginIntent({ intent: "link", expectedUserId: "guest-U1" });
  // A refresh rotates the stored pair while the link is in flight.
  const r = await C.refreshCurrentIdentity(refreshDeps(tab));
  const rotated = r.session!;
  assert(rotated.refresh_token !== start.refresh_token);
  const linkedUser = { ...start.user, is_anonymous: false, updated_at: "2026-06-01T00:00:00Z" };
  const result = await tab.coord.commitSameIdentityIfCurrent(
    ticket,
    { userId: "guest-U1", startingRefreshToken: start.refresh_token ?? null },
    { ...start, refresh_token: "rt-from-link", user: linkedUser } as Any,
  );
  assert(result.ok);
  const stored = C.parseStoredSession(w.storage.getItem(STORAGE_KEY))!;
  assertEquals(stored.refresh_token, rotated.refresh_token);
  assertEquals(stored.user.is_anonymous, false);
});

for (const mode of MODES) {
  Deno.test(`F [${mode}] bring-in or discard wins a race with a return; a stale discard keeps a replacement`, async () => {
    const w = makeWorld(mode);
    w.server.addUser(fakeUser("user-A"));
    const tab = await openTab(w, "tab-1");
    await signInAs(tab, "user-A");
    const stash = seedStash(w, "guest-G", "first");
    // onBringIn completes (synthetic merge) while the return waits in lookup.
    const release = w.server.gate(/grant_type=refresh_token/);
    const ret = guestReturn(tab, stash);
    await until(() => w.server.calls.some((c) => c.includes("refresh_token")), "refresh");
    assert(await tab.coord.clearStashIfMatches(refOf(stash)));
    release();
    await assertRejects(() => ret, C.GuestReturnStaleError);
    assertEquals([storedUser(w), w.storage.getItem(C.GUEST_STASH_KEY)], ["user-A", null]);
    // A stale onDiscard finishing after a replacement stash leaves it intact.
    const old = seedStash(w, "guest-G", "old");
    assert(await replaceStash(tab, "replacement"));
    assertEquals(await tab.coord.clearStashIfMatches(refOf(old)), false);
    assertEquals(JSON.parse(w.storage.getItem(C.GUEST_STASH_KEY)!).token, "replacement");
  });
}

Deno.test("G no Web Locks: a later journal from another tab wins the tie-break and drops our write", async () => {
  class RacingStorage extends MemoryStorage {
    inject: string | null = null;
    override setItem(key: string, value: string) {
      super.setItem(key, value);
      if (key === C.SESSION_JOURNAL_KEY && this.inject) {
        const other = this.inject;
        this.inject = null;
        super.setItem(key, other);
      }
    }
  }
  const storage = new RacingStorage();
  const coord = new C.SessionCoordinator({ storageKey: STORAGE_KEY, mode: "web", syncStorage: storage, runtimeOrigin: "tab-1" });
  await coord.adoptIfMissing();
  const ticket = await coord.beginIntent({ intent: "signed-in" });
  storage.inject = journalValue({ state: "signed-in", userId: "user-B", epoch: ticket.epoch + 5 }, null, ticket.epoch + 5);
  const result = await coord.commitSessionIfCurrent(ticket, fakeSession(fakeUser("user-A")) as Any, "signed-in");
  assertEquals(result, { ok: false, reason: "stale" });
  assertEquals(storage.getItem(STORAGE_KEY), null);
  // Deterministic ordering helper.
  const base = JSON.parse(journalValue({ state: "signed-in", userId: "u", epoch: 2 })) as C.SessionJournal;
  assert(C.compareJournals({ ...base, epoch: 3 }, base) > 0);
  assert(C.compareJournals(base, { ...base, confirmed: { ...base.confirmed, updatedAt: 9 } }) < 0);
  assert(C.compareJournals(base, { ...base, confirmed: { ...base.confirmed, ownerOrigin: "zzz" } }) < 0);
});

Deno.test("G blocked localStorage: every path resolves, withholds and deletes nothing", async () => {
  const storage = new MemoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
  storage.throwOnRead = true;
  const coord = new C.SessionCoordinator({ storageKey: STORAGE_KEY, mode: "web", syncStorage: storage, locks: new FakeLocks(), runtimeOrigin: "tab-1" });
  const deadline = <T>(p: Promise<T>) =>
    Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("deadlock")), 2000))]);
  assertEquals((await deadline(coord.adoptIfMissing())).state, "withhold");
  assertEquals(await deadline(coord.readActiveSession()), null);
  assertEquals(await deadline(coord.captureIdentity()), null);
  assertEquals((await deadline(coord.adoptPreservedGuest())).status, "none");
  assertEquals(await deadline(coord.rememberProfileLabel("user-A", "x")), false);
  assertEquals((await deadline(coord.commitSignOutIfCurrent({ identity: { userId: "user-A", epoch: 0 } }))).ok, false);
  await deadline(coord.storageAdapter().removeItem(STORAGE_KEY));
  assertEquals(coord.blockedRemovals, 1);
  storage.throwOnRead = false;
  assert(storage.getItem(STORAGE_KEY));
  // Corrupt journal: a new choice's epoch stays above anything another tab wrote.
  storage.setItem(C.SESSION_JOURNAL_KEY, "{bad");
  const floor = new C.SessionCoordinator({ storageKey: STORAGE_KEY, mode: "web", syncStorage: storage, now: () => 5_000_000 });
  assertEquals((await floor.commitTombstone()).epoch, 5_000_000);
});

// ---------------------------------------------------------------------------
// H: shells and bootstrap share one table; shell markup unchanged from main.

const MAIN_SHELL_HASHES = {
  index: "9543641c3dad78852bdbec19b4fe7d807bb868d047634302c8cbbe95d3e63c72",
  join: "3f947ee15997d4926dbf47f826338b70d5bc6a5d27cbfd7d7bad2d2afcc4020b",
};

Deno.test("H stripped-script shell HTML is byte-identical to main", async () => {
  const logoSrc = "/app/assets/logo.png";
  const base = injectWebProfileShell(injectWebAuthShell(EXPO_INDEX, { logoSrc }));
  const index = injectWebJoinShell(base, { logoSrc });
  const join = injectWebJoinShell(base, { logoSrc, standalone: true });
  assertEquals(await sha256(stripScripts(index)), MAIN_SHELL_HASHES.index);
  assertEquals(await sha256(stripScripts(join)), MAIN_SHELL_HASHES.join);
});

function journalCases(): Array<string | null> {
  return [
    null,
    "{not json",
    JSON.stringify({ v: 2 }),
    journalValue({ state: "signed-out", userId: null, epoch: 2 }),
    journalValue({ state: "withheld", userId: null, epoch: 2 }),
    journalValue({ state: "withheld", userId: null, epoch: 2 }, {
      epoch: 3, attemptId: "w", ownerOrigin: "o", intent: "signed-in", status: "pending",
      expectedUserId: null, stashRef: null, startedAt: 1, expiresAt: 2,
    }, 3),
    journalValue({ state: "signed-in", userId: "user-A", epoch: 2 }),
    journalValue({ state: "signed-in", userId: "user-B", epoch: 2 }),
    journalValue({ state: "guest-start", userId: "guest-G", epoch: 2, isAnonymous: true }),
    journalValue({ state: "link", userId: "user-A", epoch: 2 }),
    journalValue({ state: "signed-in", userId: "user-A", epoch: 3 }, {
      epoch: 4, attemptId: "p", ownerOrigin: "o", intent: "signed-in", status: "pending",
      expectedUserId: null, stashRef: null, startedAt: 1, expiresAt: 2,
    }, 4),
    journalValue({ state: "signed-in", userId: "user-A", epoch: 3 }, { epoch: "x" }, 4),
  ];
}

function tokenCases(): Array<string | null> {
  return [
    null,
    JSON.stringify(fakeSession(fakeUser("user-A", { name: "Name A" }))),
    JSON.stringify(fakeSession(fakeUser("guest-G", { anonymous: true }))),
    JSON.stringify({ currentSession: fakeSession(fakeUser("user-A")) }),
    "not json access_token",
  ];
}

function labelCases(): Array<string | null> {
  return [null, "Plain Legacy", C.boundLabelValue("user-A", "Bound A"), C.boundLabelValue("user-B", "Bound B"), C.boundLabelValue("user-A", "  "), "{\"v\":1}"];
}

function inlineEval(storage: MemoryStorage, body: string) {
  return new Function("localStorage", `${C.SESSION_VIEW_INLINE_JS}${C.PROFILE_LABEL_INLINE_JS}return (${body});`)(storage);
}

Deno.test("H inline shell JS matches decideSessionView, decideProfileLabel and shouldPaint* on every state", () => {
  let checked = 0;
  for (const journal of journalCases()) {
    for (const token of tokenCases()) {
      for (const label of labelCases()) {
        const storage = new MemoryStorage();
        if (journal !== null) storage.setItem(C.SESSION_JOURNAL_KEY, journal);
        if (token !== null) storage.setItem(STORAGE_KEY, token);
        if (label !== null) storage.setItem(C.PROFILE_LABEL_KEY, label);
        const entries = [...storage.map].map(([key, value]) => ({ key, value }));
        const view = C.decideSessionView(entries);
        const inline = inlineEval(storage, "smSessionView()") as { state: string; userId: string | null };
        assertEquals([inline.state, inline.userId], [view.state, view.userId], `${journal} | ${token}`);
        assertEquals(inlineEval(storage, "smProfileLabel()"), C.decideProfileLabel(entries), `${journal} | ${token} | ${label}`);
        const attrs = shellAttrs(storage);
        assertEquals(attrs.auth, shouldPaintWebAuthShell({ search: "", hash: "", storageEntries: entries, pathname: "/app" }));
        assertEquals(attrs.profile, shouldPaintWebProfileShell({ pathname: PROFILE_PATH, search: "", hash: "", storageEntries: entries }));
        assertEquals(attrs.join, shouldPaintWebJoinShell({ pathname: JOIN_PATH, search: "", hash: "", storageEntries: entries }));
        if (attrs.profile) assertEquals(attrs.name, C.decideProfileLabel(entries));
        checked += 1;
      }
    }
  }
  assertEquals(checked, 12 * 5 * 6);
  // The blocked-storage branch of the inline copy withholds like the table.
  const blocked = new MemoryStorage();
  blocked.setItem(STORAGE_KEY, "x");
  blocked.throwOnRead = true;
  assertEquals((inlineEval(blocked, "smSessionView()") as { state: string }).state, C.decideSessionView([], true).state);
});

// ---------------------------------------------------------------------------
// Listeners, ticker and helpers

Deno.test("serialized gate: overlapping signals apply in order and re-check after each await", async () => {
  const w = makeWorld("native");
  w.server.addUser(fakeUser("user-A"));
  w.server.addUser(fakeUser("user-B"));
  const tab = await openTab(w, "p");
  await signInAs(tab, "user-A");
  const order: string[] = [];
  let active = true;
  const gate = C.createSessionGate({
    coordinator: tab.coord,
    apply: (session) => order.push(session?.user.id ?? "none"),
    isActive: () => active,
  });
  const first = gate.run();
  const switching = signInAs(tab, "user-B");
  const second = gate.run();
  await Promise.all([first, second, switching]);
  await gate.run();
  assertEquals(order.at(-1), "user-B");
  for (let i = 1; i < order.length; i += 1) {
    assert(!(order[i - 1] === "user-B" && order[i] === "user-A"), `regressed: ${order}`);
  }
  active = false;
  const n = order.length;
  await gate.run();
  assertEquals(order.length, n);
});

Deno.test("decideAuthEvent: events for another user or a withheld view are ignored", () => {
  const active = C.decideSessionView([
    { key: C.SESSION_JOURNAL_KEY, value: journalValue({ state: "signed-in", userId: "user-B", epoch: 2 }) },
    { key: STORAGE_KEY, value: JSON.stringify(fakeSession(fakeUser("user-B"))) },
  ]);
  assertEquals(C.decideAuthEvent(active, "user-A", "SIGNED_IN"), "ignore");
  assertEquals(C.decideAuthEvent(active, "user-B", "TOKEN_REFRESHED"), "apply-view");
  assertEquals(C.decideAuthEvent(active, null, "SIGNED_OUT"), "ignore");
  const out = C.decideSessionView([{ key: C.SESSION_JOURNAL_KEY, value: journalValue({ state: "signed-out", userId: null, epoch: 3 }) }]);
  assertEquals(C.decideAuthEvent(out, null, "SIGNED_OUT"), "apply-view");
  assertEquals(C.decideAuthEvent(out, "user-A", "SIGNED_IN"), "ignore");
});

Deno.test("refresh ticker: one refresh per expiry window, no overlap, stops cleanly", async () => {
  let fn: (() => void) | null = null;
  let refreshes = 0;
  const gate = deferred();
  let expiresAt = 1000;
  const ticker = C.createRefreshTicker({
    getExpiresAt: () => expiresAt,
    nowSeconds: () => 950,
    refresh: async () => {
      refreshes += 1;
      await gate.promise;
      expiresAt = 5000;
    },
    setIntervalFn: (f) => {
      fn = f;
      return 1;
    },
    clearIntervalFn: () => {
      fn = null;
    },
  });
  ticker.start();
  await ticker.tick();
  assertEquals(refreshes, 1);
  gate.resolve();
  await tick(1);
  await ticker.tick();
  assertEquals(refreshes, 1);
  ticker.stop();
  assertEquals(fn, null);
});

Deno.test("label helpers: normalize, bind and parse", () => {
  assertEquals(C.normalizeLabel("  a   b "), "a b");
  assertEquals(C.normalizeLabel(""), C.PROFILE_LABEL_FALLBACK);
  assertEquals(C.normalizeLabel("x".repeat(90)).length, 80);
  assertEquals(C.parseBoundLabel(C.boundLabelValue("u", "Name")), { v: 1, userId: "u", label: "Name" });
  assertEquals(C.parseBoundLabel("plain"), null);
  assertEquals(C.mergeStoredUser({ id: "u", is_anonymous: false }, { id: "u", is_anonymous: true }).is_anonymous, false);
});

Deno.test("deleteAccount: tombstone before the revoke; a newer sign-in during the revoke survives", async () => {
  const w = makeWorld("web-locks");
  w.server.addUser(fakeUser("user-A"));
  w.server.addUser(fakeUser("user-B"));
  const tab = await openTab(w, "tab-1");
  const other = await openTab(w, "tab-2");
  await signInAs(tab, "user-A");
  const seen: string[] = [];
  await deleteAccount(tab, async () => {
    seen.push(journalOf(w).confirmed.state);
    await signInAs(other, "user-B");
    throw new Error("revoke failed");
  });
  assertEquals(seen, ["signed-out"]);
  assertEquals([journalOf(w).confirmed.userId, storedUser(w)], ["user-B", "user-B"]);
});

Deno.test("G blocked storage: adapter getItem/setItem/removeItem and runSync fail closed without split-brain", async () => {
  const real = new MemoryStorage();
  const initialSessionObj = fakeSession(fakeUser("user-A"));
  const initialSession = JSON.stringify(initialSessionObj);
  real.setItem(STORAGE_KEY, initialSession);
  const realJournal = journalValue({ state: "signed-in", userId: "user-A", epoch: 3 });
  real.setItem(C.SESSION_JOURNAL_KEY, realJournal);

  let throwGet = true;
  let throwSet = true;
  let throwRemove = true;
  let throwSetSessionKey = false;
  let throwJournalReadAfterWrite = false;
  let journalWrites = 0;
  const throwingStorage = {
    getItem(key: string): string | null {
      if (throwJournalReadAfterWrite && key === C.SESSION_JOURNAL_KEY && journalWrites > 0) {
        throw new Error("SecurityError: re-read");
      }
      if (throwGet) throw new Error("SecurityError: getItem");
      return real.getItem(key);
    },
    setItem(key: string, value: string): void {
      if (key === C.SESSION_JOURNAL_KEY) journalWrites += 1;
      if (throwSet || (throwSetSessionKey && key === STORAGE_KEY)) {
        throw new Error("SecurityError: setItem");
      }
      real.setItem(key, value);
    },
    removeItem(key: string): void {
      if (throwRemove) throw new Error("SecurityError: removeItem");
      real.removeItem(key);
    },
  };

  // All ops throw (including with no navigator.locks).
  const coord = new C.SessionCoordinator({
    storageKey: STORAGE_KEY,
    mode: "web",
    syncStorage: throwingStorage,
    locks: null,
    sessionStore: throwingStorage,
    runtimeOrigin: "tab-blocked",
  });
  const adapter = coord.storageAdapter();
  assertEquals(await adapter.getItem(STORAGE_KEY), null);
  assertEquals(await adapter.getItem(`${STORAGE_KEY}-user`), null);
  assertEquals(await adapter.getItem(`${STORAGE_KEY}-code-verifier`), null);
  let setErr: unknown = null;
  try {
    await adapter.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-B"))));
  } catch (error) {
    setErr = error;
  }
  assert(setErr instanceof C.StaleSessionWriteError);
  await adapter.removeItem(STORAGE_KEY);
  assertEquals(coord.blockedRemovals, 1);

  // Primary verifier key fails closed on write/read/remove throws (never silently cached in memoryFallback).
  let verifierErr: unknown = null;
  try {
    await adapter.setItem(`${STORAGE_KEY}-code-verifier`, "verifier-1");
  } catch (error) {
    verifierErr = error;
  }
  assert(verifierErr instanceof C.StaleSessionWriteError);
  assertEquals(await adapter.getItem(`${STORAGE_KEY}-code-verifier`), null);
  await adapter.removeItem(`${STORAGE_KEY}-code-verifier`);
  assertEquals(coord.blockedRemovals, 2);

  // Non-primary keys support set/get/remove in single-tab in-memory storage.
  await adapter.setItem("other-non-primary-key", "val-1");
  assertEquals(await adapter.getItem("other-non-primary-key"), "val-1");
  await adapter.removeItem("other-non-primary-key");
  assertEquals(await adapter.getItem("other-non-primary-key"), null);

  // QuotaExceededError (reads succeed, writes/removes throw): non-primary dirty
  // overrides remain visible instead of being silently dropped by rawGet.
  real.setItem("quota-key", "old-disk");
  throwGet = false;
  await adapter.setItem("quota-key", "new-mem");
  assertEquals(await adapter.getItem("quota-key"), "new-mem");
  await adapter.removeItem("quota-key");
  assertEquals(await adapter.getItem("quota-key"), null);
  // Once real storage writes recover, the override clears and real storage wins.
  throwSet = false;
  throwRemove = false;
  await adapter.setItem("quota-key", "persisted");
  assertEquals(real.getItem("quota-key"), "persisted");
  assertEquals(await adapter.getItem("quota-key"), "persisted");
  throwGet = true;
  throwSet = true;
  throwRemove = true;

  // sessionStore throwing on setItem/getItem/removeItem stays safe.
  coord.rememberRedirectBase({ attemptId: "att-1", epoch: 4, confirmedEpoch: 3, intent: "signed-in", release: () => {} });
  assertEquals(await coord.takeRedirectBase(), null);

  // Confirmed storage untouched.
  assertEquals(real.getItem(STORAGE_KEY), initialSession);
  assertEquals(real.getItem(C.SESSION_JOURNAL_KEY), realJournal);

  // Reads work, writes/removes throw: beginIntent rejects (no false-success ticket),
  // and real storage is untouched.
  throwGet = false;
  throwSet = true;
  throwRemove = true;
  const writesBefore = real.writes.length;
  let beginErr: unknown = null;
  try {
    await coord.beginIntent({ intent: "signed-in", leaseMs: 10_000 });
  } catch (error) {
    beginErr = error;
  }
  assert(beginErr instanceof Error);
  assertEquals(real.writes.length, writesBefore);
  assertEquals(real.getItem(STORAGE_KEY), initialSession);
  assertEquals(real.getItem(C.SESSION_JOURNAL_KEY), realJournal);

  // Finding 2: failed storageAdapter().setItem(STORAGE_KEY) fails closed and must
  // NOT retire the still-stored refresh token.
  const rotated1 = { ...initialSessionObj, access_token: "acc-r1", refresh_token: "rt-r1" };
  let adapterWriteErr: unknown = null;
  try {
    await adapter.setItem(STORAGE_KEY, JSON.stringify(rotated1));
  } catch (error) {
    adapterWriteErr = error;
  }
  assert(adapterWriteErr instanceof C.StaleSessionWriteError);
  throwSet = false;
  throwRemove = false;
  // Simulate another tab having written rt-r2 directly, then confirm the
  // original refresh token was NOT added to retiredRefreshTokens by the failed write.
  const rotated2 = { ...initialSessionObj, access_token: "acc-r2", refresh_token: "rt-r2" };
  real.setItem(STORAGE_KEY, JSON.stringify(rotated2));
  await adapter.setItem(STORAGE_KEY, JSON.stringify(initialSessionObj));
  assertEquals(JSON.parse(real.getItem(STORAGE_KEY)!).refresh_token, initialSessionObj.refresh_token);

  // Finding 1B: journalWrite succeeds, paired STORAGE_KEY write throws ->
  // journal rolls back to its pre-write value and commit returns reason: "storage".
  const preJournal = real.getItem(C.SESSION_JOURNAL_KEY)!;
  const preSession = real.getItem(STORAGE_KEY)!;
  const ticket1b = await coord.beginIntent({ intent: "signed-in", leaseMs: 10_000 });
  const preCommitJournal = real.getItem(C.SESSION_JOURNAL_KEY)!;
  throwSetSessionKey = true;
  const res1b = await coord.commitSessionIfCurrent(
    ticket1b,
    fakeSession(fakeUser("user-B")) as unknown as C.StoredSession,
    "signed-in",
  );
  throwSetSessionKey = false;
  assertEquals(res1b, { ok: false, reason: "storage" });
  assertEquals(real.getItem(STORAGE_KEY), preSession);
  assertEquals(real.getItem(C.SESSION_JOURNAL_KEY), preCommitJournal);
  assert(preJournal !== preCommitJournal);
  // Confirm Finding 1B rollback did NOT retire the pre-existing stored refresh token.
  const storedPre1b = JSON.parse(preSession) as { refresh_token: string };
  real.setItem(STORAGE_KEY, JSON.stringify({ ...initialSessionObj, access_token: "acc-r3", refresh_token: "rt-r3" }));
  await adapter.setItem(STORAGE_KEY, preSession);
  assertEquals(JSON.parse(real.getItem(STORAGE_KEY)!).refresh_token, storedPre1b.refresh_token);

  // Finding 1A: no-locks post-write journal re-read throws during a paired
  // commit -> paired STORAGE_KEY write still lands so real storage stays consistent.
  const coord2 = new C.SessionCoordinator({
    storageKey: STORAGE_KEY,
    mode: "web",
    syncStorage: throwingStorage,
    locks: null,
    runtimeOrigin: "tab-reread",
  });
  const ticket1a = await coord2.beginIntent({ intent: "signed-in", leaseMs: 10_000 });
  throwJournalReadAfterWrite = true;
  journalWrites = 0;
  const res1a = await coord2.commitSessionIfCurrent(
    ticket1a,
    fakeSession(fakeUser("user-C")) as unknown as C.StoredSession,
    "signed-in",
  );
  throwJournalReadAfterWrite = false;
  assertEquals(res1a.ok, true);
  assertEquals((await coord2.readView()).state, "active");
  assertEquals((await coord2.readView()).userId, "user-C");
  assertEquals(JSON.parse(real.getItem(STORAGE_KEY)!).user.id, "user-C");
});

Deno.test("G throwing sessionStore removeItem still returns read redirect base", async () => {
  const real = new MemoryStorage();
  real.setItem(C.SESSION_JOURNAL_KEY, journalValue({ state: "signed-in", userId: "user-A", epoch: 3 }));
  const ss = {
    getItem: (key: string) =>
      key === C.BASE_CONFIRMED_EPOCH_KEY ? JSON.stringify({ confirmedEpoch: 2, attemptId: "att-ss" }) : null,
    setItem: () => {
      throw new Error("SecurityError: setItem");
    },
    removeItem: () => {
      throw new Error("SecurityError: removeItem");
    },
  };
  const coord = new C.SessionCoordinator({
    storageKey: STORAGE_KEY,
    mode: "web",
    syncStorage: real,
    sessionStore: ss,
    locks: null,
    runtimeOrigin: "tab-ss",
  });
  coord.rememberRedirectBase({ attemptId: "att-x", epoch: 4, confirmedEpoch: 3, intent: "signed-in", release: () => {} });
  assertEquals(await coord.takeRedirectBase(), { confirmedEpoch: 2, attemptId: "att-ss" });
});

Deno.test("G readActiveSession catches sync getItem throwing after readView", async () => {
  let reads = 0;
  const real = new MemoryStorage();
  real.setItem(C.SESSION_JOURNAL_KEY, journalValue({ state: "signed-in", userId: "user-A", epoch: 1 }));
  real.setItem(STORAGE_KEY, JSON.stringify(fakeSession(fakeUser("user-A"))));
  const flaky = {
    getItem(key: string): string | null {
      reads += 1;
      if (reads >= 3) throw new Error("SecurityError: late read");
      return real.getItem(key);
    },
    setItem: (k: string, v: string) => real.setItem(k, v),
    removeItem: (k: string) => real.removeItem(k),
  };
  const coord = new C.SessionCoordinator({ storageKey: STORAGE_KEY, mode: "web", syncStorage: flaky, locks: null });
  assertEquals(await coord.readActiveSession(), null);
});

Deno.test("G navigator.locks unavailable: serializes single-tab intents and tie-breaks cleanly", async () => {
  const real = new MemoryStorage();
  const a = new C.SessionCoordinator({
    storageKey: STORAGE_KEY,
    mode: "web",
    syncStorage: real,
    locks: null,
    runtimeOrigin: "tab-a",
  });
  const b = new C.SessionCoordinator({
    storageKey: STORAGE_KEY,
    mode: "web",
    syncStorage: real,
    locks: null,
    runtimeOrigin: "tab-b",
  });
  assertEquals((await a.adoptIfMissing()).state, "signed-out");
  const ta = await a.beginIntent({ intent: "signed-in", leaseMs: 10_000 });
  const tb = await b.beginIntent({ intent: "signed-in", leaseMs: 10_000 });
  const ra = await a.commitSessionIfCurrent(ta, fakeSession(fakeUser("user-A")) as unknown as C.StoredSession, "signed-in");
  const rb = await b.commitSessionIfCurrent(tb, fakeSession(fakeUser("user-B")) as unknown as C.StoredSession, "signed-in");
  assertEquals(ra.ok, false);
  assertEquals(rb.ok, true);
  assertEquals(parseJournalHelper(real.getItem(C.SESSION_JOURNAL_KEY)).confirmed.userId, "user-B");
});

function parseJournalHelper(raw: string | null) {
  assert(raw !== null);
  return JSON.parse(raw) as { confirmed: { state: string; userId: string | null } };
}
