import {
  ACCOUNT_NOT_ADDABLE_MESSAGE,
  addGroupMember,
  type AddGroupMemberClient,
} from "./add-group-member.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "values differ"}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`,
    );
  }
}

type RpcCall = { fn: string; args: Record<string, unknown> };

function client(
  result: { data: unknown; error: { message: string; code?: string } | null },
  calls: RpcCall[],
): AddGroupMemberClient {
  return {
    rpc(fn, args) {
      calls.push({ fn, args });
      return Promise.resolve(result);
    },
  };
}

const row = {
  id: "gm-1",
  group_id: "group-1",
  user_id: "account-2",
  role: "member",
  status: "active",
};

Deno.test("addGroupMember sends the email that found the account", async () => {
  const calls: RpcCall[] = [];
  const result = await addGroupMember(client({ data: row, error: null }, calls), {
    groupId: "group-1",
    userId: "account-2",
    role: "member",
    contact: { kind: "email", value: "asha@example.com" },
  });
  assertEquals(result, { ok: true, member: row });
  assertEquals(calls, [{
    fn: "add_group_member",
    args: {
      p_group_id: "group-1",
      p_user_id: "account-2",
      p_role: "member",
      p_contact_email: "asha@example.com",
      p_contact_phone: null,
    },
  }]);
});

Deno.test("addGroupMember sends the phone that found the account and the owner's role", async () => {
  const calls: RpcCall[] = [];
  await addGroupMember(client({ data: row, error: null }, calls), {
    groupId: "group-1",
    userId: "account-2",
    role: "owner",
    contact: { kind: "phone", value: "+919800000001" },
  });
  assertEquals(calls[0].args.p_contact_email, null);
  assertEquals(calls[0].args.p_contact_phone, "+919800000001");
  assertEquals(calls[0].args.p_role, "owner");
});

Deno.test("addGroupMember maps the account refusal", async () => {
  const result = await addGroupMember(
    client({ data: null, error: { code: "42501", message: ACCOUNT_NOT_ADDABLE_MESSAGE } }, []),
    { groupId: "g", userId: "u", role: "member", contact: { kind: "email", value: "a@b.co" } },
  );
  assertEquals(result, { ok: false, reason: "account_refused" });
});

Deno.test("addGroupMember passes other errors through for the handler", async () => {
  const callerError = { code: "42501", message: "Permission denied: only group owners can add members" };
  assertEquals(
    await addGroupMember(client({ data: null, error: callerError }, []), {
      groupId: "g",
      userId: "u",
      role: "member",
      contact: { kind: "email", value: "a@b.co" },
    }),
    { ok: false, reason: "error", error: callerError },
  );
  const conflict = { code: "23505", message: "duplicate key value" };
  assertEquals(
    await addGroupMember(client({ data: null, error: conflict }, []), {
      groupId: "g",
      userId: "u",
      role: "member",
      contact: { kind: "phone", value: "+919800000001" },
    }),
    { ok: false, reason: "error", error: conflict },
  );
});

Deno.test("addGroupMember treats an empty reply as an error", async () => {
  const result = await addGroupMember(client({ data: null, error: null }, []), {
    groupId: "g",
    userId: "u",
    role: "member",
    contact: { kind: "email", value: "a@b.co" },
  });
  assertEquals(result.ok, false);
});
