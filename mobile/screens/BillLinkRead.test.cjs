const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");

function compile(file) {
  const source = readFileSync(require.resolve(file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  return new Function("require", "exports", outputText);
}
const network = {};
compile("../utils/networkErrors.ts")(require, network);
const load = compile("../hooks/useBillSplit.ts");

// Expo fetch gives the same envelope for disconnection and a closed port.
const failure = { status: 0, error: { message: "Error: fetch failed: java.net.ConnectException: Failed to connect", code: "" } };
function reader(os, snapshot, responses) {
  const calls = [];
  const modules = {
    "react-native": { Platform: { OS: os } },
    "expo-modules-core": { requireOptionalNativeModule(name) {
      calls.push(name);
      return snapshot && { isDisconnected: snapshot };
    } },
    "../supabase": { supabase: { rpc: async () => responses.shift() } },
    "../utils/networkErrors": network,
    "../utils/api": {}, "../contexts/AuthContext": {}, "@tanstack/react-query": {},
  };
  const hook = {};
  load(id => modules[id], hook);
  return { read: () => hook.readBillSplit("synthetic"), calls, offline: hook.BillSplitNetworkError };
}

test("Android disconnected open and Retry, then one successful read after reconnection", async () => {
  const bill = { amount: 1200 };
  const { read, calls, offline } = reader("android", () => true, [failure, failure, { data: bill }]);
  await assert.rejects(read, offline);
  await assert.rejects(read, offline);
  assert.equal(await read(), bill);
  assert.deepEqual(calls, ["BillConnectivity", "BillConnectivity"]);
});

test("Android refusal, missing module, denied access and ambiguous results stay generic", async () => {
  for (const signal of [() => false, null, () => { throw new Error("denied"); }, () => undefined]) {
    const { read } = reader("android", signal, [failure]);
    await assert.rejects(read, /Could not load this bill/);
  }
});

test("Android HTTP errors, timeout, cancellation and expiry never consult connectivity", async () => {
  const { read, calls } = reader("android", () => true, [
    { status: 403, error: { message: "Network request failed" } },
    { status: 0, error: { message: "Error: fetch failed: java.net.SocketTimeoutException" } },
    { status: 0, error: { message: "AbortError: aborted" } },
    { status: 200, data: null },
  ]);
  for (let i = 0; i < 3; i++) await assert.rejects(read, /Could not load this bill/);
  assert.equal(await read(), null);
  assert.deepEqual(calls, []);
});

test("iOS and web retain the existing classifier", async () => {
  for (const os of ["ios", "web"]) {
    const { read, calls, offline } = reader(os, () => true, [failure, { status: 0, error: { message: "Failed to fetch" } }]);
    await assert.rejects(read, /Could not load this bill/);
    await assert.rejects(read, offline);
    assert.deepEqual(calls, []);
  }
});
