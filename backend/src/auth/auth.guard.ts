import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { eq, inArray } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { permissions, rolePermissions, userBranches, userRoles, users } from '../db/schema';
import { Actor, IS_PUBLIC, PERMS } from '../common/context';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector, @Inject(DB) private readonly db: Db) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Sesión no iniciada');
    let payload: { sub: string; realm?: string };
    try { payload = await this.jwt.verifyAsync(header.slice(7)); } catch { throw new UnauthorizedException('Sesión vencida o inválida'); }
    if (payload.realm) throw new UnauthorizedException('Sesión inválida para esta operación');
    const actor = await this.loadActor(payload.sub);
    if (!actor) throw new UnauthorizedException('Usuario inactivo o inexistente');
    actor.ip = req.ip; actor.device = String(req.headers['user-agent'] ?? '').slice(0, 200); req.actor = actor;
    const required = this.reflector.getAllAndOverride<string[]>(PERMS, targets) ?? [];
    const missing = required.filter((p) => !actor.permissions.has(p));
    if (missing.length) throw new ForbiddenException(`No tenés permiso para esta operación (${missing.join(', ')})`);
    return true;
  }
  // Los permisos se leen de la base en cada pedido: un cambio de rol rige de inmediato.
  async loadActor(userId: string): Promise<Actor | null> {
    const [u] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!u || !u.active) return null;
    const roleIds = (await this.db.select({ roleId: userRoles.roleId }).from(userRoles).where(eq(userRoles.userId, u.id))).map((r) => r.roleId);
    const perms = roleIds.length ? await this.db.select({ code: permissions.code }).from(rolePermissions).innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId)).where(inArray(rolePermissions.roleId, roleIds)) : [];
    const br = await this.db.select({ id: userBranches.branchId }).from(userBranches).where(eq(userBranches.userId, u.id));
    return { id: u.id, companyId: u.companyId, username: u.username, fullName: u.fullName, permissions: new Set(perms.map((p) => p.code)), branchIds: br.map((b) => b.id) };
  }
}
