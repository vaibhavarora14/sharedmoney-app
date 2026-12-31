import { assertEquals } from "jsr:@std/assert@1";
import { finishDeletedAccountSession } from "./deleteAccountFlow.ts";

Deno.test("deleted account: wipe first and synchronously, then clear cache, then sign out", async () => {
  const calls: string[] = [];
  const pending = finishDeletedAccountSession({
    wipeLocalAlerts: () => calls.push("wipe"),
    clearQueries: () => calls.push("clear"),
    signOut: async () => {
      calls.push("sign-out");
    },
  });
  assertEquals(calls.slice(0, 2), ["wipe", "clear"]);
  await pending;
  assertEquals(calls, ["wipe", "clear", "sign-out"]);
});

Deno.test("deleted account: offline sign-out and a failing wipe are both tolerated", async () => {
  const calls: string[] = [];
  await finishDeletedAccountSession({
    wipeLocalAlerts: () => {
      throw new Error("storage");
    },
    clearQueries: () => calls.push("clear"),
    signOut: () => Promise.reject(new Error("offline")),
  });
  assertEquals(calls, ["clear"]);
});
