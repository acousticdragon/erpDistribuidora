import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
/** Carga backend/.env (o ./.env) sin dependencias: sirve igual en Windows, Linux y Docker. Las variables ya definidas en el sistema tienen prioridad. */
for (const f of [join(process.cwd(), '.env'), join(__dirname, '..', '.env')]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line); if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2'); if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
  break;
}
