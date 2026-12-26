import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {neon} from '@neondatabase/serverless';

export const config=JSON.parse(readFileSync(new URL('../enhance-rules.json',import.meta.url),'utf8'));
const {source,files}=config.dictionaries;
const sha=text=>createHash('sha256').update(text).digest('hex');
const names=['plugins','history','fonts'];
export function verify(bundle){
  const {manifest}=bundle;
  if(manifest.schema!==1 || !Number.isSafeInteger(manifest.version) || manifest.version<1) throw Error('Invalid manifest');
  const data={manifest};
  for(const key of names){
    const text=bundle[key];
    if(sha(text)!==manifest.dictionaries[files[key]].sha256) throw Error('Dictionary checksum mismatch');
    data[key]=JSON.parse(text);
  }
  if(data.plugins.schema!==1 || !data.plugins.plugins || data.plugins.version!==sha(JSON.stringify(data.plugins.plugins)) ||
     data.history.schema!==1 || !Array.isArray(data.history.history) ||
     !data.fonts.aliases || !data.fonts.pinyin) throw Error('Unsupported dictionary');
  return data;
}

export async function loadRelease(previous,read){
  const manifest=JSON.parse(await read(files.manifest));
  if(previous && previous.manifest.version>=manifest.version) return previous;
  const bundle={manifest};
  await Promise.all(names.map(async key=>{bundle[key]=await read(files[key])}));
  verify(bundle);
  return bundle;
}

let current,expires=0,inflight;
const url=process.env.DATABASE_URL||process.env.POSTGRES_URL;
const sql=url?neon(url):null;
const channel=sha(JSON.stringify(config.dictionaries));
async function refresh(){
  if(!current && sql){
    try{
      await sql`CREATE TABLE IF NOT EXISTS figcn_release_cache (channel text PRIMARY KEY, revision bigint NOT NULL, payload text NOT NULL)`;
      const [row]=await sql`SELECT payload FROM figcn_release_cache WHERE channel=${channel}`;
      if(row){const value=JSON.parse(row.payload);verify(value);current=value}
    }catch{console.warn('Dictionary cache unavailable')}
  }
  try{
    const next=await loadRelease(current,async name=>{
      const r=await fetch(new URL(name,source),{signal:AbortSignal.timeout(4000),redirect:'error'});
      if(!r.ok)throw Error('Dictionary source HTTP '+r.status);
      return r.text();
    });
    if(next!==current){
      current=next;
      if(sql)try{
        await sql`INSERT INTO figcn_release_cache(channel,revision,payload)
          VALUES(${channel},${next.manifest.version},${JSON.stringify(next)})
          ON CONFLICT(channel) DO UPDATE SET revision=excluded.revision,payload=excluded.payload
          WHERE figcn_release_cache.revision<excluded.revision`;
      }catch{console.warn('Dictionary cache write failed')}
    }
    expires=Date.now()+60000;
  }catch(e){
    if(!current)throw e;
    expires=Date.now()+15000;
  }
  return current;
}
export async function dictionaries(){
  const raw=Date.now()<expires?current:await (inflight??=refresh().finally(()=>{inflight=null}));
  const data=verify(raw);
  const rules={...config,fonts:data.fonts};
  const text=JSON.stringify(rules,null,2)+'\n';
  const assets={
    plugins:raw.plugins,history:raw.history,fonts:raw.fonts,manifest:JSON.stringify(raw.manifest,null,2)+'\n',
    release:JSON.stringify({schema:1,sha256:{'data/plugins.json':sha(raw.plugins),'data/plugin-history.json':sha(raw.history),'enhance-rules.json':sha(text)}})
  };
  return {...data,assets,rules,text};
}
