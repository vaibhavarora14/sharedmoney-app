import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../types/api.ts";
import type { Group } from "../types.ts";
import { queryKeys } from "../hooks/queryKeys.ts";
import { getUserFriendlyErrorMessage } from "./errorMessages.ts";
import { recordSettlementBatch } from "./settlementBatch.ts";
import {
  blockedSettlementGroupsKey,
  recordWithMembershipRecovery,
  shouldReportSettlementError,
} from "./settlementMembership.ts";

Deno.test("membership 403 blocks another POST and refreshes membership and balances", async () => {
  const client = new QueryClient();
  try {
    client.setQueryData(queryKeys.groups, [{ id: "old", user_status: "active" }]);
    client.setQueryData(queryKeys.group("old"), {});
    client.setQueryData(["balances", "all"], {});
    client.setQueryData(queryKeys.balances("old"), {});
    let posts = 0;
    const record = () => recordWithMembershipRecovery(client, "viewer", "old", () => {
      posts++;
      return Promise.reject(new ApiError("Not an active group member", { status: 403 }));
    });
    const error = await assertRejects(record);
    assertEquals(posts, 1);
    assertEquals(shouldReportSettlementError(error), false);
    assertEquals(getUserFriendlyErrorMessage(error),
      "You are not an active member of that group, so the payment was not recorded.");
    assertEquals(client.getQueryData(blockedSettlementGroupsKey("viewer")), ["old"]);
    for (const key of [queryKeys.groups, queryKeys.group("old"), ["balances", "all"], queryKeys.balances("old")]) {
      assertEquals(client.getQueryState(key)?.isInvalidated, true);
    }
    // A stale response must not restore the action or allow a second POST.
    client.setQueryData(queryKeys.groups, [{ id: "old", user_status: "active" }]);
    await assertRejects(record);
    assertEquals(posts, 1);
    assertEquals(client.getQueryData(blockedSettlementGroupsKey("another-viewer")), undefined);
  } finally {
    client.clear();
  }
});

Deno.test("known inactive memberships never POST, including a stale settle-all selection", async () => {
  for (const user_status of ["left", "invited", undefined] as const) {
    const client = new QueryClient();
    try {
      client.setQueryData<Group[]>(queryKeys.groups, [{ id: "g", user_status } as Group]);
      let posts = 0;
      await assertRejects(() => recordWithMembershipRecovery(client, "viewer", "g", () => Promise.resolve(++posts)));
      assertEquals(posts, 0);
    } finally {
      client.clear();
    }
  }
});

Deno.test("partial batch stops on membership 403, preserves successes, and stays quiet", async () => {
  const client = new QueryClient();
  try {
    const posts: string[] = [];
    const error = await assertRejects(() => recordSettlementBatch(["active", "left", "later"], (id) =>
      recordWithMembershipRecovery(client, "viewer", id, () => {
        posts.push(id);
        if (id === "left") throw new ApiError("Not an active group member", { status: 403 });
        return Promise.resolve(id);
      })));
    assertEquals(posts, ["active", "left"]);
    assertEquals(client.getQueryData(blockedSettlementGroupsKey("viewer")), ["left"]);
    assertEquals(shouldReportSettlementError(error), false);
    assertEquals(getUserFriendlyErrorMessage(error),
      "Recorded 1 of 3 group payments, then one failed: Not an active group member");
  } finally {
    client.clear();
  }
});

Deno.test("other settlement errors remain reportable and do not disable the group", async () => {
  for (const error of [
    new ApiError("Forbidden", { status: 403 }),
    new ApiError("Internal server error", { status: 500 }),
    new ApiError("Not an active group member", { status: 500 }),
    new Error("Network request failed"),
  ]) {
    const client = new QueryClient();
    try {
      await assertRejects(() => recordWithMembershipRecovery(client, "viewer", "g", () => Promise.reject(error)));
      assertEquals(shouldReportSettlementError(error), true);
      assertEquals(client.getQueryData(blockedSettlementGroupsKey("viewer")), undefined);
    } finally {
      client.clear();
    }
  }
});
