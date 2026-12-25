const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const js = readFileSync(join(__dirname, '../src/enhance.js'), 'utf8');

test('sidebar reads installed and local plugins without calling unknown exports', () => {
  const source = js.slice(js.indexOf('    function extractCommands('), js.lastIndexOf('    function getPinnedIds('));
  let calls = 0;
  const internals = {
    realStore: { getState: () => ({ installedPluginVersions: { plugins: { a: { name: 'A' } } } }) },
    localMod: { unknown: () => { calls++; } },
    localAtomMod: { plugins: {} }, localAtomProp: 'plugins',
    jotaiStores: [{ get: () => new Map([['b', { manifest: { name: 'B' } }]]) }],
  };
  const collect = new Function('getFigmaInternals', source + '\nreturn collectPlugins;')(() => internals);
  assert.deepEqual(collect().map(p => p.id), ['local:b', 'a']);
  assert.equal(calls, 0);
});

test('sidebar mounts at load before the plugin scan', () => {
  const source = js.slice(js.indexOf('    // load 后立即挂载'), js.indexOf('    let lastPath', js.indexOf('    // load 后立即挂载')));
  const calls = [];
  let frame, task;
  require('node:vm').runInNewContext(source, {
    isEditorPage: () => true,
    renderSidebar: plugins => calls.push(plugins.length),
    requestAnimationFrame: fn => { frame = fn; },
    setTimeout: fn => { task = fn; },
    getFigmaInternals: () => calls.push('scan'),
    attachStoreSubscription() {},
    syncSidebarIfHydrated: () => calls.push('sync'),
    refreshToolsPanelPinButtons() {},
  });
  assert.deepEqual(calls, [0]);
  frame();
  assert.deepEqual(calls, [0]);
  task();
  assert.deepEqual(calls, [0, 'scan', 'sync']);
});
