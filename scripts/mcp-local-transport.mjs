// Run only against a child process on a fresh loopback port, never the user's running Bridge.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

export async function startTransport(core, figma) {
  const pieces = new Map();
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const home = mkdtempSync(join(tmpdir(), 'figcn-mcp-test-'));
  const env = { ...process.env, HOME: home };
  const manage = (...args) => execFileSync(core, ['mcp-pack', ...args], { env, encoding:'utf8' });
  const previous = process.env.FIGCN_PREVIOUS_PACK;
  if (previous) {
    assert.equal(process.platform, 'darwin');
    const dir = join(home, '.figcn', 'plugin-bridge');
    mkdirSync(dir, {recursive:true});
    copyFileSync(previous, join(dir, 'mcp-pack.json'));
  }
  const child = spawn(core, ['serve', '--port', '0', '--mcp', '--mcp-port', String(port),
    '--ca-dir', join(home, 'ca'), '--cache-dir', join(home, 'cache')],
    { env: { ...process.env, HOME: home }, stdio: ['ignore','pipe','inherit'] });
  const controller = new AbortController();
  const cleanup = () => {
    controller.abort();
    child.kill();
    rmSync(home, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  const timeout = setTimeout(() => { throw Error('Local test timed out'); }, 30000);
  const lines = createInterface({ input: child.stdout });
  let ready = false;
  for await (const line of lines) {
    if (line.includes('MCP 服务已就绪') && line.includes(':' + port + '/mcp')) { ready = true; break; }
  }
  assert.ok(ready, 'isolated MCP server did not start');
  const base = 'http://127.0.0.1:' + port;
  let session='test-session';
  const post = async (path, data) => (await fetch(base + path, {method: 'POST',
    headers: {'Content-Type':'application/json','Mcp-Session-Id':session}, body: JSON.stringify(data)})).json();
  let id = 0, readOnly = false;
  async function rpc(method, params) {
    const requestId = ++id;
    const response = await post('/mcp', { jsonrpc: '2.0', id: requestId, method, params });
    assert.equal(response.id, requestId);
    assert.ok(response.result, JSON.stringify(response.error));
    return response.result;
  }
  const call = async (name, args = {}, ro = false) => {
    readOnly = ro;
    const result = await rpc('tools/call', { name: 'figma_' + name, arguments: args });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  await rpc('initialize', {});
  const catalog = async () => (await rpc('tools/list', {})).tools;
  if (previous) {
    const events = await fetch(base+'/mcp',{signal:AbortSignal.timeout(9000)});
    const changes = events.body.pipeThrough(new TextDecoderStream()).getReader();
    const before = await catalog();
    assert.match(manage('check','docs/mcp-version.json'), /可更新/);
    manage('install','docs/mcp-pack.json');
    let event = '';
    while (!event.includes('notifications/tools/list_changed')) {
      const part = await changes.read();
      assert.ok(!part.done);
      event += part.value;
    }
    await changes.cancel();
    const after = await catalog();
    assert.notDeepEqual(before, after);
    assert.throws(() => manage('install',previous));
    manage('rollback');
    assert.deepEqual(await catalog(),before);
    manage('install','docs/mcp-pack.json');
    assert.deepEqual(await catalog(),after);
    console.log('Live install, downgrade rejection and rollback passed');
  }
  const tools = await catalog();
  assert.equal(new Set(tools.map(t => t.name)).size, tools.length);
  const status = await call('get_status');
  assert.equal(status.connected, false);
  await assert.rejects(call('get_components'), /Bridge/);
  const version = status.packVersion;
  for (const suffix of ['', '?bridge=0.0.1&ui=0.0.1&protocol=1', '?bridge='+version+'&ui=legacy&protocol=1', '?bridge='+version+'&ui='+version+'&protocol=2']) {
    const invalid = await fetch(base + '/bridge/events'+suffix);
    assert.equal((await call('get_status')).connected,false);
    await assert.rejects(call('update_node', {nodeId:'invalid'}), /Bridge/);
    await invalid.body.cancel();
    for (let i=0;i<100;i++) {
      if ((await (await fetch(base+'/health')).json()).bridgeClients === 0) break;
      await new Promise(resolve => setTimeout(resolve,10));
    }
  }
  const stream = await fetch(base + '/bridge/events?bridge='+version+'&ui='+version+'&protocol=1', {signal: controller.signal});
  figma.ui.postMessage = msg => {
    if (msg.type === 'mcp-result') return post('/bridge/result', msg);
  };
  let firstInfo, secondInfo, firstState, secondState;
  const pump = (async () => {
    let buffer = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      while (buffer.includes('\n\n')) {
        const end = buffer.indexOf('\n\n');
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (event.startsWith('event: connected')) firstInfo = JSON.parse(event.split('data: ')[1]);
        if (event.startsWith('event: active')) firstState = JSON.parse(event.split('data: ')[1]);
        if (event.startsWith('event: command-part')) {
          const {id,value} = JSON.parse(event.slice(event.indexOf('data: ') + 6));
          pieces.set(id,(pieces.get(id) || '') + value);
        } else if (event.startsWith('event: command')) {
          let cmd = JSON.parse(event.slice(event.indexOf('data: ') + 6));
          if (cmd.chunkId) {
            const prefix = pieces.get(cmd.chunkId);
            pieces.delete(cmd.chunkId);
            cmd = JSON.parse(prefix + cmd.tail);
          }
          await figma.ui.onmessage({ ...cmd, type: 'mcp-command', readOnly });
        }
      }
    }
  })().catch(e => { if (!controller.signal.aborted) throw e; });
  const primary = await call('get_status');
  assert.ok(primary.capabilities.includes('components'));
  assert.equal(tools.length,67);
  const schema=(list,name)=>list.find(t=>t.name==='figma_'+name).inputSchema.properties;
  assert.ok(schema(tools,'import_images').folder && schema(tools,'set_image_fill').filePath);
  const browserRPC=async(method,params)=>(await fetch(base+'/mcp',{method:'POST',
    headers:{'Content-Type':'application/json',Origin:'https://example.org'},
    body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})})).json();
  const browserTools=(await browserRPC('tools/list',{})).result.tools;
  assert.ok(!schema(browserTools,'import_images').folder && !schema(browserTools,'set_image_fill').filePath);
  for (const name of ['batch_export','export_video','get_image_source']) {
    assert.ok(!schema(browserTools,name).output);
    assert.ok((await browserRPC('tools/call',{name:'figma_'+name,arguments:{output:'file'}})).error);
  }
  for (const name of ['figma_set_image_fill','figma_list_files','figma_switch_file']) {
    assert.ok(tools.some(tool => tool.name === name), name);
  }
  assert.ok(tools.find(t=>t.name==='figma_export_image').inputSchema.properties.output.enum.includes('file'));
  assert.ok(primary.bridgeId && tools.filter(t=>t.name!=="figma_list_files").every(t => t.inputSchema.properties.bridgeId.type === 'string'));
  // Same file name, different page. Calls must stay pinned to the selected connection.
  const other = new AbortController();
  const second = await fetch(base + '/bridge/events?bridge='+version+'&ui='+version+'&protocol=1', {signal:other.signal});
  let secondName=primary.fileName;
  const writes = [];
  const serveSecond = (async () => {
    const lines = createInterface({input: (await import('node:stream')).Readable.fromWeb(second.body)});
    for await (const line of lines) {
      if (!line.startsWith('data: {')) continue;
      const cmd = JSON.parse(line.slice(6));
      if (cmd.clientId) secondInfo = cmd;
      if ('active' in cmd) secondState = cmd;
      if (!cmd.callId) continue;
      assert.ok(!('bridgeId' in cmd.args));
      if (cmd.tool !== 'figma_get_status') writes.push(cmd.args.nodeId);
      await post('/bridge/result', {callId:cmd.callId,ok:true,data:{
        connected:true, fileName:secondName, pageName:'Second',bridgeVersion:version,
        readOnly:false,selectionCount:2
      }});
    }
  })().catch(e => { if (!other.signal.aborted) throw e; });
  const health = async () => (await fetch(base+'/health')).json();
  assert.equal((await health()).bridgeConnected,true);
  assert.equal((await health()).activeBridgeId,null);
  const prompt=await rpc('tools/call',{name:'figma_update_node',arguments:{nodeId:'ambiguous'}});
  assert.ok(prompt.isError);
  assert.equal(prompt.structuredContent.code,'FIGCN_FILE_SELECTION_REQUIRED');
  assert.equal(prompt.structuredContent.files.length,2);
  await assert.rejects(call('get_selection'),/询问用户/);
  assert.deepEqual(writes,[]);
  const listing=await call('list_files');
  const target=listing.files.find(b=>b.pageName==='Second');
  assert.ok(!firstState.active && !secondState.active);
  assert.equal((await call('switch_file',{bridgeId:prompt.structuredContent.files[1].bridgeId})).bridgeId,prompt.structuredContent.files[1].bridgeId);
  await call('switch_file',{bridgeId:primary.bridgeId});
  session='other-session';
  await assert.rejects(call('get_selection'),/询问用户/);
  await assert.rejects(call('get_selection',{bridgeId:primary.bridgeId}),/询问用户/);
  await call('switch_file',{bridgeId:primary.bridgeId});
  const simultaneous = [call('get_selection',{bridgeId:primary.bridgeId})];
  session='test-session';
  simultaneous.push(call('get_selection',{bridgeId:primary.bridgeId}),call('get_selection'));
  await Promise.all(simultaneous);
  await assert.rejects(call('switch_file',{fileName:primary.fileName}),/匹配多个/);
  await assert.rejects(call('switch_file',{fileUrl:'https://example.org/design/SecretR2'}),/有效/);
  await assert.rejects(call('switch_file',{fileUrl:'https://figma.com/design/Unknown/Filename'}),/链接标题/);
  await assert.rejects(call('switch_file',{fileName:'R1',bridgeId:target.bridgeId}),/之一/);
  assert.equal((await health()).activeBridgeId,primary.bridgeId);
  secondName=primary.fileName+'-R2';
  assert.equal((await call('switch_file',{fileName:'r2'})).bridgeId,target.bridgeId);
  assert.equal((await call('switch_file',{fileName:primary.fileName})).bridgeId,primary.bridgeId);
  session='other-session';
  await assert.rejects(call('update_node',{bridgeId:primary.bridgeId}),/询问用户/);
  session='test-session';
  await assert.rejects(call('switch_file',{fileName:'Fixt'}),/匹配多个/);
  const linkResult=await rpc('tools/call',{name:'figma_switch_file',arguments:{fileUrl:'https://www.figma.com/design/SecretR2/Fixture-R2?node-id=1-2'}});
  assert.ok(linkResult.isError);
  assert.equal(JSON.parse(linkResult.content[0].text).suggested[0].bridgeId,target.bridgeId);
  assert.equal((await health()).activeBridgeId,primary.bridgeId);
  const third=await fetch(base+'/bridge/events?bridge='+version+'&ui='+version+'&protocol=1');
  assert.equal((await health()).activeBridgeId,primary.bridgeId);
  const notice=await rpc('tools/call',{name:'figma_get_selection',arguments:{}});
  assert.match(notice.content[1].text,/新增/);
  await third.body.cancel();
  for(let i=0;i<100 && (await health()).bridgeClients!==2;i++) await new Promise(r=>setTimeout(r,10));
  assert.equal((await call('switch_file',{bridgeId:primary.bridgeId})).bridgeId,primary.bridgeId);
  await call('list_files');
  assert.ok(firstState.active && !secondState.active);
  await assert.rejects(call('update_node',{bridgeId:target.bridgeId}),/活跃文件/);
  assert.equal((await post('/bridge/activate',{clientId:secondInfo.clientId,activationKey:firstInfo.activationKey})).ok,false);
  assert.ok((await post('/bridge/activate',secondInfo)).ok);
  assert.equal((await health()).activeBridgeId,target.bridgeId);
  assert.equal((await call('get_status')).activeBridgeId,target.bridgeId);
  assert.ok(!firstState.active && secondState.active);
  await assert.rejects(call('update_node',{bridgeId:primary.bridgeId}),/活跃文件/);
  await call('update_node',{nodeId:'default'});
  await assert.rejects(call('update_node',{bridgeId:null}),/bridgeId/);
  await call('update_node',{bridgeId:target.bridgeId,nodeId:'target'});
  assert.deepEqual(writes,['default','target']);
  other.abort();
  await serveSecond;
  for(let i=0;i<100 && (await health()).bridgeClients!==1;i++) await new Promise(r=>setTimeout(r,10));
  assert.equal((await health()).bridgeClients,1);
  await assert.rejects(call('update_node',{bridgeId:target.bridgeId,nodeId:'stale'}),/断开/);
  await assert.rejects(call('update_node',{nodeId:'no-fallback'}),/询问用户/);
  assert.equal((await post('/bridge/activate',secondInfo)).ok,false);
  assert.ok((await post('/bridge/activate',firstInfo)).ok);
  assert.equal((await call('get_status')).active,true);
  console.log('Multi-Bridge discovery, scoped write and stale target rejection passed');
  return { call, home, async close() {
    clearTimeout(timeout);
    process.off('exit', cleanup);
    cleanup();
    await pump;
    console.log('Local release HTTP + Bridge SSE passed, ' + tools.length + ' tools, ' + id + ' RPC calls');
  }};
}
