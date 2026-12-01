// End-to-end API scenarios against a LOCAL Supabase stack started in CI
// (see .github/workflows/ci-supabase-local.yml). Uses only the fake users
// from supabase/seed.sql. Skips itself when SM_IT_API_URL is not set, so it
// never runs against a real project by accident.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.208.0/assert/mod.ts";

const API = Deno.env.get("SM_IT_API_URL") ?? "";
const ANON = Deno.env.get("SM_IT_ANON_KEY") ?? "";
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API);
const ignore = !API || !ANON;
if (API && !LOCAL) {
  throw new Error("SM_IT_API_URL must point at a local stack (127.0.0.1/localhost)");
}

// Seeded fake users (supabase/seed.sql). Password is documented there.
const SEED_PASSWORD = "testpassword123";
const DINNER_GROUP = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"; // Bob owner; Alice, Charlie members
const ALICE_ID = "11111111-1111-1111-1111-111111111111";
const BOB_ID = "22222222-2222-2222-2222-222222222222";

type Session = { token: string; userId: string };
const sessions = new Map<string, Session>();

async function signIn(email: string): Promise<Session> {
  const cached = sessions.get(email);
  if (cached) return cached;
  const res = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: SEED_PASSWORD }),
  });
  const body = await res.json();
  assertEquals(res.status, 200, `sign-in ${email}: ${JSON.stringify(body)}`);
  const s = { token: body.access_token as string, userId: body.user.id as string };
  sessions.set(email, s);
  return s;
}

async function call(
  s: Session | null,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    apikey: ANON,
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string> ?? {}),
  };
  if (s) headers.Authorization = `Bearer ${s.token}`;
  const res = await fetch(`${API}/functions/v1${path}`, { ...init, headers });
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch { /* keep text */ }
  return { status: res.status, body };
}

async function rest(s: Session, path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${API}/rest/v1/${path}`, {
    headers: { apikey: ANON, Authorization: `Bearer ${s.token}` },
  });
  return { status: res.status, body: await res.json() };
}

function unwrap(body: any): any {
  return body && typeof body === "object" && "data" in body && Object.keys(body).length <= 3
    ? body.data
    : body;
}

async function participants(s: Session, groupId: string): Promise<any[]> {
  const r = await call(s, `/participants?group_id=${groupId}`);
  assertEquals(r.status, 200, `participants: ${JSON.stringify(r.body)}`);
  const list = unwrap(r.body);
  const arr = Array.isArray(list) ? list : list?.participants;
  assert(Array.isArray(arr), `participants shape: ${JSON.stringify(r.body).slice(0, 300)}`);
  return arr;
}

const opts = { ignore, sanitizeOps: false, sanitizeResources: false };
// Known product bugs: these scenarios run report-only (SM_IT_QUARANTINE=only)
// until fixed. Remove a test from this mode once it passes.
const QUARANTINE = Deno.env.get("SM_IT_QUARANTINE") === "only";
const stable = { ...opts, ignore: ignore || QUARANTINE };
const quarantined = { ...opts, ignore: ignore || !QUARANTINE };

Deno.test({
  name: "auth: seeded fake users sign in with email + password",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    assertEquals(alice.userId, ALICE_ID);
    const bob = await signIn("bob@test.com");
    assertEquals(bob.userId, BOB_ID);
  },
});

Deno.test({
  name: "auth: functions reject anonymous calls",
  ...stable,
  fn: async () => {
    const r = await call(null, "/groups");
    assert(r.status === 401 || r.status === 403, `expected 401/403, got ${r.status}`);
  },
});

Deno.test({
  name: "groups: create a group, then it is listed and readable by its creator",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    const name = `CI group ${crypto.randomUUID().slice(0, 8)}`;
    const created = await call(alice, "/groups", {
      method: "POST",
      body: JSON.stringify({ name, description: "created by CI" }),
    });
    assert(created.status === 200 || created.status === 201, `create: ${created.status} ${JSON.stringify(created.body)}`);
    const group = unwrap(created.body);
    assert(group?.id, `create shape: ${JSON.stringify(created.body).slice(0, 300)}`);

    const list = await call(alice, "/groups?include_direct=1");
    assertEquals(list.status, 200);
    assert(JSON.stringify(list.body).includes(group.id), "new group missing from list");

    const one = await call(alice, `/groups/${group.id}`);
    assertEquals(one.status, 200, JSON.stringify(one.body));

    const mine = await participants(alice, group.id);
    assert(mine.some((p) => p.user_id === ALICE_ID), "creator should be a participant");
  },
});

Deno.test({
  name: "RLS: a non-member cannot read another group's data",
  ...stable,
  fn: async () => {
    const diana = await signIn("diana@test.com"); // not in the dinner group
    const viaFn = await call(diana, `/groups/${DINNER_GROUP}`);
    assert(viaFn.status === 403 || viaFn.status === 404, `group via fn: ${viaFn.status}`);

    const probes: Record<string, string> = {
      groups: `groups?select=id&id=eq.${DINNER_GROUP}`,
      group_members: `group_members?select=user_id&group_id=eq.${DINNER_GROUP}`,
      participants: `participants?select=id&group_id=eq.${DINNER_GROUP}`,
      transactions: `transactions?select=id&group_id=eq.${DINNER_GROUP}`,
      settlements: `settlements?select=id&group_id=eq.${DINNER_GROUP}`,
    };
    for (const [table, path] of Object.entries(probes)) {
      const r = await rest(diana, path);
      assertEquals(r.status, 200, `${table}: ${JSON.stringify(r.body)}`);
      assertEquals(r.body.length, 0, `${table} leaked ${r.body.length} rows to a non-member`);
    }
  },
});

Deno.test({
  name: "expense + settle: add an expense split 3 ways, settle one share, balances move",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    const bob = await signIn("bob@test.com");
    const people = await participants(alice, DINNER_GROUP);
    const pa = people.find((p) => p.user_id === ALICE_ID);
    const pb = people.find((p) => p.user_id === BOB_ID);
    assert(pa && pb, "seeded participants missing");
    const ids = people.filter((p) => p.user_id).map((p) => p.id);

    const before = await call(bob, `/balances?group_id=${DINNER_GROUP}`);
    assertEquals(before.status, 200, JSON.stringify(before.body));

    const amount = 300;
    const tx = await call(alice, "/transactions", {
      method: "POST",
      body: JSON.stringify({
        group_id: DINNER_GROUP,
        amount,
        description: "CI dinner",
        date: new Date().toISOString().slice(0, 10),
        type: "expense",
        currency: "INR",
        paid_by_participant_id: pa.id,
        split_among_participant_ids: ids,
        client_request_id: crypto.randomUUID(),
      }),
    });
    assert(tx.status === 200 || tx.status === 201, `tx: ${tx.status} ${JSON.stringify(tx.body)}`);
    const created = unwrap(tx.body);
    assert(created?.id, `tx shape: ${JSON.stringify(tx.body).slice(0, 300)}`);

    const feed = await call(bob, `/transactions?group_id=${DINNER_GROUP}`);
    assertEquals(feed.status, 200);
    assert(JSON.stringify(feed.body).includes("CI dinner"), "expense not visible to another member");

    const share = Math.round((amount / ids.length) * 100) / 100;
    const settle = await call(bob, "/settlements", {
      method: "POST",
      body: JSON.stringify({
        group_id: DINNER_GROUP,
        from_participant_id: pb.id,
        to_participant_id: pa.id,
        amount: share,
        currency: "INR",
        client_request_id: crypto.randomUUID(),
      }),
    });
    assert(settle.status === 200 || settle.status === 201, `settle: ${settle.status} ${JSON.stringify(settle.body)}`);

    const list = await call(alice, `/settlements?group_id=${DINNER_GROUP}`);
    assertEquals(list.status, 200);
    assert(JSON.stringify(list.body).includes(pb.id), "settlement not listed");

    const after = await call(bob, `/balances?group_id=${DINNER_GROUP}`);
    assertEquals(after.status, 200, JSON.stringify(after.body));
    // Net effect of (expense share owed) + (equal settlement) on Bob is zero.
    // Alice's and Charlie's balances do move, so compare Bob's entry only.
    // deno-lint-ignore no-explicit-any
    const bobAmount = (body: any) => {
      const groups = body.group_balances ?? unwrap(body)?.group_balances ?? [];
      // deno-lint-ignore no-explicit-any
      const group = groups.find((g: any) => g.group_id === DINNER_GROUP);
      // deno-lint-ignore no-explicit-any
      return group?.balances?.find((b: any) => b.user_id === BOB_ID)?.amount ?? 0;
    };
    assertEquals(
      bobAmount(after.body),
      bobAmount(before.body),
      "Bob's balance should be unchanged after expense share + matching settlement",
    );
  },
});

Deno.test({
  name: "validation: bad payloads are rejected with 4xx, not 5xx",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    const cases: [string, unknown][] = [
      ["/groups", { name: "" }],
      ["/transactions", { group_id: DINNER_GROUP, amount: -5, description: "x", type: "expense" }],
      ["/settlements", { group_id: "not-a-uuid", amount: 1 }],
    ];
    for (const [path, body] of cases) {
      const r = await call(alice, path, { method: "POST", body: JSON.stringify(body) });
      assert(r.status >= 400 && r.status < 500, `${path} → ${r.status} ${JSON.stringify(r.body)}`);
    }
  },
});

Deno.test({
  name: "version gate: an app older than MIN_SUPPORTED_VERSION gets 426",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    const r = await call(alice, "/groups", { headers: { "X-App-Version": "0.0.1" } });
    assertEquals(r.status, 426, JSON.stringify(r.body));
  },
});

Deno.test({
  name: "settle: a member records a settlement and both sides see it",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    const bob = await signIn("bob@test.com");
    const people = await participants(bob, DINNER_GROUP);
    const pa = people.find((p) => p.user_id === ALICE_ID);
    const pb = people.find((p) => p.user_id === BOB_ID);
    assert(pa && pb, "seeded participants missing");
    const before = await call(bob, `/balances?group_id=${DINNER_GROUP}`);
    assertEquals(before.status, 200, JSON.stringify(before.body));

    const settle = await call(bob, "/settlements", {
      method: "POST",
      body: JSON.stringify({
        group_id: DINNER_GROUP,
        from_participant_id: pb.id,
        to_participant_id: pa.id,
        amount: 123.45,
        currency: "INR",
        notes: "CI settle",
        client_request_id: crypto.randomUUID(),
      }),
    });
    assert(settle.status === 200 || settle.status === 201, `settle: ${settle.status} ${JSON.stringify(settle.body)}`);

    const seen = await call(alice, `/settlements?group_id=${DINNER_GROUP}`);
    assertEquals(seen.status, 200);
    assert(JSON.stringify(seen.body).includes("123.45"), "settlement not visible to the payee");

    const after = await call(bob, `/balances?group_id=${DINNER_GROUP}`);
    assertEquals(after.status, 200, JSON.stringify(after.body));
    assert(
      JSON.stringify(after.body) !== JSON.stringify(before.body),
      "balances did not change after a settlement",
    );
  },
});

Deno.test({
  name: "settle: a non-member cannot record a settlement in someone else's group",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    const diana = await signIn("diana@test.com");
    const people = await participants(alice, DINNER_GROUP);
    const [p1, p2] = people;
    const r = await call(diana, "/settlements", {
      method: "POST",
      body: JSON.stringify({
        group_id: DINNER_GROUP,
        from_participant_id: p1.id,
        to_participant_id: p2.id,
        amount: 1,
        currency: "INR",
      }),
    });
    assert(r.status === 403 || r.status === 404, `expected 403/404, got ${r.status} ${JSON.stringify(r.body)}`);
  },
});

Deno.test({
  name: "expense edit: changing an expense's amount succeeds and rescales its payer",
  ...stable,
  fn: async () => {
    const alice = await signIn("alice@test.com");
    const people = await participants(alice, DINNER_GROUP);
    const pa = people.find((p) => p.user_id === ALICE_ID);
    assert(pa, "seeded participant missing");
    const ids = people.filter((p) => p.user_id).map((p) => p.id);
    const created = await call(alice, "/transactions", {
      method: "POST",
      body: JSON.stringify({
        group_id: DINNER_GROUP, amount: 100, description: "CI edit me",
        date: new Date().toISOString().slice(0, 10), type: "expense", currency: "INR",
        paid_by_participant_id: pa.id, split_among_participant_ids: ids,
        client_request_id: crypto.randomUUID(),
      }),
    });
    assert(created.status === 200 || created.status === 201, `create: ${created.status} ${JSON.stringify(created.body)}`);
    const tx = unwrap(created.body);

    const edited = await call(alice, "/transactions", {
      method: "PUT",
      body: JSON.stringify({ id: tx.id, group_id: DINNER_GROUP, amount: 150, description: "CI edit me" }),
    });
    assert(edited.status === 200, `edit: ${edited.status} ${JSON.stringify(edited.body)}`);

    const r = await rest(alice, `transactions?select=amount,transaction_payers(participant_id,amount)&id=eq.${tx.id}`);
    assertEquals(r.status, 200, JSON.stringify(r.body));
    assertEquals(Number(r.body[0].amount), 150);
    const payers = r.body[0].transaction_payers as { participant_id: string; amount: number }[];
    assertEquals(payers.length, 1, JSON.stringify(payers));
    assertEquals(payers[0].participant_id, pa.id);
    assertEquals(Number(payers[0].amount), 150);
  },
});
