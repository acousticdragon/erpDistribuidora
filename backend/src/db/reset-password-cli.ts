import '../env';
import * as bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { createDb } from './db';
import { users } from './schema';
// Uso (con el sistema detenido):
//   npm run reset-password -- --list
//   npm run reset-password -- <usuario> <clave nueva>
//   npm run reset-password -- --rename <usuario> <usuario nuevo>
//   npm run reset-password -- --probar <usuario> <clave>      (diagnóstico: dice si esa clave entra)
//   npm run reset-password -- --fullname <usuario> "<nombre completo nuevo>"
(async () => {
  const [username, password] = process.argv.slice(2);
  if (username === '--list') {
    const db = await createDb(process.env.DATABASE_URL ?? 'pglite://memory'); const all = await db.select().from(users);
    console.log('Usuarios existentes:'); for (const u of all.filter((x) => !x.username.startsWith('portal.')).sort((a, b) => a.username.localeCompare(b.username))) console.log(`  - ${u.username}  (${u.fullName})${u.active ? '' : '  [inactivo]'}`);
    console.log(''); process.exit(0);
  }
  if (username === '--probar') {
    const [, who, clave] = process.argv.slice(2); const db = await createDb(process.env.DATABASE_URL ?? 'pglite://memory');
    const [u] = await db.select().from(users).where(sql`lower(${users.username}) = ${(who ?? '').trim().toLowerCase()}`);
    if (!u) { console.log(`Diagnóstico: NO existe el usuario "${who}". Mirá la lista de arriba.`); process.exit(0); }
    console.log(`Diagnóstico de "${u.username}": ${u.active ? 'activo' : 'INACTIVO'}, ${u.lockedUntil && u.lockedUntil > new Date() ? 'BLOQUEADO hasta ' + u.lockedUntil.toLocaleString() : 'sin bloqueo'}, intentos fallidos: ${u.failedLogins}.`);
    console.log(`La clave "${clave}" ${await bcrypt.compare(clave ?? '', u.passwordHash) ? 'SÍ coincide.' : 'NO coincide.'}`); process.exit(0);
  }
  if (username === '--rename' || username === '--fullname') {
    const [, who, value] = process.argv.slice(2); if (!who || !value) { console.error('Faltan datos.'); process.exit(1); }
    const db = await createDb(process.env.DATABASE_URL ?? 'pglite://memory'); const [u] = await db.select().from(users).where(sql`lower(${users.username}) = ${who.trim().toLowerCase()}`);
    if (!u) { console.error(`No existe el usuario "${who}".`); process.exit(1); }
    if (username === '--fullname') {
      if (value.trim().length < 2) { console.error('El nombre es demasiado corto.'); process.exit(1); }
      await db.update(users).set({ fullName: value.trim() }).where(eq(users.id, u.id)); console.log(`Listo: el nombre de "${u.username}" ahora es "${value.trim()}".`); process.exit(0);
    }
    const nuevo = value.trim().toLowerCase();
    if (nuevo.length < 3 || nuevo.length > 40 || /\s/.test(nuevo)) { console.error('El usuario nuevo debe tener entre 3 y 40 caracteres y no puede tener espacios.'); process.exit(1); }
    const [ex] = await db.select({ id: users.id }).from(users).where(eq(users.username, nuevo)); if (ex && ex.id !== u.id) { console.error(`Ya existe un usuario "${nuevo}".`); process.exit(1); }
    await db.update(users).set({ username: nuevo }).where(eq(users.id, u.id)); console.log(`Listo: el usuario "${u.username}" ahora se llama "${nuevo}".`); process.exit(0);
  }
  if (!username || !password) { console.error('Uso: npm run reset-password -- <usuario> <clave nueva>'); process.exit(1); }
  if (password.length < 4) { console.error('La clave debe tener al menos 4 caracteres.'); process.exit(1); }
  if (password.length < 10) console.log('AVISO: es una clave corta (menos de 10 caracteres). Sirve para ingresar, pero es fácil de adivinar: cambiala por una más larga antes de usar el sistema con datos reales.');
  const db = await createDb(process.env.DATABASE_URL ?? 'pglite://memory');
  const [u] = await db.select().from(users).where(sql`lower(${users.username}) = ${username.trim().toLowerCase()}`);
  if (!u) { console.error(`No existe el usuario "${username}".`); process.exit(1); }
  await db.update(users).set({ username: u.username.toLowerCase(), passwordHash: await bcrypt.hash(password, 12), active: true, failedLogins: 0, lockedUntil: null, resetHash: null, resetExpires: null }).where(eq(users.id, u.id));
  console.log(`Listo: la clave de "${u.username}" fue cambiada y el usuario quedó activo y desbloqueado.`); process.exit(0);
})().catch((e) => { console.error('\nNo se pudo completar: ' + (e?.message ?? e)); process.exit(1); });
