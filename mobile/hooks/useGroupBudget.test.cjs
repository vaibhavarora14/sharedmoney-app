const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

// Run the real hook's callbacks, keeping state across manual renders. No client,
// network connection or native notifications are used.
function harness() {
  const source = readFileSync(__dirname + "/useGroupBudget.ts", "utf8");
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  }}).outputText;
  const state = [], refs = [], calls = [], effects = [];
  let s, r, connectivity, authChange;
  const snapshot = { epoch: "first", revision: "before", incarnation: null };
  const react = {
    useCallback: fn => fn,
    useEffect: fn => effects.push(fn),
    useRef: v => refs[r++] ??= { current: v },
    useState(initial) {
      const i = s++;
      if (!(i in state)) state[i] = initial;
      return [state[i], value => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
    },
  };
  const client = {
    auth: { onAuthStateChange: fn => { authChange = fn; return { data: { subscription: { unsubscribe() {} } } }; } },
    rpc(_, {p_action, p_input}) {
      calls.push([p_action, p_input.operation]);
      return { abortSignal: async () => {
        if (p_action === "save") throw new Error("lost reply");
        return { data: p_action === "check" ? { outcome: "rejected" } : { ...snapshot } };
      }};
    },
  };
  const deps = {
    react, "../supabase": { supabase: client },
    "react-native": { AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
      Keyboard: { dismiss() {} } },
    "expo-crypto": { randomUUID: () => "synthetic-operation" },
    "@tanstack/react-query": { onlineManager: {
      subscribe: handler => { connectivity = handler; return () => {}; }, isOnline: () => true,
    }},
  };
  const hook = {};
  new Function("require", "exports", code)(key => deps[key], hook);
  function render(user = "active") {
    s = r = 0;
    effects.length = 0;
    return hook.useGroupBudget("fixture", user, true, [], {});
  }
  render();
  effects[0]();
  return { render, calls, snapshot, replaceSession: () => authChange("SIGNED_IN", { user: { id: "active" } }), online: value => connectivity(value) };
}

const drain = () => new Promise(resolve => setImmediate(resolve));
test("W3 keep editor mounted but covered offline, discard on new membership", async () => {
  const h = harness();
  await h.render().refresh();
  h.render().open();
  assert.equal(h.render().sheet.visible, true);
  h.online(false);
  assert.equal(h.render().editing, true);
  assert.equal(h.render().sheet.visible, false);
  h.online(true);
  await drain();
  assert.equal(h.render().sheet.visible, true);
  h.snapshot.epoch = "rejoined";
  await h.render().refresh();
  assert.equal(h.render().editing, false);
});

test("W4 duplicate submit and reopening after loss only check the original operation", async () => {
  const h = harness();
  await h.render().refresh();
  h.render().open();
  const sheet = h.render().sheet;
  const value = { amount: 100, currency: "INR", period: "total" };
  sheet.onSave(value);
  sheet.onSave(value);
  await drain();
  assert.equal(h.render().sheet.uncertain, true);
  h.render().sheet.onDismiss();
  h.render().open();
  h.render().sheet.onSave(value);
  h.render().sheet.onCheck();
  await drain();
  assert.equal(h.render().sheet.uncertain, false);
  assert.deepEqual(h.calls.filter(([action]) => action !== "lookup"), [
    ["prepare", "synthetic-operation"], ["save", "synthetic-operation"], ["check", "synthetic-operation"],
  ]);
  assert.equal(h.render("other").sheet.visible, false);
});

test("R5 late lookup after disconnect cannot restore setup", async () => {
  const h = harness();
  const response = h.render().refresh();
  h.online(false);
  await response;
  assert.equal(h.render().current, undefined);
});

test("R5 replacing a session for the same account covers and rejects the earlier editor", async () => {
  const h = harness();
  await h.render().refresh();
  h.render().open();
  h.snapshot.epoch = "another-session";
  h.replaceSession();
  assert.equal(h.render().sheet.visible, false);
  await drain();
  assert.equal(h.render().editing, false);
});

test("R5 stale failure cannot classify the first save of a replacement session as a retry", async () => {
  const h = harness();
  await h.render().refresh();
  h.render().open();
  h.render().sheet.onSave({ amount: 100, currency: "INR", period: "total" });
  await drain();
  assert.equal(h.render().sheet.uncertain, true);
  h.snapshot.epoch = "replacement";
  h.replaceSession();
  await drain();
  h.render().open();
  assert.equal(h.render().sheet.uncertain, false);
  assert.equal(h.render().sheet.error, "");
  assert.equal(h.render().notice, "");
});
