import { assertEquals } from "jsr:@std/assert@1";
import { isGroupBudgetsEnabled, isTransactionNotificationsEnabled } from "./featureFlags.ts";

Deno.test("transaction notifications stay disabled until the server confirms the PostHog flag", () => {
  assertEquals(isTransactionNotificationsEnabled(undefined), false);
  assertEquals(isTransactionNotificationsEnabled({ feature_enabled: false }), false);
  assertEquals(isTransactionNotificationsEnabled({ feature_enabled: true }), true);
});

Deno.test("group budgets show only after the server confirms the flag", () => {
  assertEquals(isGroupBudgetsEnabled(undefined), false);
  assertEquals(isGroupBudgetsEnabled(null), false);
  assertEquals(isGroupBudgetsEnabled({}), false);
  assertEquals(isGroupBudgetsEnabled({ feature_enabled: false }), false);
  assertEquals(isGroupBudgetsEnabled({ feature_enabled: true }), true);
});
