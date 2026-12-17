import {
  acceptPhoneInviteForExistingUser,
  PHONE_INVITE_RPC,
  type PhoneInviteRpcClient,
} from "./phone-invite-link.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "values differ"}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`,
    );
  }
}

type Call = { fn: string; args: Record<string, unknown> };
type RpcResult = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

// The stub only has rpc(): any other client call (from(), a service-role
// write, a second step) would throw, so each test also proves the handler
// makes exactly one database call.
function client(result: RpcResult, calls: Call[]): PhoneInviteRpcClient {
  return {
    rpc(fn, args) {
      calls.push({ fn, args });
      return Promise.resolve(result);
    },
  };
}

const member = {
  id: "member-1",
  group_id: "group-1",
  user_id: "user-2",
  role: "member",
  joined_at: "2026-12-17T00:00:00",
};

// Exactly what each edge function passes.
const groupMembersCall = {
  link: { invitationId: "invitation-1", groupId: "group-1", userId: "user-2", role: "owner" },
  forbidden: "You must be an active group member to add members",
};
const invitationsCall = {
  link: { invitationId: "invitation-1", groupId: "group-1", userId: "user-2", role: "member" },
  forbidden: "You must be an active group member to create invitations",
};

Deno.test("group-members call path: one atomic RPC with the requested role, returns the membership", async () => {
  const calls: Call[] = [];
  const result = await acceptPhoneInviteForExistingUser(
    client({ data: { ...member, role: "owner" }, error: null }, calls),
    groupMembersCall.link,
    groupMembersCall.forbidden,
  );
  assertEquals(result, { ok: true, member: { ...member, role: "owner" } });
  assertEquals(calls, [{
    fn: PHONE_INVITE_RPC,
    args: { p_group_id: "group-1", p_invitation_id: "invitation-1", p_user_id: "user-2", p_role: "owner" },
  }]);
  assertEquals(PHONE_INVITE_RPC, "accept_phone_invite_for_existing_user");
});

Deno.test("invitations call path: one atomic RPC as a member, returns the membership", async () => {
  const calls: Call[] = [];
  const result = await acceptPhoneInviteForExistingUser(
    client({ data: member, error: null }, calls),
    invitationsCall.link,
    invitationsCall.forbidden,
  );
  assertEquals(result, { ok: true, member });
  assertEquals(calls, [{
    fn: PHONE_INVITE_RPC,
    args: { p_group_id: "group-1", p_invitation_id: "invitation-1", p_user_id: "user-2", p_role: "member" },
  }]);
});

Deno.test("a missing or empty role is sent as member", async () => {
  for (const role of [undefined, null, ""]) {
    const calls: Call[] = [];
    await acceptPhoneInviteForExistingUser(
      client({ data: member, error: null }, calls),
      { ...invitationsCall.link, role },
      invitationsCall.forbidden,
    );
    assertEquals(calls[0].args.p_role, "member", `role ${JSON.stringify(role)}`);
  }
});

const refused = {
  data: null,
  error: {
    code: "42501",
    message: "Permission denied: you must be an active member of this group to add people",
  },
};

Deno.test("refused caller (guest, non-member, departed creator): 403 with each handler's message, nothing else called", async () => {
  for (const call of [groupMembersCall, invitationsCall]) {
    const calls: Call[] = [];
    const result = await acceptPhoneInviteForExistingUser(client(refused, calls), call.link, call.forbidden);
    assertEquals(result, {
      ok: false,
      status: 403,
      code: "PERMISSION_DENIED",
      message: call.forbidden,
    });
    assertEquals(calls.length, 1);
  }
});

Deno.test("non-owner adding an owner: 403 with the database message", async () => {
  const message = "Permission denied: only group owners can add someone as an owner";
  const result = await acceptPhoneInviteForExistingUser(
    client({ data: null, error: { code: "42501", message } }, []),
    groupMembersCall.link,
    groupMembersCall.forbidden,
  );
  assertEquals(result, { ok: false, status: 403, code: "PERMISSION_DENIED", message });
});

Deno.test("already linked: 409 conflict with the database message", async () => {
  for (const message of [
    "This phone invite is already connected to another account",
    "This account already has a person in this group",
  ]) {
    const result = await acceptPhoneInviteForExistingUser(
      client({ data: null, error: { code: "23505", message } }, []),
      invitationsCall.link,
      invitationsCall.forbidden,
    );
    assertEquals(result, { ok: false, status: 409, code: "CONFLICT", message });
  }
});

Deno.test("invitation no longer pending: 404", async () => {
  const result = await acceptPhoneInviteForExistingUser(
    client({
      data: null,
      error: { code: "P0002", message: "Pending phone invitation not found for this group" },
    }, []),
    invitationsCall.link,
    invitationsCall.forbidden,
  );
  assertEquals(result, {
    ok: false,
    status: 404,
    code: "NOT_FOUND",
    message: "This phone invitation is no longer pending",
  });
});

Deno.test("invalid role: 400", async () => {
  const message = "Invalid role: must be member or owner";
  const result = await acceptPhoneInviteForExistingUser(
    client({ data: null, error: { code: "22023", message } }, []),
    { ...groupMembersCall.link, role: "admin" },
    groupMembersCall.forbidden,
  );
  assertEquals(result, { ok: false, status: 400, code: "VALIDATION_ERROR", message });
});

Deno.test("RPC not deployed yet (old schema): fails closed with a 500 after one call", async () => {
  const calls: Call[] = [];
  const error = {
    code: "PGRST202",
    message: "Could not find the function public.accept_phone_invite_for_existing_user",
  };
  const result = await acceptPhoneInviteForExistingUser(
    client({ data: null, error }, calls),
    groupMembersCall.link,
    groupMembersCall.forbidden,
  );
  assertEquals(result, { ok: false, status: 500, error });
  assertEquals(calls.length, 1);
});

Deno.test("RPC returns no membership: 500", async () => {
  const result = await acceptPhoneInviteForExistingUser(
    client({ data: null, error: null }, []),
    invitationsCall.link,
    invitationsCall.forbidden,
  );
  assertEquals(result, {
    ok: false,
    status: 500,
    error: { message: "Phone invite RPC returned no membership" },
  });
});
