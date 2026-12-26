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
  for (const action of ["approve","reject","list"]) {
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
