import { assertEquals } from "jsr:@std/assert@1";
import { parseApiErrorBody } from "./expenseFailureAnalytics.ts";
import {
  DEFAULT_UPGRADE_REQUIRED_MESSAGE,
  handleUpgradeRequired,
  setGlobalUpgradeTrigger,
  triggerGlobalUpgrade,
} from "./upgradeRequired.ts";

const DETAILS = JSON.stringify({
  minVersion: "2.5.0",
  latestVersion: "2.95.1",
  storeUrlIos: "https://apps.apple.com/app/example",
  storeUrlAndroid: "https://play.google.com/store/apps/details?id=example",
});
const BODY = {
  error: "Please update SharedMoney to continue.",
  code: "UPGRADE_REQUIRED",
  details: DETAILS,
  timestamp: "2026-12-29T00:00:00.000Z",
};

function spy() {
  const calls: Array<[string | undefined, string | undefined]> = [];
  const fn = (message?: string, details?: string) => {
    calls.push([message, details]);
  };
  return { calls, fn };
}

Deno.test("426 triggers the update screen with the server message and details", () => {
  const trigger = spy();
  assertEquals(handleUpgradeRequired(426, BODY, trigger.fn), true);
  assertEquals(trigger.calls, [[BODY.error, DETAILS]]);
});

Deno.test("426 without a readable body still triggers with the default message", () => {
  for (const body of [null, undefined, "not json", {}, { error: "   " }, [1, 2]]) {
    const trigger = spy();
    assertEquals(handleUpgradeRequired(426, body, trigger.fn), true);
    assertEquals(trigger.calls, [[DEFAULT_UPGRADE_REQUIRED_MESSAGE, undefined]]);
  }
  assertEquals(DEFAULT_UPGRADE_REQUIRED_MESSAGE, "Please update your app to continue.");
});

Deno.test("non-426 responses never trigger the update screen", () => {
  for (const status of [200, 400, 401, 403, 404, 425, 427, 429, 500, 503]) {
    const trigger = spy();
    assertEquals(handleUpgradeRequired(status, BODY, trigger.fn), false);
    assertEquals(trigger.calls.length, 0, String(status));
  }
});

Deno.test("fetchWithAuth path: parsed 426 text gives the same message and details as before", () => {
  // fetchWithAuth reads the body with parseApiErrorBody, then calls
  // triggerGlobalUpgrade(errorData?.error || default, errorData?.details).
  const raw = JSON.stringify(BODY);
  const errorData = parseApiErrorBody(raw);
  const before: Array<[string | undefined, string | undefined]> = [[
    errorData?.error || "Please update your app to continue.",
    errorData?.details,
  ]];
  const trigger = spy();
  handleUpgradeRequired(426, errorData, trigger.fn);
  assertEquals(trigger.calls, before);

  const emptyTrigger = spy();
  handleUpgradeRequired(426, parseApiErrorBody(""), emptyTrigger.fn);
  assertEquals(emptyTrigger.calls, [["Please update your app to continue.", undefined]]);
});

Deno.test("the global trigger reaches the registered update screen and is safe when none is mounted", () => {
  const trigger = spy();
  setGlobalUpgradeTrigger(trigger.fn);
  try {
    assertEquals(handleUpgradeRequired(426, BODY), true);
    triggerGlobalUpgrade("direct", undefined);
    assertEquals(trigger.calls, [[BODY.error, DETAILS], ["direct", undefined]]);
  } finally {
    setGlobalUpgradeTrigger(null);
  }
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    // No provider: no throw.
    assertEquals(handleUpgradeRequired(426, BODY), true);
  } finally {
    console.warn = originalWarn;
  }
});
