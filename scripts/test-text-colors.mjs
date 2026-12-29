import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const writes = [];
let loads = 0;
const mixed = Symbol();
const solid = { type: 'SOLID', color: { r: 177/255, g: 31/255, b: 34/255 }, opacity: 0.6 };
const text = '😀价12.３元'.repeat(77) + '9';
const node = {
  id: '1', type: 'TEXT', characters: text + '4', fills: mixed,
  getRangeAllFontNames: () => [{ family: 'Test', style: 'Regular' }],
  getStyledTextSegments: () => [
    { start: 0, end: text.length, characters: text, fills: [solid] },
    { start: text.length, end: text.length + 1, characters: '4', fills: [solid], fillStyleId: 'linked' },
  ],
  setRangeFills(start, end, [paint]) {
    assert.ok(loads);
    writes.push({ start, end, paint });
  },
};
const figma = {
  mixed, root: { name: 'Fixture' }, currentPage: { id: 'p', name: 'Page', selection: [] }, showUI() {}, on() {}, ui: { postMessage() {} },
  getNodeByIdAsync: async id => id === '1' ? node : null,
  loadFontAsync: async () => { loads++; },
};
const context = vm.createContext({ figma, __html__: '' });
const bundle = process.argv[2];
const bridge = bundle ? bundle + '/Contents/Resources/plugin-bridge/code.js' : new URL('../mcp/plugin-bridge/code.js', import.meta.url);
vm.runInContext(readFileSync(bridge, 'utf8'), context);
const transport = bundle && await (await import('./mcp-local-transport.mjs')).startTransport(bundle + '/Contents/MacOS/figcn-core', figma);
const call = transport ? transport.call : (name, args, ro) => context.executeTool('figma_' + name, args, ro);
const batch = (args, readOnly = false) => call('replace_text_color', {
  nodeIds: ['1', '1', 'missing'], from: '#b11f22', to: '#FB530B', digitsOnly: true, ...args,
}, readOnly);
const preview = await batch({}, true);
assert.equal(preview.matched, 155);
assert.equal(preview.skippedSegments, 1);
assert.equal(preview.failed.length, 1);
assert.equal(loads, 0);
await assert.rejects(batch({ dryRun: false }, true), /只读/);
await assert.rejects(batch({ digitsOnly: 'true' }), /布尔/);
assert.equal(writes.length, 0);
assert.equal((await batch({ dryRun: false })).applied, 155);
assert.equal(writes.length, 155);
assert.ok(writes.every(({ start, end, paint }) => /^[0-9０-９]+$/.test(text.slice(start, end)) &&
  paint.opacity === 0.6 && context.rgbToHex(paint.color) === '#FB530B'));
const update = rangeFills => call('update_node', { nodeId: '1', rangeFills }, false);
const range = { start: 3, end: 5, fill: '#FB530B' };
await assert.rejects(update([range, range]), /重叠/);
await assert.rejects(update([range, { ...range, start: 1 }]), /UTF-16/);
assert.equal(writes.length, 155);
assert.equal((await update([range])).text.rangeFills[0].fills[0], '#B11F22 (60%)');
assert.equal(writes.length, 156);
figma.loadFontAsync = async () => { throw Error('missing font'); };
assert.match((await batch({ dryRun: false })).failed[0].error, /missing font/);
assert.equal(writes.length, 156);
console.log('Text color tests passed');
await transport?.close();
