import { assertEquals } from "jsr:@std/assert@1";
import { buildExpenseCreatedDetails } from "./expenseCreatedAnalytics.ts";

Deno.test("expense creation records distinct payers, split mode, and native runtime", () => {
  const payers = [
    { participant_id: "person-a", amount: 100, email: "a@example.com" },
    { participant_id: "person-a", amount: 50 },
    { participant_id: "person-b", amount: 25 },
  ];
  assertEquals(
    buildExpenseCreatedDetails(
      { payers, paid_by_participant_id: "person-a" },
      "shares",
      { updateId: "bundle-id", channel: "production", runtimeVersion: "2.79.0" },
    ),
    {
      payer_count: 2,
      split_type: "shares",
      update_id: "bundle-id",
      channel: "production",
      runtime_version: "2.79.0",
    },
  );
});

Deno.test("legacy single payers count once and unavailable runtime fields are omitted", () => {
  assertEquals(
    buildExpenseCreatedDetails({ paid_by: "legacy-user" }, "equal", {
      updateId: null,
      channel: null,
      runtimeVersion: null,
    }),
    { payer_count: 1, split_type: "equal" },
  );
});

Deno.test("missing payer stays unknown and arbitrary split metadata isn't sent", () => {
  assertEquals(
    buildExpenseCreatedDetails({ payers: [] }, "a@example.com", {}),
    { split_type: "unknown" },
  );
});

const FORBIDDEN_KEYS = /amount|total|price|name|email|phone|description|participant|payer_id|user/i;

Deno.test("solo guard: intentional_solo is sent with no amounts or names", () => {
  const expense = {
    payers: [{ participant_id: "person-me", amount: 900, email: "me@example.com", full_name: "Mira" }],
    paid_by_participant_id: "person-me",
    paid_by: "user-me",
    // Extra fields a saved row carries; none may leak into the payload.
    amount: 900,
    description: "Dinner",
  };
  for (const intentionalSolo of [true, false]) {
    const details = buildExpenseCreatedDetails(expense, "equal", {}, intentionalSolo);
    assertEquals(details, { payer_count: 1, split_type: "equal", intentional_solo: intentionalSolo });
    for (const [key, value] of Object.entries(details)) {
      assertEquals(FORBIDDEN_KEYS.test(key), false, `unexpected key ${key}`);
      assertEquals(value === 900 || value === "Mira" || value === "Dinner", false);
    }
  }
});

Deno.test("solo guard: intentional_solo is left out unless it is a boolean (flag off)", () => {
  for (const value of [undefined, null, "true", 1]) {
    assertEquals(
      "intentional_solo" in buildExpenseCreatedDetails({ paid_by: "user-me" }, "equal", {}, value),
      false,
    );
  }
});
