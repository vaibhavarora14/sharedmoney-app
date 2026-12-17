import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import {
  type ConfirmedPhoneLookupDeps,
  lookupUserIdByConfirmedPhone,
  type SignInPhone,
} from "./confirmed-phone-lookup.ts";
import { ensureUserForPhone } from "./whatsapp-otp-account.ts";

function assertEquals(actual: unknown, expected: unknown, message?: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "values differ"}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`,
    );
  }
}

const confirmedAt = "2026-12-01T00:00:00Z";
const missing = { message: "Could not find the function", code: "PGRST202" };

interface Recorded {
  loaded: string[];
  created: Record<string, unknown>[];
  profiles: Record<string, unknown>[];
}

// Admin client stub: only the calls ensureUserForPhone makes.
function adminStub(rec: Recorded): SupabaseClient {
  return {
    auth: {
      admin: {
        getUserById(id: string) {
          rec.loaded.push(id);
          return Promise.resolve({ data: { user: { id } }, error: null });
        },
        createUser(attrs: Record<string, unknown>) {
          rec.created.push(attrs);
          return Promise.resolve({ data: { user: { id: "new-account" } }, error: null });
        },
      },
    },
    from(_table: string) {
      return {
        upsert(row: Record<string, unknown>) {
          rec.profiles.push(row);
          return Promise.resolve({ error: null });
        },
      };
    },
  } as unknown as SupabaseClient;
}

// The handler's lookup (findUserIdByPhone) with stubbed data access. The
// RPC is reported missing so the lookup's own number check runs.
function lookup(
  profiles: Record<string, string[]>,
  accounts: Record<string, SignInPhone>,
): (phone: string) => Promise<string | null> {
  const deps: ConfirmedPhoneLookupDeps = {
    rpc: () => Promise.resolve({ data: null, error: missing }),
    profileIdsByPhone: (phone) => Promise.resolve(profiles[phone] ?? []),
    getSignInPhone: (id) => Promise.resolve(accounts[id] ?? null),
  };
  return (phone) => lookupUserIdByConfirmedPhone(deps, phone);
}

function recorded(): Recorded {
  return { loaded: [], created: [], profiles: [] };
}

Deno.test("whatsapp sign-in: the account with this confirmed sign-in number is used", async () => {
  const rec = recorded();
  const user = await ensureUserForPhone(
    adminStub(rec),
    "+919822000011",
    lookup(
      { "+919822000011": ["account-c"] },
      { "account-c": { phone: "919822000011", phone_confirmed_at: confirmedAt } },
    ),
  );
  assertEquals(user.id, "account-c");
  assertEquals(rec.loaded, ["account-c"]);
  assertEquals(rec.created.length, 0, "no new account is created");
});

Deno.test("whatsapp sign-in: a number saved only on a profile does not pick that account", async () => {
  const rec = recorded();
  const user = await ensureUserForPhone(
    adminStub(rec),
    "+919822000001",
    lookup(
      { "+919822000001": ["account-a"] },
      { "account-a": { phone: null, phone_confirmed_at: null } },
    ),
  );
  assertEquals(user.id, "new-account");
  assertEquals(rec.loaded, [], "the profile-only account is not loaded");
  assertEquals(rec.created.length, 1);
  assertEquals(rec.created[0].phone, "+919822000001");
  assertEquals(rec.created[0].phone_confirm, true);
});

Deno.test("whatsapp sign-in: an unconfirmed or different sign-in number does not pick that account", async () => {
  const rec = recorded();
  const user = await ensureUserForPhone(
    adminStub(rec),
    "+919822000003",
    lookup(
      { "+919822000003": ["account-u", "account-b"] },
      {
        "account-u": { phone: "919822000003", phone_confirmed_at: null },
        "account-b": { phone: "919822000099", phone_confirmed_at: confirmedAt },
      },
    ),
  );
  assertEquals(user.id, "new-account");
  assertEquals(rec.loaded, []);
  assertEquals(rec.created.length, 1);
});

Deno.test("whatsapp sign-in: the confirmed-number RPC answer decides the account", async () => {
  const calls: string[] = [];
  const deps: ConfirmedPhoneLookupDeps = {
    rpc: (fn) => {
      calls.push(fn);
      return Promise.resolve({ data: "account-c", error: null });
    },
    profileIdsByPhone: () => {
      throw new Error("profiles must not be read when the RPC answers");
    },
    getSignInPhone: () => {
      throw new Error("not used");
    },
  };
  const rec = recorded();
  const user = await ensureUserForPhone(
    adminStub(rec),
    "+919822000011",
    (phone) => lookupUserIdByConfirmedPhone(deps, phone),
  );
  assertEquals(user.id, "account-c");
  assertEquals(calls, ["get_user_id_by_confirmed_phone"]);
  assertEquals(rec.created.length, 0);
});
