const assert = require("node:assert/strict");
const test = require("node:test");

const {
  applyBudgetAlertManifest,
  applyBackgroundModes,
  EXPO_SERVICE,
  BUDGET_SERVICE,
  MESSAGING_EVENT,
} = require("../plugins/withBudgetAlerts");

function manifest(services) {
  return {
    $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
    application: [{ $: { "android:name": ".MainApplication" }, service: services }],
  };
}

function messagingClaims(result) {
  return result.application[0].service.filter((service) => {
    if (service.$["tools:node"] === "remove") return false;
    return (service["intent-filter"] || []).some((filter) =>
      (filter.action || []).some((action) => action.$["android:name"] === MESSAGING_EVENT),
    );
  });
}

test("replaces the expo messaging service so exactly one service claims MESSAGING_EVENT", () => {
  const result = applyBudgetAlertManifest(manifest(undefined));
  assert.equal(result.$["xmlns:tools"], "http://schemas.android.com/tools");

  const claims = messagingClaims(result);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].$["android:name"], BUDGET_SERVICE);
  assert.equal(claims[0].$["android:exported"], "false");

  const removal = result.application[0].service.find((service) => service.$["android:name"] === EXPO_SERVICE);
  assert.equal(removal.$["tools:node"], "remove");
});

test("is idempotent and keeps unrelated services", () => {
  const other = { $: { "android:name": "com.example.OtherService" } };
  const once = applyBudgetAlertManifest(manifest([other]));
  const twice = applyBudgetAlertManifest(once);
  const names = twice.application[0].service.map((service) => service.$["android:name"]);
  assert.deepEqual(names, ["com.example.OtherService", EXPO_SERVICE, BUDGET_SERVICE]);
  assert.equal(messagingClaims(twice).length, 1);
});

test("adds the remote-notification background mode once", () => {
  assert.deepEqual(applyBackgroundModes({}).UIBackgroundModes, ["remote-notification"]);
  assert.deepEqual(
    applyBackgroundModes({ UIBackgroundModes: ["audio", "remote-notification"] }).UIBackgroundModes,
    ["audio", "remote-notification"],
  );
});
