import test from "node:test";
import assert from "node:assert/strict";
import { families } from "../docs/font-reader.js";
import handler, {mergeRules} from "../docs/api/fonts.js";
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

test("community rules preserve builtins and are isolated between requests", () => {
  const rules = mergeRules([{en:"Demo",zh:"示例",py:"shili sl"},{en:"PingFang SC",zh:"错误"}]);
  assert.equal(rules.fonts.aliases.Demo,"示例");
  assert.equal(rules.fonts.pinyin.Demo,"shili sl");
  assert.equal(rules.fonts.aliases["PingFang SC"],"苹方-简");
  assert.equal(mergeRules([]).fonts.aliases.Demo,undefined);
});

test("rules rewrite, fallback, validation and admin checks", async () => {
  process.env.DATABASE_URL="invalid";
  process.env.ADMIN_TOKEN="test-secret";
  const req = new Request("https://example.org/enhance-rules.json");
  assert.equal(middleware(req).headers.get("x-middleware-rewrite"),"https://example.org/api/fonts?rules=1");
  const res = {setHeader(){},status(n){this.code=n;return this},json(data){return data}};
  assert.deepEqual(await handler({method:"GET",query:{rules:"1"}},res),mergeRules([]));
  for (const action of ["approve","reject","list"]) {
    await handler({method:"POST",headers:{},body:{action}},res);
    assert.equal(res.code,403);
  }
  await handler({method:"POST",body:{action:"submit",en:"<bad>",zh:"示例"}},res);
  assert.equal(res.code,400);
});

test("public lists include every submission but expose no source metadata", async () => {
  const {publicCatalog} = await import("../docs/api/fonts.js");
  const rows = Array.from({length:105},(_,id)=>({id,en:"Example"+id,zh:"示例",py:"shili",approved:id===0,source:"private"}));
  const data = publicCatalog(rows);
  assert.equal(data.pending.length,104);
  assert.ok(data.approved.some(font=>font.en==="Example0"));
  assert.ok(data.approved.some(font=>font.en==="PingFang SC"));
  assert.ok(!data.approved.some(font=>font.en==="Example1"));
  assert.ok(!JSON.stringify(data).includes("private"));
});
