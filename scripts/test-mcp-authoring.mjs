import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const pack = JSON.parse(JSON.parse(readFileSync('docs/mcp-pack.json','utf8')).payload);
const nodes = new Map();
const font = {family:'Inter',style:'Regular'};
let seq = 0, undo = 0;
function make(type, parent) {
  const data = new Map();
  const n = {type,id:String(++seq),name:type,children:[],fills:[],effects:[],strokes:[],visible:true,
    width:100,height:100,x:0,y:0,layoutMode:'NONE',itemSpacing:0,layoutSizingHorizontal:'FIXED',
    paddingTop:0,paddingRight:0,paddingBottom:0,paddingLeft:0,clipsContent:false,locked:false,
    isMask:false,rotation:0,relativeTransform:[[1,0,0],[0,1,0]],fontName:font,fontSize:14,
    resize(w,h){this.width=w;this.height=h;},
    appendChild(child){child.parent?.children.splice(child.parent.children.indexOf(child),1);child.parent=this;this.children.push(child);},
    remove(){this.removed=true;nodes.delete(this.id);this.parent.children.splice(this.parent.children.indexOf(this),1);},
    clone(){return make(type,this.parent);},getCSSAsync:async()=>({display:'flex'}),
    getStyledTextSegments(){return [];},setRangeFontSize(start,end,value){this.run={start,end,value};},
    setPluginData(k,v){data.set(k,v);},getPluginData(k){return data.get(k);},
    setReactionsAsync:async function(v){this.reactions=v;},
    findAll(cb){return this.children.filter(cb);},findAllWithCriteria({types}){return this.children.filter(n=>types.includes(n.type));},
    setFillStyleIdAsync:async function(id){this.fillStyleId=id;}
  };
  nodes.set(n.id,n);
  parent?.appendChild(n);
  return n;
}
const root=make('DOCUMENT');
const page=make('PAGE',root);
page.selection=[];
const makeScene=t=>()=>make(t,page);
const style={name:'Brand',id:'style',type:'PAINT',paints:[]};
const api={root,currentPage:page,ui:{postMessage(){}},showUI(){},on(){},mixed:Symbol(),viewport:{center:{x:0,y:0},scrollAndZoomIntoView(){}},
  getNodeByIdAsync:async id=>nodes.get(id),createFrame:makeScene('FRAME'),createRectangle:makeScene('RECTANGLE'),
  createVector:makeScene('VECTOR'),createNodeFromSvg:makeScene('FRAME'),createText:makeScene('TEXT'),
  loadFontAsync:async f=>{if(f.family==='missing')throw Error('missing font');},
  listAvailableFontsAsync:async()=>[{fontName:font}], commitUndo(){undo++;},
  createComponentFromNode(n){n.type='COMPONENT';n.addComponentProperty=name=>name;return n;},
  combineAsVariants:makeScene('COMPONENT_SET'),group:makeScene('GROUP'),ungroup:n=>n.children,union:makeScene('BOOLEAN_OPERATION'),
  saveVersionHistoryAsync:async title=>({id:title}),createPage:()=>make('PAGE',root),
  getStyleByIdAsync:async()=>style,createPaintStyle:()=>style,
  getLocalPaintStylesAsync:async()=>[style],getLocalGridStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],getLocalEffectStylesAsync:async()=>[],
  variables:{getLocalVariablesAsync:async()=>[]},base64Decode:s=>new Uint8Array(Buffer.from(s,'base64')),
  createImage:()=>({hash:'image'}),getImageByHash:()=>({getSizeAsync:async()=>({width:20,height:10})}),
  createShapeWithText:()=>Object.assign(make('SHAPE_WITH_TEXT',page),{text:{fontName:font}}),
  createConnector:()=>Object.assign(make('CONNECTOR',page),{text:{fontName:font}})
};
const ctx=vm.createContext({figma:api,__html__:''});
const source = readFileSync('mcp/plugin-bridge/code.js','utf8').replaceAll('\r\n','\n');
vm.runInContext(process.argv.includes('--source') ? source : pack.code,ctx);
const call=(tool,args={},ro=false)=>ctx.executeTool('figma_'+tool,args,ro);
for(const name of vm.runInContext('Array.from(WRITE_TOOLS)',ctx)) {
  await assert.rejects(ctx.executeTool(name,{dryRun:false},true),/只读/,name);
}
assert.equal((await call('list_fonts',{name:'Inter'},true)).total,1);
const operations=[
  {action:'create_frame',ref:'card',args:{layoutMode:'VERTICAL',padding:8,paddingTop:12}},
  {action:'create_text',ref:'title',args:{parentId:'$card',text:'新标题',fontName:font,fontSize:18,lineHeight:24,textStyles:[{start:0,end:1,fontSize:21}]}},
  {action:'update_node',args:{nodeId:'$title',locked:true,letterSpacing:2}},
];
assert.ok((await call('batch_operations',{operations},true)).dryRun);
assert.equal(page.children.length,0);
const batch=await call('batch_operations',{operations,dryRun:false});
assert.equal(batch.failed,0,JSON.stringify(batch));
assert.equal(undo,2);
const card=nodes.get(batch.results[0].result.id);
const title=card.children[0];
assert.equal(card.paddingRight,8);
assert.equal(card.paddingTop,12);
assert.equal(title.run.value,21);
assert.equal(title.locked,true);
assert.equal(title.lineHeight.value,24);
assert.equal(title.letterSpacing.value,2);
await assert.rejects(call('create_text',{fontName:{family:'missing'}}),/missing/);
await assert.rejects(call('create_text',{text:'a',textStyles:[{start:0,end:2,fontSize:20}]}),/区间/);
assert.equal(page.children.length,1);
await assert.rejects(call('batch_operations',{operations:operations.slice(1),dryRun:false}),/引用/);
await assert.rejects(call('batch_operations',{operations:[{action:'batch_operations',args:{}}]}));
const broken=await call('batch_operations',{operations:[{action:'update_node',args:{nodeId:'missing'}},operations[0]],dryRun:false});
assert.equal(broken.skipped,1);
await call('set_auto_layout',{nodeId:card.id,layoutSizingHorizontal:'HUG'});
assert.equal(card.layoutSizingHorizontal,'HUG');
const info=await call('get_design_context',{nodeId:card.id,mode:'code'});
assert.equal(info.items[1].css.display,'flex');
assert.equal(info.items[1].parentId,card.id);
const a=await call('create_shape',{type:'RECTANGLE',x:10});
const b=await call('create_shape',{type:'RECTANGLE',x:40});
const ids={nodeIds:[a.id,b.id]};
await call('align_nodes',{...ids,mode:'LEFT'});
assert.equal(nodes.get(b.id).x,10);
await call('set_mask',{nodeId:a.id,isMask:true});
assert.ok(nodes.get(a.id).isMask);
await call('update_node',{nodeId:b.id,flipHorizontal:true,strokePaints:[{type:'SOLID'}],effects:[{type:'BACKGROUND_BLUR'}]});
assert.equal(nodes.get(b.id).relativeTransform[0][0],-1);
await call('set_reactions',{nodeId:b.id,reactions:[]});
assert.equal((await call('clone_nodes',ids)).length,2);
await assert.rejects(call('move_nodes',{nodeIds:[card.id],parentId:title.id}));
const group=await call('group_nodes',ids);
await call('move_nodes',{...ids,parentId:group.id});
assert.equal((await call('ungroup_nodes',{nodeIds:[group.id]}))[0].length,2);
assert.equal((await call('boolean_operation',{...ids,operation:'UNION'})).type,'BOOLEAN_OPERATION');
assert.equal((await call('create_vector',{paths:[{windingRule:'NONZERO',data:'M0 0 L1 1'}]})).type,'VECTOR');
await assert.rejects(call('import_svg',{svg:'<svg><script/></svg>'}));
assert.equal((await call('import_svg',{svg:'<svg/>'})).type,'FRAME');
for(const nodeId of ids.nodeIds) await call('create_component',{nodeId});
await call('edit_component_properties',{nodeId:a.id,action:'add',type:'BOOLEAN',name:'icon',defaultValue:true});
assert.equal((await call('create_variants',ids)).type,'COMPONENT_SET');
await call('code_mapping',{action:'set',nodeId:a.id,source:'ui.ts',symbol:'Card'});
assert.equal((await call('code_mapping',{action:'get',nodeId:a.id},true)).mapping.symbol,'Card');
const inst=make('INSTANCE',page);
inst.detachInstance=()=>card;
assert.equal((await call('detach_instance',{nodeId:inst.id})).id,card.id);
await call('edit_style',{action:'create',kind:'PAINT',name:'Brand',paints:[]});
await call('edit_style',{action:'apply',styleId:'style',field:'fill',nodeIds:[card.id]});
assert.equal((await call('get_variable_defs',{nodeId:card.id})).styles[0].name,'Brand');
assert.equal((await call('search_design_system',{name:'Brand'})).total,1);
assert.equal((await call('manage_pages',{action:'list'},true)).length,1);
await call('manage_pages',{action:'create',name:'Examples'});
assert.equal(root.children.length,2);
assert.equal((await call('save_version',{title:'Before'})).id,'Before');
const imageBase64=Buffer.from([255,216,255]).toString('base64');
const imported=await call('import_images',{items:[{name:'Flag',imageBase64}]});
const flag=nodes.get(imported.results[0].id);
assert.equal(flag.width,20);
await call('set_image_fill',{nodeId:flag.id,index:1,imageBase64,scaleMode:'TILE',scalingFactor:2});
assert.equal(flag.fills.length,2);
await assert.rejects(call('set_image_fill',{nodeId:flag.id,imageBase64,scaleMode:'CROP'}));
assert.equal(flag.fills.length,2);
const layers=[{parent:-1,name:'root',width:300,height:120},{parent:0,name:'text',text:'示例',fontSize:16,width:50,height:20}];
assert.equal((await call('html_to_figma',{layers})).count,2);
await assert.rejects(call('generate_diagram',{}),/FigJam/);
api.editorType='figjam';
const boxes=[{key:'a',x:0,y:0},{key:'b',x:200,y:0}];
await call('generate_diagram',{nodes:boxes,edges:[{from:'a',to:'b'}]});
assert.equal((await call('get_figjam',{},true)).items.filter(n=>n.type==='CONNECTOR').length,1);
console.log('Bridge authoring, context, structure, layout, assets, styles, FigJam and read-only checks passed');
await assert.rejects(call('list_shaders',{},true), /不支持/);
await assert.rejects(call('get_motion_context',{nodeId:card.id},true), /不支持/);
card.timelines=[{id:'timeline',duration:2}];
card.applyManualKeyframeTrack=(field,track)=>{card.manualKeyframeTracks={[field.name]:track};};
const track={keyframes:[{timelinePosition:0,value:{type:'FLOAT',value:0}},{timelinePosition:1,value:{type:'FLOAT',value:1}}]};
await call('edit_motion',{nodeId:card.id,action:'track',field:{type:'PROPERTY',name:'OPACITY'},track});
assert.equal((await call('get_motion_context',{nodeId:card.id},true)).manualKeyframeTracks.OPACITY.keyframes.length,2);
await assert.rejects(call('edit_motion',{nodeId:card.id,action:'track',field:{},track:{keyframes:[...track.keyframes].reverse()}}),/递增/);
api.listAvailableShaders=async()=>[{id:'test',name:'Test',type:'effect',imported:false}];
api.importShaderById=async id=>assert.equal(id,'test');
assert.equal((await call('list_shaders',{importedOnly:true},true)).total,0);
await call('apply_shader',{nodeId:card.id,shaderId:'test'});
assert.equal(card.effects[0].type,'SHADER');
api.createVideoAsync=async()=>({hash:'demo'});
await call('set_video_fill',{nodeId:card.id,videoBase64:'AAAA'});
assert.equal(card.fills[0].videoHash,'demo');
card.exportAsync=async settings=>{assert.equal(settings.format,'MP4');return Buffer.from('0000ftyp');};
api.base64Encode=bytes=>Buffer.from(bytes).toString('base64');
await assert.rejects(call('export_video',{nodeId:title.id},true),/顶层/);
assert.equal((await call('export_video',{nodeId:card.id},true)).mimeType,'video/mp4');
console.log('Motion, shader, video and unsupported host checks passed');

const originalText = title.characters;
for (const invalid of [{nodeId:card.id}, {nodeId:card.id,text:42}, {nodeId:title.id,text:'duplicate'}]) {
  await assert.rejects(call('batch_set_text',{updates:[{nodeId:title.id,text:'changed'},invalid]}),/text|重复/);
  assert.equal(title.characters,originalText);
}
const before = nodes.size;
const multiple = [
  {action:'clone_nodes',args:{nodeIds:[card.id,title.id]},ref:'copies'},
  {action:'update_node',args:{nodeId:'$copies',name:'bad'}}
];
for (const dryRun of [true,false]) {
  await assert.rejects(call('batch_operations',{operations:multiple,dryRun}),/单个 ID/);
  assert.equal(nodes.size,before);
}
const partial = await call('batch_set_text',{updates:[{nodeId:title.id,text:''},{nodeId:'missing',text:'a'}]});
assert.equal(partial.failedCount,1);
assert.equal(title.characters,'');
api.loadFontAsync = async () => { title.characters='collaborator'; };
const conflict = await call('batch_set_text',{updates:[{nodeId:title.id,text:'stale'}]});
assert.equal(conflict.failedCount,1);
assert.equal(title.characters,'collaborator');
console.log('Batch preflight, invalid text, partial success and concurrent changes passed');
