import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {neon} from '@neondatabase/serverless';

export const config=JSON.parse(readFileSync(new URL('../enhance-rules.json',import.meta.url),'utf8'));
const {source,files}=config.dictionaries;
const sha=text=>createHash('sha256').update(text).digest('hex');
// Accept the previous three-file release while the new manifest propagates.
const names=manifest=>['plugins','history','fonts',...(manifest.dictionaries[files.injection]?['injection']:[])];
export function verify(bundle){
  const {manifest}=bundle;
  if(manifest.schema!==1 || !Number.isSafeInteger(manifest.version) || manifest.version<1) throw Error('Invalid manifest');
  const data={manifest};
  for(const key of names(manifest)){
    const text=bundle[key];
    if(sha(text)!==manifest.dictionaries[files[key]].sha256) throw Error('Dictionary checksum mismatch');
    data[key]=JSON.parse(text);
  }
  if(data.plugins.schema!==1 || !data.plugins.plugins || data.plugins.version!==sha(JSON.stringify(data.plugins.plugins)) ||
     data.history.schema!==1 || !Array.isArray(data.history.history) ||
     !data.fonts.aliases || !data.fonts.pinyin) throw Error('Unsupported dictionary');
  const nonempty=value=>typeof value==='string' && value.trim().length>0;
  if(Array.isArray(data.plugins.plugins) || typeof data.plugins.plugins!=='object') throw Error('Invalid plugin map');
  for(const [id,item] of Object.entries(data.plugins.plugins)){
    if(!/^\d{15,22}$/.test(id) || !Number.isSafeInteger(item?.revision) || item.revision<1 ||
       ![item.name,item.creator,item.zh,item.tagline,item.shortZh].every(nonempty) ||
       !Array.isArray(item.keywords) || !item.keywords.length || !item.keywords.every(nonempty))
      throw Error('Invalid plugin record');
  }
  if(data.injection!==undefined){
    const rule=data.injection?.rules?.relative_time;
    if(data.injection?.schema!==1 || typeof rule?.enabled!=='boolean' ||
       !Array.isArray(rule.styles) || !rule.styles.every(s=>['long','short','narrow'].includes(s)) ||
       data.injection.dictionary?.relative_time_locales?.en!=='zh-CN') throw Error('Invalid injection dictionary');
  }
  return data;
}

export async function loadRelease(previous,read){
  const manifest=JSON.parse(await read(files.manifest));
  if(previous && previous.manifest.version>=manifest.version) return previous;
  const bundle={manifest};
  await Promise.all(names(manifest).map(async key=>{
    const name=files[key];
    const digest=manifest.dictionaries[name].sha256;
    if(!/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid dictionary digest');
    bundle[key]=previous?.[key] && sha(previous[key])===digest ? previous[key] : await read(name,digest);
  }));
  verify(bundle);
  return bundle;
}

// Version each raw request to avoid mixing files from different CDN snapshots.
export async function readDictionary(name,digest,preferApi=false) {
  const raw=new URL(name,source);
  raw.searchParams.set('v',digest || String(Math.floor(Date.now()/15000)));
  const candidates=[raw];
  const [,owner,repo,ref,...path]=raw.pathname.split('/');
  if(raw.origin==='https://raw.githubusercontent.com' && owner && repo && ref && path.length){
    const api=new URL('https://api.github.com/repos/'+owner+'/'+repo+'/contents/'+path.join('/'));
    api.searchParams.set('ref',ref);
    if(preferApi)candidates.unshift(api);else candidates.push(api);
  }
  let failure;
  for(const url of candidates){
    try{
      const response=await fetch(url,{
        cache:'no-store',redirect:'error',signal:AbortSignal.timeout(3500),
        headers:{Accept:'application/vnd.github.raw+json','User-Agent':'FigCN-Dictionaries'}
      });
      if(!response.ok)throw Error('HTTP '+response.status);
      const text=await response.text();
      if(digest){
        if(sha(text)!==digest)throw Error('Dictionary checksum mismatch');
      }else{
        const manifest=JSON.parse(text);
        if(manifest.schema!==1 || !Number.isSafeInteger(manifest.version) || !manifest.dictionaries)
          throw Error('Invalid manifest');
      }
      return text;
    }catch(error){failure=error}
  }
  throw Error('Unable to load '+name+': '+failure.message);
}

let current,expires=0,inflight,stale=false;
const url=process.env.DATABASE_URL||process.env.POSTGRES_URL;
const sql=url?neon(url):null;
const channel=sha(JSON.stringify(config.dictionaries));
async function persist(next){
  if(!sql)return;
  await sql`INSERT INTO figcn_release_cache(channel,revision,payload)
    VALUES(${channel},${next.manifest.version},${JSON.stringify(next)})
    ON CONFLICT(channel) DO UPDATE SET revision=excluded.revision,payload=excluded.payload
    WHERE figcn_release_cache.revision<excluded.revision`;
}

// The publisher may request a check, never supply URLs or dictionary contents.
// Read the configured branch through GitHub's API first to avoid stale raw CDN hits.
export async function verifyPublication(expected){
  if(!Number.isSafeInteger(expected) || expected<1)throw Error('Invalid revision');
  const next=await loadRelease(null,(name,digest)=>readDictionary(name,digest,true));
  if(next.manifest.version<expected)throw Error('GitHub has not exposed the new revision yet');
  if(sql)await ensureCache();
  await persist(next);
  return next.manifest;
}

async function ensureCache(){
  await sql`CREATE TABLE IF NOT EXISTS figcn_release_cache (channel text PRIMARY KEY, revision bigint NOT NULL, payload text NOT NULL)`;
}
async function refresh(){
  if(sql){
    try{
      if(!current)await ensureCache();
      const [row]=await sql`SELECT payload FROM figcn_release_cache WHERE channel=${channel} AND revision>${current?.manifest.version || 0}`;
      if(row){const value=JSON.parse(row.payload);verify(value);current=value}
    }catch{console.warn('Dictionary cache unavailable')}
  }
  try{
    const next=await loadRelease(current,readDictionary);
    if(next!==current){
      current=next;
      try{await persist(next)}catch{console.warn('Dictionary cache write failed')}
    }
    stale=false;
    expires=Date.now()+15000;
  }catch(e){
    console.warn('Dictionary refresh failed',e.message);
    if(!current)throw e;
    stale=true;
    expires=Date.now()+5000;
  }
  return current;
}
export async function dictionaries(){
  const raw=Date.now()<expires?current:await (inflight??=refresh().finally(()=>{inflight=null}));
  const data=verify(raw);
  const rules={...config,fonts:data.fonts};
  const text=JSON.stringify(rules,null,2)+'\n';
  const assets={
    ...(raw.injection?{injection:raw.injection}:{}),
    plugins:raw.plugins,history:raw.history,fonts:raw.fonts,manifest:JSON.stringify(raw.manifest,null,2)+'\n',
    release:JSON.stringify({schema:1,sha256:{'data/plugins.json':sha(raw.plugins),'data/plugin-history.json':sha(raw.history),'enhance-rules.json':sha(text)}})
  };
  return {...data,assets,rules,text,stale};
}
