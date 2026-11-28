import { Provider } from '@nestjs/common';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PGlite } from '@electric-sql/pglite';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { Pool } from 'pg';
import { join } from 'path';
import * as schema from './schema';

export const DB = Symbol('DB');
/** Datos de la conexión activa (para respaldos): el cliente PGlite o la URL de PostgreSQL. */
export const dbInfo: { kind: 'pglite' | 'postgres' | 'memory'; path?: string; client?: PGlite; url?: string } = { kind: 'memory' };
export type Db = NodePgDatabase<typeof schema>;
export type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];
const MIGRATIONS = join(__dirname, '..', '..', 'drizzle');

export async function createDb(url: string): Promise<Db> {
  if (url.startsWith('pglite://')) {
    const rest = url.slice('pglite://'.length);
    if (rest !== 'memory' && rest !== '') mkdirSync(dirname(rest), { recursive: true }); // PGlite no crea la carpeta madre
    const client = new PGlite(rest === 'memory' || rest === '' ? undefined : rest);
    dbInfo.client = client; dbInfo.kind = rest === 'memory' || rest === '' ? 'memory' : 'pglite'; dbInfo.path = rest;
    const db = drizzlePglite(client, { schema });
    await migratePglite(db, { migrationsFolder: MIGRATIONS });
    return db as unknown as Db;
  }
  dbInfo.kind = 'postgres'; dbInfo.url = url;
  const db = drizzlePg(new Pool({ connectionString: url }), { schema });
  if (process.env.MIGRATE !== 'off') await migratePg(db, { migrationsFolder: MIGRATIONS });
  return db;
}
export const dbProvider: Provider = { provide: DB, useFactory: () => createDb(process.env.DATABASE_URL ?? 'pglite://memory') };
