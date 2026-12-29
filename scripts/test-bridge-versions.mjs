import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const pack = JSON.parse(JSON.parse(readFileSync('docs/mcp-pack.json','utf8')).payload);
const elements = new Map();
let events,endpoint,message;
const window = {};
const document = {getElementById(id) {
  const item = {style:{},classList:{add(){},remove(){}},addEventListener(){}};
  elements.set(id,item);
  return item;
}};
class EventSource {
  constructor(url) { endpoint = new URL(url); events = {}; }
  addEventListener(name, fn) { events[name] = fn; }
}
const env = {window,document,EventSource,fetch:async()=>({}),parent:{postMessage(m){message=m.pluginMessage;}}};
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
events.version({data:'9.9.9'});
assert.equal(label(),'版本不匹配');
events.version({data:pack.version});
assert.equal(label(),'已连接');
events.command({data:JSON.stringify({tool:'figma_get_status',packVersion:pack.version,protocol:1})});
assert.equal(message.packVersion,pack.version);
assert.equal(message.protocol,1);
console.log('Bridge UI version handshake and live change passed');
