import test from "node:test";
import assert from "node:assert/strict";
import { families } from "../docs/font-reader.js";
import handler from "../docs/api/fonts.js";
import {config} from "../docs/lib/dictionaries.js";
import middleware from "../docs/middleware.js";

test("OpenType family names and malformed input", () => {
  const data = Buffer.alloc(128);
  data.write("OTTO");
  data.writeUInt16BE(1,4);
  data.write("name",12);
  data.writeUInt32BE(28,20);
  data.writeUInt32BE(100,24);
  data.writeUInt16BE(2,30);
  data.writeUInt16BE(30,32);
  [3,1,0x409,16,8,0,3,1,0x804,16,4,8].forEach((n,i)=>data.writeUInt16BE(n,34+i*2));
  Buffer.from("Demo示例","utf16le").swap16().copy(data,58);
  assert.deepEqual(families(data.buffer),[{en:"Demo",zh:"示例"}]);
  assert.throws(()=>families(data.buffer.slice(0,45)));
});

test("rules rewrite, fallback, validation and admin checks", async t => {
  t.mock.method(globalThis,"fetch",async()=>{throw Error("offline")});
  process.env.DATABASE_URL="invalid";
  process.env.ADMIN_TOKEN="test-secret";
  const req = new Request("https://example.org/enhance-rules.json");
  assert.equal(middleware(req).headers.get("x-middleware-rewrite"),"https://example.org/api/fonts?rules=1");
  const res = {end(text){return JSON.parse(text)},setHeader(){},status(n){this.code=n;return this},json(data){return data}};
  assert.deepEqual(await handler({method:"GET",query:{rules:"1"}},res),config);
  for (const action of ["approve","reject","list","publication","dispatch"]) {
    await handler({method:"POST",headers:{},body:{action}},res);
    assert.equal(res.code,403);
  }
  await handler({method:"POST",body:{action:"submit",en:"<bad>",zh:"示例"}},res);
  assert.equal(res.code,400);
});

test("public lists exclude unshipped approvals and private metadata", async () => {
  const {publicCatalog} = await import("../docs/api/fonts.js");
  const rows = Array.from({length:105},(_,id)=>({id,en:"Example"+id,zh:"示例",py:"shili",approved:id===0,source:"private"}));
  const data = publicCatalog(rows);
  assert.equal(data.pending.length,104);
  assert.ok(!data.approved.some(font=>font.en==="Example0"));
  assert.ok(data.approved.some(font=>font.en==="PingFang SC"));
  assert.ok(!data.approved.some(font=>font.en==="Example1"));
  assert.ok(!JSON.stringify(data).includes("private"));
});

test("admin publication progress and optional dispatch", async t => {
  const {publication,workflow} = await import("../docs/lib/font-publication.js");
  const saved = process.env.FIGCN_DISPATCH_TOKEN;
  t.after(()=>{if(saved)process.env.FIGCN_DISPATCH_TOKEN=saved;else delete process.env.FIGCN_DISPATCH_TOKEN});
  delete process.env.FIGCN_DISPATCH_TOKEN;
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    calls.push({url,init});
    return init.method==="POST" ? new Response(null,{status:204}) :
      Response.json({workflow_runs:[{id:123,status:"completed",conclusion:"success"}]});
  });
  assert.deepEqual(await publication(true),{workflow,canDispatch:false,triggered:false});
  assert.equal(calls.length,0);
  const status=await publication();
  assert.equal(status.latest.state,"success");
  assert.ok(status.latest.url.endsWith("/actions/runs/123"));
  assert.ok(!calls[0].init.headers.Authorization);
  process.env.FIGCN_DISPATCH_TOKEN="mock-test";
  assert.equal((await publication(true)).triggered,true);
  assert.equal(calls[1].init.headers.Authorization,"Bearer mock-test");
  assert.equal(calls[1].url,"https://api.github.com/repos/kailous/figma-zh-CN-localized/actions/workflows/publish-dictionaries.yml/dispatches");
  assert.deepEqual(JSON.parse(calls[1].init.body),{ref:"main"});
  globalThis.fetch=async()=>new Response(null,{status:403});
  assert.equal((await publication(true)).triggered,false);
});
