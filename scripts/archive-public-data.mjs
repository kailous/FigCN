import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

function read(path) {
  return JSON.parse(execFileSync('curl',['-fsS','--retry','3','--max-time','45',
    'https://figcn.rainforest.org.cn/api/'+path],{maxBuffer:64*1024*1024}));
}
const plugins=read('plugins');
const {history,schema}=read('plugins?archive=1');
assert.equal(schema,1);
assert.equal(plugins.schema,1);
assert.equal(createHash('sha256').update(JSON.stringify(plugins.plugins)).digest('hex'),plugins.version);
const latest={}, revisions=new Map();
const key=r=>r.id+'@'+r.revision;
for(const row of history){
  const {id,state,revision,record}=row;
  assert.match(id,/^[1-9]\d{14,21}$/);
  assert(Number.isSafeInteger(revision) && revision>0 && !revisions.has(key(row)));
  revisions.set(key(row),row);
  if(state==='withdrawn'){
    assert.equal(record,null);
    delete latest[id];
  } else {
    assert.equal(state,'published');
    assert.deepEqual(Object.keys(record).sort(),['creator','keywords','name','shortZh','tagline','zh']);
    latest[id]={...record,revision};
  }
}
assert.deepEqual(latest,plugins.plugins,'Published data changed during sync. Retry.');
const log='data/plugin-history.json';
if(existsSync(log)){
  for(const old of JSON.parse(readFileSync(log)).history) assert.deepEqual(revisions.get(key(old)),old);
}
const rules=read('fonts?rules=1');
const {fonts,...base}=JSON.parse(readFileSync('docs/enhance-rules.json'));
const {fonts:merged,...config}=rules;
assert.deepEqual(config,base);
const {approved}=read('fonts?catalog=1');
assert.equal(approved.length,Object.keys(merged.aliases).length);
for(const {en,zh,py} of approved){
  assert([en,zh,py].every(s=>typeof s==='string'));
  assert(en && zh && en!=='__proto__');
  assert.equal(merged.aliases[en],zh);
  assert.equal(merged.pinyin[en] || '',py);
}
const file='data/enhance-rules.json';
if(existsSync(file)){
  for(const name of Object.keys(JSON.parse(readFileSync(file)).fonts.aliases))
    assert(Object.hasOwn(rules.fonts.aliases,name),'Missing approved font '+name);
}
function save(path,data){writeFileSync(path,JSON.stringify(data,null,2)+'\n')}
save('data/plugins.json',plugins);
save(log,{schema,history});
save(file,rules);
console.log(Object.keys(latest).length,'plugins,',history.length,'revisions,',approved.length,'fonts');
