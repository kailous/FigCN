import {neon} from '@neondatabase/serverless';
import {readFileSync} from 'node:fs';
import {handlerFor} from '../lib/plugins.js';

const release=JSON.parse(readFileSync(new URL('../data/plugins.json',import.meta.url),'utf8'));
const archive=JSON.parse(readFileSync(new URL('../data/plugin-history.json',import.meta.url),'utf8'));
export default handlerFor(()=>neon(process.env.DATABASE_URL||process.env.POSTGRES_URL),release,archive);
