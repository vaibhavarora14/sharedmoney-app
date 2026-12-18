import { assertEquals } from "jsr:@std/assert@1";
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

Deno.test("activity row: the id falls back to the snapshot", () => {
  const target = activityOpenTarget({
    type: "transaction_created",
    group_id: "g1",
    // deno-lint-ignore no-explicit-any
    details: { transaction: { id: 9 } as any },
  });
  assertEquals(target.kind === "expense" ? target.id : null, 9);
});
