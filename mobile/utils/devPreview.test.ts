import { assertEquals } from "jsr:@std/assert@1";
import { resolveDevPreview } from "./devPreview.ts";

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
    "sharedmoney://dev/first-run",
    "sharedmoney://dev/first-run-expense",
    "https://sharedmoney.app/?preview=first-run",
    "https://sharedmoney.app/?preview=first-run-expense",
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

Deno.test("dev resolves both first-run steps, and the expense step is not read as step 1", () => {
  assertEquals(resolveDevPreview("sharedmoney://dev/first-run", true), "first-run");
  assertEquals(resolveDevPreview("sharedmoney://dev/first-run-expense", true), "first-run-expense");
  assertEquals(resolveDevPreview("exp://127.0.0.1:8082/--/dev/first-run", true), "first-run");
  assertEquals(
    resolveDevPreview("exp://127.0.0.1:8082/--/dev/first-run-expense", true),
    "first-run-expense",
  );
  assertEquals(resolveDevPreview("?preview=first-run", true), "first-run");
  assertEquals(resolveDevPreview("?preview=first-run-expense", true), "first-run-expense");
});

Deno.test("null/empty URLs stay null even in dev", () => {
  assertEquals(resolveDevPreview(null, true), null);
  assertEquals(resolveDevPreview("", true), null);
});
