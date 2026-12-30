import { assertEquals } from "jsr:@std/assert@1";
import type { Settlement, Transaction } from "../types.ts";
import { activityOpenTarget } from "./activityOpenTarget.ts";

Deno.test("activity row: a bill opens the bill", () => {
  assertEquals(
    activityOpenTarget({ type: "transaction_created", group_id: "g1", transaction_id: 7 }),
    { kind: "expense", groupId: "g1", id: 7, snapshot: null },
  );
  assertEquals(
    activityOpenTarget({ type: "transaction_updated", group_id: "g1", transaction_id: 7 }).kind,
    "expense",
  );
});

Deno.test("activity row: a payment opens the payment", () => {
  assertEquals(
    activityOpenTarget({ type: "settlement_created", group_id: "g1", settlement_id: "s1" }),
    { kind: "payment", groupId: "g1", id: "s1", snapshot: null },
  );
});

Deno.test("activity row: deleted items and rows without an id open the group page", () => {
  assertEquals(
    activityOpenTarget({ type: "transaction_deleted", group_id: "g1", transaction_id: 7 }),
    { kind: "group", groupId: "g1" },
  );
  assertEquals(
    activityOpenTarget({ type: "settlement_deleted", group_id: "g1", settlement_id: "s1" }),
    { kind: "group", groupId: "g1" },
  );
  assertEquals(activityOpenTarget({ type: "transaction_created", group_id: "g1" }), { kind: "group", groupId: "g1" });
  assertEquals(activityOpenTarget({ type: "settlement_updated", group_id: "g1" }), { kind: "group", groupId: "g1" });
  // Kinds this client does not know yet (member joined, group renamed).
  assertEquals(
    // deno-lint-ignore no-explicit-any
    activityOpenTarget({ type: "member_joined" as any, group_id: "g1" }),
    { kind: "group", groupId: "g1" },
  );
});

Deno.test("activity row: a saved bill or payment cannot restore a cleared link", () => {
  const transaction = { id: 9 } as Transaction;
  const settlement = { id: "old" } as Settlement;
  const group = { kind: "group", groupId: "g1" };
  for (const type of ["transaction_created", "transaction_updated"] as const) {
    const row = { type, group_id: "g1", details: { transaction } };
    assertEquals(activityOpenTarget(row), group);
    assertEquals(activityOpenTarget({ ...row, transaction_id: 7 }), {
      kind: "expense", groupId: "g1", id: 7, snapshot: transaction,
    });
  }
  for (const type of ["settlement_created", "settlement_updated"] as const) {
    const row = { type, group_id: "g1", details: { settlement } };
    assertEquals(activityOpenTarget(row), group);
    assertEquals(activityOpenTarget({ ...row, settlement_id: "live" }), {
      kind: "payment", groupId: "g1", id: "live", snapshot: settlement,
    });
  }
});
