const { test } = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const { readFileSync } = require("node:fs");

function load(path, deps) {
  const out = {};
  const js = ts.transpileModule(readFileSync(__dirname + "/" + path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function("exports", "require", js)(out, id => {
    assert.ok(id in deps, id);
    return deps[id];
  });
  return out;
}
const uuid = "00000000-0000-4000-8000-000000000001";
const group = { id: uuid, kind: "standard", user_status: "active", members: [{ user_id: "one", status: "active" }] };
const response = data => ({ notification: { request: { identifier: "a", content: { data } } } });
const alert = response({ event: "group_budget", hint: uuid });
const tick = () => new Promise(resolve => setImmediate(resolve));

function native(last, online = true) {
  let hidden, tap, change, auth, dispose;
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
    "@tanstack/react-query": { onlineManager: { isOnline: () => online } },
    "../supabase": { supabase: {
      auth: { onAuthStateChange(fn) { auth = fn; return { data: { subscription: { unsubscribe() {} } } }; } },
      rpc(name, args) {
        calls.push([name, args, hidden]);
        return { abortSignal: () => ({ retry: retry => ({ data: retry === false ? uuid : null }) }) };
      },
    } },
    "../utils/api": { async fetchWithAuth(path, init, policy) {
      calls.push([path, init.cache, policy, hidden]);
      return { ok: true, json: async () => group };
    } },
    "../utils/budgetAlert": load("../utils/budgetAlert.ts", {}),
  });
  const initial = hook.useBudgetNotificationEntry({ user: { id: "one" } },
    detail => calls.push([detail?.id ?? "neutral", hidden]));
  assert.equal(initial, true);
  return { change, auth, tap, calls, dispose, hidden: () => hidden, last: () => last };
}

test("N3 cold and warm: consume only the budget response and cover before fresh I/O", async () => {
  const h = native(alert);
  const rpc = ["open_budget_alert", { p_hint: uuid }, true];
  const expected = [rpc, ["/groups/" + uuid, "no-store", "throw", true], rpc, [uuid, true]];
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
