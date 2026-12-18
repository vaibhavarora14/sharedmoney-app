import { assertEquals } from "jsr:@std/assert@1";
import {
  activeMembershipRefusal,
  canWriteGroupRecord,
  invitationListAccess,
  isActiveMembership,
  loadCallerMembership,
  type MembershipClient,
  type MembershipStatusRow,
} from "./active-membership.ts";

const ACTIVE = { status: "active" };
const LEFT = { status: "left" };
const ME = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const GROUP = "33333333-3333-3333-3333-333333333333";

// Messages exactly as used by the handlers.
const CREATE_INVITATION = {
  noRow: "You must be a group member to create invitations",
  inactive: "You must be an active group member to create invitations",
};
const CANCEL_INVITATION = {
  noRow: "You must be a group member to cancel invitations",
  inactive: "You must be an active group member to cancel invitations",
};
const ADD_MEMBER = {
  noRow: "You must be a member of the group to add members",
  inactive: "You must be an active group member to add members",
};

Deno.test("isActiveMembership: only an active row counts", () => {
  assertEquals(isActiveMembership(ACTIVE), true);
  assertEquals(isActiveMembership(LEFT), false);
  assertEquals(isActiveMembership({ status: null }), false);
  assertEquals(isActiveMembership({}), false);
  assertEquals(isActiveMembership(null), false);
  assertEquals(isActiveMembership(undefined), false);
});

for (const [name, messages] of [
  ["POST /invitations", CREATE_INVITATION],
  ["DELETE /invitations/:id", CANCEL_INVITATION],
  ["POST /group-members", ADD_MEMBER],
] as const) {
  Deno.test(`${name}: former member gets 403 with the active-member message`, () => {
    assertEquals(activeMembershipRefusal(LEFT, messages), {
      status: 403,
      code: "PERMISSION_DENIED",
      message: messages.inactive,
    });
  });

  Deno.test(`${name}: no membership row keeps the existing 403 message`, () => {
    assertEquals(activeMembershipRefusal(null, messages), {
      status: 403,
      code: "PERMISSION_DENIED",
      message: messages.noRow,
    });
  });

  Deno.test(`${name}: active member goes on`, () => {
    assertEquals(activeMembershipRefusal(ACTIVE, messages), null);
    assertEquals(activeMembershipRefusal({ status: "active", role: "owner" } as MembershipStatusRow, messages), null);
  });
}

Deno.test("GET /invitations?group_id: former member gets an empty list", () => {
  assertEquals(invitationListAccess(LEFT), "empty");
});

Deno.test("GET /invitations?group_id: active member gets the list", () => {
  assertEquals(invitationListAccess(ACTIVE), "list");
});

Deno.test("GET /invitations?group_id: no membership row is refused", () => {
  assertEquals(invitationListAccess(null), "denied");
  assertEquals(invitationListAccess(undefined), "denied");
});

Deno.test("group record: former member is refused even for their own record", () => {
  assertEquals(
    canWriteGroupRecord({ groupId: GROUP, ownerId: ME, currentUserId: ME, membership: LEFT }),
    false,
  );
  assertEquals(
    canWriteGroupRecord({ groupId: GROUP, ownerId: ME, currentUserId: ME, membership: null }),
    false,
  );
});

Deno.test("group record: active member may change another member's record", () => {
  assertEquals(
    canWriteGroupRecord({ groupId: GROUP, ownerId: OTHER, currentUserId: ME, membership: ACTIVE }),
    true,
  );
  assertEquals(
    canWriteGroupRecord({ groupId: GROUP, ownerId: ME, currentUserId: ME, membership: ACTIVE }),
    true,
  );
});

Deno.test("record without a group: owner only", () => {
  assertEquals(
    canWriteGroupRecord({ groupId: null, ownerId: ME, currentUserId: ME, membership: null }),
    true,
  );
  assertEquals(
    canWriteGroupRecord({ groupId: null, ownerId: OTHER, currentUserId: ME, membership: null }),
    false,
  );
  assertEquals(
    canWriteGroupRecord({ groupId: null, ownerId: null, currentUserId: ME, membership: null }),
    false,
  );
});

// Stub client: records every call. It only offers reads, so a write attempt
// would throw.
function stubClient(result: { data: MembershipStatusRow | null; error: unknown }) {
  const calls: string[] = [];
  const client: MembershipClient = {
    from(table) {
      calls.push(`from:${table}`);
      return {
        select(columns) {
          calls.push(`select:${columns}`);
          return {
            eq(c1, v1) {
              calls.push(`eq:${c1}=${v1}`);
              return {
                eq(c2, v2) {
                  calls.push(`eq:${c2}=${v2}`);
                  return {
                    maybeSingle() {
                      calls.push("maybeSingle");
                      return Promise.resolve(result);
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
  return { client, calls };
}

Deno.test("loadCallerMembership: reads the caller's own row and status only", async () => {
  const { client, calls } = stubClient({ data: LEFT, error: null });
  const row = await loadCallerMembership(client, GROUP, ME);
  assertEquals(row, LEFT);
  assertEquals(calls, [
    "from:group_members",
    "select:status",
    `eq:group_id=${GROUP}`,
    `eq:user_id=${ME}`,
    "maybeSingle",
  ]);
});

Deno.test("loadCallerMembership: a lookup error counts as no row", async () => {
  const { client } = stubClient({ data: ACTIVE, error: { message: "boom" } });
  assertEquals(await loadCallerMembership(client, GROUP, ME), null);
});

Deno.test("transaction update/delete check: former member refused, active member allowed", async () => {
  for (const [membership, expected] of [[LEFT, false], [ACTIVE, true], [null, false]] as const) {
    const { client, calls } = stubClient({ data: membership, error: null });
    const allowed = canWriteGroupRecord({
      groupId: GROUP,
      ownerId: ME,
      currentUserId: ME,
      membership: await loadCallerMembership(client, GROUP, ME),
    });
    assertEquals(allowed, expected);
    assertEquals(calls.filter((c) => /insert|update|upsert|delete/.test(c)), []);
  }
});
