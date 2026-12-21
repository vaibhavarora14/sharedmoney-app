const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");

// Loads the real hook with the real React Query (not a stub) so the dev check
// in useBaseQuery runs.
function loadHooks() {
  const cache = new Map();
  const overrides = {
    "expo-updates": {},
    "react-native": { Alert: { alert: () => {} } },
    "../contexts/AuthContext": { useAuth: () => ({ user: { id: "viewer" } }) },
    "../utils/api": {},
    "../utils/guestMode": {},
    "../utils/inAppReviewPrompt": {},
    "../utils/posthogAnalytics": {},
    "../utils/posthogEvents": {},
    "posthog-react-native": {},
    "./posthogAnalytics": {},
    "./logger": { logError: () => {} },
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
      try { return require(id); } catch (e) { e.message += " [require " + id + "]"; throw e; }
    }, module, module.exports);
    cache.set(filename, module.exports);
    return module.exports;
  }
  return {
    ...load(path.join(__dirname, "../hooks/useSettlements.ts")),
    ...load(path.join(__dirname, "../utils/settlementMembership.ts")),
  };
}

test("#716 blocked settlement groups: no 'No queryFn' log; stored list survives refetch and invalidate", async () => {
  const h = loadHooks();
  const client = new QueryClient();
  const key = h.blockedSettlementGroupsKey("viewer");
  const logged = [];
  const realError = console.error;
  const realWarn = console.warn;
  console.error = (...args) => logged.push(args.join(" "));
  console.warn = (...args) => logged.push(args.join(" "));
  try {
    let value;
    const Probe = () => { value = h.useBlockedSettlementGroups(); return null; };
    const mount = () => renderToString(
      React.createElement(QueryClientProvider, { client }, React.createElement(Probe)),
    );

    mount();
    assert.deepEqual(value, [], "defaults to an empty list");

    client.setQueryData(key, (old = []) => [...old, "group-a"]);
    mount();
    assert.deepEqual(value, ["group-a"], "a setQueryData value is returned");

    // Paths that fetch a disabled query: a forced refetch and invalidate.
    await client.refetchQueries({ queryKey: key, type: "all" });
    await client.invalidateQueries({ queryKey: key, refetchType: "all" });
    await client.fetchQuery({ queryKey: key, staleTime: 0 }).catch(() => {});
    mount();
    assert.deepEqual(client.getQueryData(key), ["group-a"], "cache keeps the blocked list");
    assert.deepEqual(value, ["group-a"]);
  } finally {
    console.error = realError;
    console.warn = realWarn;
  }
  assert.deepEqual(logged.filter((line) => /queryFn/i.test(line)), [], "no queryFn message");
});
