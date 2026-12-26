// PLUGIN_TEST_DB points to the local @electric-sql/pglite module entry, never production.
import assert from 'node:assert/strict';
import {handlerFor,parseLink} from '../../docs/lib/plugins.js';
const {PGlite}=await import(process.env.PLUGIN_TEST_DB||'@electric-sql/pglite');
const db=new PGlite();
const sql=async (parts,...args)=>{
  const query=parts.reduce((acc,s,i)=>acc+(i?'$'+i:'')+s,'');
  try{return (await db.query(query,args)).rows}
  catch(e){console.error(e.message);throw e}
};
const release={plugins:{}}, archive={history:[]};
const handle=handlerFor(()=>sql,release,archive);
process.env.ADMIN_TOKEN='local-test-only';
export async function call(body,admin=false,code=200,query={}){
  const r={statusCode:200,status(n){this.statusCode=n;return this},setHeader(){},json(v){return v}};
  const data=await handle({body,query,method:body?'POST':'GET',headers:admin?{'x-admin-token':process.env.ADMIN_TOKEN}:{}},r);
  assert.equal(r.statusCode,code,JSON.stringify(data));
  return data;
}
const id='1219749104610050886',link='https://www.figma.com/community/plugin/'+id;
const record={name:'Skew',zh:'斜切',creator:'Microsoft',tagline:'A simple tool to skew layers up to ±90° in each axis.',shortZh:'沿水平和垂直方向斜切图层。',keywords:['斜切','倾斜']};
assert.equal(parseLink(link+'/skew?fuid=123'),id);
for(const bad of ['https://figma.com.evil.org/community/plugin/'+id,link+'/a/b',link.replace('plugin','file'),'https://user@figma.com/community/plugin/'+id])
  await call({action:'submit',link:bad},false,400);
await call({action:'list'},false,403);
assert.equal((await call({action:'submit',link})).duplicate,false);
assert.equal((await call({action:'submit',link:link+'/skew'})).duplicate,true);
assert.deepEqual((await call()).plugins,{});
assert.equal((await call({action:'list'},true))[0].id,id);
const pub={action:'publish',id,revision:0,record};
await call(pub,false,403);
await call({...pub,record:{...record,zh:'English'}},true,400);
await call(pub,true);
const first=await call();
assert.deepEqual(first.plugins,{});
assert.equal((await call({action:'list'},true))[0].state,'queued');
assert.deepEqual((await call(null,false,200,{archive:'1'})).history,[]);
release.plugins[id]={...record,revision:1};
await call(pub,true,409);
await call({...pub,record:{...record,zh:'倾斜'},revision:1},true);
assert.equal((await call()).plugins[id].zh,'斜切');
await call({action:'withdraw',id,revision:2},true);
assert.equal((await call()).plugins[id].zh,'斜切');
delete release.plugins[id];
assert.deepEqual((await call()).plugins,{});
await call({action:'reopen',id,revision:3},true);
await call({action:'reject',id,revision:4},true);
assert.equal((await call({action:'submit',link})).state,'rejected');
for(let i=0;i<14;i++) await call({action:'submit',link:link+i});
await call({action:'submit',link:link+'55'},false,429);
console.log('PASS validation, auth, duplicate, draft isolation, publish, conflict, update, withdrawal, reopen, rejection, rate limit');
const history=await sql`SELECT * FROM figcn_plugin_history ORDER BY revision`;
assert.deepEqual(history.map(x=>[x.revision,x.state,x.record?.zh]),[[1,'published','斜切'],[2,'published','倾斜'],[3,'withdrawn',undefined]]);
assert.equal(history[2].record,null);
console.log('PASS public history, no rejected or pending data');
await db.close();
