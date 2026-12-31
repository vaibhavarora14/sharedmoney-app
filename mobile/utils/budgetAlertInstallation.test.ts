import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import {
  BUDGET_ALERT_CONFIRM_INTERVAL_MS,
  type BindRequest,
  type BindResult,
  createBudgetAlertInstallationController,
  type RevokeRequest,
} from "./budgetAlertInstallation.ts";
import {
  createFakeNative,
  deferred,
  type FakeNative,
  identityOf,
  SECRET_A,
  SECRET_B,
  SECRET_C,
  sequentialBytes,
  sequentialUuids,
} from "./budgetAlertFakes.test.ts";

const USER_A = "user-a";
const USER_B = "user-b";
const TOKEN_1 = "ExponentPushToken[synthetic-1]";
const TOKEN_2 = "ExponentPushToken[synthetic-2]";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

type BindHandler = (request: BindRequest) => Promise<BindResult> | BindResult;
type RevokeHandler = (request: RevokeRequest) => Promise<number> | number;

function setup(
  options: { native?: FakeNative; bind?: BindHandler; revoke?: RevokeHandler; randomUUID?: () => string } = {},
) {
  const native = options.native ?? createFakeNative();
  const clock = { now: 1_800_000_000_000 };
  const binds: BindRequest[] = [];
  const revokes: RevokeRequest[] = [];
  const errors: string[] = [];
  let bindHandler: BindHandler = options.bind ?? (() => ({ ok: true, hintSecret: SECRET_A }));
  let revokeHandler: RevokeHandler = options.revoke ?? (() => 200);
  const controller = createBudgetAlertInstallationController({
    native,
    bind: async (request) => {
      binds.push(request);
      return await bindHandler(request);
    },
    revoke: async (request) => {
      revokes.push(request);
      return await revokeHandler(request);
    },
    randomUUID: options.randomUUID ?? sequentialUuids(),
    randomBytes: sequentialBytes(),
    now: () => clock.now,
    platform: "android",
    onError: (stage) => errors.push(stage),
  });
  return {
    native,
    clock,
    binds,
    revokes,
    errors,
    controller,
    setBind(handler: BindHandler) {
      bindHandler = handler;
    },
    setRevoke(handler: RevokeHandler) {
      revokeHandler = handler;
    },
  };
}

async function signInAndBind(t: ReturnType<typeof setup>, userId = USER_A, token = TOKEN_1) {
  t.controller.handleSessionChange(userId);
  await t.controller.onPushRegistered(token, "launch");
  await t.controller.whenIdle();
}

function pending(t: ReturnType<typeof setup>) {
  return (identityOf(t.native).pending_revokes as Array<Record<string, unknown>>) ?? [];
}

Deno.test("bind saves marker and sequence before sending, then writes the hint secret", async () => {
  const t = setup();
  let identityAtSend: Record<string, unknown> | null = null;
  t.setBind(() => {
    identityAtSend = identityOf(t.native);
    return { ok: true, hintSecret: SECRET_A };
  });
  await signInAndBind(t);

  assertEquals(t.binds.length, 1);
  const request = t.binds[0];
  assertEquals(request.seq, 1);
  assertEquals(request.push_token, TOKEN_1);
  assertEquals(request.platform, "android");
  assertEquals(request.alert_contract, 1);
  assertEquals(request.installation_key.length, 43);
  assert(identityAtSend);
  assertEquals((identityAtSend as Record<string, unknown>).bound_account_marker, USER_A);
  assertEquals((identityAtSend as Record<string, unknown>).next_seq, 2);
  assertEquals(t.native.hintSecret, SECRET_A);
  assertEquals(identityOf(t.native).last_confirmed_at, t.clock.now);
});

Deno.test("S18d: A bind in flight, sign-out, A signs in again; the stale response is discarded", async () => {
  const t = setup();
  const first = deferred<BindResult>();
  t.setBind(() => first.promise);
  t.controller.handleSessionChange(USER_A);
  const inFlight = t.controller.onPushRegistered(TOKEN_1, "launch");
  await tick();
  assertEquals(t.binds.length, 1);

  t.controller.wipeForSignOut();
  t.controller.handleSessionChange(null);
  t.controller.handleSessionChange(USER_A);
  first.resolve({ ok: true, hintSecret: SECRET_A });
  await inFlight;
  await t.controller.whenIdle();
  assertEquals(t.native.hintSecret, null);

  // The new session binds with a higher sequence and gets its own secret.
  t.setBind(() => ({ ok: true, hintSecret: SECRET_B }));
  await t.controller.onPushRegistered(TOKEN_1, "launch");
  await t.controller.whenIdle();
  assert(t.binds[t.binds.length - 1].seq > t.binds[0].seq);
  assertEquals(t.native.hintSecret, SECRET_B);
});

Deno.test("S18c: a bind response after sign-out or an account switch is discarded", async () => {
  for (const next of [null, USER_B]) {
    const t = setup();
    const response = deferred<BindResult>();
    t.setBind(() => response.promise);
    t.controller.handleSessionChange(USER_A);
    const inFlight = t.controller.onPushRegistered(TOKEN_1, "launch");
    await tick();
    t.controller.handleSessionChange(next);
    response.resolve({ ok: true, hintSecret: SECRET_A });
    await inFlight;
    assertEquals(t.native.hintSecret, null, `next=${next}`);
  }
});

Deno.test("write conditions: an epoch change alone (push turned off mid-bind) discards the secret", async () => {
  const t = setup();
  const response = deferred<BindResult>();
  t.setBind(() => response.promise);
  t.controller.handleSessionChange(USER_A);
  const inFlight = t.controller.onPushRegistered(TOKEN_1, "launch");
  await tick();
  t.controller.onPushDisabled();
  response.resolve({ ok: true, hintSecret: SECRET_A });
  await inFlight;
  assertEquals(t.native.hintSecret, null);
});

Deno.test("write conditions: the native store refuses a secret for an older epoch", () => {
  const native = createFakeNative();
  const epoch = native.currentEpoch();
  native.wipe();
  assertEquals(native.writeHintSecret(SECRET_A, epoch), false);
  assertEquals(native.hintSecret, null);
});

Deno.test("a malformed hint secret in a success response counts as a failed bind", async () => {
  const t = setup({ bind: () => ({ ok: true, hintSecret: "short" }) });
  await signInAndBind(t);
  assertEquals(t.native.hintSecret, null);
  assertEquals(pending(t).length, 1);
});

Deno.test("S12: a refused or offline bind wipes, queues a revoke and does not retry by itself", async () => {
  for (const result of [
    { ok: false, status: 404, code: "NOT_FOUND" },
    { ok: false, status: 403, code: "ALERT_INSTALLATION_REFUSED" },
    { ok: false, status: null, code: null },
  ] as BindResult[]) {
    const t = setup();
    t.native.hintSecret = SECRET_C; // left over from an earlier binding
    t.setBind(() => result);
    const epochBefore = t.native.epoch;
    await signInAndBind(t);
    assertEquals(t.binds.length, 1);
    assertEquals(t.native.hintSecret, null);
    assert(t.native.epoch > epochBefore);
    const queued = pending(t);
    assertEquals(queued.length, 1);
    assertEquals(queued[0].marker, USER_A);
    assertEquals(queued[0].seq, 2); // the bind used 1; the revoke reserved the next number
    await new Promise((resolve) => setTimeout(resolve, 5));
    assertEquals(t.binds.length, 1, "no retry loop");
  }
});

Deno.test("a bind that throws is handled like a network failure", async () => {
  const t = setup({ bind: () => Promise.reject(new Error("offline")) });
  await signInAndBind(t);
  assertEquals(t.native.hintSecret, null);
  assertEquals(pending(t).length, 1);
});

Deno.test("after a failed bind the next foreground runs the queued revoke first, then binds", async () => {
  const t = setup({ bind: () => ({ ok: false, status: null, code: null }) });
  await signInAndBind(t);
  const order: string[] = [];
  t.setRevoke(() => {
    order.push("revoke");
    return 200;
  });
  t.setBind(() => {
    order.push("bind");
    return { ok: true, hintSecret: SECRET_A };
  });
  await t.controller.onForeground();
  assertEquals(order, ["revoke", "bind"]);
  assertEquals(t.native.hintSecret, SECRET_A);
  assertEquals(pending(t).length, 0);
  assertEquals(identityOf(t.native).bound_account_marker, USER_A);
});

Deno.test("S20: a key mismatch rotates the identity after queueing a revoke for the old one", async () => {
  const t = setup({ bind: () => ({ ok: false, status: 409, code: "ALERT_INSTALLATION_KEY_MISMATCH" }) });
  await signInAndBind(t);
  const identity = identityOf(t.native);
  assertNotEquals(identity.installation_id, t.binds[0].installation_id);
  assertEquals(identity.next_seq, 1);
  assertEquals(pending(t)[0].installation_id, t.binds[0].installation_id);
  assertEquals(t.native.hintSecret, null);
});

Deno.test("a stale-sequence refusal also rotates the identity", async () => {
  const t = setup({ bind: () => ({ ok: false, status: 409, code: "ALERT_INSTALLATION_STALE" }) });
  await signInAndBind(t);
  assertNotEquals(identityOf(t.native).installation_id, t.binds[0].installation_id);
});

Deno.test("confirm cadence: at most every 12 hours, at once without a hint secret", async () => {
  const t = setup();
  await signInAndBind(t);
  assertEquals(t.binds.length, 1);

  t.clock.now += 60 * 60 * 1000;
  await t.controller.onForeground();
  assertEquals(t.binds.length, 1);

  t.clock.now += BUDGET_ALERT_CONFIRM_INTERVAL_MS;
  await t.controller.onForeground();
  assertEquals(t.binds.length, 2);

  t.native.hintSecret = null;
  await t.controller.onForeground();
  assertEquals(t.binds.length, 3);
});

Deno.test("confirm never binds without a session, for guests, or before push registration", async () => {
  const t = setup();
  await t.controller.onForeground();
  t.controller.handleSessionChange(USER_A);
  await t.controller.onForeground(); // no push registration yet in this process
  t.controller.handleSessionChange("guest-1", { guest: true });
  await t.controller.onPushRegistered(TOKEN_1, "launch");
  await t.controller.onForeground();
  assertEquals(t.binds.length, 0);
});

Deno.test("calls run one at a time", async () => {
  const t = setup();
  await signInAndBind(t);
  t.native.hintSecret = null;
  const gates = [deferred<BindResult>(), deferred<BindResult>()];
  let active = 0;
  let maxActive = 0;
  let index = 0;
  t.setBind(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    const result = await gates[index++].promise;
    active -= 1;
    return result;
  });
  const one = t.controller.onForeground();
  const two = t.controller.onForeground();
  await new Promise((resolve) => setTimeout(resolve, 1));
  assertEquals(t.binds.length, 2); // first bind sent; second waits
  // A failed first call leaves no secret, so the second one binds again.
  gates[0].resolve({ ok: false, status: null, code: null });
  await one;
  gates[1].resolve({ ok: true, hintSecret: SECRET_B });
  await two;
  assertEquals(maxActive, 1);
  assert(t.binds[2].seq > t.binds[1].seq);
});

Deno.test("session change to null wipes synchronously and queues a revoke for the bound account", async () => {
  const t = setup();
  await signInAndBind(t);
  const revokeGate = deferred<number>();
  t.setRevoke(() => revokeGate.promise);
  t.controller.handleSessionChange(null);
  // Synchronous: no await has happened yet.
  assertEquals(t.native.hintSecret, null);
  assertEquals(pending(t).length, 1);
  assertEquals(pending(t)[0].marker, USER_A);
  revokeGate.resolve(200);
  await t.controller.whenIdle();
  assertEquals(pending(t).length, 0);
  assertEquals(identityOf(t.native).bound_account_marker, null);
});

Deno.test("the same account refreshing its session never wipes", async () => {
  const t = setup();
  await signInAndBind(t);
  const epoch = t.native.epoch;
  t.controller.handleSessionChange(USER_A);
  t.controller.handleSessionChange(USER_A);
  assertEquals(t.native.hintSecret, SECRET_A);
  assertEquals(t.native.epoch, epoch);
});

Deno.test("first session change after launch compares against the stored marker", async () => {
  const native = createFakeNative();
  const before = setup({ native });
  await signInAndBind(before);
  // New process: memory is empty, the file still says A.
  const after = setup({ native });
  after.controller.handleSessionChange(USER_B);
  assertEquals(native.hintSecret, null);
  assertEquals(pending(after)[0].marker, USER_A);

  const again = setup({ native: createFakeNative() });
  await signInAndBind(again);
  const relaunch = setup({ native: again.native });
  relaunch.controller.handleSessionChange(USER_A);
  assertEquals(again.native.hintSecret, SECRET_A);
});

Deno.test("S30 offline A to B: A is wiped before B binds; A's revoke stays queued with backoff", async () => {
  const t = setup();
  await signInAndBind(t);
  t.setRevoke(() => Promise.reject(new TypeError("Network request failed")));
  t.controller.handleSessionChange(USER_B);
  assertEquals(t.native.hintSecret, null);
  await t.controller.whenIdle();
  const queued = pending(t);
  assertEquals(queued.length, 1);
  assertEquals(queued[0].marker, USER_A);
  assertEquals(queued[0].attempts, 1);
  assert((queued[0].next_attempt_at as number) > t.clock.now);
});

Deno.test("offline sign-out wipes before any network call and keeps the revoke queued", async () => {
  const t = setup();
  await signInAndBind(t);
  t.setRevoke(() => Promise.reject(new TypeError("Network request failed")));
  t.controller.wipeForSignOut();
  assertEquals(t.native.hintSecret, null);
  assertEquals(t.revokes.length, 0);
  await t.controller.whenIdle();
  assertEquals(t.revokes.length, 1);
  assertEquals(pending(t).length, 1);
  assertEquals(identityOf(t.native).bound_account_marker, USER_A);
});

Deno.test("revoke queue: backoff on 404, 429 and 5xx; other replies drop the entry", async () => {
  for (const status of [404, 429, 500, 503]) {
    const t = setup();
    await signInAndBind(t);
    t.setRevoke(() => status);
    t.controller.wipeForSignOut();
    await t.controller.whenIdle();
    assertEquals(pending(t).length, 1, `status ${status}`);
    assertEquals(identityOf(t.native).bound_account_marker, USER_A);
  }
  for (const status of [400, 405, 403]) {
    const t = setup();
    await signInAndBind(t);
    t.setRevoke(() => status);
    t.controller.wipeForSignOut();
    await t.controller.whenIdle();
    assertEquals(pending(t).length, 0, `status ${status}`);
    // The marker is cleared only by a confirmed revoke.
    assertEquals(identityOf(t.native).bound_account_marker, USER_A);
  }
});

Deno.test("revoke queue: entries in backoff wait, except before a bind", async () => {
  const t = setup();
  await signInAndBind(t);
  t.setRevoke(() => 503);
  t.controller.wipeForSignOut();
  await t.controller.whenIdle();
  assertEquals(t.revokes.length, 1);
  await t.controller.onForeground(); // signed out: background flush respects backoff
  assertEquals(t.revokes.length, 1);
  t.clock.now += 31_000;
  await t.controller.onForeground();
  assertEquals(t.revokes.length, 2);
  assertEquals(pending(t)[0].attempts, 2);

  // Before a bind every queued revoke gets one attempt regardless of backoff.
  t.setRevoke(() => 200);
  t.controller.handleSessionChange(USER_A);
  await t.controller.onPushRegistered(TOKEN_1, "launch");
  assertEquals(t.revokes.length, 3);
  assertEquals(t.native.hintSecret, SECRET_A);
});

Deno.test("revoke queue: a late A revoke keeps B's marker and discards B's secret", async () => {
  const t = setup();
  await signInAndBind(t);
  t.setRevoke(() => 503);
  t.controller.handleSessionChange(USER_B);
  await t.controller.whenIdle();
  t.setBind(() => ({ ok: true, hintSecret: SECRET_B }));
  await t.controller.onPushRegistered(TOKEN_1, "launch");
  // The failed A revoke was retried once before B's bind and is still queued.
  assertEquals(t.native.hintSecret, SECRET_B);
  assertEquals(identityOf(t.native).bound_account_marker, USER_B);
  assertEquals(pending(t).length, 1);

  t.setRevoke(() => 200);
  t.clock.now += 6 * 60 * 60 * 1000;
  t.clock.now += 1;
  await t.controller.onForeground(); // within 12h of B's bind: flush only
  assertEquals(pending(t).length, 0);
  assertEquals(identityOf(t.native).bound_account_marker, USER_B);
  assertEquals(t.native.hintSecret, null);

  // No secret: the next foreground re-binds B at once.
  await t.controller.onForeground();
  assertEquals(t.native.hintSecret, SECRET_B);
});

Deno.test("revoke queue runs on the first session change after launch, signed in or not", async () => {
  const native = createFakeNative();
  const first = setup({ native, revoke: () => 503 });
  await signInAndBind(first);
  first.controller.wipeForSignOut();
  await first.controller.whenIdle();
  assertEquals(pending(first).length, 1);

  // Same account, so nothing new is queued: only the existing backed-off entry.
  const relaunch = setup({ native });
  relaunch.controller.handleSessionChange(USER_A);
  await relaunch.controller.whenIdle();
  assertEquals(relaunch.revokes.length, 1); // backoff ignored on the first flush of the process
  assertEquals(pending(relaunch).length, 0);
});

Deno.test("restore check: a different stored push address wipes, revokes the old identity and rotates", async () => {
  const native = createFakeNative();
  const first = setup({ native });
  await signInAndBind(first);
  const oldId = identityOf(native).installation_id;

  // A fresh process has its own random source.
  const restored = setup({ native, randomUUID: () => "11111111-1111-4111-8111-111111111111" });
  restored.controller.handleSessionChange(USER_A);
  await restored.controller.onPushRegistered(TOKEN_2, "launch");
  await restored.controller.whenIdle();
  assertEquals(restored.revokes[0].installation_id, oldId);
  assertNotEquals(identityOf(native).installation_id, oldId);
  assertEquals(restored.binds[0].installation_id, identityOf(native).installation_id);
  assertEquals(restored.binds[0].seq, 1);
  assertEquals(native.hintSecret, SECRET_A); // the fresh identity bound
});

Deno.test("restore check: same address keeps the identity; a live rotation moves the binding", async () => {
  const native = createFakeNative();
  const first = setup({ native });
  await signInAndBind(first);
  const id = identityOf(native).installation_id;

  const relaunch = setup({ native });
  relaunch.controller.handleSessionChange(USER_A);
  await relaunch.controller.onPushRegistered(TOKEN_1, "launch");
  assertEquals(identityOf(native).installation_id, id);
  assertEquals(relaunch.revokes.length, 0);

  await relaunch.controller.onPushRegistered(TOKEN_2, "rotation");
  assertEquals(identityOf(native).installation_id, id);
  assertEquals(relaunch.binds[relaunch.binds.length - 1].push_token, TOKEN_2);
  assertEquals(identityOf(native).push_token, TOKEN_2);
  assertEquals(relaunch.revokes.length, 0);
});

Deno.test("S14: push turned off or permission denied wipes synchronously and revokes", async () => {
  const t = setup();
  await signInAndBind(t);
  t.controller.onPushDisabled();
  assertEquals(t.native.hintSecret, null);
  await t.controller.whenIdle();
  assertEquals(t.revokes.length, 1);
  assertEquals(identityOf(t.native).bound_account_marker, null);
  // With push off, foreground does not bind again.
  await t.controller.onForeground();
  assertEquals(t.binds.length, 1);
});

Deno.test("S21: an unreadable identity file creates a new identity and wipes", async () => {
  const t = setup();
  await signInAndBind(t);
  const oldId = identityOf(t.native).installation_id;
  t.native.identityUnreadable = true;
  t.controller.handleSessionChange(USER_A);
  assertEquals(t.native.hintSecret, null);
  t.native.identityUnreadable = true;
  await t.controller.onPushRegistered(TOKEN_1, "rotation");
  assertNotEquals(identityOf(t.native).installation_id, oldId);
  assertEquals(t.binds[t.binds.length - 1].seq, 1);
});

Deno.test("no native module: every entry point is a safe no-op", async () => {
  const controller = createBudgetAlertInstallationController({
    native: null,
    bind: () => Promise.reject(new Error("unexpected")),
    revoke: () => Promise.reject(new Error("unexpected")),
    randomUUID: sequentialUuids(),
    randomBytes: sequentialBytes(),
    now: () => 0,
    platform: "ios",
  });
  controller.handleSessionChange(USER_A);
  controller.wipeForSignOut();
  controller.onPushDisabled();
  await controller.onPushRegistered(TOKEN_1, "launch");
  await controller.onForeground();
});
