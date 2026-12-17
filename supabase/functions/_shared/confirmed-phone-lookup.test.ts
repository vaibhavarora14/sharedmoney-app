import {
  CONFIRMED_PHONE_RPC,
  type ConfirmedPhoneLookupDeps,
  isConfirmedSignInNumber,
  isMissingFunctionError,
  lookupUserIdByConfirmedPhone,
  phoneDigits,
  type SignInPhone,
} from "./confirmed-phone-lookup.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "values differ"}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`,
    );
  }
}

async function assertRejects(fn: () => Promise<unknown>, includes: string) {
  try {
    await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(includes)) {
      throw new Error(`expected error containing "${includes}", got "${message}"`);
    }
    return;
  }
  throw new Error("expected the call to throw");
}

type Calls = {
  rpc: { fn: string; args: Record<string, unknown> }[];
  profiles: string[];
  users: string[];
};

function deps(
  rpcResult: { data: unknown; error: { message: string; code?: string } | null },
  profiles: Record<string, string[]> = {},
  accounts: Record<string, SignInPhone | null> = {},
): { deps: ConfirmedPhoneLookupDeps; calls: Calls } {
  const calls: Calls = { rpc: [], profiles: [], users: [] };
  return {
    calls,
    deps: {
      rpc(fn, args) {
        calls.rpc.push({ fn, args });
        return Promise.resolve(rpcResult);
      },
      profileIdsByPhone(phone) {
        calls.profiles.push(phone);
        return Promise.resolve(profiles[phone] ?? []);
      },
      getSignInPhone(userId) {
        calls.users.push(userId);
        return Promise.resolve(accounts[userId] ?? null);
      },
    },
  };
}

const missing = { message: "Could not find the function", code: "PGRST202" };
const confirmedAt = "2026-12-01T00:00:00Z";

Deno.test("lookup asks the confirmed-number RPC with the trimmed number", async () => {
  const { deps: d, calls } = deps({ data: "account-1", error: null });
  const id = await lookupUserIdByConfirmedPhone(d, "  +919822000011 ");
  assertEquals(id, "account-1");
  assertEquals(calls.rpc, [{ fn: CONFIRMED_PHONE_RPC, args: { p_phone: "+919822000011" } }]);
  assertEquals(calls.profiles, [], "profiles are not read when the RPC answers");
});

Deno.test("lookup returns null when no account has this confirmed number", async () => {
  const { deps: d, calls } = deps(
    { data: null, error: null },
    { "+919822000001": ["account-a"] },
  );
  assertEquals(await lookupUserIdByConfirmedPhone(d, "+919822000001"), null);
  assertEquals(calls.profiles, [], "a profile number is not used when the RPC answers");
});

Deno.test("lookup returns null for blank input without any query", async () => {
  const { deps: d, calls } = deps({ data: "account-1", error: null });
  assertEquals(await lookupUserIdByConfirmedPhone(d, "   "), null);
  assertEquals(calls.rpc.length, 0);
});

Deno.test("lookup throws on other RPC errors", async () => {
  const { deps: d } = deps({ data: null, error: { message: "boom", code: "XX000" } });
  await assertRejects(
    () => lookupUserIdByConfirmedPhone(d, "+919822000011"),
    "Failed to look up user by phone: boom",
  );
});

Deno.test("fallback (RPC not deployed): a profile number alone finds no account", async () => {
  const { deps: d, calls } = deps(
    { data: null, error: missing },
    { "+919822000001": ["account-a"] },
    { "account-a": { phone: null, phone_confirmed_at: null } },
  );
  assertEquals(await lookupUserIdByConfirmedPhone(d, "+919822000001"), null);
  assertEquals(calls.users, ["account-a"]);
});

Deno.test("fallback: an unconfirmed sign-in number finds no account", async () => {
  const { deps: d } = deps(
    { data: null, error: missing },
    { "+919822000003": ["account-u"] },
    { "account-u": { phone: "919822000003", phone_confirmed_at: null } },
  );
  assertEquals(await lookupUserIdByConfirmedPhone(d, "+919822000003"), null);
});

Deno.test("fallback: a different confirmed sign-in number finds no account", async () => {
  const { deps: d } = deps(
    { data: null, error: missing },
    { "+919822000002": ["account-b"] },
    { "account-b": { phone: "919822000099", phone_confirmed_at: confirmedAt } },
  );
  assertEquals(await lookupUserIdByConfirmedPhone(d, "+919822000002"), null);
});

Deno.test("fallback: picks the profile match whose confirmed number is this number", async () => {
  const { deps: d } = deps(
    { data: null, error: { message: "function does not exist", code: "42883" } },
    { "+919822000011": ["account-a", "account-c"] },
    {
      "account-a": { phone: null, phone_confirmed_at: null },
      "account-c": { phone: "919822000011", phone_confirmed_at: confirmedAt },
    },
  );
  assertEquals(await lookupUserIdByConfirmedPhone(d, "+919822000011"), "account-c");
});

Deno.test("fallback: a candidate whose account cannot be read is skipped", async () => {
  const errors: unknown[] = [];
  const d: ConfirmedPhoneLookupDeps = {
    rpc: () => Promise.resolve({ data: null, error: missing }),
    profileIdsByPhone: () => Promise.resolve(["account-gone", "account-c"]),
    getSignInPhone: (userId) =>
      userId === "account-gone"
        ? Promise.reject(new Error("User not found"))
        : Promise.resolve({ phone: "919822000011", phone_confirmed_at: confirmedAt }),
    onCandidateError: (error) => {
      errors.push(error);
    },
  };
  assertEquals(await lookupUserIdByConfirmedPhone(d, "+919822000011"), "account-c");
  assertEquals(errors.length, 1, "the skipped candidate is reported once");
});

Deno.test("fallback: returns null when every candidate fails to load", async () => {
  const d: ConfirmedPhoneLookupDeps = {
    rpc: () => Promise.resolve({ data: null, error: missing }),
    profileIdsByPhone: () => Promise.resolve(["account-gone"]),
    getSignInPhone: () => Promise.reject(new Error("User not found")),
  };
  assertEquals(await lookupUserIdByConfirmedPhone(d, "+919822000011"), null);
});

Deno.test("isConfirmedSignInNumber compares digits and needs a confirmation time", () => {
  assertEquals(
    isConfirmedSignInNumber({ phone: "919822000011", phone_confirmed_at: confirmedAt }, "+919822000011"),
    true,
  );
  assertEquals(
    isConfirmedSignInNumber({ phone: "+919822000011", phone_confirmed_at: confirmedAt }, "+91 98220 00011"),
    true,
  );
  assertEquals(
    isConfirmedSignInNumber({ phone: "919822000011", phone_confirmed_at: null }, "+919822000011"),
    false,
  );
  assertEquals(
    isConfirmedSignInNumber({ phone: "919822000012", phone_confirmed_at: confirmedAt }, "+919822000011"),
    false,
  );
  assertEquals(isConfirmedSignInNumber(null, "+919822000011"), false);
  assertEquals(isConfirmedSignInNumber({ phone: "", phone_confirmed_at: confirmedAt }, ""), false);
});

Deno.test("helpers: phoneDigits and isMissingFunctionError", () => {
  assertEquals(phoneDigits(" +91 98220-00011 "), "919822000011");
  assertEquals(phoneDigits(null), "");
  assertEquals(isMissingFunctionError({ message: "", code: "PGRST202" }), true);
  assertEquals(isMissingFunctionError({ message: "", code: "42883" }), true);
  assertEquals(isMissingFunctionError({ message: "", code: "42501" }), false);
  assertEquals(isMissingFunctionError(null), false);
});
