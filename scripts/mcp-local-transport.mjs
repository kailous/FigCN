// Run only against a child process on a fresh loopback port, never the user's running Bridge.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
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
  const tools = (await rpc('tools/list', {})).tools;
  assert.equal(new Set(tools.map(t => t.name)).size, 23);
  assert.equal((await call('get_status')).connected, false);
  await assert.rejects(call('get_components'), /Bridge/);
  const stream = await fetch(base + '/bridge/events', {signal: controller.signal});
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
    console.log('Local release HTTP + Bridge SSE passed, 23 tools, ' + id + ' RPC calls');
  }};
}
