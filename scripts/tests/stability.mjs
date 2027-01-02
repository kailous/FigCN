import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { PGlite } from '@electric-sql/pglite';
import { handleFeedback } from '../../docs/api/feedback.js';
import release from '../../docs/api/release-status.js';

const read = file => readFileSync(new URL('../../docs/' + file, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
function page(file) {
  const { window } = new JSDOM(read(file), {
    url: 'https://test.invalid/' + file, runScripts:'outside-only', pretendToBeVisual:true
  });
  window.scrollTo = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.AbortSignal = AbortSignal;
  return window;
}
function response() {
  return { status(n){ this.code=n; return this; }, json(data){ return {code:this.code,data}; }, setHeader(){} };
}

{
  const w = page('community.html');
  const el = id => w.document.getElementById(id);
  const pending = [];
  w.fetch = (url, opts) => new Promise(resolve => pending.push({
    url, opts, respond:(data,ok=true) => resolve({ok,json:async()=>data})
  }));
  w.eval(read('community.js'));
  const list = {configured:true, hasMore:true, items:[1,2].map(id=>({
    id, title:'title'+id, content:'test body', category:'bug', created_at:new Date()
  }))};
  pending.shift().respond(list); await tick();
  el('loadMoreBtn').click();
  el('loadMoreBtn').click();
  assert.equal(pending.length,1);
  const second = pending.shift();
  second.respond({},false); await tick();
  el('loadMoreBtn').click();
  const retry = pending.shift();
  assert.equal(retry.url, second.url);
  assert.match(retry.url,/page=2/);
  retry.respond({...list,items:[]}); await tick();
  el('threadList').children[0].click();
  const a = pending.shift();
  el('backToListBtn').click();
  pending.shift().respond(list); await tick();
  el('threadList').children[1].click();
  const b = pending.shift();
  assert.equal(el('replySubmitBtn').disabled,true);
  b.respond({post:list.items[1]}); await tick();
  a.respond({post:list.items[0]}); await tick();
  assert.equal(w.document.querySelector('.detail-title').textContent,'title2');
  el('replyContent').value='local mock';
  el('detailReplyForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
  assert.equal(JSON.parse(pending.at(-1).opts.body).postId,2);
  w.close();
}

{
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ok:false,status:503});
  const result = await release({query:{version:'4.2.4'}},response());
  assert.equal(result.data.building,false);
  assert.equal(result.data.unknown,true);
  globalThis.fetch = async url => ({ok:true,json:async()=>url.includes('/runs?') ?
    {workflow_runs:[{id:42,status:'in_progress',head_branch:'v4.2.40',display_title:'build v4.2.40'}]} : {}});
  const other = await release({query:{version:'4.2.4'}},response());
  assert.equal(other.data.building,false);
  const manifest = JSON.parse(read('version.json'));
  const assets = [manifest.mac_x86_64_url, manifest.mac_arm64_url, manifest.win_x64_url]
    .map(url => ({name: url.split('/').pop(), browser_download_url: url}));
  globalThis.fetch = async () => ({ok:true,json:async()=>({assets})});
  const ready = await release({query:{version:manifest.version}},response());
  assert.equal(ready.data.assets.macUrl,manifest.mac_arm64_url);
  assert.equal(ready.data.assets.intelUrl,manifest.mac_x86_64_url);
  assert.equal(ready.data.assets.winUrl,manifest.win_x64_url);
  globalThis.fetch = original;
  const w = page('index.html');
  const timers = [];
  const version = w.document.querySelector('[data-ver-badge]').textContent.trim().replace(/^v/i,'');
  w.setTimeout = (fn,ms) => { if(ms>=12000) timers.push(fn); };
  let calls=0;
  w.fetch = async () => ++calls===1 ? {ok:true,json:async()=>({version,building:true})} : {ok:false,status:503};
  const js = read('app.js');
  const modal = w.document.getElementById('intelModal');
  modal.showModal = () => { modal.open = true; };
  modal.close = () => { modal.open = false; };
  w.eval(js.slice(js.indexOf('const intelModal ='),js.indexOf('// Windows 版下载提示弹窗')));
  const intel = w.document.getElementById('intelDownloadBtn');
  const confirm = w.document.getElementById('intelConfirm');
  assert.equal(intel.href,manifest.mac_x86_64_url);
  assert.equal(confirm.href,intel.href);
  assert.match(modal.textContent,/尚未经过实机测试/);
  assert.ok(modal.querySelector('a[href="./community.html?cat=bug"]'));
  assert.equal(intel.dispatchEvent(new w.MouseEvent('click',{cancelable:true})),false);
  assert.ok(modal.open);
  w.document.getElementById('intelClose').click();
  assert.equal(modal.open,false);
  intel.click();
  confirm.addEventListener('click', event => {
    assert.equal(event.defaultPrevented,false);
    event.preventDefault(); // jsdom 不执行跨站下载
  });
  confirm.click();
  assert.equal(modal.open,false);
  w.eval(js.slice(js.indexOf('(function initReleaseBuildGuard()'),js.indexOf('// 微信交流群二维码弹窗')));
  await tick();
  const blocked = id => {
    const e = new w.MouseEvent('click',{cancelable:true});
    w.document.getElementById(id).dispatchEvent(e);
    return e.defaultPrevented;
  };
  assert.ok(blocked('macDownloadBtn'));
  assert.ok(blocked('intelDownloadBtn'));
  assert.ok(blocked('intelConfirm'));
  assert.equal(modal.open,false);
  await timers.shift()();
  intel.click();
  assert.ok(modal.open);
  confirm.click();
  assert.equal(modal.open,false);
  for(const id of ['macDownloadBtn','winDownloadBtn','winModalConfirm']) assert.equal(blocked(id),false);
  assert.equal(timers.length,1);
  w.close();
}

{
  const w = page('plugins.html');
  const item = {name:'Demo',zh:'示例',shortZh:'说明',creator:'author',keywords:['sample']};
  const results = [[1,item],[2,{...item,keywords:undefined}],[2,{...item,zh:'已更新'}]];
  let poll;
  w.setInterval = fn => {poll=fn;};
  w.fetch = async () => {
    const [revision,entry] = results.shift();
    return new Response(JSON.stringify({plugins:{'123456789012345':entry}}), {headers:{'X-FigCN-Revision':String(revision)}});
  };
  w.eval(read('plugins.js')); await tick();
  poll(); await tick();
  assert.match(w.document.querySelector('#notice').textContent,/失败/);
  assert.match(w.document.querySelector('#list').textContent,/示例/);
  poll(); await tick();
  assert.match(w.document.querySelector('#list').textContent,/已更新/);
  let expire;
  w.setTimeout = fn => { expire=fn; };
  w.fetch = (_, {signal}) => new Promise((_,reject) => signal.addEventListener('abort',()=>reject(Error('timeout'))));
  poll();
  assert.equal(w.document.querySelector('#refresh').disabled,true);
  expire(); await tick();
  assert.equal(w.document.querySelector('#refresh').disabled,false);
  assert.match(w.document.querySelector('#list').textContent,/已更新/);
  w.close();
}

{
  const db = new PGlite();
  const sql = async (parts,...args) => {
    const query = parts.reduce((s,t,i)=>s+(i?'$'+i:'')+t,'');
    return (await db.query(query,args)).rows;
  };
  const send = body => handleFeedback({method:'POST', headers:{}, body},response(),sql);
  const reply = (postId,content) => send({action:'reply',postId,content});
  const ids=[];
  for(const title of ['first','second']) {
    const post = await send({action:'post',title,category:'help',content:'local content'});
    assert.equal(post.code,201);
    ids.push(post.data.item.id);
  }
  for(const id of ids) assert.equal((await reply(id,'thank you')).code,201);
  assert.equal((await reply(ids[0],'thank you')).code,409);
  assert.equal((await reply(999,'missing')).code,404);
  await db.exec('ALTER TABLE figcn_feedback ADD CONSTRAINT fail_update CHECK (last_reply_at IS NULL) NOT VALID');
  const log = console.error;
  try {
    console.error = () => {};
    assert.equal((await reply(ids[1],'try again')).code,500);
  } finally { console.error = log; }
  assert.equal((await db.query('SELECT id FROM figcn_replies')).rows.length,2);
  await db.exec('ALTER TABLE figcn_feedback DROP CONSTRAINT fail_update');
  assert.equal((await reply(ids[1],'try again')).code,201);
  await db.close();
}
console.log('PASS community ordering, pagination, transactional replies, release recovery and catalog refresh');

{
  const w = page('index.html');
  const source = read('../core/src/enhance.js');
  const timers = new Map(), calls = [];
  w.setTimeout = (fn,ms) => { timers.set(ms,fn); return ms; };
  w.clearTimeout = ms => timers.delete(ms);
  const config = source.replace('  function injectBaseStyles()', '  window.testState = {userState, flushState}; function injectBaseStyles()');
  let ready = false;
  w.fetch = async (url, opts) => {
    calls.push({url,opts});
    assert.ok(opts.signal);
    if(url.endsWith('state.json')) return Response.json({favorite_fonts:['Inter']});
    if(url.endsWith('state-patch.json')) return Response.json({ok:true});
    return ready ? Response.json({flags:{}}) : new Response('',{status:503});
  };
  w.eval(config); await tick();
  assert.equal(w.__FIGCN_ENHANCE_LOADED__,false);
  ready = true;
  await timers.get(1000)();
  await tick();
  assert.equal(w.__FIGCN_ENHANCE_LOADED__,true);
  assert.equal(calls.length,4);
  w.testState.userState.plugin_sidebar_pins.push('item');
  await w.testState.flushState();
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),{
    changes:{plugin_sidebar_pins:['item']}, expected:{plugin_sidebar_pins:null}
  });
  w.close();
}
console.log('PASS editor startup retry and changed fields only');
