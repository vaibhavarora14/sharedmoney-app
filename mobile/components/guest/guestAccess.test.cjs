const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");

function load(file, mocks) {
  const js = ts.transpileModule(readFileSync(path.resolve(__dirname, file), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const out = {};
  new Function("exports", "require", js)(out, id => mocks[id] ?? require(id));
  return out;
}

test("Not now is independent of merge and discard and disabled during either", () => {
  const { GuestMergeSheet } = load("GuestChrome.tsx", {
    "react-native": { StyleSheet: { create: s => s }, Modal: "Modal", View: "View", ScrollView: "ScrollView", Pressable: "Pressable" },
    "react-native-paper": { useTheme: () => ({ colors: { onSurfaceDisabled: "disabled" } }), Text: "Text", Button: "Button", ActivityIndicator: "Spinner" },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "../../utils/guestMode": { guestMergeCopy: () => ({}) },
  });
  const nodes = n => React.isValidElement(n) ? [n, ...React.Children.toArray(n.props.children).flatMap(nodes)] : [];
  let returns = 0;
  const button = busy => nodes(GuestMergeSheet({
    groups: [], visible: true, busy, onNotNow: () => returns++, onBringIn: assert.fail, onDiscard: assert.fail,
  })).find(n => n.props.testID === "guest-not-now");
  assert.ok(button(false));
  assert.equal(button(false).props.children.props.children, "Not now");
  button(false).props.onPress();
  assert.equal(returns, 1);
  assert.equal(button(true).props.disabled, true);
  const actions = (pendingAction, failed = false) => nodes(GuestMergeSheet({
    groups: [], visible: true, busy: !!pendingAction, pendingAction, failed,
  })).filter(n => ["Button", "Pressable"].includes(n.type));
  assert.deepEqual(actions(null).map(n => n.props.testID),
    ["guest-bring-it-in", "guest-not-now", "guest-discard"]);
  for (const [index, action] of ["primary", "return", "discard"].entries()) {
    const buttons = actions(action);
    assert.ok(buttons.every(n => n.props.disabled));
    const spinning = buttons.map(n => n.props.loading || nodes(n).some(child => child.type === "Spinner"));
    assert.deepEqual(spinning, buttons.map((_, i) => i === index));
    for (const n of buttons.slice(1)) {
      if (n.props.children.type === "Text") assert.equal(n.props.children.props.style.color, "disabled");
    }
  }
  assert.deepEqual(actions("return", true).map(n => n.props.testID), ["guest-bring-it-in", "guest-not-now"]);
  assert.equal(actions("return", true)[0].props.loading, false);
});

test("delayed Not now cannot overwrite another account or a newer attempt", async () => {
  for (const change of ["account", "attempt", "logout", "afterSave", "beforeClear"]) {
    let active = { id: "account" };
    const stash = { guestUserId: "guest", token: "first", refreshToken: "initial" };
    let saved = { ...stash }, writes = [];
    const session = { user: { id: "guest", is_anonymous: true }, access_token: "access", refresh_token: "next" };
    const { restoreStashedGuestSession, clearStashedGuestUpgrade } = load("../../utils/guestUpgrade.ts", {
      "@react-native-async-storage/async-storage": {
        getItem: async () => JSON.stringify(saved),
        setItem: async (_, value) => {
          writes.push("save");
          saved = JSON.parse(value);
          if (change === "afterSave") active = { id: "other" };
        },
        removeItem: async () => writes.push("clear"),
      },
      "../supabase": {
        guestRecoveryAuth: () => ({ refreshSession: async () => {
          await new Promise(resolve => setImmediate(resolve));
          if (change === "account") active = { id: "other" };
          if (change === "logout") active = null;
          if (change === "attempt") saved.token = "second";
          return { data: { session } };
        } }),
        supabase: { auth: {
          getSession: async () => ({ data: { session: active && { user: active } } }),
          setSession: async () => {
            writes.push("install");
            active = session.user;
            if (change === "beforeClear") saved.token = "second";
            return { data: { session } };
          },
        } },
      },
      "./api": {}, "./guestMode": {},
    });
    await assert.rejects(async () => {
      await restoreStashedGuestSession(stash, "account");
      await clearStashedGuestUpgrade(stash);
    }, undefined, change);
    assert.deepEqual(writes, change === "beforeClear" ? ["save", "install"] :
      change === "afterSave" ? ["save"] : [], change);
  }
});

test("restore rejects resolved auth errors and wrong sessions before clearing recovery data", async () => {
  let result, writes = 0;
  const saved = { guestUserId: "guest", refreshToken: "synthetic", token: "first" };
  const { restoreStashedGuestSession } = load("../../utils/guestUpgrade.ts", {
    "@react-native-async-storage/async-storage": { getItem: async () => JSON.stringify(saved), setItem: async (_, value) => Object.assign(saved, JSON.parse(value)) },
    "../supabase": {
      guestRecoveryAuth: () => ({ refreshSession: async () => result }),
      supabase: { auth: {
        getSession: async () => ({ data: { session: { user: { id: "account" } } } }),
        refreshSession: async () => { writes++; return result; },
        setSession: async () => { writes++; return result; },
      } },
    },
    "./api": {}, "./guestMode": {},
  });
  const restore = () => restoreStashedGuestSession({ ...saved }, "account");
  for (const user of [null, { id: "other", is_anonymous: true }, { id: "guest", is_anonymous: false }]) {
    result = { data: { session: user && { user } }, error: user ? null : new Error() };
    await assert.rejects(restore);
    assert.equal(writes, 0);
  }
  result = { data: { session: { access_token: "synthetic", refresh_token: "rotated", user: { id: "guest", is_anonymous: true } } }, error: null };
  await restore();
  assert.equal(writes, 1);
});

test("web verification times out, disposes the widget and ignores late success", async t => {
  const previous = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY;
  process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY = "synthetic";
  t.after(() => {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY;
    else process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY = previous;
    delete global.window;
    delete global.document;
  });
  let late, disposed = 0, removed = 0;
  global.document = { body: { appendChild() {} }, createElement: () => ({ remove: () => removed++ }) };
  global.window = { turnstile: {
    render(_, options) { late = options.callback; return "widget"; },
    remove(id) { assert.equal(id, "widget"); disposed++; },
  } };
  const { anonymousCaptchaToken } = load("../../utils/guestCaptcha.ts", {
    "react-native": { Platform: { OS: "web" } }, "./guestMode": { shouldRequestGuestCaptcha: () => true },
    "./guestStart": { GUEST_START_TIMEOUT_MS: 20000, GUEST_START_TIMEOUT_MESSAGE: "timeout",
      GuestStartError: class extends Error { constructor(message, code) { super(message); this.code = code; } } },
  });
  const outcome = await Promise.race([
    anonymousCaptchaToken(5).catch(e => e.code),
    new Promise(resolve => setTimeout(() => resolve("stalled"), 100)),
  ]);
  assert.equal(outcome, "TIMEOUT_ERROR");
  late("late");
  assert.equal(disposed, 1);
  assert.equal(removed, 1);
});

test("legacy guest flag supports web continuity but cannot enable phones", () => {
  const flags = { guest_mode: true };
  const Platform = { OS: "web" };
  const { useGuestFlags } = load("../../hooks/useGuestFlags.ts", {
    "react-native": { Platform },
    "./useRemoteFlag": { useRemoteFlag: key => flags[key] === true },
  });
  assert.equal(useGuestFlags().entryEnabled, true);
  for (const os of ["ios", "android"]) {
    Platform.OS = os;
    flags.guest_entry_v2 = false;
    assert.equal(useGuestFlags().entryEnabled, false);
    flags.guest_entry_v2 = true;
    assert.equal(useGuestFlags().entryEnabled, true);
  }
  Platform.OS = "web";
  flags.guest_mode = false;
  assert.equal(useGuestFlags().entryEnabled, true);
  flags.guest_entry_v2 = false;
  assert.equal(useGuestFlags().entryEnabled, false);
});

test("failed Not now retries only restoration, preserving both accounts even after reopen", async () => {
  let user = { id: "account" };
  let previews = 0;
  let saved = { guestUserId: "guest" };
  const calls = [];
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const records = { guest: ["lunch"], account: ["taxi"] };
  function mount() {
    const state = [];
    let cursor = 0, first = true;
    const { GuestSessionHost } = load("GuestSessionHost.tsx", {
      react: { ...React, useState(value) {
        const index = cursor++;
        if (first) state[index] = value;
        return [state[index], next => state[index] = next];
      }, useRef(value) { return ReactMockRef(value); }, useEffect(fn) { if (first) fn(); } },
      "react-native": { View: "View", Platform: { OS: "web" }, StyleSheet: { create: s => s } },
      "react-native-paper": { useTheme: () => ({}) }, "expo-apple-authentication": {},
      "../../contexts/AuthContext": { useAuth: () => ({ user }) },
      "../../utils/guestGate": { setGuestGateListener() {} },
      "../../utils/guestMode": { guestSignInCopy: () => ({}) },
      "../../utils/guestUpgrade": {
        readStashedGuestUpgrade: async () => saved,
        previewGuestMerge: async () => {
          if (++previews === 1) throw new Error("offline");
          return { groups: [] };
        },
        restoreStashedGuestSession: async stash => {
          calls.push("return");
          if (calls.length === 1) throw new Error("offline");
          user = { id: stash.guestUserId, is_anonymous: true };
        },
        clearStashedGuestUpgrade: async () => { calls.push("clear"); saved = null; },
        discardStashedGuest: async () => calls.push("discard"),
        mergeStashedGuest: async () => calls.push("merge"),
      },
      "../../utils/whatsappOtpLogin": { isWhatsAppOtpLoginEnabled: () => false },
      "../../utils/nativeGoogleAuth": {}, "../../utils/inviteLinks": {}, "../../utils/posthogAnalytics": { aliasAnalyticsUser() {}, captureAnalyticsEvent() {} },
      "../../utils/posthogEvents": { ANALYTICS_EVENTS: {} }, "../../utils/whatsappOtpApi": {}, "../../utils/whatsappOtpTelemetry": {},
      "../../supabase": {}, "./GuestChrome": { GuestSignInSheet: "signin", GuestMergeSheet: "merge" },
    });
    function ReactMockRef(value) {
      const index = cursor++;
      return state[index] ??= { current: value };
    }
    return () => {
      cursor = 0;
      const tree = GuestSessionHost();
      first = false;
      return React.Children.toArray(tree.props.children).find(n => n.type === "merge").props;
    };
  }
  const render = mount();
  render();
  await flush();
  assert.equal(render().failed, true);
  render().onRetry();
  await flush();
  assert.deepEqual(calls, []);
  assert.equal(previews, 2);
  const sheet = render();
  assert.equal(sheet.visible, true);
  sheet.onNotNow();
  assert.equal(render().pendingAction, "return");
  sheet.onDiscard();
  sheet.onBringIn();
  await flush();
  assert.ok(saved);
  assert.equal(render().failed, true);
  render().onRetry();
  assert.equal(render().pendingAction, "primary");
  await flush();
  assert.deepEqual(calls, ["return", "return", "clear"]);
  assert.equal(render().visible, false);
  const reopen = mount();
  reopen();
  await flush();
  assert.equal(reopen().visible, false);
  assert.deepEqual(records[user.id], ["lunch"]);
  assert.deepEqual(records.account, ["taxi"]);
});

test("Supabase storage loss, manual retry and cold reopen use the same synthetic guest", async () => {
  const { AuthClient } = require("@supabase/supabase-js");
  const { startGuestSession } = load("../../utils/guestStart.ts", {
    "./guestMode": load("../../utils/guestMode.ts", {}),
    "./upgradeRequired": load("../../utils/upgradeRequired.ts", {}),
  });
  const { supabaseAuthStorageKey, parsePersistedAuthSession } = load("../../utils/authSessionRecovery.ts", {});
  const origin = "https://synthetic.invalid";
  const key = supabaseAuthStorageKey(origin);
  const store = new Map();
  let loseSave = true, creates = 0, checks = 0, reads = 0;
  const storage = {
    getItem: async k => store.get(k) ?? null,
    setItem: async (k, value) => { if (!loseSave) store.set(k, value); },
    removeItem: async k => { store.delete(k); },
  };
  const guest = { id: "guest-one", is_anonymous: true };
  const part = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const tokens = {
    access_token: [part({ typ: "JWT" }), part({ sub: guest.id, exp: Math.floor(Date.now()/1000) + 3600 }), part("synthetic")].join("."),
    refresh_token: "synthetic-refresh",
  };
  const mount = () => {
    const client = new AuthClient({
      url: origin, storage, storageKey: key, autoRefreshToken: false,
      detectSessionInUrl: false, persistSession: true,
      fetch: async (url, init) => {
        assert.equal(String(url), origin + "/user");
        assert.equal(init.method, "GET");
        reads++;
        return Response.json(guest);
      },
    });
    return {
      client,
      start: () => startGuestSession({
        platform: "web", siteKey: "synthetic",
        getCaptchaToken: async () => { checks++; return "proof"; },
        postGuestStart: assert.fail, setSession: assert.fail,
        recovery: {
          scope: store, isCurrent: () => true,
          pending: async () => store.get("attempt") ?? null,
          claim: async () => { store.set("attempt", "a"); return "a"; },
          create: async () => { creates++; return { tokens, guestId: guest.id }; },
          lookup: async id => { assert.equal(id, "a"); return { status: "created", tokens, guestId: guest.id }; },
          readSession: async () => parsePersistedAuthSession(await storage.getItem(key)),
          install: async (_, pair) => client.setSession(pair),
          finish: async () => { store.delete("attempt"); },
        },
      }),
    };
  };
  assert.equal((await mount().start()).ok, false);
  assert.equal(store.has(key), false);
  assert.equal(store.get("attempt"), "a");
  loseSave = false;
  assert.equal((await mount().start()).ok, true);
  assert.equal(store.has("attempt"), false);
  const reopened = mount();
  const { data, error } = await reopened.client.getSession();
  assert.equal(error, null);
  assert.equal(data.session.user.id, guest.id);
  assert.equal(data.session.user.is_anonymous, true);
  assert.equal((await reopened.start()).ok, true);
  assert.deepEqual({ creates, checks, reads }, { creates: 1, checks: 1, reads: 2 });
});

async function delayedReturn(phase, change) {
  const { AuthClient } = require("@supabase/supabase-js");
  const key = "sharedmoney.guestUpgrade";
  const stash = { guestUserId: "guest", refreshToken: "initial", token: "first" };
  const store = new Map([[key, JSON.stringify(stash)]]);
  let enter, release, armed = false, observed = null;
  const waiting = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const pause = async name => {
    if (armed && phase === name) { armed = false; enter(); await gate; }
  };
  const storage = {
    getItem: async k => store.get(k) ?? null,
    setItem: async (k, value) => {
      if (k === key) await pause("save");
      if (k === "auth" && JSON.parse(value).user.id === "guest") await pause("install");
      store.set(k, value);
    },
    removeItem: async k => { if (k === key) await pause("clear"); store.delete(k); },
  };
  const part = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const pair = id => ({
    access_token: [part({typ:"JWT"}), part({sub:id, exp:Math.floor(Date.now()/1000)+3600}), part("synthetic")].join("."),
    refresh_token: "new-" + id,
  });
  const auth = new AuthClient({
    url: "https://synthetic.invalid", storage, storageKey: "auth", autoRefreshToken: false,
    detectSessionInUrl: false, persistSession: true,
    fetch: async (url, init) => {
      if (String(url).startsWith("https://synthetic.invalid/logout")) return new Response(null, {status:204});
      assert.equal(String(url), "https://synthetic.invalid/user");
      const id = JSON.parse(Buffer.from(new Headers(init.headers).get("authorization").split(".")[1], "base64url")).sub;
      if (id === "guest") await pause("lookup");
      return Response.json({id, is_anonymous:id === "guest"});
    },
  });
  const {data:{subscription}} = auth.onAuthStateChange((_, session) => { observed = session?.user.id ?? null; });
  assert.equal((await auth.setSession(pair("account"))).error, null);
  const api = load("../../utils/guestUpgrade.ts", {
    "@react-native-async-storage/async-storage":storage,
    "../supabase": {supabase:{auth}, guestRecoveryAuth: () => ({
      refreshSession: async () => ({data:{session:{...pair("guest"),user:{id:"guest",is_anonymous:true}}}}),
    })},
    "./api": {fetchWithAuth:async () => Response.json({token:"second"})}, "./guestMode":{},
  });
  armed = true;
  const returning = (async () => {
    await api.restoreStashedGuestSession(stash, "account");
    await api.clearStashedGuestUpgrade(stash);
  })().then(() => "done", e => {
    assert.equal(e.message, "Guest return is no longer current");
    return "stale";
  });
  await Promise.race([waiting, returning.then(() => assert.fail("missed barrier"))]);
  let replacement;
  if (change === "switch") assert.equal((await auth.setSession(pair("other"))).error, null);
  if (change === "logout") assert.equal((await auth.signOut({scope:"local"})).error, null);
  if (change === "replace") {
    replacement = api.mintAndStashGuestUpgrade({user:{id:"next"},refresh_token:"new-next"});
    await new Promise(resolve => setImmediate(resolve));
  }
  release();
  const outcome = await returning;
  await replacement;
  const persisted = JSON.parse(store.get("auth") ?? "null")?.user.id ?? null;
  const current = (await auth.getSession()).data.session?.user.id ?? null;
  subscription.unsubscribe();
  const saved = JSON.parse(store.get(key) ?? "null");
  assert.equal(current, persisted);
  assert.equal(observed, persisted);
  if (replacement) assert.deepEqual(saved, await replacement);
  return {phase, change, outcome, persisted, current, observed, attempt:saved?.token ?? null};
}

for (const phase of ["save", "clear"]) {
  test("pending stash " + phase + " preserves the replacement attempt", async () => {
    const result = await delayedReturn(phase, "replace");
    assert.equal(result.attempt, "second");
    assert.equal(result.current, phase === "save" ? "account" : "guest");
  });
}
