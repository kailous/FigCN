import {createHash,timingSafeEqual} from 'node:crypto';
import {neon} from '@neondatabase/serverless';

// Read-only export for the GitHub publisher. No submission metadata or drafts.
export default async function publication(req,res){
  res.setHeader('Cache-Control','private, no-store');
  const digest=createHash('sha256').update(String(req.headers['x-queue-key']||'')).digest();
  if(req.method!=='GET'||!timingSafeEqual(digest,Buffer.from('f693d93ed2a0a8346a182da3e490090ac36d3d46eccd4786c778efbb2d41c651','hex')))
    return res.status(403).json({error:'Forbidden'});
  const sql=neon(process.env.DATABASE_URL||process.env.POSTGRES_URL);
  const history=await sql`SELECT id,revision,state,record FROM figcn_plugin_history
    UNION SELECT id,revision,state,record FROM figcn_plugins WHERE state='published'
    ORDER BY id,revision`;
  const fonts=await sql`SELECT en,zh,py FROM figcn_fonts WHERE approved ORDER BY id`;
  return res.json({schema:1,history,fonts});
}
