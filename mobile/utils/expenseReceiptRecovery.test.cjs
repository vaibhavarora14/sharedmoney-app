const assert = require("node:assert/strict");
const test = require("node:test");
const ts = require("typescript");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("./expenseReceiptActions.ts"),"utf8");
const code = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;

function setup({existing,remote,insertError,fresh,switchAfterUpload}) {
  const receipt={id:"photo",transaction_id:1,group_id:"g"};
  const calls=[];
  let id="u";
  const bucket={
    upload:async()=>{if(switchAfterUpload) id="other";return {error:fresh?null:Error("lost response")}},
    remove:async()=>calls.push("remove"),
    createSignedUrl:async()=>({data:{signedUrl:"remote"}}),
  };
  const query={
    select(){return this}, eq(){return this},
    maybeSingle:async()=>({data:existing || !fresh && calls.length && insertError ? receipt : null}),
    insert(){calls.push("insert");return this},
    single:async()=>({data:insertError ? null : receipt,error:insertError}),
  };
  const supabase={storage:{from:()=>bucket},from:()=>query,auth:{getUser:async()=>({data:{user:{id}}})}};
  const exports={};
  const fetch=async url=>({ok:true,arrayBuffer:async()=>Uint8Array.of(url==="remote"?remote:1).buffer});
  new Function("exports","require","fetch",code)(exports,()=>({supabase,receiptObjectPath:()=>"path",MAX_EXPENSE_RECEIPT_BYTES:10}),fetch);
  const run=()=>exports.uploadLocalReceipt({ownerId:"u",isCurrent:()=>true,groupId:"g",transactionId:1,draft:{id:"photo",uri:"local"},sortOrder:0});
  return {calls,run,receipt};
}
test("already linked photo is acknowledged once",async()=>{
  const {run,calls,receipt}=setup({existing:true});
  assert.deepEqual(await run(),receipt);
  assert.deepEqual(calls,[]);
});
test("ambiguous upload and metadata response recover only the identical object",async()=>{
  const {run,calls,receipt}=setup({remote:1,insertError:Error("timeout")});
  assert.deepEqual(await run(),receipt);
  assert.deepEqual(calls,["insert"]);
});
test("a different object must never attach to this bill",async()=>{
  const {run,calls}=setup({remote:2});
  await assert.rejects(run,/lost response/);
  assert.deepEqual(calls,[]);
});

test("only definitive rejection cleans up a newly uploaded object",async()=>{
  for(const code of ["23514","42501","P0001",""]) {
    const {run,calls}=setup({fresh:true,insertError:{code,message:"A transaction can have at most 8 receipts"}});
    await assert.rejects(run);
    assert.deepEqual(calls,code?["insert","remove"]:["insert"]);
  }
});

test("account change after upload prevents metadata write under another user",async()=>{
  const {run,calls}=setup({fresh:true,switchAfterUpload:true});
  await assert.rejects(run,/Sign back in/);
  assert.deepEqual(calls,[]);
});
