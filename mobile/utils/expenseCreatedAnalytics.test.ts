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
