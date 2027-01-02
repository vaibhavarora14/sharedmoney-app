import { assertEquals } from "jsr:@std/assert@1";
import { guestCleanupVisible, guestEntryVisible } from "./guestMode.ts";
import {
  bundledFlagEnv,
  DEFAULT_FLAG_HOST,
  fetchRemoteFlag,
  fetchRemoteFlags,
  REMOTE_FLAG_ENV,
  REMOTE_FLAG_KEYS,
  REMOTE_FLAG_WAIT_MS,
  remoteFlagOverride,
  remoteFlagState,
  resolveRemoteFlag,
  getRemoteFlagUserId,
  resolveFlagDistinctId,
  setRemoteFlagUserId,
  subscribeRemoteFlagUserId,
  type RemoteFlagDeps,
} from "./remoteFlags.ts";

// The redesign is always on: its four former gates are no longer remote flags.
const REMOVED_REDESIGN_KEYS = ["people_home", "split_fast_path", "solo_guard", "invite_claim"];
const REMOVED_REDESIGN_ENV = [
  "EXPO_PUBLIC_PEOPLE_HOME",
  "EXPO_PUBLIC_SPLIT_FAST_PATH",
  "EXPO_PUBLIC_SOLO_GUARD",
  "EXPO_PUBLIC_INVITE_CLAIM",
];
const WITH_TOKEN = { EXPO_PUBLIC_POSTHOG_KEY: "phc_test" };

type Call = { url: string; body: Record<string, unknown> };

function depsReturning(payload: unknown, opts: { ok?: boolean; env?: Record<string, string | undefined> } = {}) {
  const calls: Call[] = [];
  const deps: RemoteFlagDeps = {
    env: opts.env ?? WITH_TOKEN,
    distinctId: () => Promise.resolve("device-1"),
    fetchImpl: (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return Promise.resolve({ ok: opts.ok ?? true, json: () => Promise.resolve(payload) });
    },
  };
  return { deps, calls };
}

function flagsOn(...keys: string[]) {
  return { flags: Object.fromEntries(keys.map((k) => [k, { enabled: true }])) };
}

Deno.test("registry has only the guest keys, each with an EXPO_PUBLIC_ override", () => {
  assertEquals([...REMOTE_FLAG_KEYS], ["guest_mode", "guest_entry_v2", "guest_cleanup"]);
  assertEquals(REMOTE_FLAG_ENV, {
    guest_mode: "EXPO_PUBLIC_GUEST_MODE",
    guest_entry_v2: "EXPO_PUBLIC_GUEST_ENTRY_V2",
    guest_cleanup: "EXPO_PUBLIC_GUEST_CLEANUP",
  });
});

Deno.test("the redesign's former gates are gone: no keys, no env overrides read", () => {
  for (const key of REMOVED_REDESIGN_KEYS) {
    assertEquals((REMOTE_FLAG_KEYS as readonly string[]).includes(key), false);
  }
  const envNames = Object.values(REMOTE_FLAG_ENV);
  const bundled = Object.keys(bundledFlagEnv());
  for (const name of REMOVED_REDESIGN_ENV) {
    assertEquals(envNames.includes(name), false);
    assertEquals(bundled.includes(name), false, `${name} is no longer read`);
  }
});

Deno.test("override precedence: env override beats remote, remote beats default off", () => {
  assertEquals(resolveRemoteFlag({ envOverride: true, remoteEnabled: false }), true);
  assertEquals(resolveRemoteFlag({ envOverride: false, remoteEnabled: true }), false);
  assertEquals(resolveRemoteFlag({ envOverride: null, remoteEnabled: true }), true);
  assertEquals(resolveRemoteFlag({ envOverride: null, remoteEnabled: false }), false);
});

Deno.test("env override parses true/1 and false/0 per key; anything else is no override", () => {
  for (const key of REMOTE_FLAG_KEYS) {
    const name = REMOTE_FLAG_ENV[key];
    assertEquals(remoteFlagOverride(key, {}), null);
    assertEquals(remoteFlagOverride(key, { [name]: "true" }), true);
    assertEquals(remoteFlagOverride(key, { [name]: " 1 " }), true);
    assertEquals(remoteFlagOverride(key, { [name]: "FALSE" }), false);
    assertEquals(remoteFlagOverride(key, { [name]: "0" }), false);
    assertEquals(remoteFlagOverride(key, { [name]: "yes" }), null);
    assertEquals(remoteFlagOverride(key, { [name]: "" }), null);
  }
  // One key's override does not leak into another.
  assertEquals(remoteFlagOverride("guest_cleanup", { EXPO_PUBLIC_GUEST_MODE: "true" }), null);
});

Deno.test("flags are off by default with no env at all", async () => {
  for (const key of REMOTE_FLAG_KEYS) {
    assertEquals(resolveRemoteFlag({ envOverride: remoteFlagOverride(key, {}), remoteEnabled: false }), false);
    const { deps, calls } = depsReturning(flagsOn(key), { env: {} });
    assertEquals(await fetchRemoteFlag(key, deps), false);
    assertEquals(calls.length, 0, "no PostHog key means no request");
  }
});

Deno.test("remote true turns a flag on; only that key", async () => {
  const { deps, calls } = depsReturning(flagsOn("guest_cleanup"));
  assertEquals(await fetchRemoteFlag("guest_cleanup", deps), true);
  assertEquals(await fetchRemoteFlag("guest_mode", deps), false);
  assertEquals(calls[0].url, `${DEFAULT_FLAG_HOST}/flags?v=2`);
  assertEquals(calls[0].body, { api_key: "phc_test", distinct_id: "device-1", person_properties: {} });
});

// #804: the guest_mode flag is limited to `platform = web`, so every request
// must say which platform asks. Old phone builds send no platform and match
// nothing, which hides the guest button they cannot use.
Deno.test("the flag request sends this app's platform as a person property", async () => {
  for (const platform of ["web", "ios", "android"]) {
    const { deps, calls } = depsReturning(flagsOn("guest_mode"));
    await fetchRemoteFlags({ ...deps, platform });
    assertEquals(calls.length, 1);
    assertEquals(calls[0].body, {
      api_key: "phc_test",
      distinct_id: "device-1",
      person_properties: { platform },
    });
  }
});

Deno.test("missing flag key in the PostHog response means off", async () => {
  for (const payload of [{ flags: {} }, {}, { flags: { guest_mode: {} } }, null]) {
    const { deps } = depsReturning(payload);
    assertEquals(await fetchRemoteFlag("guest_mode", deps), false);
  }
});

Deno.test("non-boolean-true enabled values mean off", async () => {
  for (const enabled of ["true", 1, "on", null]) {
    const { deps } = depsReturning({ flags: { guest_cleanup: { enabled } } });
    assertEquals(await fetchRemoteFlag("guest_cleanup", deps), false);
  }
});

Deno.test("network failure means off", async () => {
  const deps: RemoteFlagDeps = {
    env: WITH_TOKEN,
    distinctId: () => Promise.resolve("device-1"),
    fetchImpl: () => Promise.reject(new TypeError("Network request failed")),
  };
  for (const key of REMOTE_FLAG_KEYS) assertEquals(await fetchRemoteFlag(key, deps), false);
});

Deno.test("HTTP error, evaluation errors, bad JSON and storage failure all mean off", async () => {
  assertEquals(await fetchRemoteFlag("guest_cleanup", depsReturning(flagsOn("guest_cleanup"), { ok: false }).deps), false);
  assertEquals(
    await fetchRemoteFlag(
      "guest_cleanup",
      depsReturning({ ...flagsOn("guest_cleanup"), errorsWhileComputingFlags: true }).deps,
    ),
    false,
  );
  const badJson: RemoteFlagDeps = {
    env: WITH_TOKEN,
    distinctId: () => Promise.resolve("device-1"),
    fetchImpl: () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError("bad json")) }),
  };
  assertEquals(await fetchRemoteFlag("guest_cleanup", badJson), false);
  const badStorage: RemoteFlagDeps = {
    ...depsReturning(flagsOn("guest_cleanup")).deps,
    distinctId: () => Promise.reject(new Error("storage unavailable")),
  };
  assertEquals(await fetchRemoteFlag("guest_cleanup", badStorage), false);
});

Deno.test("custom host is used with trailing slash trimmed; blank host falls back", async () => {
  const custom = depsReturning(flagsOn("guest_mode"), {
    env: { ...WITH_TOKEN, EXPO_PUBLIC_POSTHOG_HOST: " https://eu.i.posthog.com/ " },
  });
  await fetchRemoteFlag("guest_mode", custom.deps);
  assertEquals(custom.calls[0].url, "https://eu.i.posthog.com/flags?v=2");
  const blank = depsReturning(flagsOn("guest_mode"), { env: { ...WITH_TOKEN, EXPO_PUBLIC_POSTHOG_HOST: "  " } });
  await fetchRemoteFlag("guest_mode", blank.deps);
  assertEquals(blank.calls[0].url, `${DEFAULT_FLAG_HOST}/flags?v=2`);
});

Deno.test("guest flags unchanged: same keys, env names, default off, and same resolution as guestMode", async () => {
  assertEquals(REMOTE_FLAG_ENV.guest_mode, "EXPO_PUBLIC_GUEST_MODE");
  assertEquals(REMOTE_FLAG_ENV.guest_cleanup, "EXPO_PUBLIC_GUEST_CLEANUP");
  for (const envOverride of [true, false, null]) {
    for (const remoteEnabled of [true, false]) {
      const input = { envOverride, remoteEnabled };
      assertEquals(resolveRemoteFlag(input), guestEntryVisible(input));
      assertEquals(resolveRemoteFlag(input), guestCleanupVisible(input));
    }
  }
  const { deps } = depsReturning(flagsOn("guest_mode"));
  assertEquals(await fetchRemoteFlag("guest_mode", deps), true);
  assertEquals(await fetchRemoteFlag("guest_cleanup", deps), false);
  assertEquals(await fetchRemoteFlag("guest_mode", depsReturning(flagsOn("guest_mode"), { env: {} }).deps), false);
});

Deno.test("flag state: unknown until the remote answers, the wait runs out, or an override is set", () => {
  const unknown = remoteFlagState({ envOverride: null, remoteEnabled: null, waitedOut: false });
  assertEquals(unknown, { enabled: false, resolved: false });
  assertEquals(remoteFlagState({ envOverride: null, remoteEnabled: true, waitedOut: false }), { enabled: true, resolved: true });
  assertEquals(remoteFlagState({ envOverride: null, remoteEnabled: false, waitedOut: false }), { enabled: false, resolved: true });
  // No answer in time: known, and off (today's behaviour).
  assertEquals(remoteFlagState({ envOverride: null, remoteEnabled: null, waitedOut: true }), { enabled: false, resolved: true });
  // Env override: known at once, no waiting.
  assertEquals(remoteFlagState({ envOverride: true, remoteEnabled: null, waitedOut: false }), { enabled: true, resolved: true });
  assertEquals(remoteFlagState({ envOverride: false, remoteEnabled: true, waitedOut: false }), { enabled: false, resolved: true });
  // A few seconds at most.
  assertEquals(REMOTE_FLAG_WAIT_MS > 0 && REMOTE_FLAG_WAIT_MS <= 5000, true);
});

Deno.test("flag distinct_id: signed-in account id, install id when signed out or a seed account", async () => {
  const installId = () => Promise.resolve("guest-flag-abc");
  const isSeedUserId = (id: string) => id === "seed-user";
  assertEquals(await resolveFlagDistinctId({ userId: "user-1", isSeedUserId, installId }), "user-1");
  assertEquals(await resolveFlagDistinctId({ userId: null, isSeedUserId, installId }), "guest-flag-abc");
  assertEquals(await resolveFlagDistinctId({ userId: "seed-user", isSeedUserId, installId }), "guest-flag-abc");

  const calls: Call[] = [];
  await fetchRemoteFlag("guest_mode", {
    env: WITH_TOKEN,
    distinctId: () => resolveFlagDistinctId({ userId: "user-1", isSeedUserId, installId }),
    fetchImpl: (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve(flagsOn("guest_mode")) });
    },
  });
  assertEquals(calls[0].body.distinct_id, "user-1");
});

Deno.test("flag account: set, notify on change only, clear on sign-out", () => {
  setRemoteFlagUserId(null);
  let notified = 0;
  const unsubscribe = subscribeRemoteFlagUserId(() => notified++);
  setRemoteFlagUserId("user-1");
  setRemoteFlagUserId("user-1");
  assertEquals(getRemoteFlagUserId(), "user-1");
  assertEquals(notified, 1);
  setRemoteFlagUserId("  ");
  assertEquals(getRemoteFlagUserId(), null);
  assertEquals(notified, 2);
  unsubscribe();
  setRemoteFlagUserId("user-2");
  assertEquals(notified, 2);
  setRemoteFlagUserId(null);
});

Deno.test("one /flags request answers every flag; no usable answer is null, no key is all off", async () => {
  const { deps, calls } = depsReturning(flagsOn("guest_mode", "people_home"));
  // Only the registry's keys are read; a leftover PostHog flag is ignored.
  assertEquals(await fetchRemoteFlags(deps), {
    guest_mode: true,
    guest_entry_v2: false,
    guest_cleanup: false,
  });
  assertEquals(calls.length, 1);
  assertEquals(await fetchRemoteFlags(depsReturning(flagsOn("guest_mode"), { ok: false }).deps), null);
  assertEquals(await fetchRemoteFlags(depsReturning({ errorsWhileComputingFlags: true }).deps), null);
  assertEquals(await fetchRemoteFlags(depsReturning(flagsOn("guest_mode"), { env: {} }).deps), {});
});
