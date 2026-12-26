import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {entry} from '../docs/lib/plugins.js';
import {pathToFileURL} from 'node:url';

export function merge(release,archive,rules,queue){
  assert.equal(queue.schema,1);
  const latest=new Map(archive.history.map(row=>[row.id,row.revision]));
  const plugins=release.plugins;
  for(const row of queue.history){
    const {id,revision,state,record}=row;
    assert.match(id,/^[1-9]\d{14,21}$/);
    assert(Number.isSafeInteger(revision)&&revision>0);
    if(revision<=(latest.get(id)??0))continue;
    if(state==='published'){
      assert.deepEqual(entry(record),record);
      plugins[id]={...record,revision};
    }else{
      assert.equal(state,'withdrawn');
      assert.equal(record,null);
      delete plugins[id];
    }
    archive.history.push({id,revision,state,record});
    latest.set(id,revision);
  }
  release.version=createHash('sha256').update(JSON.stringify(plugins)).digest('hex');
  const {aliases,pinyin}=rules.fonts;
  const known=new Set(Object.keys(aliases).map(n=>n.toLowerCase()));
  for(const {en,zh,py} of queue.fonts){
    if(known.has(en.toLowerCase()))continue;
    assert(!Object.hasOwn(Object.prototype,en)&&/^[A-Za-z0-9][A-Za-z0-9 ._()+&'-]{0,99}$/.test(en));
    assert(typeof zh==='string' && zh.length<=100 && /\p{Script=Han}/u.test(zh) && typeof py==='string');
    aliases[en]=zh;
    pinyin[en]=py;
    known.add(en.toLowerCase());
  }
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const files=['docs/data/plugins.json','docs/data/plugin-history.json','docs/enhance-rules.json'];
  const data=files.map(f=>JSON.parse(readFileSync(f)));
  const key=process.env.FIGCN_QUEUE_READER;
  assert(key);
  const response=await fetch('https://figcn.rainforest.org.cn/api/publication',{
    headers:{'x-queue-key':key},redirect:'error',signal:AbortSignal.timeout(45000)
  });
  assert(response.ok,'Queue HTTP '+response.status);
  merge(...data,await response.json());
  files.forEach((f,i)=>writeFileSync(f,JSON.stringify(data[i],null,2)+'\n'));
  const hashes=Object.fromEntries(files.map(f=>[f.slice(5),createHash('sha256').update(readFileSync(f)).digest('hex')]));
  writeFileSync('docs/data/release.json',JSON.stringify({schema:1,sha256:hashes},null,2)+'\n');
  console.log(Object.keys(data[0].plugins).length,'plugins,',data[1].history.length,'revisions,',Object.keys(data[2].fonts.aliases).length,'fonts');
}
