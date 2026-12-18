import { assertEquals } from "jsr:@std/assert@1";
import {
  createRemoteFlagStore,
  REMOTE_FLAG_CACHE_KEY,
  REMOTE_FLAG_CACHE_LIMIT,
  type RemoteFlagStorage,
} from "./remoteFlagStore.ts";
import { REMOTE_FLAG_WAIT_MS, type RemoteFlagValues } from "./remoteFlags.ts";

const ON: RemoteFlagValues = { people_home: true, split_fast_path: true, solo_guard: true, invite_claim: true };
const OFF: RemoteFlagValues = { people_home: false, split_fast_path: false, solo_guard: false, invite_claim: false };

const tick = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: RemoteFlagStorage = {
    getItem: (key) => Promise.resolve(data.get(key) ?? null),
    setItem: (key, value) => {
      data.set(key, value);
      return Promise.resolve();
    },
  };
  return { storage, data };
}

/** A store with manual timers and a PostHog stand-in answered by hand. */
function harness(opts: { saved?: string; storage?: RemoteFlagStorage } = {}) {
  const memory = memoryStorage(opts.saved ? { [REMOTE_FLAG_CACHE_KEY]: opts.saved } : {});
  const { data } = memory;
  const storage = opts.storage ?? memory.storage;
  const timers: { fn: () => void; ms: number; done: boolean }[] = [];
  const asked: (string | null)[] = [];
  const answers: ((values: RemoteFlagValues | null) => void)[] = [];
  let clock = 1000;
  const store = createRemoteFlagStore({
    storage,
    waitMs: REMOTE_FLAG_WAIT_MS,
    fetchFlags: (userId) => {
      asked.push(userId);
      return new Promise((resolve) => answers.push(resolve));
    },
    setTimer: (fn, ms) => {
      const timer = { fn, ms, done: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as { done: boolean }).done = true;
    },
    now: () => clock++,
  });
  const runTimers = () => {
    for (const timer of timers) {
      if (!timer.done) {
        timer.done = true;
        timer.fn();
      }
    }
  };
  const savedFile = () => JSON.parse(data.get(REMOTE_FLAG_CACHE_KEY) ?? "null");
  return { store, asked, answers, runTimers, timers, savedFile };
}

/** Saved file from a previous launch, as the store writes it. */
function savedFrom(users: Record<string, RemoteFlagValues>, last: string | null) {
  return JSON.stringify({
    last,
    users: Object.fromEntries(Object.entries(users).map(([slot, flags], i) => [slot, { flags, at: i + 1 }])),
  });
}

Deno.test("the startup wait is short (about 1.5 s)", () => {
  assertEquals(REMOTE_FLAG_WAIT_MS, 1500);
});

Deno.test("cold start, no saved answer: not ready until PostHog answers, then its values, saved for next launch", async () => {
  const h = harness();
  h.store.ensure("user-a");
  await tick();
  assertEquals(h.store.snapshot("user-a").ready, false, "waits instead of painting the old shell");
  assertEquals(h.timers[0].ms, 1500);
  h.answers[0](ON);
  await tick();
  assertEquals(h.store.snapshot("user-a"), { ready: true, values: ON, source: "remote" });
  await h.store.flushWrites();
  assertEquals(h.savedFile().users["user:user-a"].flags, ON);
  assertEquals(h.savedFile().last, "user:user-a");
});

Deno.test("warm start, saved answer: ready at once with the saved values, no wait", async () => {
  const h = harness({ saved: savedFrom({ "user:user-a": ON }, "user:user-a") });
  await h.store.hydrate();
  assertEquals(h.store.predicted("people_home"), true, "loading screen can pick the new layout before sign-in is known");
  h.store.ensure("user-a");
  await tick();
  assertEquals(h.store.snapshot("user-a"), { ready: true, values: ON, source: "cache" });
  assertEquals(h.asked, ["user-a"], "PostHog is still asked, for the next launch");
});

Deno.test("warm start: a different PostHog answer is saved for next launch but never swaps this session", async () => {
  const h = harness({ saved: savedFrom({ "user:user-a": ON }, "user:user-a") });
  h.store.ensure("user-a");
  await tick();
  h.answers[0](OFF);
  await tick();
  assertEquals(h.store.snapshot("user-a").values, ON, "the screen keeps its layout");
  await h.store.flushWrites();
  assertEquals(h.savedFile().users["user:user-a"].flags, OFF, "the next launch uses the new answer");
});

Deno.test("timeout path: no answer within the wait uses the default (off); a late answer is saved, not swapped in", async () => {
  const h = harness();
  h.store.ensure("user-a");
  await tick();
  assertEquals(h.store.snapshot("user-a").ready, false);
  h.runTimers();
  assertEquals(h.store.snapshot("user-a"), { ready: true, values: {}, source: "default" });
  h.answers[0](ON);
  await tick();
  assertEquals(h.store.snapshot("user-a").values, {}, "no swap mid-session");
  await h.store.flushWrites();
  assertEquals(h.savedFile().users["user:user-a"].flags, ON);
});

Deno.test("PostHog failure: decides at once (saved value, else off) without waiting out the timer, saves nothing", async () => {
  const cold = harness();
  cold.store.ensure("user-a");
  cold.answers[0](null);
  await tick();
  assertEquals(cold.store.snapshot("user-a"), { ready: true, values: {}, source: "default" });
  await cold.store.flushWrites();
  assertEquals(cold.savedFile()?.users ?? {}, {}, "no flag values are saved from a failure");

  const warm = harness({ saved: savedFrom({ "user:user-a": ON }, "user:user-a") });
  warm.store.ensure("user-a");
  warm.answers[0](null);
  await tick();
  assertEquals(warm.store.snapshot("user-a").values, ON);
});

Deno.test("sign out and sign in as another user: B never sees A's saved or live values", async () => {
  const h = harness({ saved: savedFrom({ "user:user-a": ON }, "user:user-a") });
  h.store.ensure("user-a");
  await tick();
  assertEquals(h.store.snapshot("user-a").values, ON);

  h.store.ensure(null); // signed out
  h.store.ensure("user-b"); // a different account signs in
  await tick();
  assertEquals(h.store.snapshot("user-b").ready, false, "B waits for its own answer");
  assertEquals(h.store.snapshot("user-b").values, {});
  assertEquals(h.store.savedValue("user-b", "people_home"), null);
  assertEquals(h.asked, ["user-a", null, "user-b"]);
  h.answers[2](OFF);
  await tick();
  assertEquals(h.store.snapshot("user-b"), { ready: true, values: OFF, source: "remote" });
  assertEquals(h.store.snapshot("user-a").values, ON, "A's values stay A's");
  await h.store.flushWrites();
  assertEquals(h.savedFile().users["user:user-b"].flags, OFF);
  assertEquals(h.savedFile().users["user:user-a"].flags, ON);
});

Deno.test("asks once per account per session", async () => {
  const h = harness();
  h.store.ensure("user-a");
  h.store.ensure("user-a");
  h.store.ensure("user-a");
  await tick();
  assertEquals(h.asked, ["user-a"]);
});

Deno.test("a broken or foreign saved file is ignored, and unknown keys are dropped", async () => {
  const broken = harness({ saved: "{not json" });
  broken.store.ensure("user-a");
  await tick();
  assertEquals(broken.store.snapshot("user-a").ready, false);
  broken.runTimers();
  assertEquals(broken.store.snapshot("user-a"), { ready: true, values: {}, source: "default" }, "still settles to off");

  const odd = harness({
    saved: JSON.stringify({ last: "user:user-a", users: { "user:user-a": { flags: { people_home: "yes", solo_guard: true, other: true }, at: 1 } } }),
  });
  odd.store.ensure("user-a");
  await tick();
  assertEquals(odd.store.snapshot("user-a").values, { solo_guard: true });
});

Deno.test("keeps only the most recent accounts on the device", async () => {
  const users: Record<string, RemoteFlagValues> = {};
  for (let i = 0; i < REMOTE_FLAG_CACHE_LIMIT; i++) users[`user:old-${i}`] = OFF;
  const h = harness({ saved: savedFrom(users, "user:old-0") });
  h.store.ensure("new");
  h.answers[0](ON);
  await tick();
  await h.store.flushWrites();
  const slots = Object.keys(h.savedFile().users);
  assertEquals(slots.length, REMOTE_FLAG_CACHE_LIMIT);
  assertEquals(slots.includes("user:new"), true);
  assertEquals(slots.includes("user:old-0"), false, "the oldest is dropped");
});

Deno.test("a late signed-out answer never replaces the account used for next launch's guess", async () => {
  // First render runs before sign-in is restored, so the signed-out slot is asked too.
  const h = harness();
  h.store.ensure(null);
  h.store.ensure("user-a");
  await tick();
  assertEquals(h.asked, [null, "user-a"]);
  h.answers[1](ON); // the account answers first
  await tick();
  h.answers[0](OFF); // the signed-out request answers later
  await tick();
  await h.store.flushWrites();
  assertEquals(h.savedFile().last, "user:user-a");

  const next = harness({ saved: JSON.stringify(h.savedFile()) });
  await next.store.hydrate();
  assertEquals(next.store.predicted("people_home"), true, "next launch guesses the new layout");
});

Deno.test("storage that fails to read or write: still decides, never hangs", async () => {
  const failing: RemoteFlagStorage = {
    getItem: () => Promise.reject(new Error("read failed")),
    setItem: () => Promise.reject(new Error("write failed")),
  };
  const h = harness({ storage: failing });
  h.store.ensure("user-a");
  await tick();
  assertEquals(h.store.snapshot("user-a").ready, false);
  h.answers[0](ON);
  await tick();
  assertEquals(h.store.snapshot("user-a"), { ready: true, values: ON, source: "remote" });
  await h.store.flushWrites(); // a failed write is swallowed

  const slow = harness({ storage: { getItem: () => new Promise(() => {}), setItem: () => Promise.resolve() } });
  slow.store.ensure("user-a");
  await tick();
  slow.runTimers();
  assertEquals(slow.store.snapshot("user-a"), { ready: true, values: {}, source: "default" }, "a read that never returns falls back at the timeout");

  const slowButAnswered = harness({ storage: { getItem: () => new Promise(() => {}), setItem: () => Promise.resolve() } });
  slowButAnswered.store.ensure("user-a");
  await tick();
  slowButAnswered.answers[0](ON);
  await tick();
  assertEquals(
    slowButAnswered.store.snapshot("user-a"),
    { ready: true, values: ON, source: "remote" },
    "PostHog's answer is used at once even when the saved file never loads",
  );
});

Deno.test("a new account that never gets an answer still becomes next launch's guess (not the previous account)", async () => {
  const h = harness({ saved: savedFrom({ "user:user-a": ON }, "user:user-a") });
  h.store.ensure("user-b"); // B signs in; PostHog never answers this session
  await tick();
  await h.store.flushWrites();
  assertEquals(h.savedFile().last, "user:user-b");

  const next = harness({ saved: JSON.stringify(h.savedFile()) });
  await next.store.hydrate();
  assertEquals(next.store.predicted("people_home"), null, "no guess from A's saved values for B");
});

Deno.test("signed out: a late PostHog answer still applies (guest button), unlike signed-in layouts", async () => {
  const h = harness();
  h.store.ensure(null);
  await tick();
  h.runTimers(); // PostHog is slow on a fresh install
  assertEquals(h.store.snapshot(null), { ready: true, values: {}, source: "default" });
  h.answers[0]({ guest_mode: true });
  await tick();
  assertEquals(h.store.snapshot(null), { ready: true, values: { guest_mode: true }, source: "remote" });
});

Deno.test("a failed read never overwrites the saved file this session", async () => {
  const writes: string[] = [];
  const h = harness({
    storage: { getItem: () => Promise.reject(new Error("busy")), setItem: (_k, v) => (writes.push(v), Promise.resolve()) },
  });
  h.store.ensure("user-a");
  h.answers[0](ON);
  await tick();
  await h.store.flushWrites();
  assertEquals(h.store.snapshot("user-a").values, ON, "the answer is still used");
  assertEquals(writes, [], "other accounts' saved answers are not wiped");
});

Deno.test("the signed-out slot does not take an account's place, and the account in use is never the one dropped", async () => {
  const users: Record<string, RemoteFlagValues> = { anon: OFF };
  for (let i = 0; i < REMOTE_FLAG_CACHE_LIMIT; i++) users[`user:old-${i}`] = OFF;
  // old-0 is the oldest entry but the account signing in now.
  const h = harness({ saved: savedFrom(users, "user:old-4") });
  h.store.ensure("old-0");
  h.store.ensure("new");
  await tick();
  h.answers[1](ON);
  await tick();
  await h.store.flushWrites();
  const slots = Object.keys(h.savedFile().users);
  assertEquals(slots.length, REMOTE_FLAG_CACHE_LIMIT + 1, "five accounts plus the signed-out slot");
  assertEquals(slots.includes("anon"), true);
  assertEquals(slots.includes("user:old-0"), true, "the account in use was kept");
  assertEquals(slots.includes("user:new"), true);
  assertEquals(slots.includes("user:old-1"), false, "the oldest unused account is dropped");
});
