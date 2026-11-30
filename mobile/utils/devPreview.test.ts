import { assertEquals } from "jsr:@std/assert@1";
import { readWebPreviewParam, resolveDevPreview } from "./devPreview.ts";

Deno.test("production (isDev=false) never resolves crash-first or other preview kinds", () => {
  const urls = [
    "exp://127.0.0.1:8082/--/?preview=crash-first",
    "sharedmoney://dev/crash-first",
    "https://sharedmoney.app/?preview=crash-first",
    "https://sharedmoney.app/join/abc?preview=crash-first",
    "exp://127.0.0.1:8082/--/?preview=crash-repeat",
    "exp://127.0.0.1:8082/--/?preview=crash",
    "https://sharedmoney.app/?preview=bill-dead",
    "sharedmoney://dev/bill-offline",
  ];
  for (const url of urls) {
    assertEquals(resolveDevPreview(url, false), null);
  }
});

Deno.test("dev resolves preview kinds from path and ?preview= query", () => {
  assertEquals(resolveDevPreview("exp://x/?preview=crash-first", true), "crash-first");
  assertEquals(resolveDevPreview("sharedmoney://dev/crash-repeat", true), "crash-repeat");
  assertEquals(resolveDevPreview("sharedmoney://dev/crash", true), "crash");
  assertEquals(resolveDevPreview("?preview=bill-dead", true), "bill-dead");
  assertEquals(resolveDevPreview("?preview=bill-offline", true), "bill-offline");
  assertEquals(resolveDevPreview("?preview=groups-phase1&shot=search", true), "groups-phase1");
  assertEquals(resolveDevPreview("?preview=groups-phase2&shot=owed", true), "groups-phase2");
  assertEquals(resolveDevPreview("?preview=groups-phase3&shot=split", true), "groups-phase3");
  assertEquals(resolveDevPreview("?preview=default-split&shot=settings-weights", true), "default-split");
  assertEquals(resolveDevPreview("?preview=crash-copied", true), "crash-copied");
});

Deno.test("null/empty URLs stay null even in dev", () => {
  assertEquals(resolveDevPreview(null, true), null);
  assertEquals(resolveDevPreview("", true), null);
});

const DESIGN_PREVIEW_PARAMS = [
  "currency-merge",
  "people-settlements",
  "today-refined",
  "home-polish",
  "dense-cards",
  "settle-up",
  "balance-breakdown",
  "multi-payer",
  "invite-prompt",
  "quick-settle",
  "groups-phase1",
  "groups-phase2",
  "groups-phase3",
];

Deno.test("production web ignores design-review ?preview= values", () => {
  for (const value of DESIGN_PREVIEW_PARAMS) {
    assertEquals(readWebPreviewParam(`?preview=${value}`, false), null);
  }
  assertEquals(readWebPreviewParam("?preview=crash-first", false), null);
  assertEquals(readWebPreviewParam(null, false), null);
});

Deno.test("dev web keeps design-review ?preview= values", () => {
  for (const value of DESIGN_PREVIEW_PARAMS) {
    assertEquals(readWebPreviewParam(`?preview=${value}`, true), value);
  }
});

Deno.test("guest-mode ?preview= still reaches App in production (env-gated there)", () => {
  assertEquals(readWebPreviewParam("?preview=guest-mode", false), "guest-mode");
  assertEquals(readWebPreviewParam("?preview=guest-mode", true), "guest-mode");
});
