import { assertEquals } from "jsr:@std/assert@1";
import {
  GET_GROUP_ACTIVITY_PAGE_RPC,
  assembleActivityFeed,
  loadActivityFeed,
  type ActivityPageRpcRow,
  type Participant,
  type TransactionHistory,
} from "./load-activity.ts";

const VIEWER = "11111111-1111-1111-1111-111111111111";
const AISHA = "22222222-2222-2222-2222-222222222222";
const GROUP = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const PAYER = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

const historyRow: TransactionHistory = {
  id: "hist-1",
  transaction_id: 9,
  settlement_id: null,
  activity_type: "transaction",
  group_id: GROUP,
  action: "created",
  changed_by: AISHA,
  changed_at: "2026-11-13T02:00:00",
  changes: {
    action: "created",
    transaction: {
      id: 9,
      amount: 40,
      description: "Dinner",
      date: "2026-11-13",
      type: "expense",
      currency: "INR",
      user_id: AISHA,
      group_id: GROUP,
      paid_by: AISHA,
      created_at: "2026-11-13T02:00:00",
    },
  },
  snapshot: {
    transaction: {
      id: 9,
      amount: 40,
      description: "Dinner",
      date: "2026-11-13",
      type: "expense",
      currency: "INR",
      user_id: AISHA,
      group_id: GROUP,
      paid_by: AISHA,
      created_at: "2026-11-13T02:00:00",
    },
  },
};

const participant: Participant = {
  id: PAYER,
  group_id: GROUP,
  user_id: AISHA,
  email: null,
  type: "member",
  full_name: "Aisha Kapoor",
  avatar_url: null,
};

Deno.test("activity feed RPC returns the assembled envelope", async () => {
  const rpcStarted: string[] = [];
  const rpcRow: ActivityPageRpcRow = {
    is_member: true,
    total: 1,
    history: [historyRow],
    participants: [participant],
    profiles: [{ id: AISHA, full_name: "Aisha Kapoor", avatar_url: null }],
    emails: [{ id: AISHA, email: "aisha@example.com" }],
  };
  const loaded = await loadActivityFeed(
    {
      rpc(fn, args) {
        rpcStarted.push(fn);
        assertEquals(fn, GET_GROUP_ACTIVITY_PAGE_RPC);
        assertEquals(args.p_group_id, GROUP);
        return Promise.resolve({ data: [rpcRow], error: null });
      },
    },
    { id: VIEWER, email: "me@example.com" },
    GROUP,
    50,
    0,
  );

  assertEquals(loaded.kind, "ok");
  if (loaded.kind !== "ok") return;
  assertEquals(loaded.body.activities[0].changed_by.email, "aisha@example.com");
  assertEquals(loaded.body.activities[0].description.includes("Dinner"), true);
  assertEquals(rpcStarted, [GET_GROUP_ACTIVITY_PAGE_RPC]);
});

Deno.test("non-members are forbidden", async () => {
  const loaded = await loadActivityFeed(
    {
      rpc: () =>
        Promise.resolve({
          data: [{
            is_member: false,
            total: 0,
            history: [],
            participants: [],
            profiles: [],
            emails: [],
          }],
          error: null,
        }),
    },
    { id: VIEWER, email: null },
    GROUP,
    50,
    0,
  );
  assertEquals(loaded, { kind: "forbidden" });
});

Deno.test("assembleActivityFeed keeps the v1 envelope", () => {
  const body = assembleActivityFeed({
    history: [historyRow],
    emails: [{ id: AISHA, email: "aisha@example.com" }],
    profiles: [{ id: AISHA, full_name: "Aisha Kapoor", avatar_url: null }],
    participants: [participant],
    currentUserId: VIEWER,
    currentUserEmail: "me@example.com",
    offset: 0,
    limit: 50,
    total: 1,
    countError: false,
  });
  assertEquals(Object.keys(body).sort(), ["activities", "has_more", "total"]);
  assertEquals(body.total, 1);
  assertEquals(body.has_more, false);
  assertEquals(body.activities.length, 1);
});
