import '../env';
import { createDb } from './db';
createDb(process.env.DATABASE_URL ?? 'pglite://memory').then(() => { console.log('Migraciones al día'); process.exit(0); });
