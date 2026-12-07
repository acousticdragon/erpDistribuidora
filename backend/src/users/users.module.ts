import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ArrayNotEmpty, IsArray, IsBoolean, IsEmail, IsOptional, IsString, IsUUID, Length, MinLength } from 'class-validator';
import { and, eq, inArray } from 'drizzle-orm';
import * as bcrypt from 'bcryptjs';
import { DB, Db } from '../db/db';
import { branches, permissions, rolePermissions, roles, userBranches, userRoles, users } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires } from '../common/context';

class CreateUserDto {
  @IsOptional() @IsArray() @IsUUID(undefined, { each: true }) driverIds?: string[];
  @IsString() @Length(3, 40) username!: string; @IsString() @Length(2, 80) fullName!: string;
  @IsString() @MinLength(10, { message: 'La contraseña debe tener al menos 10 caracteres' }) password!: string;
  @IsOptional() @IsEmail() email?: string;
  @IsArray() @ArrayNotEmpty({ message: 'Asigná al menos un rol' }) @IsUUID(undefined, { each: true }) roleIds!: string[];
  @IsOptional() @IsArray() @IsUUID(undefined, { each: true }) branchIds?: string[];
}
class UpdateUserDto {
  @IsOptional() @IsArray() @IsUUID(undefined, { each: true }) driverIds?: string[];
  @IsOptional() @IsString() @Length(3, 40) username?: string;
  @IsOptional() @IsString() @Length(2, 80) fullName?: string; @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() @MinLength(10) password?: string;
  @IsOptional() @IsArray() @IsUUID(undefined, { each: true }) roleIds?: string[]; @IsOptional() @IsArray() @IsUUID(undefined, { each: true }) branchIds?: string[];
}
class RoleDto { @IsString() @Length(2, 60) name!: string; @IsOptional() @IsString() description?: string; @IsArray() @IsString({ each: true }) permissions!: string[] }

@Controller('users')
class UsersController {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}

  @Get() @Requires('usuarios.ver')
  async list(@CurrentActor() a: Actor) {
    const us = await this.db.select().from(users).where(eq(users.companyId, a.companyId));
    const ids = us.map((u) => u.id); if (!ids.length) return [];
    const ur = await this.db.select({ userId: userRoles.userId, roleId: roles.id, name: roles.name }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(inArray(userRoles.userId, ids));
    const ub = await this.db.select().from(userBranches).where(inArray(userBranches.userId, ids));
    return us.map((u) => ({ id: u.id, username: u.username, fullName: u.fullName, email: u.email, driverIds: u.driverIds ?? [], active: u.active, lastLoginAt: u.lastLoginAt, roles: ur.filter((r) => r.userId === u.id).map((r) => ({ id: r.roleId, name: r.name })), branchIds: ub.filter((b) => b.userId === u.id).map((b) => b.branchId) }));
  }
  @Get('roles') @Requires('usuarios.ver')
  async roleList(@CurrentActor() a: Actor) {
    const rs = await this.db.select().from(roles).where(eq(roles.companyId, a.companyId));
    const rp = rs.length ? await this.db.select({ roleId: rolePermissions.roleId, code: permissions.code }).from(rolePermissions).innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId)).where(inArray(rolePermissions.roleId, rs.map((r) => r.id))) : [];
    return rs.map((r) => ({ ...r, permissions: rp.filter((x) => x.roleId === r.id).map((x) => x.code).sort() }));
  }
  @Get('permissions') @Requires('usuarios.ver') async perms() { return this.db.select().from(permissions); }

  @Post() @Requires('usuarios.gestionar')
  async create(@CurrentActor() a: Actor, @Body() b: CreateUserDto) {
    const username = b.username.trim().toLowerCase();
    const [ex] = await this.db.select({ id: users.id }).from(users).where(eq(users.username, username)); if (ex) throw new ConflictException('Ese nombre de usuario ya existe');
    await this.checkRolesAndBranches(a, b.roleIds, b.branchIds ?? []);
    const hash = await bcrypt.hash(b.password, 12);
    return this.db.transaction(async (tx) => {
      const [u] = await tx.insert(users).values({ companyId: a.companyId, username, fullName: b.fullName.trim(), email: b.email?.toLowerCase(), passwordHash: hash, driverIds: b.driverIds?.length ? [...new Set(b.driverIds)] : null }).returning();
      await tx.insert(userRoles).values(b.roleIds.map((roleId) => ({ userId: u.id, roleId })));
      if (b.branchIds?.length) await tx.insert(userBranches).values(b.branchIds.map((branchId) => ({ userId: u.id, branchId })));
      await this.audit.log(tx, a, { action: 'USUARIO_CREAR', entity: 'user', entityId: u.id, after: { username, roleIds: b.roleIds, branchIds: b.branchIds } });
      return { id: u.id, username: u.username, fullName: u.fullName };
    });
  }
  @Patch(':id') @Requires('usuarios.gestionar')
  async update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateUserDto) {
    const [u] = await this.db.select().from(users).where(and(eq(users.id, id), eq(users.companyId, a.companyId))); if (!u) throw new NotFoundException('Usuario inexistente');
    if (b.active === false && id === a.id) throw new BadRequestException('No podés desactivar tu propio usuario');
    if (b.roleIds) await this.checkRolesAndBranches(a, b.roleIds, b.branchIds ?? []);
    const set: Partial<typeof users.$inferInsert> = {};
    if (b.username && b.username.trim().toLowerCase() !== u.username) { const nuevo = b.username.trim().toLowerCase(); if (/\s/.test(nuevo)) throw new BadRequestException('El usuario no puede tener espacios'); const [ex] = await this.db.select({ id: users.id }).from(users).where(eq(users.username, nuevo)); if (ex) throw new ConflictException('Ese nombre de usuario ya existe'); set.username = nuevo; }
    if (b.driverIds !== undefined) { const ids = [...new Set(b.driverIds)]; if (ids.length) { const f = await this.db.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.companyId, a.companyId))); if (f.length !== ids.length) throw new BadRequestException('Alguno de los choferes elegidos no existe'); } set.driverIds = ids.length ? ids : null; }
    if (b.fullName) set.fullName = b.fullName.trim(); if (b.active !== undefined) set.active = b.active; if (b.password) { set.passwordHash = await bcrypt.hash(b.password, 12); set.failedLogins = 0; set.lockedUntil = null; }
    await this.db.transaction(async (tx) => {
      if (Object.keys(set).length) await tx.update(users).set(set).where(eq(users.id, id));
      if (b.roleIds) { await tx.delete(userRoles).where(eq(userRoles.userId, id)); await tx.insert(userRoles).values(b.roleIds.map((roleId) => ({ userId: id, roleId }))); }
      if (b.branchIds) { await tx.delete(userBranches).where(eq(userBranches.userId, id)); if (b.branchIds.length) await tx.insert(userBranches).values(b.branchIds.map((branchId) => ({ userId: id, branchId }))); }
      await this.audit.log(tx, a, { action: 'USUARIO_EDITAR', entity: 'user', entityId: id, after: { ...b, password: b.password ? '***' : undefined } });
    });
    return { id };
  }
  @Post('roles') @Requires('usuarios.gestionar')
  async createRole(@CurrentActor() a: Actor, @Body() b: RoleDto) {
    const known = await this.db.select().from(permissions).where(inArray(permissions.code, b.permissions.length ? b.permissions : ['-']));
    if (known.length !== new Set(b.permissions).size) throw new BadRequestException('Hay permisos que no existen');
    const [ex] = await this.db.select({ id: roles.id }).from(roles).where(and(eq(roles.companyId, a.companyId), eq(roles.name, b.name))); if (ex) throw new ConflictException('Ya existe un rol con ese nombre');
    return this.db.transaction(async (tx) => {
      const [r] = await tx.insert(roles).values({ companyId: a.companyId, name: b.name, description: b.description }).returning();
      if (known.length) await tx.insert(rolePermissions).values(known.map((p) => ({ roleId: r.id, permissionId: p.id })));
      await this.audit.log(tx, a, { action: 'ROL_CREAR', entity: 'role', entityId: r.id, after: b }); return r;
    });
  }
  private async checkRolesAndBranches(a: Actor, roleIds: string[], branchIds: string[]) {
    const rs = await this.db.select({ id: roles.id }).from(roles).where(and(eq(roles.companyId, a.companyId), inArray(roles.id, roleIds.length ? roleIds : [a.id])));
    if (roleIds.length && rs.length !== new Set(roleIds).size) throw new BadRequestException('Algún rol no existe');
    if (branchIds.length) { const bs = await this.db.select({ id: branches.id }).from(branches).where(and(eq(branches.companyId, a.companyId), inArray(branches.id, branchIds))); if (bs.length !== new Set(branchIds).size) throw new BadRequestException('Alguna sucursal no existe'); }
  }
}
@Module({ controllers: [UsersController] }) export class UsersModule {}
