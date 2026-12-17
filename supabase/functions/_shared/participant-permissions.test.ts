import {
  addExistingAccountParticipant,
  type AddExistingAccountClient,
  canManageGroupParticipants,
  type MembershipLookup,
  type PermissionClient,
  type PlaceholderDelete,
  reuseAccountAllowed,
} from "./participant-permissions.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "values differ"}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`,
    );
  }
}

type MembershipRow = { id: string; status: string | null } | null;

function membershipClient(
  row: MembershipRow,
  error: { message: string } | null = null,
  tables: string[] = [],
): PermissionClient {
  return {
    from(table) {
      tables.push(table);
      return {
        select() {
          const chain: MembershipLookup = {
            eq() {
              return chain;
            },
            maybeSingle() {
              return Promise.resolve({ data: row, error });
            },
          };
          return chain;
        },
      };
    },
    rpc() {
      throw new Error("rpc not expected");
    },
  };
}

Deno.test("canManageGroupParticipants allows an active member", async () => {
  assertEquals(
    await canManageGroupParticipants(
      membershipClient({ id: "m1", status: "active" }),
      "group-1",
      "user-1",
    ),
    true,
  );
});

Deno.test("canManageGroupParticipants refuses a member who left (incl. the creator)", async () => {
  const tables: string[] = [];
  assertEquals(
    await canManageGroupParticipants(
      membershipClient({ id: "m1", status: "left" }, null, tables),
      "group-1",
      "creator-1",
    ),
    false,
  );
  // No fallback lookup on groups.created_by.
  assertEquals(tables, ["group_members"]);
});

Deno.test("canManageGroupParticipants refuses a non-member and a lookup error", async () => {
  assertEquals(
    await canManageGroupParticipants(membershipClient(null), "group-1", "user-9"),
    false,
  );
  assertEquals(
    await canManageGroupParticipants(
      membershipClient({ id: "m1", status: "active" }, { message: "boom" }),
      "group-1",
      "user-1",
    ),
    false,
  );
});

type Call =
  | { kind: "rpc"; fn: string; args: Record<string, unknown> }
  | { kind: "insert"; table: string; values: Record<string, unknown> }
  | { kind: "delete"; table: string; filters: unknown[] };

function addClient(
  opts: {
    check: { data: unknown; error: { message: string } | null };
    insert?: { data: unknown; error: { message: string } | null };
    connect?: { data: unknown; error: { message: string; code?: string } | null };
  },
  calls: Call[],
): AddExistingAccountClient {
  return {
    rpc(fn, args) {
      calls.push({ kind: "rpc", fn, args });
      if (fn === "current_user_can_link_group_participants") {
        return Promise.resolve(opts.check);
      }
      if (fn === "connect_group_participant" && opts.connect) {
        return Promise.resolve(opts.connect);
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    from(table) {
      return {
        insert(values) {
          calls.push({ kind: "insert", table, values });
          return {
            select() {
              return {
                single() {
                  if (!opts.insert) throw new Error("insert not expected");
                  return Promise.resolve(opts.insert);
                },
              };
            },
          };
        },
        delete() {
          const filters: unknown[] = [];
          const chain: PlaceholderDelete = {
            eq(column, value) {
              filters.push(["eq", column, value]);
              return chain;
            },
            is(column, value) {
              filters.push(["is", column, value]);
              calls.push({ kind: "delete", table, filters });
              return Promise.resolve({ error: null });
            },
          };
          return chain;
        },
      };
    },
  };
}

const input = {
  groupId: "group-1",
  accountUserId: "account-2",
  fullName: "Asha",
  avatarUrl: null,
  joinedAt: "2026-12-17T00:00:00.000Z",
};

Deno.test("add existing account: departed creator or guest is refused and no placeholder is created", async () => {
  const calls: Call[] = [];
  const result = await addExistingAccountParticipant(
    addClient({ check: { data: false, error: null } }, calls),
    input,
  );
  assertEquals(result, { ok: false, reason: "not_allowed" });
  assertEquals(calls, [{
    kind: "rpc",
    fn: "current_user_can_link_group_participants",
    args: { p_group_id: "group-1" },
  }]);
});

Deno.test("add existing account: a failed permission check writes nothing", async () => {
  const calls: Call[] = [];
  const result = await addExistingAccountParticipant(
    addClient({ check: { data: null, error: { message: "boom" } } }, calls),
    input,
  );
  assertEquals(result, {
    ok: false,
    reason: "error",
    stage: "check",
    error: { message: "boom" },
  });
  assertEquals(calls.filter((call) => call.kind !== "rpc"), []);
});

Deno.test("add existing account: active member inserts a placeholder then connects", async () => {
  const calls: Call[] = [];
  const result = await addExistingAccountParticipant(
    addClient({
      check: { data: true, error: null },
      insert: { data: { id: "placeholder-1" }, error: null },
      connect: { data: "canonical-1", error: null },
    }, calls),
    input,
  );
  assertEquals(result, { ok: true, participantId: "canonical-1" });
  assertEquals(calls.map((call) => call.kind === "rpc" ? call.fn : call.kind), [
    "current_user_can_link_group_participants",
    "insert",
    "connect_group_participant",
  ]);
  const insert = calls[1] as Extract<Call, { kind: "insert" }>;
  assertEquals(insert.table, "participants");
  assertEquals("user_id" in insert.values, false, "placeholder never sets user_id");
  assertEquals(calls[2], {
    kind: "rpc",
    fn: "connect_group_participant",
    args: {
      p_participant_id: "placeholder-1",
      p_user_id: "account-2",
      p_role: "member",
    },
  });
});

Deno.test("add existing account: a failed connect removes the unlinked placeholder", async () => {
  const calls: Call[] = [];
  const connectError = { message: "Permission denied", code: "42501" };
  const result = await addExistingAccountParticipant(
    addClient({
      check: { data: true, error: null },
      insert: { data: { id: "placeholder-1" }, error: null },
      connect: { data: null, error: connectError },
    }, calls),
    input,
  );
  assertEquals(result, {
    ok: false,
    reason: "error",
    stage: "connect",
    error: connectError,
  });
  assertEquals(calls[calls.length - 1], {
    kind: "delete",
    table: "participants",
    filters: [["eq", "id", "placeholder-1"], ["is", "user_id", null]],
  });
});

Deno.test("add existing account: an insert error stops before connect", async () => {
  const calls: Call[] = [];
  const result = await addExistingAccountParticipant(
    addClient({
      check: { data: true, error: null },
      insert: { data: null, error: { message: "rls" } },
    }, calls),
    input,
  );
  assertEquals(result, {
    ok: false,
    reason: "error",
    stage: "insert",
    error: { message: "rls" },
  });
  assertEquals(
    calls.some((call) => call.kind === "rpc" && call.fn === "connect_group_participant"),
    false,
  );
});

Deno.test("add existing account: a refused account stops before the placeholder insert", async () => {
  const calls: Call[] = [];
  let accountChecks = 0;
  const result = await addExistingAccountParticipant(
    addClient({ check: { data: true, error: null } }, calls),
    {
      ...input,
      accountAllowed: () => {
        accountChecks += 1;
        return Promise.resolve(false);
      },
    },
  );
  assertEquals(result, { ok: false, reason: "account_refused" });
  assertEquals(accountChecks, 1);
  assertEquals(calls.map((call) => call.kind === "rpc" ? call.fn : call.kind), [
    "current_user_can_link_group_participants",
  ]);
});

Deno.test("add existing account: the account rule runs only after the caller passes", async () => {
  const calls: Call[] = [];
  let accountChecks = 0;
  const result = await addExistingAccountParticipant(
    addClient({ check: { data: false, error: null } }, calls),
    {
      ...input,
      accountAllowed: () => {
        accountChecks += 1;
        return Promise.resolve(false);
      },
    },
  );
  assertEquals(result, { ok: false, reason: "not_allowed" });
  assertEquals(accountChecks, 0, "no account lookup for a refused caller");
});

Deno.test("add existing account: an allowed account inserts and connects", async () => {
  const calls: Call[] = [];
  const result = await addExistingAccountParticipant(
    addClient({
      check: { data: true, error: null },
      insert: { data: { id: "placeholder-1" }, error: null },
      connect: { data: "canonical-1", error: null },
    }, calls),
    { ...input, accountAllowed: () => Promise.resolve(true) },
  );
  assertEquals(result, { ok: true, participantId: "canonical-1" });
});

function lookups(opts: {
  guest?: boolean | Error;
  blocked?: boolean | Error;
}, seen: string[] = []) {
  return {
    isGuestAccount(userId: string) {
      seen.push(`guest:${userId}`);
      return opts.guest instanceof Error
        ? Promise.reject(opts.guest)
        : Promise.resolve(opts.guest ?? false);
    },
    isMutuallyBlocked(viewer: string, target: string) {
      seen.push(`block:${viewer}:${target}`);
      return opts.blocked instanceof Error
        ? Promise.reject(opts.blocked)
        : Promise.resolve(opts.blocked ?? false);
    },
  };
}

Deno.test("reuseAccountAllowed: a plain account is allowed", async () => {
  const seen: string[] = [];
  assertEquals(await reuseAccountAllowed(lookups({}, seen), "caller-1", "account-2"), true);
  assertEquals(seen, ["guest:account-2", "block:caller-1:account-2"]);
});

Deno.test("reuseAccountAllowed: a guest account is refused", async () => {
  assertEquals(await reuseAccountAllowed(lookups({ guest: true }), "caller-1", "account-2"), false);
});

Deno.test("reuseAccountAllowed: a block in either direction is refused", async () => {
  assertEquals(await reuseAccountAllowed(lookups({ blocked: true }), "caller-1", "account-2"), false);
});

Deno.test("reuseAccountAllowed: a failed lookup is a refusal, not an error", async () => {
  assertEquals(
    await reuseAccountAllowed(lookups({ blocked: new Error("Failed to look up user_blocks") }), "caller-1", "account-2"),
    false,
  );
});

Deno.test("reuseAccountAllowed: an account that no longer exists is a refusal", async () => {
  const seen: string[] = [];
  assertEquals(
    await reuseAccountAllowed(
      lookups({ guest: new Error("Failed to look up account: User not found") }, seen),
      "caller-1",
      "deleted-account",
    ),
    false,
  );
  assertEquals(seen, ["guest:deleted-account"]);
});
