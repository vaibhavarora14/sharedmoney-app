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
    delete(){return this}, then(resolve){resolve({error:Error("lost response")})},
    order:async()=>({data:existing?[receipt]:[]}),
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
  return {calls,run,receipt,sync:exports.syncExpenseReceipts};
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

test("a lost removal reply succeeds only after the saved bill no longer has the photo",async()=>{
  for(const existing of [true,false]){
    const {sync,receipt}=setup({existing});
    const args={ownerId:"u",isCurrent:()=>true,groupId:"g",transactionId:1,drafts:[],removedIds:["photo"]};
    if(existing) await assert.rejects(sync(args),e=>e.removal && e.remaining[0]===receipt);
    else assert.deepEqual(await sync(args),[]);
    assert.deepEqual(args.removedIds,existing?["photo"]:[]);
  }
});

test("a storage failure rolls back only newly staged photos",async()=>{
  const kept=fs.readFileSync(require.resolve("./keptExpense.ts"),"utf8");
  const compiled=ts.transpileModule(kept,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const files=new Set(["root/expense-account-request/old.jpg"]);
  const exports={};
  const mock={
    Platform:{OS:"ios"},documentDirectory:"root/",
    getInfoAsync:async uri=>({exists:files.has(uri)||uri.endsWith("/")}),
    copyAsync:async({to})=>files.add(to),
    deleteAsync:async uri=>files.delete(uri),
    keepExpense:async()=>{throw Error("quota")},
  };
  new Function("exports","require",compiled)(exports,()=>mock);
  await assert.rejects(exports.persistExpense({userId:"account",clientRequestId:"request",
    receipts:["old","new"].map(id=>({id,uri:id,kind:"local"}))}),/quota/);
  assert.deepEqual([...files],["root/expense-account-request/old.jpg"]);
});

test("unavailable web photo does not hide the rest of the kept expense",async()=>{
  const compiled=ts.transpileModule(fs.readFileSync(require.resolve("./keptExpense.ts"),"utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};
  new Function("exports","require","indexedDB",compiled)(exports,()=>({Platform:{OS:"web"}}),undefined);
  const result=await exports.restoreExpensePhotos({description:"Lunch",receipts:[
    {kind:"local",uri:"indexeddb:photo",id:"missing"},{kind:"saved",receipt:{id:"ok"}}]});
  assert.equal(result.description,"Lunch");
  assert.equal(result.missingPhotos,true);
  assert.equal(result.unreadPhotos[0].id,"missing");
  assert.deepEqual(result.receipts,[{kind:"saved",receipt:{id:"ok"}}]);
});

test("one missing native receipt still restores later local photos from the account directory",async()=>{
  const compiled=ts.transpileModule(fs.readFileSync(require.resolve("./keptExpense.ts"),"utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};
  new Function("exports","require",compiled)(exports,()=>({Platform:{OS:"ios"},documentDirectory:"root/",
    getInfoAsync:async uri=>({exists:uri.endsWith("ok.jpg"),size:42})}));
  const result=await exports.restoreExpensePhotos({userId:"account",clientRequestId:"request",
    receipts:["missing","ok"].map(id=>({kind:"local",id,uri:"old-path"}))});
  assert.equal(result.missingPhotos,true);
  assert.equal(result.unreadPhotos[0].id,"missing");
  assert.deepEqual(result.receipts.map(p=>p.uri),["root/expense-account-request/ok.jpg"]);
});
