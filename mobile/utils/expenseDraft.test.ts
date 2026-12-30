import { assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1";
import { pickerSplitOrder, forgetExpense, fromSplit, inLedger, keepExpense, listExpenses } from "./expenseDraft.ts";
import { keepFastPathDraft, type FastPathDraft } from "./splitFastPathDraft.ts";

function memory() {
  const rows = new Map<string, string>();
  return {
    getItem: (key: string) => Promise.resolve(rows.get(key) ?? null),
    setItem: async (key: string, value: string) => {
      rows.set(key, value);
    },
    removeItem: async (key: string) => {
      rows.delete(key);
    },
    getAllKeys: async () => [...rows.keys()],
  };
}
const old: FastPathDraft = {
  version: 1,
  clientRequestId: "bill",
  userId: "first",
  updatedAt: "2026-08-05T01:02:03Z",
  others: [{ key: "t:1", source: "typed", name: "Asha" }],
  amount: "80",
  currency: "USD",
  date: "2026-08-05",
  description: "Tickets",
  payerKey: "t:1",
  ledger: { groupId: "direct", kind: "direct", viewerParticipantId: "a", byKey: { "t:1": "b" } },
};
Deno.test(
  "S18 S29 S39: old bills survive an account switch and upgrade without duplicating the retry",
  async () => {
    const store = memory();
    await keepFastPathDraft(store, old);
    assertEquals(await listExpenses(store, "second"), []);
    const [found] = await listExpenses(store, "first");
    assertEquals(found.paidBy, "t:1");
    assertEquals(found.splitAmong, ["me", "t:1"]);
    assertEquals(found.ledger, old.ledger);
    const next = {
      ...found,
      category: "Travel",
      payerMode: "multiple" as const,
      paidAmong: ["me", "t:1"],
      payerAmounts: { me: "30", "t:1": "50" },
      splitMode: "shares" as const,
      splitShares: { me: 1, "t:1": 3 },
      receipts: [{ kind: "local" as const, id: "test", uri: "file:///test", mimeType: "image/jpeg" }],
    };
    await keepExpense(store, next);
    assertEquals(await listExpenses(store, "first"), [next]);
    assertEquals(await listExpenses(store, "second"), []);
    assertEquals(await listExpenses(store, ""), []);
    await forgetExpense(store, next);
    assertEquals(await listExpenses(store, "first"), []);
  },
);
Deno.test(
  "S15 S16: failed local writes never acknowledge persistence and group bills are independent",
  async () => {
    const store = memory();
    const bill = { ...fromSplit(old), groupId: "group", others: [], ledger: undefined };
    await assertRejects(
      () =>
        keepExpense(
          {
            ...store,
            setItem: async () => {
              throw new Error("full");
            },
          },
          bill,
        ),
      Error,
      "full",
    );
    await Promise.all([keepExpense(store, bill), keepExpense(store, { ...bill, clientRequestId: "other" })]);
    await forgetExpense(store, bill);
    assertEquals(
      (await listExpenses(store, "first")).map((row) => row.clientRequestId),
      ["other"],
    );
  },
);
Deno.test(
  "S9-S12 S17: transfer paid-by, payers and splits without changing amounts, ordering or request identity",
  () => {
    const payload = {
      client_request_id: "same",
      paid_by_participant_id: "t:1",
      split_among_participant_ids: ["me", "t:1"],
      payers: [
        { participant_id: "t:1", amount: 50 },
        { participant_id: "me", amount: 30 },
      ],
      splits: [
        { participant_id: "me", amount: 20 },
        { participant_id: "t:1", amount: 60 },
      ],
    };
    const mapped = inLedger(payload, old.ledger!);
    assertEquals(mapped, {
      client_request_id: "same",
      group_id: "direct",
      paid_by_participant_id: "b",
      split_among_participant_ids: ["a", "b"],
      payers: [
        { participant_id: "b", amount: 50 },
        { participant_id: "a", amount: 30 },
      ],
      splits: [
        { participant_id: "a", amount: 20 },
        { participant_id: "b", amount: 60 },
      ],
    });
    assertEquals(inLedger(payload, old.ledger!), mapped);
    assertThrows(() => inLedger({ ...payload, paid_by_participant_id: "unknown" }, old.ledger!));
  },
);

import {matchesExpense,moveToGroup} from "./expenseDraft.ts";
Deno.test("S17: a replay cannot confirm a different split, payer, group or edited bill",()=>{
  const original={id:12,group_id:"group",paid_by_participant_id:"a",amount:80,description:"Tickets",currency:"USD",date:"2026-09-16",type:"expense" as const,
    splits:[{participant_id:"a",amount:10},{participant_id:"b",amount:70}]};
  assertEquals(matchesExpense(original,{...original,splits:[...original.splits].reverse()}),true);
  for (const change of [{group_id:"new"},{paid_by_participant_id:"b"},{description:"Changed"},{amount:5},
    {splits:[{participant_id:"a",amount:70},{participant_id:"b",amount:10}]}]){
    assertEquals(matchesExpense(original,{...original,...change}),false);
  }
});
Deno.test("S41 S42: D2 keeps the old choices, includes new people, drops removed accounts",()=>{
  const moved=moveToGroup(new Map([["old","A"],["added","B"]]),"viewer",["me","old","removed"],["old","removed"]);
  assertEquals(moved.split,["A","B"]);
  assertEquals(moved.payer("old"),"A");
  assertEquals(moved.fields({old:"12",removed:"56"}),{A:"12"});
  assertEquals(moved.translate(["old","me","removed"]),["A","viewer"]);
});

import { calculateEqualSplits } from "./splits.ts";
Deno.test("S17 S29 S41: picker recovery preserves the recipient of the rounding cent",()=>{
  const selected=pickerSplitOrder(["A","me"],["me","A","excluded"],["me","A","excluded","B"]);
  assertEquals(selected,["A","me","B"]);
  assertEquals(calculateEqualSplits(10,selected),[
    {participant_id:"A",amount:3.34},
    {participant_id:"me",amount:3.33},
    {participant_id:"B",amount:3.33},
  ]);
  assertEquals(pickerSplitOrder(selected,["me","A","B"],["me","A","B"]),selected);
});

Deno.test("S29 S41: a fresh group awards the same cent before and after recovery",()=>{
  const ids=new Map([["a","A"],["b","B"]]);
  const direct=moveToGroup(ids,"viewer",[],[]).split;
  const selection=pickerSplitOrder([],[],["me","a","b"]);
  const resumed=moveToGroup(ids,"viewer",["me","a","b"],selection).split;
  assertEquals(calculateEqualSplits(10,direct),calculateEqualSplits(10,resumed));
  assertEquals(direct,["viewer","A","B"]);
});
