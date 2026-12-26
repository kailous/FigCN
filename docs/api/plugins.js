import { neon } from '@neondatabase/serverless';
import { handlerFor } from '../lib/plugins.js';
export default handlerFor(() => neon(process.env.DATABASE_URL || process.env.POSTGRES_URL));
