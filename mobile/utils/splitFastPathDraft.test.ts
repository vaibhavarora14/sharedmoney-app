import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  clearAllFastPathDrafts,
  clearFastPathDraft,
  FAST_PATH_DRAFTS_KEY,
  type FastPathDraft,
  type FastPathLedger,
  type FastPathSaveDeps,
  keepFastPathDraft,
  type KeyValueStorage,
  listFastPathDrafts,
  openFastPathLedger,
  saveFastPathDraft,
  saveFastPathFallback,
} from "./splitFastPathDraft.ts";
import { personFromKnown } from "./splitFastPath.ts";

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      data.set(key, value);
    },
    removeItem: async (key) => {
      data.delete(key);
    },
  };
}

const ID = "11111111-1111-4111-8111-111111111111";

function draft(overrides: Partial<FastPathDraft> = {}): FastPathDraft {
  return {
    version: 1,
    clientRequestId: ID,
    userId: "me",
    updatedAt: "2026-12-18T00:00:00.000Z",
    others: [
      { key: "t:1", name: "Asha", source: "typed" },
      { key: "t:2", name: "Dev", source: "typed" },
    ],
    amount: "900",
    description: "Dinner",
    currency: "INR",
    date: "2026-12-18",
    payerKey: "me",
    ...overrides,
  };
}

const LEDGER: FastPathLedger = {
  kind: "oneoff",
  groupId: "g1",
  viewerParticipantId: "p-me",
  byKey: { "t:1": "p-a", "t:2": "p-d" },
};

function deps(storage: KeyValueStorage, createExpense: FastPathSaveDeps["createExpense"]) {
  const ledgerCalls: string[] = [];
  return {
    ledgerCalls,
    deps: {
      storage,
      openLedger: async (d: FastPathDraft) => {
        ledgerCalls.push(d.clientRequestId);
        return LEDGER;
      },
      createExpense,
    } satisfies FastPathSaveDeps,
  };
}

Deno.test("draft store: one draft per client_request_id, per account", async () => {
  const storage = memoryStorage();
  await keepFastPathDraft(storage, draft());
  await keepFastPathDraft(storage, draft({ amount: "600" }));
  await keepFastPathDraft(storage, draft({ clientRequestId: "22222222-2222-4222-8222-222222222222", userId: "someone-else" }));
  const mine = await listFastPathDrafts(storage, "me");
  assertEquals(mine.map((d) => [d.clientRequestId, d.amount]), [[ID, "600"]]);
  // Signing into a different account cannot erase the original bill.
  const other = await listFastPathDrafts(storage, "someone-else");
  assertEquals(other.map(d=>d.clientRequestId), ["22222222-2222-4222-8222-222222222222"]);
  await clearFastPathDraft(storage, ID);
  assertEquals(await listFastPathDrafts(storage, "someone-else"), other);
  assertEquals(await listFastPathDrafts(storage, "me"), []);
});

Deno.test("a failed save keeps the draft; Try again reuses the client_request_id and clears it only after the save", async () => {
  const storage = memoryStorage();
  const sent: string[] = [];
  let fail = true;
  const { deps: saveDeps, ledgerCalls } = deps(storage, async (payload) => {
    sent.push(payload.client_request_id);
    if (fail) throw new TypeError("Failed to fetch");
    return { id: 1 };
  });

  const first = await saveFastPathDraft(draft(), saveDeps);
  assertEquals(first.ok, false);
  if (!first.ok) assertEquals(first.kind, "offline");
  const kept = await listFastPathDrafts(storage, "me");
  assertEquals(kept.length, 1);
  assertEquals(kept[0].lastFailure, "offline");
  assertEquals(kept[0].ledger, LEDGER, "the ledger is kept so a retry goes to the same place");

  fail = false;
  const retry = await saveFastPathDraft(kept[0], saveDeps);
  assertEquals(retry.ok, true);
  assertEquals(sent, [ID, ID], "same client_request_id every time");
  assertEquals(ledgerCalls.length, 1, "the ledger is not opened again");
  assertEquals(await listFastPathDrafts(storage, "me"), []);
});

Deno.test("two taps on Save or Try again never send two saves", async () => {
  const storage = memoryStorage();
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { deps: saveDeps } = deps(storage, async () => {
    calls += 1;
    await gate;
    return { id: 1 };
  });
  const a = saveFastPathDraft(draft(), saveDeps);
  const b = saveFastPathDraft(draft(), saveDeps);
  assert(a === b, "the second tap joins the first save");
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assertEquals([ra.ok, rb.ok], [true, true]);
  assertEquals(calls, 1);
});

Deno.test("a server error keeps the draft as save failed", async () => {
  const storage = memoryStorage();
  const { deps: saveDeps } = deps(storage, async () => {
    throw new Error("One-off bills are not available yet");
  });
  const result = await saveFastPathDraft(draft(), saveDeps);
  assertEquals(result.ok ? null : result.kind, "failed");
  assertEquals((await listFastPathDrafts(storage, "me"))[0].lastFailure, "failed");
});

Deno.test("the payer and everyone on the bill map to ledger participants", async () => {
  const storage = memoryStorage();
  let payload: Record<string, unknown> | null = null;
  const { deps: saveDeps } = deps(storage, async (p) => {
    payload = p as unknown as Record<string, unknown>;
    return null;
  });
  await saveFastPathDraft(draft({ payerKey: "t:2", clientRequestId: "33333333-3333-4333-8333-333333333333" }), saveDeps);
  assertEquals(payload!.paid_by_participant_id, "p-d");
  assertEquals(payload!.split_among_participant_ids, ["p-me", "p-a", "p-d"]);
  assertEquals(payload!.client_request_id, "33333333-3333-4333-8333-333333333333");
});

Deno.test("openFastPathLedger: direct for one other, one-off for two or more, never for nobody", async () => {
  const calls: string[] = [];
  const ledgerDeps = {
    viewerUserId: "me",
    openDirect: async (input: { name: string | null }) => {
      calls.push(`direct:${input.name}`);
      return { groupId: "gd", viewerParticipantId: "p-me", counterpartyParticipantId: "p-a" };
    },
    openOneoff: async (people: Array<Record<string, string>>) => {
      calls.push(`oneoff:${people.length}`);
      return { groupId: "go" };
    },
    fetchParticipants: async () => [
      { id: "p-me", user_id: "me" },
      { id: "p-a", full_name: "Asha" },
      { id: "p-d", full_name: "Dev" },
    ],
  };
  const asha = { key: "t:1", name: "Asha", source: "typed" as const };
  const dev = { key: "t:2", name: "Dev", source: "typed" as const };
  assertEquals(await openFastPathLedger([asha], ledgerDeps), {
    kind: "direct",
    groupId: "gd",
    viewerParticipantId: "p-me",
    byKey: { "t:1": "p-a" },
  });
  assertEquals(await openFastPathLedger([asha, dev], ledgerDeps), {
    kind: "oneoff",
    groupId: "go",
    viewerParticipantId: "p-me",
    byKey: { "t:1": "p-a", "t:2": "p-d" },
  });
  await assertRejects(() => openFastPathLedger([], ledgerDeps));
  assertEquals(calls, ["direct:Asha", "oneoff:2"]);
});

Deno.test("a known person with the app is sent as their account, a name-only one as a name", async () => {
  // Directory rows as GET /participants?directory=true&with_accounts=1 returns them.
  const bob = personFromKnown({ id: "p-bob", user_id: "u-bob", full_name: "Bob", email: "bob@example.com" });
  const meera = personFromKnown({ id: "p-meera", user_id: null, full_name: "Meera", email: "meera@example.com" });
  const ravi = personFromKnown({ id: "p-ravi", user_id: null, full_name: "Ravi", email: null });

  const directInputs: unknown[] = [];
  const oneoffInputs: unknown[] = [];
  // The ledger as the server builds it: Bob is the joined account, not a new name.
  const ledgerPeople = [
    { id: "p-me", user_id: "me", full_name: "Me", type: "member" },
    { id: "lp-bob", user_id: "u-bob", full_name: "Bob", email: "bob@example.com", type: "member" },
    { id: "lp-meera", user_id: null, full_name: "Meera", email: "meera@example.com", type: "invited" },
    { id: "lp-ravi", user_id: null, full_name: "Ravi", type: "member" },
  ];
  const deps = {
    viewerUserId: "me",
    openDirect: async (input: unknown) => {
      directInputs.push(input);
      return { groupId: "gd", viewerParticipantId: "p-me", counterpartyParticipantId: "dp-bob" };
    },
    openOneoff: async (people: Array<Record<string, string>>) => {
      oneoffInputs.push(people);
      return { groupId: "go" };
    },
    fetchParticipants: async () => ledgerPeople,
  };

  assertEquals((await openFastPathLedger([bob], deps)).byKey, { "u:u-bob": "dp-bob" });
  assertEquals(directInputs, [{ counterpartyUserId: "u-bob", name: "Bob", email: "bob@example.com", phone: null }]);

  const direct = await openFastPathLedger([meera], deps);
  assertEquals(direct.kind, "direct");
  assertEquals(directInputs[1], { counterpartyUserId: null, name: "Meera", email: "meera@example.com", phone: null });

  const oneoff = await openFastPathLedger([bob, meera, ravi], deps);
  assertEquals(oneoffInputs, [[
    { user_id: "u-bob", name: "Bob", email: "bob@example.com" },
    { name: "Meera", email: "meera@example.com" },
    { name: "Ravi" },
  ]]);
  // Bob maps to the joined account; nobody is added twice.
  assertEquals(oneoff.byKey, { "u:u-bob": "lp-bob", "p:p-meera": "lp-meera", "p:p-ravi": "lp-ravi" });
  const sentPeople = oneoffInputs[0] as Array<Record<string, string>>;
  assertEquals(sentPeople.filter((person) => person.name === "Bob").length, 1);
  assertEquals(sentPeople.filter((person) => !person.user_id && person.name === "Bob").length, 0);
});

/**
 * A fake of the transactions function's create: one expense per user per
 * client_request_id. A repeat id returns the saved expense, wherever it is.
 */
function idempotentServer() {
  const expenses = new Map<string, { id: number; group_id: string }>();
  let nextId = 1;
  return {
    expenses,
    create: async (payload: { client_request_id?: string; group_id?: unknown }) => {
      const key = payload.client_request_id;
      if (key && expenses.has(key)) return expenses.get(key)!;
      const saved = { id: nextId++, group_id: String(payload.group_id) };
      if (key) expenses.set(key, saved);
      return saved;
    },
  };
}

Deno.test("Pick a group after an ambiguous failure sends the same client_request_id and cannot save a second bill", async () => {
  const storage = memoryStorage();
  const server = idempotentServer();
  const sent: Array<string | undefined> = [];
  // The fast-path save reaches the server but the answer is lost.
  const { deps: saveDeps } = deps(storage, async (payload) => {
    sent.push(payload.client_request_id);
    await server.create(payload);
    throw new TypeError("Failed to fetch");
  });
  const failed = await saveFastPathDraft(draft(), saveDeps);
  assertEquals(failed.ok, false);
  assertEquals(server.expenses.size, 1);

  // "Pick a group instead": the form saves into a real group it picked.
  const fallback = await saveFastPathFallback(
    { description: "Dinner", amount: 900, group_id: "picked-group" },
    failed.draft.clientRequestId,
    {
      storage,
      createExpense: async (payload) => {
        sent.push(payload.client_request_id);
        return await server.create(payload);
      },
    },
  );
  assertEquals(sent, [ID, ID], "the form sends the draft's client_request_id");
  assertEquals(server.expenses.size, 1, "no second expense");
  assertEquals(fallback.alreadySaved, true, "the server returned the bill from the hidden ledger");
  assertEquals(fallback.saved, { id: 1, group_id: LEDGER.groupId });
  assertEquals(await listFastPathDrafts(storage, "me"), [], "the draft is cleared");
});

Deno.test("Pick a group when nothing reached the server saves once into the picked group", async () => {
  const storage = memoryStorage();
  const server = idempotentServer();
  await keepFastPathDraft(storage, draft());
  const fallback = await saveFastPathFallback(
    { description: "Dinner", amount: 900, group_id: "picked-group" },
    ID,
    { storage, createExpense: (payload) => server.create(payload) },
  );
  assertEquals(fallback.alreadySaved, false);
  assertEquals(fallback.saved, { id: 1, group_id: "picked-group" });
  // A later retry of the same id still cannot add another bill.
  await server.create({ client_request_id: ID, group_id: LEDGER.groupId });
  assertEquals(server.expenses.size, 1);
  assertEquals(await listFastPathDrafts(storage, "me"), []);
});

Deno.test("a confirmed save whose draft cannot be cleared still counts as saved, and a retry returns the same bill", async () => {
  const storage = memoryStorage();
  const server = idempotentServer();
  let storageBroken = false;
  const flaky: KeyValueStorage = {
    getItem: storage.getItem,
    setItem: async (key, value) => {
      if (storageBroken) throw new Error("storage full");
      await storage.setItem(key, value);
    },
    removeItem: async (key) => {
      if (storageBroken) throw new Error("storage full");
      await storage.removeItem(key);
    },
  };
  const { deps: saveDeps } = deps(flaky, async (payload) => {
    const saved = await server.create(payload);
    storageBroken = true; // the clear after the confirmed save fails
    return saved;
  });
  const first = await saveFastPathDraft(draft(), saveDeps);
  assertEquals(first.ok, true, "the server confirmed the save");
  assertEquals(server.expenses.size, 1);
  const left = await listFastPathDrafts(storage, "me");
  assertEquals(left.length, 1, "the draft stayed on the phone");

  storageBroken = false;
  const { deps: retryDeps, ledgerCalls } = deps(flaky, (payload) => server.create(payload));
  const retry = await saveFastPathDraft(left[0], retryDeps);
  assertEquals(retry.ok, true);
  assertEquals(ledgerCalls.length, 0, "the kept ledger is reused");
  assertEquals(server.expenses.size, 1, "the retry returned the same bill");
  if (retry.ok) assertEquals(retry.saved, { id: 1, group_id: LEDGER.groupId });
  assertEquals(await listFastPathDrafts(storage, "me"), []);

  // The same holds for Pick a group: a failed clear never fails the save.
  await keepFastPathDraft(storage, draft());
  storageBroken = true;
  const fallback = await saveFastPathFallback({ group_id: "picked-group" }, ID, {
    storage: flaky,
    createExpense: (payload) => server.create(payload),
  });
  assertEquals(fallback.alreadySaved, true);
  assertEquals(server.expenses.size, 1);
});

Deno.test("explicit legacy cleanup removes only Split storage", async () => {
  const storage = memoryStorage();
  await keepFastPathDraft(storage, draft());
  await keepFastPathDraft(storage, draft({ clientRequestId: "22222222-2222-4222-8222-222222222222", userId: "other" }));
  storage.data.set("unrelated", "kept");
  await clearAllFastPathDrafts(storage);
  assertEquals(storage.data.has(FAST_PATH_DRAFTS_KEY), false);
  assertEquals(storage.data.get("unrelated"), "kept");
  assertEquals(await listFastPathDrafts(storage, "me"), []);
});
