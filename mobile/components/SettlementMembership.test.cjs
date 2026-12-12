const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const { QueryClient } = require("@tanstack/react-query");

function harness() {
  const client = new QueryClient();
  const alerts = [];
  const reported = [];
  const mutations = [];
  const posts = [];
  const cache = new Map();
  const overrides = {
    react: { useMemo: (fn) => fn() },
    // The telemetry module imports the native Expo package, which Node cannot load.
    "expo-updates": {},
    "react-native": { Alert: { alert: (...args) => alerts.push(args) } },
    "@tanstack/react-query": {
      useQueryClient: () => client,
      useMutation: (options) => {
        mutations.push(options);
        return { mutateAsync: options.mutationFn };
      },
    },
    "../contexts/AuthContext": { useAuth: () => ({ user: { id: "viewer" } }) },
    "../utils/api": {
      fetchWithAuth: (url, options) => {
        posts.push({ url, ...options });
        return Promise.reject(Object.assign(new Error("Not an active group member"), { status: 403 }));
      },
    },
    "./logger": { logError: (error) => reported.push(error) },
    "../utils/guestMode": {},
    "../utils/inAppReviewPrompt": {},
    "../utils/posthogAnalytics": {},
    "./posthogAnalytics": {},
    "../utils/posthogEvents": {},
  };
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    new Function("require", "module", "exports", code)((id) => {
      if (id in overrides) return overrides[id];
      if (id.startsWith(".")) {
        const resolved = path.resolve(path.dirname(filename), id);
        return load(existsSync(resolved) ? resolved : `${resolved}.ts`);
      }
      return require(id);
    }, module, module.exports);
    cache.set(filename, module.exports);
    return module.exports;
  }
  return {
    client, alerts, reported, mutations, posts,
    ...load(path.join(__dirname, "../hooks/useSettlements.ts")),
    ...load(path.join(__dirname, "../utils/errorHandling.ts")),
    ...load(path.join(__dirname, "../utils/settlementMembership.ts")),
  };
}

for (const batch of [false, true]) {
  test(`${batch ? "batch" : "single"} settlement membership rejection is not retried or reported`, async () => {
    const h = harness();
    try {
      const mutation = batch ? h.useCreateSettlements() : h.useCreateSettlement();
      assert.equal(h.mutations[0].retry, false);
      const payment = { group_id: "g", from_participant_id: "a", to_participant_id: "b", amount: 25, currency: "INR" };
      const input = batch ? [payment, { ...payment, group_id: "later" }] : payment;
      let failure;
      try { await mutation.mutate(input); } catch (error) { failure = error; }
      assert.ok(failure);
      h.showErrorAlert(failure, () => assert.fail("must not sign out"), "Could not record settlement", {
        skipLog: !h.shouldReportSettlementError(failure),
      });
      assert.equal(h.alerts.length, 1);
      assert.equal(h.alerts[0][1], "You are not an active member of that group, so the payment was not recorded.");
      assert.equal(h.reported.length, 0);
      assert.deepEqual(h.client.getQueryData(h.blockedSettlementGroupsKey("viewer")), ["g"]);
      await assert.rejects(() => mutation.mutate(input));
      assert.equal(h.posts.length, 1);
      assert.equal(h.posts[0].url, "/settlements");
      assert.equal(h.posts[0].method, "POST");
    } finally {
      h.client.clear();
    }
  });
}
