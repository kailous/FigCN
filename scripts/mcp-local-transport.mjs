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
  const post = async (path, data) => (await fetch(base + path, {method: 'POST',
    headers: {'Content-Type':'application/json'}, body: JSON.stringify(data)})).json();
  let id = 0, readOnly = false;
  async function rpc(method, params) {
    const response = await post('/mcp', { jsonrpc: '2.0', id: ++id, method, params });
    assert.equal(response.id, id);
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
  const pump = (async () => {
    let buffer = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      while (buffer.includes('\n\n')) {
        const end = buffer.indexOf('\n\n');
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (event.startsWith('event: command')) {
          const cmd = JSON.parse(event.split('data: ')[1]);
          await figma.ui.onmessage({ ...cmd, type: 'mcp-command', readOnly });
        }
      }
    }
  })().catch(e => { if (!controller.signal.aborted) throw e; });
  assert.ok((await call('get_status')).capabilities.includes('components'));
  return { call, async close() {
    clearTimeout(timeout);
    process.off('exit', cleanup);
    cleanup();
    await pump;
    console.log('Local release HTTP + Bridge SSE passed, ' + tools.length + ' tools, ' + id + ' RPC calls');
  }};
}
