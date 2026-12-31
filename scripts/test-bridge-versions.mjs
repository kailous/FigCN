import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const pack = JSON.parse(JSON.parse(readFileSync('docs/mcp-pack.json','utf8')).payload);
const elements = new Map();
let events,endpoint,message;
const window = {};
const document = {getElementById(id) {
  const item = {dataset:{},style:{},classList:{add(){},remove(){}},addEventListener(name,fn){this[name]=fn;}};
  elements.set(id,item);
  return item;
}};
class EventSource {
  constructor(url) { endpoint = new URL(url); events = {}; }
  addEventListener(name, fn) { events[name] = fn; }
}
let activation;
const env = {window,document,EventSource,AbortSignal,AbortController,setTimeout,clearTimeout,fetch:async(url,options)=>{
  if(url.endsWith('/activate')) activation=JSON.parse(options.body);
  return {ok:true};
},parent:{postMessage(m){message=m.pluginMessage;}}};
vm.runInNewContext(pack.ui.match(/<script>([\s\S]+?)<\/script>/)[1],env);
assert.equal(message.type,'request-meta');
window.onmessage({data:{pluginMessage:{type:'meta-update',bridgeVersion:pack.version,protocol:1}}});
assert.equal(endpoint.searchParams.get('bridge'),pack.version);
assert.equal(endpoint.searchParams.get('ui'),pack.version);
const label=()=>elements.get('statusLabel').textContent;
events.connected({data:'{}'});
assert.equal(label(),'版本不匹配');
events.connected({data:JSON.stringify({protocol:1,packVersion:pack.version})});
assert.equal(label(),'已连接');
const active = elements.get('activeFile');
assert.equal(active.hidden,true);
events.connected({data:JSON.stringify({protocol:1,packVersion:pack.version,clientId:'a',activationKey:'test'})});
const update=(count,active)=>events.active({data:JSON.stringify({count,active})});
update(1,true);
assert.equal(active.hidden,true);
update(2,false);
assert.equal(active.hidden,false);
await active.click();
assert.deepEqual(activation,{clientId:'a',activationKey:'test'});
update(2,true);
assert.ok(active.disabled && active.textContent.includes('当前为活跃文件'));
update(1,false);
assert.ok(!active.hidden && !active.disabled);
events.version({data:'9.9.9'});
assert.equal(active.hidden,true);
assert.equal(label(),'版本不匹配');
events.version({data:pack.version});
assert.equal(label(),'已连接');
events.command({data:JSON.stringify({tool:'figma_get_status',packVersion:pack.version,protocol:1})});
assert.equal(message.packVersion,pack.version);
assert.equal(message.protocol,1);
console.log('Bridge UI version handshake and live change passed');

const largeCommand = JSON.stringify({tool:'figma_set_image_fill',callId:'upload',args:{imageBase64:'ABCD'}});
events['command-part']({data:JSON.stringify({id:'upload',value:largeCommand.slice(0,20)})});
events.command({data:JSON.stringify({chunkId:'upload',tail:largeCommand.slice(20)})});
assert.equal(message.args.imageBase64,'ABCD');

for (const [reply, label] of [
  [async()=>({ok:true}), '有未完成项'],
  [async()=>({ok:false}), '回传失败'],
  [async()=>{throw Error('offline')}, '回传失败']
]) {
  env.fetch = reply;
  window.onmessage({data:{pluginMessage:{type:'mcp-result',ok:true,callId:'partial',tool:'figma_batch_set_text',data:{failedCount:1}}}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(elements.get('activityBox').innerHTML.split('act-meta')[1].includes(label));
}
