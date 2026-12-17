import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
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
} from "./splitFastPathDraft.ts";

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
  // Another account's draft is removed from this phone.
  assertEquals(Object.keys(JSON.parse(storage.data.get(FAST_PATH_DRAFTS_KEY)!)), [ID]);
  await clearFastPathDraft(storage, ID);
  assertEquals(storage.data.has(FAST_PATH_DRAFTS_KEY), false);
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
