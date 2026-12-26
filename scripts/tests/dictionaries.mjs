import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {loadRelease,verify,config} from '../../docs/lib/dictionaries.js';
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
await assert.rejects(loadRelease(stored,read),/checksum/);
assert.equal(verify(stored).manifest.version,1);
manifest.version=1;
assert.equal(await loadRelease(stored,read),stored);
console.log('PASS manifest validation, immutable last valid release, isolated fonts');
