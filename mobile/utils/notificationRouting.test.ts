import { assertEquals } from "jsr:@std/assert@1";
import { resolveNotificationRoute } from "./notificationRouting.ts";

Deno.test("versioned detailed push opens the referenced inbox detail", () => {
  assertEquals(resolveNotificationRoute({
    schema_version: 1,
    route: "notification-detail",
    notification_id: "12345678-1234-4123-8123-123456789abc",
  }), {
    screen: "notification-detail",
    notificationId: "12345678-1234-4123-8123-123456789abc",
  });
});

Deno.test("digest payloads open the inbox", () => {
  assertEquals(resolveNotificationRoute({ schema_version: 1, route: "notifications" }), {
    screen: "notifications",
  });
});

Deno.test("Android relaunch placeholders and invalid payloads are ignored", () => {
  assertEquals(resolveNotificationRoute({ anim_not_finish: false }), null);
  assertEquals(resolveNotificationRoute({
    route: "notification-detail",
    notification_id: "not-an-id",
  }), null);
});

Deno.test("balance nudge payloads open the group settle list", () => {
  assertEquals(resolveNotificationRoute({
    schema_version: 1,
    route: "settle",
    group_id: "12345678-1234-4123-8123-123456789abc",
  }), {
    screen: "settle",
    groupId: "12345678-1234-4123-8123-123456789abc",
  });
  assertEquals(resolveNotificationRoute({
    schema_version: "1",
    route: "settle",
    group_id: "12345678-1234-4123-8123-123456789abc",
  }), {
    screen: "settle",
    groupId: "12345678-1234-4123-8123-123456789abc",
  });
  assertEquals(resolveNotificationRoute({
    schema_version: 1,
    route: "settle",
    group_id: "not-an-id",
  }), null);
});

Deno.test("budget alert payloads open the group", () => {
  assertEquals(resolveNotificationRoute({
    schema_version: 1,
    route: "group",
    group_id: "12345678-1234-4123-8123-123456789abc",
  }), {
    screen: "group",
    groupId: "12345678-1234-4123-8123-123456789abc",
  });
  assertEquals(resolveNotificationRoute({ schema_version: 1, route: "group", group_id: "nope" }), null);
});

Deno.test("budget pushes are marked so opening them can be counted", () => {
  assertEquals(resolveNotificationRoute({
    schema_version: 1,
    route: "group",
    group_id: "12345678-1234-4123-8123-123456789abc",
    kind: "group_budget",
  }), {
    screen: "group",
    groupId: "12345678-1234-4123-8123-123456789abc",
    fromBudgetAlert: true,
  });
});

Deno.test("unknown routes resolve to nothing, so old and new apps stay safe", () => {
  assertEquals(resolveNotificationRoute({ schema_version: 1, route: "group-budget-v2", group_id: "x" }), null);
  assertEquals(resolveNotificationRoute({ schema_version: 2, route: "group", group_id: "12345678-1234-4123-8123-123456789abc" }), null);
  assertEquals(resolveNotificationRoute({}), null);
});
