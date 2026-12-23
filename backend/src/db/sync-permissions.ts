import { and, eq } from 'drizzle-orm';
import { PERMISSIONS, SYSTEM_ROLES } from '../common/permissions';
import { permissions, rolePermissions, roles } from './schema';
export async function syncNewPermissions(db: any) {
  const have = new Set(((await db.select().from(permissions)) as { code: string }[]).map((p) => p.code));
  const fresh = Object.keys(PERMISSIONS).filter((c) => !have.has(c));
  // Roles del sistema que se agregaron en una versión nueva (ej. "Administrativo"): se crean con sus permisos.
  const existing = (await db.select().from(roles).where(eq(roles.isSystem, true))) as { id: string; name: string; companyId: string }[];
  const missing = Object.entries(SYSTEM_ROLES).filter(([n]) => !existing.some((r) => r.name === n));
  if (!fresh.length && !missing.length) return;
  for (const code of fresh) await db.insert(permissions).values({ code, description: PERMISSIONS[code] }).onConflictDoNothing();
  const perms = (await db.select().from(permissions)) as { id: string; code: string }[]; const pid = new Map(perms.map((p) => [p.code, p.id]));
  if (existing.length) for (const [name, def] of missing) { const [r] = await db.insert(roles).values({ companyId: existing[0].companyId, name, description: def.description, isSystem: true }).returning(); await db.insert(rolePermissions).values(def.permissions.map((c) => ({ roleId: r.id, permissionId: pid.get(c)! }))); }
  const rs = existing.filter((r) => !missing.some(([n]) => n === r.name));
  for (const r of rs) { const def = SYSTEM_ROLES[r.name]; if (!def) continue; for (const c of def.permissions.filter((x) => fresh.includes(x))) await db.insert(rolePermissions).values({ roleId: r.id, permissionId: pid.get(c)! }).onConflictDoNothing(); }
}
