const { test } = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const { readFileSync } = require("node:fs");

function load(path, deps) {
  const out = {};
  const js = ts.transpileModule(readFileSync(__dirname + "/" + path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function("exports", "require", "fetch", "process", js)(out, id => {
    assert.ok(id in deps, id);
    return deps[id];
  }, deps.fetch, { env: { EXPO_PUBLIC_API_URL: "https://fixture.invalid" } });
  return out;
}
const uuid = "00000000-0000-4000-8000-000000000001";
const group = { id: uuid, kind: "standard", user_status: "active", members: [{ user_id: "one", status: "active" }] };
const response = data => ({ notification: { request: { identifier: "a", content: { data } } } });
const alert = response({ event: "group_budget", hint: uuid });
const tick = () => new Promise(resolve => setImmediate(resolve));

function native(last, online = true, dispatch = async () => {}, fail = false) {
  let hidden, tap, change, auth, dispose, signal;
  const calls = [];
  const hook = load("useBudgetNotificationEntry.native.ts", {
    react: {
      useState: value => { hidden = value; return [value, next => hidden = next]; },
      useRef: current => ({ current }),
      useLayoutEffect: fn => { dispose = fn(); },
    },
    "react-native": { AppState: {
      currentState: "active",
      addEventListener(_, listener) { change = listener; return { remove() {} }; },
    } },
    "expo-notifications": {
      addNotificationResponseReceivedListener(fn) { tap = fn; return { remove() {} }; },
      getLastNotificationResponse: () => last,
      clearLastNotificationResponse() { last = null; },
    },
    "../supabase": { supabase: {
      auth: { onAuthStateChange(fn) { auth = fn; return { data: { subscription: { unsubscribe() {} } } }; } },
      rpc(name, args) {
        calls.push([name, args, hidden]);
        return { abortSignal: () => ({ retry: retry => { if (fail) throw Error("offline"); return { data: retry === false ? uuid : null }; } }) };
      },
    } },
    "../utils/api": { getAuthToken: async () => "fixture" },
    "../constants/version": {},
    "../utils/authenticatedRequestHeaders": { authenticatedRequestHeaders() { return {}; } },
    async fetch(path, init) {
      signal = init.signal;
      calls.push([new URL(path).pathname, init.cache, hidden]);
      return { ok: true, json: async () => group };
    },
    "../utils/budgetAlert": load("../utils/budgetAlert.ts", {}),
  });
  let notify;
  const connectivity = { online: () => online, subscribe(fn) { notify = fn; return () => {}; } };
  const initial = hook.useBudgetNotificationEntry({ user: { id: "one" } }, connectivity, dispatch,
    detail => calls.push([detail?.id ?? "neutral", hidden]));
  assert.equal(initial, true);
  return { setOnline(value) { online = value; notify(value); }, signal: () => signal, change, auth, tap, calls, dispose, hidden: () => hidden, last: () => last };
}

test("N3 cold and warm: consume only the budget response and cover before fresh I/O", async () => {
  const h = native(alert);
  const rpc = ["open_budget_alert", { p_hint: uuid }, true];
  const expected = [rpc, ["/groups/" + uuid, "no-store", true], rpc, [uuid, true]];
  await tick();
  assert.equal(h.last(), null);
  assert.deepEqual(h.calls, expected);
  h.change("background");
  assert.ok(h.hidden());
  h.tap(alert);
  h.change("active");
  assert.ok(h.hidden());
  await tick();
  assert.deepEqual(h.calls, expected.concat(expected));
  assert.equal(h.hidden(), false);
  h.dispose();
});

test("N3 leave ordinary responses alone and abort warm access on sign-out", async () => {
  const ordinary = response({ route: "notifications", schema_version: 1 });
  const h = native(ordinary);
  await tick();
  assert.equal(h.last(), ordinary);
  assert.equal(h.hidden(), false);
  h.tap(alert);
  h.auth("SIGNED_OUT");
  await tick();
  assert.deepEqual(h.calls, [["open_budget_alert", { p_hint: uuid }, true], ["neutral", true]]);
  assert.equal(h.last(), ordinary);
  h.dispose();
});

test("N3 offline opens neutral without request or replay", async () => {
  const h = native(alert, false);
  await tick();
  h.change("background");
  h.change("active");
  await tick();
  assert.deepEqual(h.calls, [["neutral", true]]);
  h.dispose();
});

test("N3 Android late tap after active, stale dispatch cannot uncover", async () => {
  const releases = [];
  const h = native(null, true, () => new Promise(done => releases.push(done)));
  h.change("background");
  h.change("active");
  releases[0]();
  await tick();
  assert.ok(h.hidden());
  h.tap(alert);
  assert.ok(h.hidden());
  assert.deepEqual(h.calls, []);
  releases[1]();
  await tick();
  assert.deepEqual(h.calls.at(-1), [uuid, true]);
  h.dispose();
});

test("N3 transport failure remains neutral even when connectivity reports online", async () => {
  const h = native(alert, true, async () => {}, true);
  await tick();
  assert.deepEqual(h.calls, [["open_budget_alert", { p_hint: uuid }, true], ["neutral", true]]);
  h.dispose();
});

test("N3 sign-out aborts the in-flight group transport", async () => {
  const h = native(alert);
  for (let i = 0; i < 12 && !h.signal(); i++) await Promise.resolve();
  assert.equal(h.signal()?.aborted, false);
  h.auth("SIGNED_OUT");
  assert.ok(h.signal().aborted);
  await tick();
  assert.deepEqual(h.calls.at(-1), ["neutral", true]);
  h.dispose();
});

for (const initial of [true, false]) {
  test("N3 reconnect during dispatch never replays a tap, initial online " + initial, async () => {
    let release;
    const h = native(alert, initial, () => new Promise(done => release = done));
    if (initial) h.setOnline(false);
    h.setOnline(true);
    release();
    await tick();
    assert.deepEqual(h.calls, [["neutral", true]]);
    h.dispose();
  });
}

test("N3 late duplicate listener after offline snapshot cannot regain access", async () => {
  const h = native(alert, false);
  await tick();
  h.setOnline(true);
  h.tap(structuredClone(alert));
  await tick();
  assert.deepEqual(h.calls, [["neutral", true], ["neutral", true]]);
  const next = structuredClone(alert);
  next.notification.request.identifier = "b";
  h.tap(next);
  await tick();
  assert.deepEqual(h.calls.at(-1), [uuid, true]);
  h.dispose();
});
