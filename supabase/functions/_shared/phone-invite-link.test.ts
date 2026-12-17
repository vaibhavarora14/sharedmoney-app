import {
  acceptPhoneInviteAndLinkParticipant,
  type CallerClient,
  type ParticipantsFilter,
  type ServiceClient,
} from "./phone-invite-link.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "values differ"}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`,
    );
  }
}

const link = {
  invitationId: "invitation-1",
  groupId: "group-1",
  phone: "+919876543210",
  userId: "user-2",
  role: "member",
  acceptedAt: "2026-12-17T00:00:00.000Z",
};

// Records every call in order, across both clients, so tests can assert the
// sequence (check -> accept invitation -> link participant).
type Call =
  | { kind: "rpc"; fn: string; args: Record<string, unknown> }
  | { kind: "caller_update"; table: string; values: unknown; filters: unknown[] }
  | { kind: "service_update"; table: string; values: unknown; filters: unknown[] };

function callerClient(
  rpcResult: { data: unknown; error: { message: string } | null },
  calls: Call[],
  acceptError: { message: string } | null = null,
): CallerClient {
  return {
    rpc(fn, args) {
      calls.push({ kind: "rpc", fn, args });
      return Promise.resolve(rpcResult);
    },
    from(table) {
      return {
        update(values) {
          return {
            eq(column, value) {
              calls.push({
                kind: "caller_update",
                table,
                values,
                filters: [["eq", column, value]],
              });
              return Promise.resolve({ error: acceptError });
            },
          };
        },
      };
    },
  };
}

function serviceClient(
  error: { message: string } | null,
  calls: Call[],
): ServiceClient {
  return {
    from(table) {
      return {
        update(values) {
          const filters: unknown[] = [];
          const chain: ParticipantsFilter = {
            eq(column, value) {
              filters.push(["eq", column, value]);
              return chain;
            },
            is(column, value) {
              filters.push(["is", column, value]);
              calls.push({ kind: "service_update", table, values, filters });
              return Promise.resolve({ error });
            },
          };
          return chain;
        },
      };
    },
  };
}

Deno.test("active member: checks, then accepts the invitation, then links with the service client", async () => {
  const calls: Call[] = [];
  const result = await acceptPhoneInviteAndLinkParticipant(
    callerClient({ data: true, error: null }, calls),
    serviceClient(null, calls),
    link,
  );

  assertEquals(result, { ok: true });
  assertEquals(calls, [
    {
      kind: "rpc",
      fn: "current_user_can_link_group_participants",
      args: { p_group_id: "group-1" },
    },
    {
      kind: "caller_update",
      table: "group_invitations",
      values: {
        status: "accepted",
        accepted_at: link.acceptedAt,
        accepted_by: "user-2",
      },
      filters: [["eq", "id", "invitation-1"]],
    },
    {
      kind: "service_update",
      table: "participants",
      values: {
        user_id: "user-2",
        phone: null,
        type: "member",
        role: "member",
        joined_at: link.acceptedAt,
        updated_at: link.acceptedAt,
      },
      filters: [
        ["eq", "group_id", "group-1"],
        ["eq", "phone", "+919876543210"],
        ["eq", "type", "invited"],
        ["is", "user_id", null],
      ],
    },
  ]);
});

Deno.test("refused caller (departed creator, guest, outsider): invitation stays un-accepted and nothing is linked", async () => {
  const calls: Call[] = [];
  const result = await acceptPhoneInviteAndLinkParticipant(
    callerClient({ data: false, error: null }, calls),
    serviceClient(null, calls),
    link,
  );

  assertEquals(result, { ok: false, reason: "not_active_member" });
  assertEquals(
    calls.map((c) => c.kind),
    ["rpc"],
    "only the permission check may run; the invitation must not be accepted",
  );
});

Deno.test("permission check error: no writes at all", async () => {
  const calls: Call[] = [];
  const result = await acceptPhoneInviteAndLinkParticipant(
    callerClient({ data: null, error: { message: "boom" } }, calls),
    serviceClient(null, calls),
    link,
  );

  assertEquals(result, {
    ok: false,
    reason: "error",
    stage: "check",
    error: { message: "boom" },
  });
  assertEquals(calls.map((c) => c.kind), ["rpc"]);
});

Deno.test("invitation accept error: does not link", async () => {
  const calls: Call[] = [];
  const result = await acceptPhoneInviteAndLinkParticipant(
    callerClient({ data: true, error: null }, calls, { message: "rls" }),
    serviceClient(null, calls),
    link,
  );

  assertEquals(result, {
    ok: false,
    reason: "error",
    stage: "accept",
    error: { message: "rls" },
  });
  assertEquals(calls.map((c) => c.kind), ["rpc", "caller_update"]);
});

Deno.test("returns the link update error", async () => {
  const calls: Call[] = [];
  const result = await acceptPhoneInviteAndLinkParticipant(
    callerClient({ data: true, error: null }, calls),
    serviceClient({ message: "unique violation" }, calls),
    link,
  );

  assertEquals(result, {
    ok: false,
    reason: "error",
    stage: "link",
    error: { message: "unique violation" },
  });
});
