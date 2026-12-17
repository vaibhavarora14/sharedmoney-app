import {
  type CallerClient,
  linkPhoneInviteParticipant,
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
  callerId: "caller-1",
  groupId: "group-1",
  phone: "+919876543210",
  userId: "user-2",
  role: "member",
  acceptedAt: "2026-12-17T00:00:00.000Z",
};

function callerClient(
  result: { data: unknown; error: { message: string } | null },
  calls: unknown[],
): CallerClient {
  return {
    rpc(fn, args) {
      calls.push({ fn, args });
      return Promise.resolve(result);
    },
  };
}

function serviceClient(
  error: { message: string } | null,
  calls: unknown[],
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
              calls.push({ table, values, filters });
              return Promise.resolve({ error });
            },
          };
          return chain;
        },
      };
    },
  };
}

Deno.test("links the phone placeholder with the service client for an active member", async () => {
  const rpcCalls: unknown[] = [];
  const writes: unknown[] = [];
  const result = await linkPhoneInviteParticipant(
    callerClient({ data: true, error: null }, rpcCalls),
    serviceClient(null, writes),
    link,
  );

  assertEquals(result, { ok: true });
  assertEquals(rpcCalls, [{
    fn: "is_user_active_group_member",
    args: { check_group_id: "group-1", check_user_id: "caller-1" },
  }]);
  assertEquals(writes, [{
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
  }]);
});

Deno.test("does not write when the caller is not an active member", async () => {
  const writes: unknown[] = [];
  const result = await linkPhoneInviteParticipant(
    callerClient({ data: false, error: null }, []),
    serviceClient(null, writes),
    link,
  );

  assertEquals(result, { ok: false, reason: "not_active_member" });
  assertEquals(writes, [], "service client must not be used");
});

Deno.test("does not write when the membership check fails", async () => {
  const writes: unknown[] = [];
  const result = await linkPhoneInviteParticipant(
    callerClient({ data: null, error: { message: "boom" } }, []),
    serviceClient(null, writes),
    link,
  );

  assertEquals(result, {
    ok: false,
    reason: "error",
    error: { message: "boom" },
  });
  assertEquals(writes, []);
});

Deno.test("returns the update error", async () => {
  const result = await linkPhoneInviteParticipant(
    callerClient({ data: true, error: null }, []),
    serviceClient({ message: "unique violation" }, []),
    link,
  );

  assertEquals(result, {
    ok: false,
    reason: "error",
    error: { message: "unique violation" },
  });
});
