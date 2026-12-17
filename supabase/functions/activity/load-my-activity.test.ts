import { assert, assertEquals } from "jsr:@std/assert@1";
import type { TransactionHistory } from "./load-activity.ts";
import {
  assembleMyActivityFeed,
  decodeMyActivityCursor,
  encodeMyActivityCursor,
  GET_MY_ACTIVITY_PAGE_RPC,
  loadMyActivityFeed,
  type MyActivityPageRpcRow,
  type MyActivityQuery,
  type MyActivityRpcArgs,
  parseMyActivityQuery,
} from "./load-my-activity.ts";

const VIEWER = "11111111-1111-1111-1111-111111111111";
const AISHA = "22222222-2222-2222-2222-222222222222";
const FLAT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const TRIP = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const H1 = "d1d1d1d1-0000-4000-8000-000000000001";
const H2 = "d1d1d1d1-0000-4000-8000-000000000002";

function bill(id: string, groupId: string, changedAt: string, description: string): TransactionHistory {
  const transaction = {
    id: 9,
    amount: 40,
    description,
    date: "2026-12-15",
    type: "expense",
    currency: "INR",
    user_id: AISHA,
    group_id: groupId,
    paid_by: AISHA,
    created_at: changedAt,
  };
  return {
    id,
    transaction_id: 9,
    settlement_id: null,
    activity_type: "transaction",
    group_id: groupId,
    action: "created",
    changed_by: AISHA,
    changed_at: changedAt,
    changes: { action: "created", transaction },
    snapshot: { transaction },
  };
}

function rpcRow(overrides: Partial<MyActivityPageRpcRow> = {}): MyActivityPageRpcRow {
  return {
    has_more: false,
    history: [
      bill(H1, FLAT, "2026-12-16T09:30:00.123456", "Nov electricity"),
      bill(H2, TRIP, "2026-12-15T10:12:00", "Dinner"),
    ],
    group_names: [
      { id: FLAT, name: "Flat 4B", kind: "standard" },
      { id: TRIP, name: "Goa trip", kind: "standard" },
    ],
    participants: [],
    profiles: [{ id: AISHA, full_name: "Aisha", avatar_url: null }],
    emails: [],
    ...overrides,
  };
}

function fakeRpc(row: MyActivityPageRpcRow | null, error: unknown = null) {
  const calls: Array<{ fn: string; args: MyActivityRpcArgs }> = [];
  return {
    calls,
    client: {
      rpc(fn: string, args: MyActivityRpcArgs) {
        calls.push({ fn, args });
        return Promise.resolve({ data: row ? [row] : null, error });
      },
    },
  };
}

const firstPage: MyActivityQuery = { limit: 2, cursor: null, kind: "all" };

Deno.test("cross-group loader calls one RPC and attaches group name and kind", async () => {
  const rpc = fakeRpc(rpcRow());
  const loaded = await loadMyActivityFeed(rpc.client, { id: VIEWER, email: null }, firstPage);
  assertEquals(rpc.calls, [{
    fn: GET_MY_ACTIVITY_PAGE_RPC,
    args: { p_limit: 2, p_before_changed_at: null, p_before_id: null, p_kind: "all" },
  }]);
  assert(loaded.kind === "ok");
  assertEquals(Object.keys(loaded.body).sort(), ["activities", "has_more", "next_cursor"]);
  assertEquals(loaded.body.activities.map((a) => [a.group_id, a.group_name, a.group_kind]), [
    [FLAT, "Flat 4B", "standard"],
    [TRIP, "Goa trip", "standard"],
  ]);
  assertEquals(loaded.body.activities[0].type, "transaction_created");
  assertEquals(loaded.body.activities[0].changed_by.full_name, "Aisha");
  assert(loaded.body.activities[0].description.length > 0, "uses the shared descriptions");
  assertEquals(loaded.body.has_more, false);
  assertEquals(loaded.body.next_cursor, null);
});

Deno.test("has_more from the RPC's limit + 1 read gives a cursor at the last row", async () => {
  const rpc = fakeRpc(rpcRow({ has_more: true }));
  const loaded = await loadMyActivityFeed(rpc.client, { id: VIEWER, email: null }, firstPage);
  assert(loaded.kind === "ok");
  assertEquals(loaded.body.has_more, true);
  assert(loaded.body.next_cursor);
  assertEquals(decodeMyActivityCursor(loaded.body.next_cursor), {
    changed_at: "2026-12-15T10:12:00",
    id: H2,
  });
});

Deno.test("the cursor round-trips exact microseconds into the next RPC call", async () => {
  const cursor = encodeMyActivityCursor({ changed_at: "2026-12-16T09:30:00.123456", id: H1 });
  const rpc = fakeRpc(rpcRow());
  await loadMyActivityFeed(rpc.client, { id: VIEWER, email: null }, {
    limit: 50,
    cursor: decodeMyActivityCursor(cursor),
    kind: "payments",
  });
  assertEquals(rpc.calls[0].args, {
    p_limit: 50,
    p_before_changed_at: "2026-12-16T09:30:00.123456",
    p_before_id: H1,
    p_kind: "payments",
  });
});

Deno.test("an empty page and an empty RPC result give an empty envelope", async () => {
  const empty = await loadMyActivityFeed(
    fakeRpc(rpcRow({ history: [], group_names: [], has_more: false })).client,
    { id: VIEWER, email: null },
    firstPage,
  );
  assert(empty.kind === "ok");
  assertEquals(empty.body, { activities: [], has_more: false, next_cursor: null });
  const none = await loadMyActivityFeed(fakeRpc(null).client, { id: VIEWER, email: null }, firstPage);
  assert(none.kind === "ok");
  assertEquals(none.body, { activities: [], has_more: false, next_cursor: null });
});

Deno.test("RPC errors become error results; a missing function is 'unavailable'", async () => {
  const failed = await loadMyActivityFeed(
    fakeRpc(null, { message: "boom", code: "XX000" }).client,
    { id: VIEWER, email: null },
    firstPage,
  );
  assertEquals(failed.kind, "error");
  const missing = await loadMyActivityFeed(
    fakeRpc(null, { message: "Could not find the function", code: "PGRST202" }).client,
    { id: VIEWER, email: null },
    firstPage,
  );
  assertEquals(missing.kind, "unavailable");
});

Deno.test("assembleMyActivityFeed keeps rows for a group without a name row", () => {
  const body = assembleMyActivityFeed({
    history: [bill(H1, FLAT, "2026-12-16T09:30:00", "Rent")],
    groupNames: [],
    emails: [],
    profiles: [],
    participants: [],
    currentUserId: VIEWER,
    currentUserEmail: null,
    hasMore: false,
  });
  assertEquals(body.activities[0].group_name, null);
  assertEquals(body.activities[0].group_kind, null);
});

Deno.test("query parsing: defaults, clamp, kinds and cursors", () => {
  const defaults = parseMyActivityQuery(new URLSearchParams());
  assertEquals(defaults, { ok: true, query: { limit: 50, cursor: null, kind: "all" } });
  const clamped = parseMyActivityQuery(new URLSearchParams("limit=500&kind=bills"));
  assertEquals(clamped, { ok: true, query: { limit: 100, cursor: null, kind: "bills" } });
  const zero = parseMyActivityQuery(new URLSearchParams("limit=0"));
  assertEquals(zero.ok && zero.query.limit, 1);
  for (const bad of ["limit=abc", "limit=-1", "limit=1.5", "kind=needs_you", "kind=ALL", "before=", "before=xyz"]) {
    assertEquals(parseMyActivityQuery(new URLSearchParams(bad)).ok, false, bad);
  }
  const forged = [
    btoa(JSON.stringify(["2026-12-16 09:30:00", H1])),
    btoa(JSON.stringify(["2026-12-16T09:30:00Z", H1])),
    btoa(JSON.stringify(["2026-12-16T09:30:00", "not-a-uuid"])),
    btoa(JSON.stringify({ changed_at: "2026-12-16T09:30:00", id: H1 })),
    btoa("not json"),
  ].map((value) => value.replace(/=+$/, ""));
  for (const cursor of forged) {
    assertEquals(decodeMyActivityCursor(cursor), null, cursor);
  }
});

const BOB = "33333333-3333-3333-3333-333333333333";
const P_VIEWER = "e1e1e1e1-0000-4000-8000-000000000001";
const P_BOB = "e1e1e1e1-0000-4000-8000-000000000002";
const H3 = "d1d1d1d1-0000-4000-8000-000000000003";

function payment(notes: string | null, settlement: Record<string, unknown> = {}): TransactionHistory {
  const snapshot = {
    id: "f1f1f1f1-0000-4000-8000-000000000001",
    group_id: TRIP,
    from_user_id: BOB,
    to_user_id: VIEWER,
    from_participant_id: P_BOB,
    to_participant_id: P_VIEWER,
    amount: 25000,
    currency: "inr",
    notes,
    created_by: BOB,
    created_at: "2026-12-16T11:46:00",
    ...settlement,
  };
  return {
    id: H3,
    transaction_id: null,
    settlement_id: snapshot.id as string,
    activity_type: "settlement",
    group_id: TRIP,
    action: "created",
    changed_by: BOB,
    changed_at: "2026-12-16T11:46:00",
    changes: { action: "created" },
    snapshot: { settlement: snapshot as never },
  };
}

const PAYMENT_PEOPLE = {
  groupNames: [{ id: TRIP, name: "Goa trip", kind: "standard" }],
  emails: [{ id: BOB, email: "bob.k@example.com" }],
  profiles: [{ id: VIEWER, full_name: "Alice", avatar_url: null }],
  participants: [
    { id: P_VIEWER, group_id: TRIP, user_id: VIEWER, type: "member" as const },
    { id: P_BOB, group_id: TRIP, user_id: BOB, type: "member" as const, full_name: "Bob" },
  ],
  currentUserId: VIEWER,
  currentUserEmail: null,
  hasMore: false,
};

Deno.test("payment rows carry structured from / to / amount / method (no description parsing)", () => {
  const body = assembleMyActivityFeed({
    ...PAYMENT_PEOPLE,
    history: [payment("  Paid via UPI "), bill(H1, TRIP, "2026-12-16T09:30:00", "Dinner")],
  });
  assertEquals(body.activities[0].payment, {
    from: { user_id: BOB, name: "Bob" },
    to: { user_id: VIEWER, name: "Alice" },
    amount: 25000,
    currency: "INR",
    method: "Paid via UPI",
  });
  // The shared description is unchanged; bills carry no payment parts.
  assertEquals(body.activities[0].description, "Bob paid Alice ₹25,000 -   Paid via UPI ");
  assertEquals(body.activities[1].payment, null);
});

Deno.test("payment parts: no note is a null method; legacy user-id rows resolve in their own group", () => {
  const body = assembleMyActivityFeed({
    ...PAYMENT_PEOPLE,
    history: [payment(null, { from_participant_id: undefined, to_participant_id: undefined })],
  });
  const parts = body.activities[0].payment;
  assertEquals(parts?.method, null);
  assertEquals(parts?.from, { user_id: BOB, name: "Bob" });
  assertEquals(parts?.to, { user_id: VIEWER, name: "Alice" });
  // A user with no participant row in this group falls back to the email's local part, never the address.
  const other = assembleMyActivityFeed({
    ...PAYMENT_PEOPLE,
    participants: [],
    history: [payment(null, { from_participant_id: undefined, to_participant_id: undefined })],
  });
  assertEquals(other.activities[0].payment?.from, { user_id: BOB, name: "bob.k" });
  assert(!JSON.stringify(other.activities[0].payment).includes("@"));
});
