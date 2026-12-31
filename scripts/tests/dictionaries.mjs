import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {loadRelease,verify,config,readDictionary} from '../../docs/lib/dictionaries.js';
const sha=x=>createHash('sha256').update(x).digest('hex');
const files={'fonts.json':JSON.stringify({aliases:{Demo:'示例'},pinyin:{Demo:'sl'}}),
 'plugins.json':JSON.stringify({schema:1,version:sha('{}'),plugins:{}}),
 'plugin-history.json':JSON.stringify({schema:1,history:[]})};
const manifest={schema:1,version:1,dictionaries:Object.fromEntries(Object.entries(files).map(([name,v])=>[name,{sha256:sha(v)}]))};
const read=async n=>n==='manifest.json'?JSON.stringify(manifest):files[n];
const stored=await loadRelease(null,read);
assert.equal(verify(stored).fonts.aliases.Demo,'示例');
assert.equal(config.fonts.aliases.Demo,undefined);
assert.equal(await loadRelease(stored,read),stored);
manifest.version++;
files['plugins.json']='broken';
files['fonts.json']=JSON.stringify({aliases:{Demo:'示例二'},pinyin:{Demo:'sle'}});
manifest.dictionaries['fonts.json'].sha256=sha(files['fonts.json']);
const reads=[];
const changed=await loadRelease(stored,async n=>{reads.push(n);return read(n)});
assert.deepEqual(reads,['manifest.json','fonts.json']);
assert.equal(verify(changed).fonts.aliases.Demo,'示例二');
manifest.dictionaries['plugins.json'].sha256=sha('expected new plugin content');
await assert.rejects(loadRelease(stored,read),/checksum/);
assert.equal(verify(stored).manifest.version,1);
manifest.version=1;
assert.equal(await loadRelease(stored,read),stored);
console.log('PASS manifest validation, immutable last valid release, isolated fonts');

const original=globalThis.fetch;
try{
  for(const status of [503,200]){
    const requests=[];
    globalThis.fetch=async url=>{
      requests.push(url);
      if(requests.length===1)return new Response('old data',{status});
      return new Response(files['fonts.json']);
    };
    const digest=sha(files['fonts.json']);
    assert.equal(await readDictionary('fonts.json',digest),files['fonts.json']);
    assert.equal(requests[0].searchParams.get('v'),digest);
    assert.equal(requests[1].hostname,'api.github.com');
    assert.equal(requests[1].searchParams.get('ref'),'main');
  }
  globalThis.fetch=async()=>new Response('corrupt');
  await assert.rejects(readDictionary('fonts.json',sha('valid')),/checksum/);
}finally{globalThis.fetch=original}
console.log('PASS changed assets only, GitHub fallback and integrity checks');

const {verifyPublication}=await import('../../docs/lib/dictionaries.js');
const {default:publication}=await import('../../docs/api/publication.js');
const denied={setHeader(){},status(code){this.code=code;return this},json(){return this.code}};
assert.equal(await publication({method:'GET',query:{verify:'2'},headers:{}},denied),403);
try{
  const requests=[];
  globalThis.fetch=async url=>{
    requests.push(url.hostname);
    return new Response(url.pathname.endsWith('manifest.json')?JSON.stringify(stored.manifest):
      stored[Object.keys(config.dictionaries.files).find(k=>url.pathname.endsWith('/'+config.dictionaries.files[k]))]);
  };
  assert.equal((await verifyPublication(1)).version,1);
  assert.deepEqual(requests,Array(4).fill('api.github.com'));
  await assert.rejects(verifyPublication(2),/not exposed/);
}finally{globalThis.fetch=original}
console.log('PASS publication authentication, official source and revision floor');

const {readFileSync}=await import('node:fs');
const injection=readFileSync(new URL('../../data/injection.json',import.meta.url),'utf8');
manifest.version=3;
manifest.dictionaries['plugins.json']=stored.manifest.dictionaries['plugins.json'];
files['injection.json']=injection;
manifest.dictionaries['injection.json']={sha256:sha(injection)};
const upgraded=await loadRelease(changed,read);
assert.equal(verify(upgraded).injection.dictionary.relative_time_locales.en,'zh-CN');
assert.throws(()=>verify({...upgraded,injection:'{}'}),/checksum/);
manifest.version++;
files['injection.json']='{}';
manifest.dictionaries['injection.json'].sha256=sha('{}');
await assert.rejects(loadRelease(upgraded,read),/Invalid injection/);
console.log('PASS injection manifest migration, checksum, schema');

const plugins = {'123456789012345': {name:'Broken',zh:'缺字段',creator:'Author',tagline:'A',shortZh:'描述',revision:1}};
const malformed = JSON.stringify({schema:1,version:sha(JSON.stringify(plugins)),plugins});
const matching = structuredClone(upgraded);
matching.plugins = malformed;
matching.manifest.dictionaries['plugins.json'].sha256 = sha(malformed);
assert.throws(()=>verify(matching),/Invalid plugin record/);
console.log('PASS invalid plugin fields rejected even with a matching checksum');
