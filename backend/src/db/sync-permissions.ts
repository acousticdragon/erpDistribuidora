import { and, eq } from 'drizzle-orm';
import { PERMISSIONS, SYSTEM_ROLES } from '../common/permissions';
import { permissions, rolePermissions, roles } from './schema';
export async function syncNewPermissions(db: any) {
  const have = new Set(((await db.select().from(permissions)) as { code: string }[]).map((p) => p.code));
  const fresh = Object.keys(PERMISSIONS).filter((c) => !have.has(c)); if (!fresh.length) return;
  for (const code of fresh) await db.insert(permissions).values({ code, description: PERMISSIONS[code] }).onConflictDoNothing();
  const perms = (await db.select().from(permissions)) as { id: string; code: string }[]; const pid = new Map(perms.map((p) => [p.code, p.id]));
  const rs = (await db.select().from(roles).where(eq(roles.isSystem, true))) as { id: string; name: string }[];
  for (const r of rs) { const def = SYSTEM_ROLES[r.name]; if (!def) continue; for (const c of def.permissions.filter((x) => fresh.includes(x))) await db.insert(rolePermissions).values({ roleId: r.id, permissionId: pid.get(c)! }).onConflictDoNothing(); }
}
