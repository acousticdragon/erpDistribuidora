import { Provider } from '@nestjs/common';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PGlite } from '@electric-sql/pglite';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { Pool } from 'pg';
import { join } from 'path';
import * as schema from './schema';
import { syncNewPermissions } from './sync-permissions';

export const DB = Symbol('DB');
/** Datos de la conexión activa (para respaldos): el cliente PGlite o la URL de PostgreSQL. */
export const dbInfo: { kind: 'pglite' | 'postgres' | 'memory'; path?: string; client?: PGlite; url?: string } = { kind: 'memory' };
export type Db = NodePgDatabase<typeof schema>;
export type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];
const MIGRATIONS = join(__dirname, '..', '..', 'drizzle');

/** PGlite admite un solo proceso a la vez: si otro programa (por ejemplo el servidor de iniciar.bat) ya tiene la base abierta, abrirla de nuevo la corrompe o devuelve datos viejos. Se avisa en lugar de arriesgarlo. */
function lockDataDir(dir: string) {
  const lock = `${dir}.lock`;
  if (existsSync(lock)) { const pid = Number(readFileSync(lock, 'utf8')); let alive = false; try { process.kill(pid, 0); alive = pid !== process.pid; } catch { /* proceso inexistente: el candado quedó viejo */ } if (alive) throw new Error(`La base de datos está en uso por otro programa (proceso ${pid}). Cerrá la ventana de iniciar.bat (o ejecutá scripts\\detener.ps1) y volvé a intentar.`); }
  writeFileSync(lock, String(process.pid)); const free = () => { try { if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock); } catch { /* ya no existe */ } };
  process.on('exit', free); for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { free(); process.exit(0); });
}

export async function createDb(url: string): Promise<Db> {
  if (url.startsWith('pglite://')) {
    const rest = url.slice('pglite://'.length);
    if (rest !== 'memory' && rest !== '') { mkdirSync(dirname(rest), { recursive: true }); lockDataDir(rest); } // PGlite no crea la carpeta madre
    const client = new PGlite(rest === 'memory' || rest === '' ? undefined : rest);
    dbInfo.client = client; dbInfo.kind = rest === 'memory' || rest === '' ? 'memory' : 'pglite'; dbInfo.path = rest;
    const db = drizzlePglite(client, { schema });
    await migratePglite(db, { migrationsFolder: MIGRATIONS }); await syncNewPermissions(db);
    return db as unknown as Db;
  }
  dbInfo.kind = 'postgres'; dbInfo.url = url;
  // Las bases en la nube (Supabase, Neon...) exigen conexion cifrada; las locales no.
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url) || process.env.DATABASE_SSL === 'off';
  const clean = url.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');
  const db = drizzlePg(new Pool({ connectionString: clean, ssl: local ? undefined : { rejectUnauthorized: false }, max: Number(process.env.DB_POOL ?? 10) }), { schema });
  if (process.env.MIGRATE !== 'off') { await migratePg(db, { migrationsFolder: MIGRATIONS }); await syncNewPermissions(db); }
  return db;
}
export const dbProvider: Provider = { provide: DB, useFactory: () => createDb(process.env.DATABASE_URL ?? 'pglite://memory') };
