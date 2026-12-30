import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const nodes = new Map();
const page = { type: 'PAGE', id: 'page', children: [], selection: [],
  appendChild(node) { node.parent = this; nodes.set(node.id, node); },
  findAllWithCriteria({types}) { return this.children.filter(n => types.includes(n.type)); } };
const solid = { type: 'SOLID', color: { r: 1, g: 0, b: 0 } };
const text = { type: 'TEXT', name: 'Price', id: 't', characters: '12元', fills: Symbol(),
  getStyledTextSegments: () => [{ start: 0, end: 3, fills: [solid], fontName: { family: 'A', style: 'Bold' }, fontSize: 12 }] };
const frame = { type: 'FRAME', name: 'Card', id: 'f', children: [text], fills: [solid], width: 90,
  setBoundVariable(field, v) { this.boundVariables = { [field]: v }; },
  setExplicitVariableModeForCollection(c,m) { this.explicitVariableModes = { [c.id]: m }; },
  clearExplicitVariableModeForCollection(c) { delete this.explicitVariableModes[c.id]; } };
const main = { id: 'c', name: 'Button', type: 'COMPONENT', key: 'key', componentPropertyDefinitions: {},
  createInstance: () => ({ type: 'INSTANCE', id: 'i', main, getMainComponentAsync() { return this.main; },
    componentProperties: { Size: { value: 'S' } }, setProperties(p) { this.componentProperties.Size.value = p.Size; },
    swapComponent(c) { this.main = c; } }) };
const set = { id: 's', name: 'Buttons', type: 'COMPONENT_SET', defaultVariant: main, children: [main] };
page.children.push(frame, set, main);
page.selection.push(frame, text);
for (const node of [frame, text, main, set]) page.appendChild(node);
text.parent = frame;
main.parent = set;
const vars = new Map();
let collection, zoom, loaded;
const api = {
  createVariableCollection(name) {
    collection = { id: 'a', name, modes: [{ modeId: 'day' }], defaultModeId: 'day',
      addMode(name) { this.modes.push({ modeId: name }); return name; } };
    return collection;
  },
  createVariable(name, c, resolvedType) {
    const v = { id: name, name, resolvedType, variableCollectionId: c.id, valuesByMode: {},
      setValueForMode(mode, value) { if (mode === 'fail') throw Error('denied'); this.valuesByMode[mode] = value; },
      remove() { vars.delete(name); } };
    vars.set(name, v);
    return v;
  },
  getLocalVariablesAsync: async () => Array.from(vars.values()),
  getLocalVariableCollectionsAsync: async () => [collection],
  getVariableByIdAsync: async id => vars.get(id),
  getVariableCollectionByIdAsync: async id => id === 'a' && collection,
  importVariableByKeyAsync: async key => vars.get(key),
  createVariableAlias: v => ({ type: 'VARIABLE_ALIAS', id: v.id }),
  setBoundVariableForPaint: (p, field, v) => ({ ...p, binding: v && v.id }),
};
const figma = { mixed: text.fills, showUI() {}, on() {}, ui: { postMessage() {} },
  root: { name:'Fixture', children: [page] }, currentPage: page, variables: api,
  teamLibrary: { getAvailableLibraryVariableCollectionsAsync: async () => [{ name: 'Design', key: 'lib' }],
    getVariablesInLibraryCollectionAsync: async key => [{ name: key, key: 'Red' }] },
  getNodeByIdAsync: async id => nodes.get(id), loadAllPagesAsync: async () => { loaded = true; },
  importComponentByKeyAsync: async () => main, importComponentSetByKeyAsync: async () => set,
  viewport: { center: { x: 1, y: 2 }, scrollAndZoomIntoView: n => { zoom = n; } } };
const ctx = vm.createContext({ figma, __html__: '' });
const bundle = process.argv[2];
const bridge = bundle ? bundle + '/Contents/Resources/plugin-bridge/code.js' : new URL('../mcp/plugin-bridge/code.js', import.meta.url);
vm.runInContext(readFileSync(bridge, 'utf8'), ctx);
const transport = bundle && await (await import('./mcp-local-transport.mjs')).startTransport(bundle + '/Contents/MacOS/figcn-core', figma);
const call = transport ? transport.call : (name, args = {}, ro = false) => ctx.executeTool('figma_' + name, args, ro);
for (const name of ['set_image_fill','select_nodes','batch_rename','import_asset','edit_instance','edit_variable','bind_variable','set_variable_mode']) {
  await assert.rejects(call(name, { dryRun: false, ...(name === 'set_image_fill' ? {imageBase64:'AAAA'} : {}) }, true), /只读/);
}
const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
figma.base64Decode = data => new Uint8Array(Buffer.from(data, 'base64'));
figma.createImage = bytes => {
  assert.equal(Buffer.from(bytes).toString('base64'), pngData);
  return { hash: 'fixture' };
};
const imageArgs = { nodeId: 'f', imageBase64: pngData };
await assert.rejects(call('set_image_fill', { ...imageArgs, nodeId: 'c' }), /不支持填充/);
await assert.rejects(call('set_image_fill', { ...imageArgs, scaleMode: 'INVALID' }), /scaleMode/);
for (const imageBase64 of ['????', 'AAAA', ...(transport ? [] : ['A'.repeat(22369628)])]) {
  await assert.rejects(call('set_image_fill', { ...imageArgs, imageBase64 }), /PNG/);
}
assert.equal(frame.fills[0], solid);
assert.equal((await call('set_image_fill', imageArgs)).scaleMode, 'FIT');
await call('set_image_fill', { ...imageArgs, imageBase64: 'data:image/png;base64,' + pngData, scaleMode: 'FILL' });
assert.equal(frame.fills[0].type, 'IMAGE');
assert.equal(frame.fills[0].imageHash, 'fixture');
assert.equal(frame.fills[0].scaleMode, 'FILL');
frame.fills = [solid];
assert.equal((await call('find_nodes', { text: '元', color: '#ff0000' }, true)).total, 1);
assert.equal((await call('audit_styles')).items[0].count, 2);
assert.equal((await call('get_text_runs', { nodeId: 't' })).items[0].fontSize, 12);
await assert.rejects(call('find_nodes', { limit: -1 }));
const updates = [{ nodeId: 'f', name: 'New', expectedName: 'Card' }];
await call('batch_rename', { updates }, true);
assert.equal(frame.name, 'Card');
await call('batch_rename', { updates, dryRun: false });
assert.equal(frame.name, 'New');
assert.equal((await call('batch_rename', { updates, dryRun: false })).failed.length, 1);
await call('select_nodes', { nodeIds: ['t'] });
assert.equal(zoom[0], text);
await assert.rejects(call('select_nodes', { nodeIds: ['f','bad'] }));
assert.equal(page.selection[0], text);
assert.equal((await call('get_components', { allPages: true, limit: 1 })).nextOffset, 1);
assert.ok(loaded);
for (const kind of ['COMPONENT', 'COMPONENT_SET']) assert.equal((await call('import_asset', { kind, key: 'key' })).type, kind);
await call('edit_instance', { action: 'create', componentId: 's' });
await call('edit_instance', { action: 'swap', componentId: 'c', instanceId: 'i' });
await call('edit_instance', { action: 'set', instanceId: 'i', properties: { Size: 'L' } });
assert.equal((await call('get_components', { nodeId: 'i' })).properties.Size.value, 'L');
await assert.rejects(call('edit_instance', { action: 'set', instanceId: 'i', properties: { Unknown: true } }));
assert.equal((await call('get_library_variables')).items[0].key, 'lib');
assert.equal((await call('get_library_variables', { collectionKey: 'lib' })).items[0].key, 'Red');
const edit = (action, args) => call('edit_variable', {
  action, ...(['create','addMode'].includes(action) ? { collectionId: 'a' } : {}), ...args,
});
await assert.rejects(edit('set', { collectionId: 'a', variableId: 'Red', value: 'oops' }), /参数/);
await assert.rejects(call('edit_instance', { action: 'create', componentId: 'c', properties: {} }), /参数/);
await edit('createCollection', { name: 'Theme' });
await edit('addMode', { name: 'dark' });
for (const [resolvedType, name, value] of [['COLOR','Red','#FF0000'],['FLOAT','Gap',0],['STRING','Title',''],['BOOLEAN','Show',false]]) {
  await edit('create', { resolvedType, name, value });
}
await edit('set', { variableId: 'Red', modeId: 'dark', value: '#FF000080' });
assert.equal(vars.get('Red').valuesByMode.dark.a, 128/255);
await edit('create', { name: 'Brand', resolvedType: 'COLOR', aliasId: 'Red' });
assert.equal(vars.get('Brand').valuesByMode.day.id, 'Red');
await assert.rejects(edit('set', { variableId: 'Gap', aliasId: 'Red' }));
await assert.rejects(edit('set', { variableId: 'Gap', modeId: 'bad', value: 3 }));
await edit('addMode', { name: 'fail' });
await assert.rejects(edit('create', { name: 'Bad', modeId: 'fail', value: 1, resolvedType: 'FLOAT' }));
assert.ok(!vars.has('Bad'));
assert.equal((await call('get_variables', { limit: 1 })).nextOffset, 1);
assert.equal((await call('import_asset', { kind: 'VARIABLE', key: 'Red' })).id, 'Red');
const bind = args => call('bind_variable', { nodeId: 'f', field: 'fills', ...args });
await bind({ variableId: 'Red' });
assert.equal(frame.fills[0].binding, 'Red');
await bind({ unbind: true });
assert.equal(frame.fills[0].binding, null);
await bind({ field: 'width', variableId: 'Gap' });
assert.equal(frame.boundVariables.width.id, 'Gap');
await assert.rejects(bind({ variableId: 'Gap' }));
const mode = args => call('set_variable_mode', { nodeId: 'f', collectionId: 'a', ...args });
await mode({ modeId: 'dark' });
assert.equal(frame.explicitVariableModes.a, 'dark');
await mode({ inherit: true });
assert.equal(frame.explicitVariableModes.a, undefined);
frame.strokes = [solid];
frame.effects = [];
const updateStyle = args => call('update_node', { nodeId:'f', ...args });
await assert.rejects(updateStyle({ strokeOpacity: 2 }));
await updateStyle({ strokeColor:'#FFFFFF', strokeOpacity:0.1, linearGradient:['#111111','#222222'],
  layerBlur:3, shadow:{x:0,y:4,radius:8,color:'#00000040'} });
assert.equal(frame.strokes[0].opacity,0.1);
assert.equal(frame.strokes[0].color.b,1);
assert.equal(frame.effects.length,2);
assert.equal(frame.fills[0].gradientStops.length,2);
await assert.rejects(updateStyle({ layerBlur: 3 }));
const large = Array.from({length:2046},(_,i)=>({type:'FRAME',name:'图层'+i,id:'x'+i,parent:frame}));
frame.children = large;
const first = await call('get_page_structure',{limit:1});
assert.equal(first.nextOffset,1);
assert.ok(first.children[0].nextOffset > 0);
assert.equal(first.children[0].nextOffset,first.children[0].children.length);
const ids = [];
let offset = 0;
do {
  const part = await call('get_page_structure',{nodeId:'f',depth:0,limit:200,offset});
  assert.equal(part.total,2046);
  ids.push(...part.children.map(n=>n.id));
  offset = part.nextOffset;
} while (offset !== null);
assert.deepEqual(ids,large.map(n=>n.id));
await assert.rejects(call('get_page_structure',{limit:201}));
await assert.rejects(call('get_page_structure',{nodeId:'t'}));
await assert.rejects(call('get_page_structure',{depth:-1}));
frame.children = [text];
const png = Buffer.from(pngData,'base64');
const svg = Buffer.from('<svg><text>中文</text></svg>');
frame.exportAsync = async ({format}) => format==='SVG' ? svg : png;
assert.equal((await call('export_image',{nodeId:'f',format:'SVG'})).svg,svg.toString());
if (transport) {
  for (const format of ['PNG','SVG']) {
    const file = await call('export_image',{nodeId:'f',format,output:'file'});
    assert.ok(file.path.startsWith(transport.home+'/.figcn/exports/'));
    assert.deepEqual(readFileSync(file.path),format==='PNG'?png:svg);
    assert.equal(file.bytes,readFileSync(file.path).length);
    assert.ok(!file.base64 && !file.svg);
  }
  await assert.rejects(call('export_image',{nodeId:'f',output:'custom'}));
}
if (transport) {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const staging = transport.home + '/.figcn/imports/flags';
  mkdirSync(staging, {recursive:true});
  writeFileSync(staging + '/Card.png', png);
  await assert.rejects(call('set_image_fill', {nodeId:'f', filePath:'../file.png'}));
  await assert.rejects(call('set_image_fill', {nodeId:'f', filePath:'flags/Card.png'},true), /只读/);
  await call('set_image_fill', {nodeId:'f', filePath:'flags/Card.png'});
  figma.base64Encode = bytes => Buffer.from(bytes).toString('base64');
  figma.getImageByHash = () => ({ getBytesAsync:async () => png, getSizeAsync:async () => ({width:1,height:1}) });
  const original = await call('get_image_source',{nodeId:'f',output:'file'});
  assert.deepEqual(readFileSync(original.path),png);
  page.findAll = fn => [frame].filter(fn);
  frame.name = 'Card';
  const replacement = await call('replace_images', {folder:'flags'});
  assert.equal(replacement.results[0].nodeId,'f');
  frame.timelines = [{id:'demo',duration:1}];
  const exportAsync = frame.exportAsync;
  frame.exportAsync = async () => Buffer.from('0000ftypisom');
  const movie = await call('export_video',{nodeId:'f',output:'file'});
  assert.ok(movie.path.endsWith('.mp4'));
  assert.equal(readFileSync(movie.path,'utf8'),'0000ftypisom');
  frame.exportAsync = exportAsync;
  const files = await call('batch_export',{nodeIds:['f','missing'],output:'file'});
  assert.equal(files.failed,1);
  assert.deepEqual(readFileSync(files.results[0].path), png);
  const preview = await call('batch_operations',{operations:[{action:'update_node',args:{nodeId:'f',name:'分块'.repeat(190000)}}]}, true);
  assert.equal(preview.dryRun,true);
  assert.equal(frame.name,'Card');
  await assert.rejects(call('batch_operations',{operations:[{action:'delete_nodes',args:{dryRun:false}}],dryRun:false}));
}

frame.exportAsync = async () => Buffer.from('<svg>'+' '.repeat(60000)+'</svg>');
if (transport) {
  const big = await call('export_image',{nodeId:'f',format:'SVG',output:'file'});
  assert.equal(big.bytes,60011);
}
frame.exportAsync = async () => Buffer.alloc(48001);
await assert.rejects(call('export_image',{nodeId:'f',format:'SVG'}),/output=file/);
if (transport) await assert.rejects(call('export_image',{nodeId:'f',output:'file'}),/格式无效/);
api.importVariableByKeyAsync = async () => { throw Error('unpublished'); };
await assert.rejects(call('import_asset',{kind:'VARIABLE',key:'collection'}),/集合 key/);
let undoPoints = 0;
figma.commitUndo = () => undoPoints++;
for (const name of ['delete_nodes','delete_variable','delete_variable_collection']) {
  await assert.rejects(call(name,{dryRun:false},true),/只读/);
}
const fixture = (id,parent=page) => {
  const node = {id,name:id,type:'FRAME',children:[],parent,remove(){
    this.removed = true;
    nodes.delete(id);
  }};
  nodes.set(id,node);
  return node;
};
const group = fixture('group');
group.children.push(fixture('child',group));
const deletion = {nodeIds:['child','group','group']};
const preview = await call('delete_nodes',deletion,true);
assert.equal(preview.impact.nodeCountIncludingDescendants,2);
assert.equal(preview.items.length,1);
assert.equal(preview.dryRun,true);
await assert.rejects(call('delete_nodes',{...deletion,dryRun:'false'}),/布尔/);
await assert.rejects(call('delete_nodes',{...deletion,dryRun:false,expectedName:'old'}),/名称/);
await assert.rejects(call('delete_nodes',{nodeIds:['group','missing'],dryRun:false}));
group.locked = true;
await assert.rejects(call('delete_nodes',{...deletion,dryRun:false}),/锁定/);
group.locked = false;
fixture('foreign',{type:'PAGE',id:'another'});
await assert.rejects(call('delete_nodes',{nodeIds:['foreign'],dryRun:false}),/当前页/);
assert.equal(undoPoints,0);
assert.ok(nodes.has('group'));
assert.equal((await call('delete_nodes',{...deletion,expectedName:'group',dryRun:false})).deleted.join(),'group');
assert.equal(undoPoints,2);
fixture('ok');
fixture('denied').remove = () => {throw Error('denied');};
fixture('later');
const partial = await call('delete_nodes',{nodeIds:['ok','denied','later'],dryRun:false});
assert.equal(partial.deleted.join(),'ok');
assert.equal(partial.failed[0].id,'denied');
assert.equal(partial.skipped.join(),'later');
assert.ok(nodes.has('later'));
assert.equal(undoPoints,4);
const variable = api.createVariable('temporary',collection,'COLOR');
variable.remote = true;
await assert.rejects(call('delete_variable',{variableId:variable.id,dryRun:false}),/远程/);
variable.remote = false;
assert.equal((await call('delete_variable',{variableId:variable.id})).impact.variableCount,1);
assert.ok(vars.has(variable.id));
await call('delete_variable',{variableId:variable.id,dryRun:false});
assert.ok(!vars.has(variable.id));
collection.variableIds = [...vars.keys()];
collection.remove = () => { vars.clear(); collection = null; };
const count = vars.size;
assert.ok(count > 0);
assert.equal((await call('delete_variable_collection',{collectionId:'a'})).impact.variableCount,count);
assert.equal(vars.size,count);
await call('delete_variable_collection',{collectionId:'a',dryRun:false});
assert.equal(vars.size,0);
assert.equal(undoPoints,8);
console.log('Design MCP tests passed');
await transport?.close();
