import {createHash,timingSafeEqual} from 'node:crypto';
import {verifyPublication} from '../lib/dictionaries.js';
import {neon} from '@neondatabase/serverless';

// Read-only export for the GitHub publisher. No submission metadata or drafts.
export default async function publication(req,res){
  res.setHeader('Cache-Control','private, no-store');
  const digest=createHash('sha256').update(String(req.headers['x-queue-key']||'')).digest();
  if(req.method!=='GET'||!timingSafeEqual(digest,Buffer.from('f8d29273f6168c2071c62b3695b8af67aff868ba7b23ff2b83410885340ead7a','hex')))
    return res.status(403).json({error:'Forbidden'});
  if(req.query?.verify!==undefined){
    const expected=Number(req.query.verify);
    if(!Number.isSafeInteger(expected)||expected<1)return res.status(400).json({error:'Invalid revision'});
    try{return res.json(await verifyPublication(expected))}
    catch(error){
      console.warn('Publication check failed',error.message);
      return res.status(503).json({error:'Revision unavailable'});
    }
  }
  const sql=neon(process.env.DATABASE_URL||process.env.POSTGRES_URL);
  const history=await sql`SELECT id,revision,state,record FROM figcn_plugin_history
    UNION SELECT id,revision,state,record FROM figcn_plugins WHERE state='published'
    ORDER BY id,revision`;
  const fonts=await sql`SELECT en,zh,py FROM figcn_fonts WHERE approved ORDER BY id`;
  return res.json({schema:1,history,fonts});
}
