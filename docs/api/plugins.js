import {neon} from '@neondatabase/serverless';
import {dictionaries} from '../lib/dictionaries.js';
import {handlerFor} from '../lib/plugins.js';

export default async function handler(req,res){
  let data;
  try{data=await dictionaries()}catch{return res.status(503).json({error:'词典暂不可用，请稍后重试'})}
  const asset=req.query?.asset;
  if(req.method==='GET' && typeof asset==='string' && Object.hasOwn(data.assets,asset)){
    res.setHeader('Cache-Control','public, s-maxage=60');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    return res.end(data.assets[asset]);
  }
  return handlerFor(()=>neon(process.env.DATABASE_URL||process.env.POSTGRES_URL),data.plugins,data.history)(req,res);
}
