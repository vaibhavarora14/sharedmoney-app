import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  globalExpenseModeFor,
  INVITE_CLAIM_SWITCH,
  ONEOFF_GROUPS_SWITCH,
  readServerSwitch,
  serverSwitchOn,
  serverSwitchQueryKey,
  type ServerSwitchRpc,
} from "./serverSwitch.ts";

Deno.test("server switches: the two keys the server checks", () => {
  assertEquals(ONEOFF_GROUPS_SWITCH, "oneoff_groups");
  assertEquals(INVITE_CLAIM_SWITCH, "invite_claim");
  assertEquals(serverSwitchQueryKey("oneoff_groups"), ["app-feature-flag", "oneoff_groups"]);
});

Deno.test("server switches: on only after a successful true; loading and errors are off", () => {
  assertEquals(serverSwitchOn({ status: "success", data: true }), true);
  assertEquals(serverSwitchOn({ status: "success", data: false }), false);
  assertEquals(serverSwitchOn({ status: "success", data: "true" }), false);
  assertEquals(serverSwitchOn({ status: "success", data: null }), false);
  assertEquals(serverSwitchOn({ status: "pending", data: undefined }), false, "loading");
  assertEquals(serverSwitchOn({ status: "error", data: undefined }), false, "error");
  assertEquals(serverSwitchOn({ status: "error", data: true }), false, "a failed refetch hides it too");
});

Deno.test("server switches: read through is_app_feature_enabled; an RPC error throws", async () => {
  const calls: unknown[] = [];
  const rpc = (result: { data: unknown; error: unknown }): ServerSwitchRpc => (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve(result);
  };
  assertEquals(await readServerSwitch(rpc({ data: true, error: null }), "invite_claim"), true);
  assertEquals(await readServerSwitch(rpc({ data: false, error: null }), "invite_claim"), false);
  assertEquals(await readServerSwitch(rpc({ data: null, error: null }), "invite_claim"), false);
  assertEquals(calls[0], ["is_app_feature_enabled", { p_key: "invite_claim" }]);
  await assertRejects(() => readServerSwitch(rpc({ data: null, error: new Error("offline") }), "oneoff_groups"));
});

Deno.test("Split: fast path only with oneoff_groups on, otherwise the expense form", () => {
  assertEquals(globalExpenseModeFor(true), "fast");
  assertEquals(globalExpenseModeFor(false), "form");
});
