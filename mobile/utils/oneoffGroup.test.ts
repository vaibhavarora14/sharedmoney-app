import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  createOneoffGroup,
  keepAsGroupNameError,
  promoteErrorMessage,
  promoteOneoffGroup,
  type RpcClient,
} from "./oneoffGroup.ts";

function client(result: { data: unknown; error: { message?: string } | null }) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc: RpcClient = {
    rpc: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve(result);
    },
  };
  return { rpc, calls };
}

Deno.test("createOneoffGroup sends the other people and returns the ledger id", async () => {
  const { rpc, calls } = client({ data: { group_id: "g1", created: true }, error: null });
  const people: Array<Record<string, string>> = [{ name: "Asha" }, { user_id: "u-d" }];
  assertEquals(await createOneoffGroup(rpc, people), { groupId: "g1", created: true });
  assertEquals(calls, [["create_oneoff_group", { p_people: people }]]);
  const off = client({ data: null, error: { message: "One-off bills are not available yet" } });
  await assertRejects(() => createOneoffGroup(off.rpc, people), Error, "One-off bills are not available yet");
});

Deno.test("promoteOneoffGroup renames the same ledger and checks the name first", async () => {
  const { rpc, calls } = client({ data: { group_id: "g1", kind: "standard", name: "Goa" }, error: null });
  assertEquals(await promoteOneoffGroup(rpc, "g1", "  Goa "), { groupId: "g1", name: "Goa" });
  assertEquals(calls, [["promote_oneoff_group", { p_group_id: "g1", p_name: "Goa" }]]);

  const empty = client({ data: null, error: null });
  await assertRejects(() => promoteOneoffGroup(empty.rpc, "g1", "   "), Error, "Enter a group name");
  assertEquals(empty.calls.length, 0, "an empty name is never sent");
  assertEquals(keepAsGroupNameError("x".repeat(256)), "Group name is too long");
  assertEquals(keepAsGroupNameError("Asha, Dev"), null);

  const already = client({ data: null, error: { message: "This is already a group" } });
  await assertRejects(() => promoteOneoffGroup(already.rpc, "g1", "Goa"), Error, "This is already a group");
  assertEquals(promoteErrorMessage(new Error("This is already a group")), "This is already a group");
  assertEquals(promoteErrorMessage(new Error("GUEST_GROUP_CAP")), "Guest accounts can keep up to 5 groups. Sign in to keep more.");
  assertEquals(promoteErrorMessage(new Error("boom")), "Couldn't keep them as a group. Try again.");
});

Deno.test("expired one-off session keeps HTTP status for recovery",async()=>{
  const error=await assertRejects(()=>createOneoffGroup({
    rpc:()=>Promise.resolve({data:null,error:{message:"JWT expired"},status:401}),
  },[]),Error,"JWT expired");
  assertEquals((error as Error & {status?:number}).status,401);
});
