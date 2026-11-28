import { CommsModule, CommsService } from '../comms/comms.module';
import { BadRequestException, Body, CanActivate, ConflictException, Controller, Delete, ExecutionContext, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, SetMetadata, StreamableFile, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsNumberString, IsObject, IsOptional, IsString, IsUUID, Length, MaxLength, ValidateNested } from 'class-validator';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import PDFDocument from 'pdfkit';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { Actor, CurrentActor, Public, Requires } from '../common/context';
import { D, Decimal, money, todayAR } from '../common/money';
import { AuditService } from '../audit/audit.service';
import { AccountsModule, AccountsService, fmtCuit, resolvePrices, validCuit } from '../accounts/accounts.module';
import { SalesModule, SalesService } from '../sales/sales.module';
import { notify } from './notify';
import {
  claims, companies, customerChangeRequests, customerContacts, customerFavorites, customerLedger, customerNotifications, customers, deliveryRuns, fiscalVouchers, notificationReads, pointsOfSale, portalInvites, portalUsers, productCategories,
  products, promotions, runStops, saleLines, sales, stockBalances, users, voucherSales,
  messages,
} from '../db/schema';

// ------------------------------------------------------------------ permisos del portal
export const PORTAL_PERMS = ['cuenta.ver', 'pedidos.crear', 'pedidos.ver', 'reclamos.crear', 'datos.editar', 'usuarios.gestionar'] as const;
export const PORTAL_ROLES: Record<string, string[]> = {
  DUENO: [...PORTAL_PERMS],
  ENCARGADO: ['cuenta.ver', 'pedidos.crear', 'pedidos.ver', 'reclamos.crear', 'datos.editar'],
  COMPRADOR: ['pedidos.crear', 'pedidos.ver', 'reclamos.crear'],
  ADMINISTRACION: ['cuenta.ver', 'pedidos.ver', 'reclamos.crear'],
  PERSONAL: ['pedidos.ver'],
};
const ROLE_NAMES = Object.keys(PORTAL_ROLES);
const CLAIM_KINDS = ['FALTANTE', 'PRODUCTO_EQUIVOCADO', 'CALIDAD', 'DIFERENCIA_PESO', 'FACTURACION', 'COBRANZA', 'DEMORA', 'DEVOLUCION'];
const SENSITIVE = ['tradeName', 'legalName', 'cuit', 'taxStatus', 'address'];
const DIRECT = ['phone', 'whatsapp', 'email', 'contactName', 'openingHours', 'receivingHours', 'businessType', 'visitWindow'];
const DAYS = ['DOM', 'LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB'];
const DAY_NAMES: Record<string, string> = { DOM: 'domingo', LUN: 'lunes', MAR: 'martes', MIE: 'miércoles', JUE: 'jueves', VIE: 'viernes', SAB: 'sábado' };
const PASSWORD_MIN = 10;

export interface PortalUser { id: string; companyId: string; customerId: string; username: string; fullName: string; role: string; perms: Set<string>; prefs: Record<string, boolean> }
const PPERMS = 'portalPerms';
export const PortalRequires = (...p: string[]) => SetMetadata(PPERMS, p);
const CurrentPortalUser = (_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().pu as PortalUser;
import { createParamDecorator } from '@nestjs/common';
export const PU = createParamDecorator(CurrentPortalUser);

@Injectable()
export class PortalGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector, @Inject(DB) private readonly db: Db) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest(); const h: string | undefined = req.headers['authorization'];
    if (!h?.startsWith('Bearer ')) throw new UnauthorizedException('Sesión no iniciada');
    let pl: { sub: string; realm?: string };
    try { pl = await this.jwt.verifyAsync(h.slice(7)); } catch { throw new UnauthorizedException('Sesión vencida o inválida'); }
    if (pl.realm !== 'portal') throw new UnauthorizedException('Sesión inválida');
    const [u] = await this.db.select().from(portalUsers).where(eq(portalUsers.id, pl.sub));
    if (!u || !u.active || u.status !== 'ACTIVO') throw new UnauthorizedException('Usuario inactivo o sin validar');
    const [c] = await this.db.select({ active: customers.active }).from(customers).where(eq(customers.id, u.customerId)); if (!c?.active) throw new UnauthorizedException('El comercio está inactivo');
    const perms = new Set<string>(u.role === 'DUENO' ? PORTAL_PERMS : (u.perms as string[]));
    req.pu = { id: u.id, companyId: u.companyId, customerId: u.customerId, username: u.username, fullName: u.fullName, role: u.role, perms, prefs: u.prefs as Record<string, boolean> } satisfies PortalUser;
    const need = this.reflector.getAllAndOverride<string[]>(PPERMS, [ctx.getHandler(), ctx.getClass()]) ?? [];
    const miss = need.filter((p) => !perms.has(p)); if (miss.length) throw new ForbiddenException('Tu usuario no tiene permiso para esta operación');
    return true;
  }
}

// ------------------------------------------------------------------ DTOs
class RegisterDto { @IsString() @Length(11, 13) cuit!: string; @IsOptional() @IsString() @Length(4, 20) inviteCode?: string; @IsString() @Length(3, 40) username!: string; @IsString() @Length(2, 120) fullName!: string; @IsString() @Length(PASSWORD_MIN, 100, { message: `La contraseña debe tener al menos ${PASSWORD_MIN} caracteres` }) password!: string; @IsOptional() @IsString() @MaxLength(40) phone?: string }
class LoginDto { @IsString() username!: string; @IsString() password!: string }
class ForgotDto { @IsString() username!: string }
class ResetDto { @IsString() username!: string; @IsString() @Length(6, 20) code!: string; @IsString() @Length(PASSWORD_MIN, 100) password!: string }
class PasswordDto { @IsString() current!: string; @IsString() @Length(PASSWORD_MIN, 100, { message: `La contraseña debe tener al menos ${PASSWORD_MIN} caracteres` }) next!: string }
class PrefsDto { @IsObject() prefs!: Record<string, boolean> }
class OrderLineDto { @IsUUID() productId!: string; @IsNumberString() quantity!: string }
class OrderDto { @IsArray() @ArrayMinSize(1, { message: 'El carrito está vacío' }) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => OrderLineDto) lines!: OrderLineDto[]; @IsOptional() @IsString() @MaxLength(300) notes?: string; @IsOptional() @IsString() deliveryDate?: string; @IsOptional() @IsString() @Length(8, 80) clientRequestId?: string }
class CancelDto { @IsString() @Length(5, 200, { message: 'Indicá el motivo (mínimo 5 caracteres)' }) reason!: string }
class ClaimDto { @IsIn(CLAIM_KINDS) kind!: string; @IsString() @Length(5, 2000) description!: string; @IsOptional() @IsUUID() saleId?: string; @IsOptional() @IsUUID() ledgerId?: string; @IsOptional() @IsArray() @ArrayMaxSize(3) @IsString({ each: true }) @MaxLength(700000, { each: true }) photos?: string[] }
class ReviewDto { @IsUUID() ledgerId!: string; @IsString() @Length(5, 1000) description!: string }
class ChangesDto { @IsObject() changes!: Record<string, any> }
class ContactDto { @IsString() @Length(2, 120) name!: string; @IsOptional() @IsString() @MaxLength(80) position?: string; @IsOptional() @IsString() @MaxLength(40) phone?: string; @IsOptional() @IsString() @MaxLength(120) email?: string; @IsOptional() @IsString() @MaxLength(300) notes?: string }
class SubUserDto { @IsString() @Length(3, 40) username!: string; @IsString() @Length(2, 120) fullName!: string; @IsIn(ROLE_NAMES) role!: string; @IsString() @Length(PASSWORD_MIN, 100) password!: string; @IsOptional() @IsArray() @IsIn([...PORTAL_PERMS], { each: true }) perms?: string[] }
class UpdateSubUserDto { @IsOptional() @IsIn(ROLE_NAMES) role?: string; @IsOptional() @IsArray() @IsIn([...PORTAL_PERMS], { each: true }) perms?: string[]; @IsOptional() @IsBoolean() active?: boolean; @IsOptional() @IsString() @Length(PASSWORD_MIN, 100) password?: string }
class ReadDto { @IsOptional() @IsArray() @IsUUID('all', { each: true }) ids?: string[]; @IsOptional() @IsBoolean() all?: boolean }
class InviteDto { @IsUUID() customerId!: string; @IsOptional() @IsBoolean() sendEmail?: boolean }
class ResetCodeDto { @IsOptional() @IsBoolean() sendEmail?: boolean }
class DecideDto { @IsOptional() @IsString() @MaxLength(300) note?: string }
class SettingsDto { @IsOptional() @IsBoolean() portalEnabled?: boolean; @IsOptional() @IsNumberString() portalMinOrder?: string; @IsOptional() @IsUUID() portalPointOfSaleId?: string }
class PromoDto { @IsString() @Length(2, 120) name!: string; @IsOptional() @IsString() @MaxLength(300) description?: string; @IsOptional() @IsUUID() productId?: string; @IsOptional() @IsUUID() categoryId?: string; @IsNumberString() discountPct!: string; @IsOptional() @IsNumberString() minQuantity?: string; @IsString() validFrom!: string; @IsString() validTo!: string }
class UpdatePromoDto { @IsOptional() @IsString() @Length(2, 120) name?: string; @IsOptional() @IsString() @MaxLength(300) description?: string; @IsOptional() @IsNumberString() discountPct?: string; @IsOptional() @IsNumberString() minQuantity?: string; @IsOptional() @IsString() validFrom?: string; @IsOptional() @IsString() validTo?: string; @IsOptional() @IsBoolean() active?: boolean }
class ClaimUpdateDto { @IsOptional() @IsIn(['ABIERTO', 'EN_REVISION', 'RESUELTO', 'RECHAZADO']) status?: string; @IsOptional() @IsUUID() assignedToId?: string; @IsOptional() @IsString() @MaxLength(1000) resolution?: string }

const CLAIM_LABEL: Record<string, string> = { FALTANTE: 'Faltantes', PRODUCTO_EQUIVOCADO: 'Productos equivocados', CALIDAD: 'Calidad', DIFERENCIA_PESO: 'Diferencias de peso', FACTURACION: 'Facturación', COBRANZA: 'Cobranzas', DEMORA: 'Demoras', DEVOLUCION: 'Devoluciones' };
const isDataImage = (s: string) => /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(s);

// ------------------------------------------------------------------ servicio
@Injectable()
export class PortalService {
  constructor(@Inject(DB) private readonly db: Db, private readonly jwt: JwtService, private readonly audit: AuditService, private readonly acc: AccountsService, private readonly salesSvc: SalesService) {}

  private async company() { const [c] = await this.db.select().from(companies).limit(1); if (!c) throw new NotFoundException('Empresa no configurada'); return c; }

  /** Usuario de sistema (inactivo, sin login) al que se atribuyen los pedidos del portal. */
  async systemActor(companyId: string): Promise<Actor> {
    const username = `portal.${companyId.slice(0, 8)}`; let [u] = await this.db.select().from(users).where(eq(users.username, username));
    if (!u) [u] = await this.db.insert(users).values({ companyId, username, fullName: 'Portal de clientes', passwordHash: await bcrypt.hash(randomBytes(24).toString('hex'), 4), active: false }).onConflictDoNothing().returning();
    if (!u) [u] = await this.db.select().from(users).where(eq(users.username, username));
    return { id: u.id, companyId, username, fullName: u.fullName, permissions: new Set(['ventas.crear', 'ventas.descuentos', 'ventas.ver', 'ventas.ver_todas_sucursales', 'clientes.ver']), branchIds: [] };
  }

  // ---------------------------------------------------------- alta / acceso
  async register(b: RegisterDto) {
    const generic = { ok: true, message: 'Recibimos tu solicitud. Si los datos coinciden con un cliente, la distribuidora la validará y te avisará.' };
    if (!validCuit(b.cuit)) throw new BadRequestException('El CUIT no es válido');
    const username = b.username.trim().toLowerCase(); if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new BadRequestException('El usuario solo puede tener letras, números, punto, guion y guion bajo');
    const co = await this.company(); if (!co.portalEnabled) throw new ForbiddenException('El portal no está habilitado');
    const [taken] = await this.db.select({ id: portalUsers.id }).from(portalUsers).where(eq(portalUsers.username, username)); if (taken) throw new ConflictException('Ese nombre de usuario ya está en uso');
    const [c] = await this.db.select().from(customers).where(and(eq(customers.companyId, co.id), eq(customers.cuit, fmtCuit(b.cuit)), eq(customers.active, true)));
    if (!c) { await this.audit.log(this.db, null, { action: 'PORTAL_REGISTRO_SIN_CLIENTE', entity: 'portal_user', reason: `cuit=${b.cuit}` }); return generic; }
    let status = 'PENDIENTE';
    if (b.inviteCode) {
      const invs = await this.db.select().from(portalInvites).where(and(eq(portalInvites.customerId, c.id), isNull(portalInvites.usedAt))); let hit: typeof invs[number] | undefined;
      for (const i of invs) if (i.expiresAt > new Date() && await bcrypt.compare(b.inviteCode.trim().toUpperCase(), i.codeHash)) { hit = i; break; }
      if (!hit) throw new BadRequestException('El código de invitación no es válido o venció');
      await this.db.update(portalInvites).set({ usedAt: new Date() }).where(eq(portalInvites.id, hit.id)); status = 'ACTIVO';
    }
    const [hasOwner] = await this.db.select({ id: portalUsers.id }).from(portalUsers).where(and(eq(portalUsers.customerId, c.id), eq(portalUsers.role, 'DUENO'), eq(portalUsers.status, 'ACTIVO')));
    if (hasOwner && status === 'ACTIVO') status = 'ACTIVO'; // con invitación puede sumarse otro dueño
    const [u] = await this.db.insert(portalUsers).values({ companyId: co.id, customerId: c.id, username, fullName: b.fullName.trim(), role: 'DUENO', perms: PORTAL_ROLES.DUENO, passwordHash: await bcrypt.hash(b.password, 12), status, phone: b.phone }).returning();
    await this.audit.log(this.db, null, { action: 'PORTAL_REGISTRO', entity: 'portal_user', entityId: u.id, reason: `cliente=${c.code} estado=${status}` });
    return status === 'ACTIVO' ? { ok: true, active: true, message: 'Cuenta creada. Ya podés ingresar.' } : generic;
  }

  async login(b: LoginDto, meta: { ip?: string }) {
    const [u] = await this.db.select().from(portalUsers).where(eq(portalUsers.username, b.username.trim().toLowerCase()));
    const fail = () => new UnauthorizedException('Usuario o contraseña incorrectos');
    if (!u) throw fail();
    if (u.lockedUntil && u.lockedUntil > new Date()) throw new UnauthorizedException('Cuenta bloqueada temporalmente por intentos fallidos. Probá más tarde.');
    if (!(await bcrypt.compare(b.password, u.passwordHash))) {
      const fails = u.failedLogins + 1; const lock = fails >= 5 ? new Date(Date.now() + 15 * 60_000) : null;
      await this.db.update(portalUsers).set({ failedLogins: lock ? 0 : fails, lockedUntil: lock }).where(eq(portalUsers.id, u.id)); throw fail();
    }
    if (u.status === 'PENDIENTE') throw new UnauthorizedException('Tu cuenta todavía no fue validada por la distribuidora');
    if (u.status === 'RECHAZADO' || !u.active) throw new UnauthorizedException('Tu cuenta no está habilitada. Comunicate con la distribuidora');
    await this.db.update(portalUsers).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(portalUsers.id, u.id));
    return { token: await this.jwt.signAsync({ sub: u.id, realm: 'portal' }, { expiresIn: '12h' }), user: { id: u.id, username: u.username, fullName: u.fullName, role: u.role } };
  }

  async forgot(b: ForgotDto) { await this.audit.log(this.db, null, { action: 'PORTAL_RECUPERO_SOLICITADO', entity: 'portal_user', reason: `usuario=${b.username}` }); return { ok: true, message: 'Si el usuario existe, la distribuidora te dará un código para elegir una contraseña nueva.' }; }
  async reset(b: ResetDto) {
    const [u] = await this.db.select().from(portalUsers).where(eq(portalUsers.username, b.username.trim().toLowerCase()));
    if (!u || !u.resetHash || !u.resetExpires || u.resetExpires < new Date() || !(await bcrypt.compare(b.code.trim().toUpperCase(), u.resetHash))) throw new BadRequestException('El código no es válido o venció');
    await this.db.update(portalUsers).set({ passwordHash: await bcrypt.hash(b.password, 12), resetHash: null, resetExpires: null, failedLogins: 0, lockedUntil: null }).where(eq(portalUsers.id, u.id));
    await this.audit.log(this.db, null, { action: 'PORTAL_CLAVE_RESTABLECIDA', entity: 'portal_user', entityId: u.id }); return { ok: true };
  }
  async changePassword(pu: PortalUser, b: PasswordDto) {
    const [u] = await this.db.select().from(portalUsers).where(eq(portalUsers.id, pu.id));
    if (!(await bcrypt.compare(b.current, u.passwordHash))) throw new UnauthorizedException('La contraseña actual no es correcta');
    await this.db.update(portalUsers).set({ passwordHash: await bcrypt.hash(b.next, 12) }).where(eq(portalUsers.id, pu.id)); return { ok: true };
  }

  // ---------------------------------------------------------- cuenta corriente
  async customer(pu: PortalUser) { const [c] = await this.db.select().from(customers).where(eq(customers.id, pu.customerId)); return c; }
  /** Deuda abierta: el saldo se imputa a las ventas más nuevas (igual que el reporte de antigüedad de saldos). */
  async receivables(customerId: string) {
    const [c] = await this.db.select().from(customers).where(eq(customers.id, customerId));
    const [bal] = await this.db.select({ b: sql<string>`coalesce(sum(${customerLedger.amount}),0)::text` }).from(customerLedger).where(eq(customerLedger.customerId, customerId));
    const balance = D(bal.b); const today = todayAR(); const items: { saleId: string | null; number: number | null; dueDate: string | null; amount: string; overdue: boolean }[] = [];
    let overdue = D(0), upcoming = D(0);
    if (balance.gt(0)) {
      let left = balance; const ss = await this.db.select().from(sales).where(and(eq(sales.customerId, customerId), sql`${sales.status} <> 'ANULADA'`, or(eq(sales.paymentTerm, 'CUENTA_CORRIENTE'), inArray(sales.origin, ['PREVENTA', 'PORTAL']))!)).orderBy(desc(sales.createdAt));
      for (const s of ss) {
        if (left.lte(0)) break; const part = D(s.total).lt(left) ? D(s.total) : left; left = left.minus(part);
        const d = new Date(s.createdAt.getTime() + c.paymentTermDays * 86400000); const due = d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }); const od = due < today;
        items.push({ saleId: s.id, number: s.number, dueDate: due, amount: money(part), overdue: od }); if (od) overdue = overdue.plus(part); else upcoming = upcoming.plus(part);
      }
      if (left.gt(0)) { items.push({ saleId: null, number: null, dueDate: null, amount: money(left), overdue: true }); overdue = overdue.plus(left); }
    }
    const limit = D(c.creditLimit);
    return { balance: money(balance), overdue: money(overdue), upcoming: money(upcoming), creditLimit: money(limit), available: limit.gt(0) ? money(Decimal.max(limit.minus(balance), 0)) : null, items: items.reverse() };
  }
  private ledgerLabel(k: string) { return ({ VENTA: 'Pedido', AJUSTE_VENTA: 'Ajuste por entrega', ANULACION_VENTA: 'Pedido cancelado', COBRO: 'Pago', ANULACION_COBRO: 'Pago anulado', AJUSTE: 'Ajuste' } as Record<string, string>)[k] ?? k; }
  async statement(customerId: string, from?: string, to?: string) {
    const all = await this.db.select({ l: customerLedger, num: sales.number }).from(customerLedger).leftJoin(sales, eq(sales.id, customerLedger.saleId)).where(eq(customerLedger.customerId, customerId)).orderBy(asc(customerLedger.createdAt), asc(customerLedger.id));
    let run = D(0); const dayOf = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    const rows = all.map(({ l, num }) => { run = run.plus(l.amount); return { id: l.id, date: dayOf(l.createdAt), kind: l.kind, label: this.ledgerLabel(l.kind), detail: num ? `Pedido #${num}` : l.reason ?? '', amount: money(l.amount), runningBalance: money(run) }; });
    const filtered = rows.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
    return { balance: money(run), rows: filtered.reverse() };
  }
  async statementPdf(pu: PortalUser, from?: string, to?: string) {
    const [co] = await this.db.select().from(companies).where(eq(companies.id, pu.companyId)); const c = await this.customer(pu); const st = await this.statement(c.id, from, to); const rc = await this.receivables(c.id);
    const doc = new PDFDocument({ size: 'A4', margin: 40 }); const chunks: Buffer[] = []; doc.on('data', (x: Buffer) => chunks.push(x)); const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
    doc.fontSize(16).text(co.name, { continued: false }).fontSize(11).fillColor('#555').text('Estado de cuenta').fillColor('#000').moveDown(0.5);
    doc.fontSize(10).text(`Cliente: ${c.tradeName} (${c.code})${c.cuit ? ` · CUIT ${c.cuit}` : ''}`).text(`Emitido: ${todayAR()}${from || to ? ` · Período: ${from ?? 'inicio'} a ${to ?? 'hoy'}` : ''}`).moveDown(0.3);
    doc.text(`Saldo actual: $ ${rc.balance}   ·   Vencido: $ ${rc.overdue}   ·   A vencer: $ ${rc.upcoming}`).moveDown(0.8);
    const cols = [40, 100, 330, 430, 500]; const head = () => { doc.font('Helvetica-Bold').fontSize(9); doc.text('Fecha', cols[0], doc.y, { continued: false }); const y = doc.y - 11; doc.text('Concepto', cols[1], y).text('Importe', cols[2], y, { width: 90, align: 'right' }).text('Saldo', cols[3], y, { width: 90, align: 'right' }); doc.moveTo(40, doc.y + 2).lineTo(555, doc.y + 2).stroke(); doc.moveDown(0.4).font('Helvetica'); };
    head(); doc.fontSize(9);
    for (const r of st.rows) {
      if (doc.y > 770) { doc.addPage(); head(); doc.fontSize(9); }
      const y = doc.y; doc.text(r.date, cols[0], y, { width: 58 }).text(`${r.label}${r.detail ? ' — ' + r.detail : ''}`.slice(0, 60), cols[1], y, { width: 225 }).text(r.amount, cols[2], y, { width: 90, align: 'right' }).text(r.runningBalance, cols[3], y, { width: 90, align: 'right' }); doc.moveDown(0.3);
    }
    if (!st.rows.length) doc.text('Sin movimientos en el período.');
    doc.moveDown().fontSize(8).fillColor('#666').text('Los importes de pedidos pesables pueden ajustarse según el peso efectivamente despachado. Este estado no reemplaza comprobantes fiscales.'); doc.end(); return done;
  }

  // ---------------------------------------------------------- catálogo
  async posFor(companyId: string) {
    const [co] = await this.db.select().from(companies).where(eq(companies.id, companyId));
    if (co.portalPointOfSaleId) { const [p] = await this.db.select().from(pointsOfSale).where(eq(pointsOfSale.id, co.portalPointOfSaleId)); if (p?.active) return p; }
    const [p] = await this.db.select({ p: pointsOfSale }).from(pointsOfSale).where(eq(pointsOfSale.active, true)).orderBy(asc(pointsOfSale.code)).limit(1); return p?.p;
  }
  private promoFor(ps: (typeof promotions.$inferSelect)[], p: { id: string; categoryId: string | null }) {
    const t = todayAR(); const m = ps.filter((x) => x.active && x.validFrom <= t && x.validTo >= t && (x.productId ? x.productId === p.id : x.categoryId ? x.categoryId === p.categoryId : true));
    return m.sort((a, b) => Number(b.discountPct) - Number(a.discountPct))[0];
  }
  async activePromos(companyId: string) { return this.db.select().from(promotions).where(and(eq(promotions.companyId, companyId), eq(promotions.active, true), lte(promotions.validFrom, todayAR()), gte(promotions.validTo, todayAR()))); }
  async catalog(pu: PortalUser, q: { q?: string; categoryId?: string; favorites?: boolean; promo?: boolean; ids?: string[] }) {
    const c = await this.customer(pu); const pos = await this.posFor(pu.companyId); const cond = [eq(products.companyId, pu.companyId), eq(products.active, true)];
    if (q.q) cond.push(or(ilike(products.name, `%${q.q}%`), ilike(products.code, `%${q.q}%`), ilike(products.brand, `%${q.q}%`))!); if (q.categoryId) cond.push(eq(products.categoryId, q.categoryId)); if (q.ids?.length) cond.push(inArray(products.id, q.ids));
    const ps = await this.db.select().from(products).where(and(...cond)).orderBy(asc(products.name)).limit(500);
    const prices = await resolvePrices(this.db, c, ps.map((p) => ({ id: p.id, price: p.price })));
    const favs = new Set((await this.db.select({ id: customerFavorites.productId }).from(customerFavorites).where(eq(customerFavorites.customerId, c.id))).map((f) => f.id));
    const stock = new Map<string, string>(); if (pos) for (const s of await this.db.select().from(stockBalances).where(eq(stockBalances.warehouseId, pos.warehouseId))) stock.set(s.productId, s.onHand);
    const cats = new Map((await this.db.select().from(productCategories).where(eq(productCategories.companyId, pu.companyId))).map((x) => [x.id, x.name])); const promos = await this.activePromos(pu.companyId);
    let out = ps.map((p) => {
      const price = D(prices.get(p.id) ?? p.price); const pr = this.promoFor(promos, p); const onHand = D(stock.get(p.id) ?? 0);
      return { id: p.id, code: p.code, name: p.name, brand: p.brand, category: p.categoryId ? cats.get(p.categoryId) ?? null : null, categoryId: p.categoryId, presentation: p.presentation, unit: p.soldByWeight ? 'kg' : 'unidad', soldByWeight: p.soldByWeight,
        price: money(price), promo: pr ? { name: pr.name, discountPct: pr.discountPct, minQuantity: pr.minQuantity, promoPrice: money(price.times(D(100).minus(pr.discountPct)).div(100)) } : null,
        hasImage: !!p.imageUrl, available: onHand.lte(0) ? 'NO' : onHand.lt(p.soldByWeight ? 5 : 5) ? 'POCO' : 'SI', favorite: favs.has(p.id),
        weightNote: p.soldByWeight ? 'Producto pesable: el importe final depende del peso despachado.' : null };
    });
    if (q.favorites) out = out.filter((p) => p.favorite); if (q.promo) out = out.filter((p) => p.promo);
    return out;
  }
  async quote(pu: PortalUser, lines: { productId: string; quantity: string }[]) {
    const c = await this.customer(pu); const merged = new Map<string, Decimal>(); for (const l of lines) merged.set(l.productId, (merged.get(l.productId) ?? D(0)).plus(l.quantity));
    const ps = await this.db.select().from(products).where(and(eq(products.companyId, pu.companyId), inArray(products.id, [...merged.keys()]))); const prices = await resolvePrices(this.db, c, ps.map((p) => ({ id: p.id, price: p.price }))); const promos = await this.activePromos(pu.companyId);
    let total = D(0); const out = [...merged.entries()].map(([id, q]) => {
      const p = ps.find((x) => x.id === id); if (!p || !p.active) throw new BadRequestException('Hay un producto que ya no está disponible'); if (!q.gt(0)) throw new BadRequestException(`La cantidad de "${p.name}" debe ser mayor a cero`);
      if (!p.soldByWeight && !q.isInteger()) throw new BadRequestException(`"${p.name}" se vende por unidad: la cantidad debe ser entera`);
      const pr = this.promoFor(promos, p); const pct = pr && q.gte(pr.minQuantity) ? D(pr.discountPct) : D(0); const price = D(prices.get(p.id) ?? p.price); const t = q.times(price).times(D(100).minus(pct)).div(100).toDecimalPlaces(2); total = total.plus(t);
      return { productId: id, quantity: q.toString(), discountPct: pct.toString(), total: t.toString(), name: p.name };
    });
    return { lines: out, total };
  }

  // ---------------------------------------------------------- pedidos
  async orderStatus(s: typeof sales.$inferSelect, lines: (typeof saleLines.$inferSelect)[]) {
    let status: string;
    if (s.status === 'ANULADA') status = 'CANCELADO';
    else if (s.status === 'COMPLETA' || s.status === 'ENTREGADA') status = lines.some((l) => l.quantityDelivered !== null && D(l.quantityDelivered).lt(l.quantityRequested)) ? 'ENTREGADO_PARCIALMENTE' : 'ENTREGADO';
    else if (s.status === 'DESPACHADA') { const [r] = await this.db.select({ st: deliveryRuns.status }).from(runStops).innerJoin(deliveryRuns, eq(deliveryRuns.id, runStops.runId)).where(eq(runStops.saleId, s.id)); status = r?.st === 'EN_CURSO' ? 'EN_REPARTO' : 'DESPACHADO'; }
    else if (s.status === 'PREPARADA') status = s.fiscalStatus !== 'SIN_FACTURAR' ? 'FACTURADO' : 'PREPARADO';
    else if (s.status === 'BORRADOR') status = 'RECIBIDO'; else status = 'CONFIRMADO';
    return status;
  }
  async orderView(pu: PortalUser, id: string, detail = true) {
    const [s] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.customerId, pu.customerId))); if (!s) throw new NotFoundException('Pedido inexistente');
    const ls = await this.db.select().from(saleLines).where(eq(saleLines.saleId, id)); const status = await this.orderStatus(s, ls);
    const base = { id: s.id, number: s.number, createdAt: s.createdAt, deliveryDate: s.deliveryDate, status, invoiced: s.fiscalStatus !== 'SIN_FACTURAR', total: s.total, discount: s.discount, origin: s.origin, canCancel: s.status === 'CONFIRMADA' && s.origin === 'PORTAL' && s.fiscalStatus === 'SIN_FACTURAR', cancelReason: s.cancelReason, weightNote: ls.length ? 'El importe final puede variar según el peso efectivamente despachado.' : null };
    if (!detail) return base;
    const lines = ls.map((l) => ({ id: l.id, productId: l.productId, description: l.description, requested: l.quantityRequested, delivered: l.quantityDelivered, unitPrice: l.unitPrice, discount: l.discount, total: l.total }));
    const [stop] = await this.db.select({ stop: runStops, run: deliveryRuns }).from(runStops).innerJoin(deliveryRuns, eq(deliveryRuns.id, runStops.runId)).where(eq(runStops.saleId, id));
    let driver: any = null; if (stop?.run.driverId && (status === 'EN_REPARTO' || status === 'DESPACHADO')) { const [d] = await this.db.select({ fullName: users.fullName }).from(users).where(eq(users.id, stop.run.driverId)); driver = { firstName: d?.fullName.split(' ')[0] ?? null, etaMinutes: stop.stop.etaSeconds ? Math.round(stop.stop.etaSeconds / 60) : null }; }
    const vouchers = await this.db.select({ type: fiscalVouchers.type, pos: fiscalVouchers.pointOfSale, number: fiscalVouchers.number, date: fiscalVouchers.issueDate, amount: voucherSales.amount }).from(voucherSales).innerJoin(fiscalVouchers, eq(fiscalVouchers.id, voucherSales.voucherId)).where(and(eq(voucherSales.saleId, id), eq(fiscalVouchers.status, 'VIGENTE')));
    const flow = ['RECIBIDO', 'CONFIRMADO', 'PREPARADO', 'DESPACHADO', 'EN_REPARTO', 'ENTREGADO']; const at = status === 'ENTREGADO_PARCIALMENTE' ? 5 : flow.indexOf(status);
    return { ...base, notes: s.notes, lines, driver, vouchers, steps: status === 'CANCELADO' ? [] : flow.map((k, i) => ({ key: k, done: i <= at })), salesperson: await this.salespersonInfo(pu.customerId) };
  }
  async salespersonInfo(customerId: string) {
    const [c] = await this.db.select().from(customers).where(eq(customers.id, customerId)); if (!c?.salespersonId) return null;
    const [u] = await this.db.select().from(users).where(eq(users.id, c.salespersonId)); if (!u) return null;
    return { name: u.fullName, phone: u.phone, whatsapp: u.whatsapp, nextVisit: this.nextVisit(c), visitDays: ((c.visitDays as string[] | null) ?? []).map((d) => DAY_NAMES[d] ?? d), visitWindow: c.visitWindow };
  }
  nextVisit(c: typeof customers.$inferSelect) {
    const days = (c.visitDays as string[] | null) ?? []; if (!days.length) return null; const base = new Date(`${todayAR()}T12:00:00Z`);
    for (let i = 0; i < 8; i++) { const d = new Date(base.getTime() + i * 86400000); if (days.includes(DAYS[d.getUTCDay()])) return { date: d.toISOString().slice(0, 10), dayName: DAY_NAMES[DAYS[d.getUTCDay()]], window: c.visitWindow }; }
    return null;
  }
  async listOrders(pu: PortalUser, status?: string) {
    const ss = await this.db.select().from(sales).where(and(eq(sales.customerId, pu.customerId), sql`${sales.status} <> 'BORRADOR'`)).orderBy(desc(sales.createdAt)).limit(100);
    const lines = ss.length ? await this.db.select().from(saleLines).where(inArray(saleLines.saleId, ss.map((s) => s.id))) : [];
    const out = []; for (const s of ss) { const st = await this.orderStatus(s, lines.filter((l) => l.saleId === s.id)); out.push({ id: s.id, number: s.number, createdAt: s.createdAt, deliveryDate: s.deliveryDate, status: st, invoiced: s.fiscalStatus !== 'SIN_FACTURAR', total: s.total, origin: s.origin, items: lines.filter((l) => l.saleId === s.id).length }); }
    return status ? out.filter((o) => (status === 'PENDIENTES' ? !['ENTREGADO', 'ENTREGADO_PARCIALMENTE', 'CANCELADO'].includes(o.status) : o.status === status)) : out;
  }
  async createOrder(pu: PortalUser, b: OrderDto) {
    const co = await this.company(); if (!co.portalEnabled) throw new ForbiddenException('El portal no está tomando pedidos en este momento');
    const c = await this.customer(pu); if (c.creditBlocked) throw new ConflictException('Tu cuenta tiene el crédito bloqueado: comunicate con la distribuidora para regularizarla');
    if (b.deliveryDate && b.deliveryDate < todayAR()) throw new BadRequestException('La fecha de entrega no puede ser anterior a hoy');
    const pos = await this.posFor(pu.companyId); if (!pos) throw new ConflictException('La distribuidora todavía no habilitó la toma de pedidos');
    const q = await this.quote(pu, b.lines); const min = D(co.portalMinOrder); if (q.total.lt(min)) throw new BadRequestException(`El pedido mínimo es de $${money(min)} (tu carrito suma $${money(q.total)})`);
    const sys = await this.systemActor(pu.companyId); const term = c.kind !== 'CONSUMIDOR_FINAL' && D(c.creditLimit).gt(0) ? 'CUENTA_CORRIENTE' : 'CONTADO';
    const sale = await this.salesSvc.create(sys, { pointOfSaleId: pos.id, customerId: c.id, paymentTerm: term, origin: 'PORTAL', clientRequestId: b.clientRequestId, deliveryDate: b.deliveryDate, notes: `[Portal: ${pu.fullName}]${b.notes ? ' ' + b.notes : ''}`.slice(0, 300), lines: q.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, discountPct: l.discountPct })) } as any);
    return this.orderView(pu, sale.id);
  }
  async cancelOrder(pu: PortalUser, id: string, reason: string) {
    const [s] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.customerId, pu.customerId))); if (!s) throw new NotFoundException('Pedido inexistente');
    if (s.origin !== 'PORTAL' || s.status !== 'CONFIRMADA') throw new ConflictException('Este pedido ya no se puede cancelar desde el portal: comunicate con la distribuidora');
    await this.salesSvc.cancel(await this.systemActor(pu.companyId), id, `Cancelado por el cliente (${pu.fullName}): ${reason}`); return this.orderView(pu, id);
  }
  async repeat(pu: PortalUser, id: string) {
    const o = (await this.orderView(pu, id)) as any; const cat = await this.catalog(pu, { ids: o.lines!.map((l: any) => l.productId) }); const items: any[] = [], skipped: string[] = [];
    for (const l of o.lines!) { const p = cat.find((x) => x.id === l.productId); if (!p || p.available === 'NO') skipped.push(l.description); else items.push({ productId: p.id, quantity: l.requested }); }
    return { items, skipped };
  }
  async home(pu: PortalUser) {
    const c = await this.customer(pu); const [co] = await this.db.select().from(companies).where(eq(companies.id, pu.companyId));
    const seeAcc = pu.perms.has('cuenta.ver'); const rc = seeAcc ? await this.receivables(c.id) : null;
    const orders = pu.perms.has('pedidos.ver') ? await this.listOrders(pu) : [];
    const pending = orders.filter((o) => !['ENTREGADO', 'ENTREGADO_PARCIALMENTE', 'CANCELADO'].includes(o.status));
    const nextDelivery = pending.filter((o) => o.deliveryDate).sort((a, b) => String(a.deliveryDate).localeCompare(String(b.deliveryDate)))[0] ?? null;
    const invoices = seeAcc ? await this.db.select({ id: fiscalVouchers.id, type: fiscalVouchers.type, pos: fiscalVouchers.pointOfSale, number: fiscalVouchers.number, date: fiscalVouchers.issueDate, total: fiscalVouchers.total }).from(fiscalVouchers).where(and(eq(fiscalVouchers.customerId, c.id), eq(fiscalVouchers.status, 'VIGENTE'))).orderBy(desc(fiscalVouchers.issueDate), desc(fiscalVouchers.createdAt)).limit(5) : [];
    const promos = (await this.activePromos(pu.companyId)).map((p) => ({ id: p.id, name: p.name, description: p.description, discountPct: p.discountPct, validTo: p.validTo }));
    const n = await this.notifications(pu); const sp = await this.salespersonInfo(c.id);
    return { business: { name: c.tradeName, code: c.code }, distributor: { name: co.name, phone: null }, account: rc, recentOrders: orders.slice(0, 5), pendingOrders: pending, nextDelivery, nextVisit: sp?.nextVisit ?? null, salesperson: sp, invoices, promotions: promos, unread: n.unread, minOrder: co.portalMinOrder };
  }

  // ---------------------------------------------------------- notificaciones
  async notifications(pu: PortalUser) {
    const rows = await this.db.select().from(customerNotifications).where(eq(customerNotifications.customerId, pu.customerId)).orderBy(desc(customerNotifications.createdAt)).limit(100);
    const reads = new Set((await this.db.select({ id: notificationReads.notificationId }).from(notificationReads).where(eq(notificationReads.portalUserId, pu.id))).map((r) => r.id));
    const shown = rows.filter((n) => n.category === 'servicio' || pu.prefs[n.category] !== false).map((n) => ({ id: n.id, category: n.category, title: n.title, body: n.body, saleId: n.saleId, createdAt: n.createdAt, read: reads.has(n.id) }));
    return { unread: shown.filter((n) => !n.read).length, items: shown };
  }
  async markRead(pu: PortalUser, b: ReadDto) {
    const n = await this.notifications(pu); const ids = b.all ? n.items.filter((x) => !x.read).map((x) => x.id) : (b.ids ?? []).filter((id) => n.items.some((x) => x.id === id && !x.read));
    if (ids.length) await this.db.insert(notificationReads).values(ids.map((id) => ({ notificationId: id, portalUserId: pu.id }))).onConflictDoNothing(); return { ok: true, marked: ids.length };
  }

  // ---------------------------------------------------------- reclamos
  async createClaim(pu: PortalUser, b: ClaimDto, ledgerId?: string) {
    if (b.saleId) { const [s] = await this.db.select({ id: sales.id }).from(sales).where(and(eq(sales.id, b.saleId), eq(sales.customerId, pu.customerId))); if (!s) throw new NotFoundException('Pedido inexistente'); }
    const lid = ledgerId ?? b.ledgerId; if (lid) { const [l] = await this.db.select({ id: customerLedger.id }).from(customerLedger).where(and(eq(customerLedger.id, lid), eq(customerLedger.customerId, pu.customerId))); if (!l) throw new NotFoundException('Movimiento inexistente'); }
    for (const p of b.photos ?? []) if (!isDataImage(p)) throw new BadRequestException('Las fotos deben ser imágenes PNG, JPG o WEBP');
    return this.db.transaction(async (tx) => {
      const [n] = await tx.update(companies).set({ lastClaimNumber: sql`${companies.lastClaimNumber} + 1` }).where(eq(companies.id, pu.companyId)).returning({ n: companies.lastClaimNumber });
      const [r] = await tx.insert(claims).values({ companyId: pu.companyId, number: n.n, customerId: pu.customerId, saleId: b.saleId, ledgerId: lid, kind: b.kind, description: b.description, photos: b.photos ?? [], portalUserId: pu.id }).returning();
      await this.audit.log(tx, null, { action: 'RECLAMO_CREAR', entity: 'claim', entityId: r.id, reason: `portal:${pu.username} #${r.number} ${b.kind}` }); return r;
    });
  }
  claimView(r: typeof claims.$inferSelect, withPhotos = true) { return { id: r.id, number: r.number, kind: r.kind, kindLabel: CLAIM_LABEL[r.kind], description: r.description, status: r.status, resolution: r.resolution, saleId: r.saleId, ledgerId: r.ledgerId, createdAt: r.createdAt, resolvedAt: r.resolvedAt, photos: withPhotos ? r.photos : undefined, photoCount: (r.photos as string[]).length }; }

  // ---------------------------------------------------------- datos del comercio
  async business(pu: PortalUser) {
    const c = await this.customer(pu); const pend = await this.db.select().from(customerChangeRequests).where(eq(customerChangeRequests.customerId, c.id)).orderBy(desc(customerChangeRequests.createdAt)).limit(10);
    return { code: c.code, tradeName: c.tradeName, legalName: c.legalName, cuit: c.cuit, taxStatus: c.taxStatus, address: c.address, phone: c.phone, whatsapp: c.whatsapp, email: c.email, contactName: c.contactName, businessType: c.businessType, openingHours: c.openingHours, receivingHours: c.receivingHours, visitDays: c.visitDays, visitWindow: c.visitWindow, changeRequests: pend };
  }
  async requestChanges(pu: PortalUser, changes: Record<string, any>) {
    const c = await this.customer(pu); const direct: Record<string, any> = {}, sens: Record<string, any> = {};
    for (const [k, v] of Object.entries(changes)) {
      if (DIRECT.includes(k)) { if (typeof v === 'string' && v.length > 300) throw new BadRequestException(`"${k}" es demasiado largo`); direct[k] = v === '' ? null : v; }
      else if (SENSITIVE.includes(k)) { if (typeof v !== 'string' || !v.trim()) throw new BadRequestException(`"${k}" no puede quedar vacío`); sens[k] = v.trim(); }
      else throw new BadRequestException(`El campo "${k}" no se puede modificar desde el portal`);
    }
    if (sens.cuit) { if (!validCuit(sens.cuit)) throw new BadRequestException('El CUIT no es válido'); sens.cuit = fmtCuit(sens.cuit); }
    if (typeof direct.email === 'string' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(direct.email)) throw new BadRequestException('El email no es válido');
    for (const k of ['openingHours', 'receivingHours']) if (direct[k] !== undefined && direct[k] !== null && (typeof direct[k] !== 'object')) throw new BadRequestException(`"${k}" tiene un formato inválido`);
    const sys = await this.systemActor(pu.companyId); let request: any = null;
    if (Object.keys(direct).length) { await this.db.update(customers).set(direct).where(eq(customers.id, c.id)); await this.audit.log(this.db, sys, { action: 'CLIENTE_EDITAR_PORTAL', entity: 'customer', entityId: c.id, after: direct, reason: `portal:${pu.username}` }); }
    if (Object.keys(sens).length) { [request] = await this.db.insert(customerChangeRequests).values({ companyId: pu.companyId, customerId: c.id, changes: sens, portalUserId: pu.id }).returning(); await this.audit.log(this.db, sys, { action: 'CLIENTE_CAMBIO_SOLICITADO', entity: 'customer', entityId: c.id, after: sens, reason: `portal:${pu.username}` }); }
    if (!Object.keys(direct).length && !request) throw new BadRequestException('No hay cambios para guardar');
    return { applied: direct, pendingValidation: request ? sens : null, message: request ? 'Los datos fiscales y de entrega quedan pendientes de validación por la distribuidora.' : 'Datos actualizados.' };
  }
}

// ------------------------------------------------------------------ controladores
@Public() @Controller('portal/auth')
class PortalAuthController {
  constructor(private readonly svc: PortalService) {}
  @Post('register') @HttpCode(200) @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } }) register(@Body() b: RegisterDto) { return this.svc.register(b); }
  @Post('login') @HttpCode(200) @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } }) login(@Body() b: LoginDto, @Req() req: any) { return this.svc.login(b, { ip: req.ip }); }
  @Post('forgot') @HttpCode(200) @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } }) forgot(@Body() b: ForgotDto) { return this.svc.forgot(b); }
  @Post('reset') @HttpCode(200) @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } }) reset(@Body() b: ResetDto) { return this.svc.reset(b); }
}

@Public() @UseGuards(PortalGuard) @Controller('portal')
class PortalController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: PortalService, private readonly audit: AuditService) {}
  @Get('me') async me(@PU() pu: PortalUser) { return { id: pu.id, username: pu.username, fullName: pu.fullName, role: pu.role, perms: [...pu.perms], prefs: pu.prefs, customer: (await this.svc.business(pu)).tradeName }; }
  @Post('me/password') @HttpCode(200) password(@PU() pu: PortalUser, @Body() b: PasswordDto) { return this.svc.changePassword(pu, b); }
  @Put('me/prefs') async prefs(@PU() pu: PortalUser, @Body() b: PrefsDto) {
    const prefs: Record<string, boolean> = { ...pu.prefs }; for (const k of ['pedidos', 'facturas', 'pagos', 'promociones', 'horarios']) if (typeof b.prefs[k] === 'boolean') prefs[k] = b.prefs[k];
    await this.db.update(portalUsers).set({ prefs }).where(eq(portalUsers.id, pu.id)); return { prefs };
  }
  @Get('home') home(@PU() pu: PortalUser) { return this.svc.home(pu); }

  @Get('account') @PortalRequires('cuenta.ver') async account(@PU() pu: PortalUser, @Query('from') from?: string, @Query('to') to?: string) { return { ...(await this.svc.statement(pu.customerId, from, to)), receivables: await this.svc.receivables(pu.customerId) }; }
  @Get('account/pdf') @PortalRequires('cuenta.ver') async accountPdf(@PU() pu: PortalUser, @Query('from') from?: string, @Query('to') to?: string) { return new StreamableFile(await this.svc.statementPdf(pu, from, to), { type: 'application/pdf', disposition: 'attachment; filename="estado-de-cuenta.pdf"' }); }
  @Post('account/review') @PortalRequires('cuenta.ver', 'reclamos.crear') async review(@PU() pu: PortalUser, @Body() b: ReviewDto) {
    const [l] = await this.db.select().from(customerLedger).where(and(eq(customerLedger.id, b.ledgerId), eq(customerLedger.customerId, pu.customerId))); if (!l) throw new NotFoundException('Movimiento inexistente');
    return this.svc.claimView(await this.svc.createClaim(pu, { kind: l.kind === 'COBRO' || l.kind === 'ANULACION_COBRO' ? 'COBRANZA' : 'FACTURACION', description: `Solicito revisar este movimiento: ${b.description}`, saleId: l.saleId ?? undefined }, l.id));
  }

  @Get('categories') async categories(@PU() pu: PortalUser) { return this.db.select({ id: productCategories.id, name: productCategories.name }).from(productCategories).where(eq(productCategories.companyId, pu.companyId)).orderBy(asc(productCategories.name)); }
  @Get('catalog') @PortalRequires('pedidos.ver') catalog(@PU() pu: PortalUser, @Query('q') q?: string, @Query('categoryId') categoryId?: string, @Query('favorites') fav?: string, @Query('promo') promo?: string) { return this.svc.catalog(pu, { q, categoryId, favorites: fav === '1', promo: promo === '1' }); }
  @Post('favorites/:productId') @HttpCode(200) async fav(@PU() pu: PortalUser, @Param('productId', ParseUUIDPipe) productId: string) {
    const [e] = await this.db.select().from(customerFavorites).where(and(eq(customerFavorites.customerId, pu.customerId), eq(customerFavorites.productId, productId)));
    if (e) await this.db.delete(customerFavorites).where(and(eq(customerFavorites.customerId, pu.customerId), eq(customerFavorites.productId, productId))); else await this.db.insert(customerFavorites).values({ customerId: pu.customerId, productId });
    return { favorite: !e };
  }
  @Post('quote') @HttpCode(200) @PortalRequires('pedidos.ver') async quote(@PU() pu: PortalUser, @Body() b: OrderDto) { const q = await this.svc.quote(pu, b.lines); const [co] = await this.db.select().from(companies).where(eq(companies.id, pu.companyId)); return { lines: q.lines, total: money(q.total), minOrder: money(co.portalMinOrder), meetsMinimum: q.total.gte(co.portalMinOrder) }; }

  @Get('orders') @PortalRequires('pedidos.ver') orders(@PU() pu: PortalUser, @Query('status') status?: string) { return this.svc.listOrders(pu, status); }
  @Post('orders') @PortalRequires('pedidos.crear') create(@PU() pu: PortalUser, @Body() b: OrderDto) { return this.svc.createOrder(pu, b); }
  @Get('orders/:id') @PortalRequires('pedidos.ver') order(@PU() pu: PortalUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.orderView(pu, id); }
  @Post('orders/:id/cancel') @HttpCode(200) @PortalRequires('pedidos.crear') cancel(@PU() pu: PortalUser, @Param('id', ParseUUIDPipe) id: string, @Body() b: CancelDto) { return this.svc.cancelOrder(pu, id, b.reason); }
  @Get('orders/:id/repeat') @PortalRequires('pedidos.crear') repeat(@PU() pu: PortalUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.repeat(pu, id); }

  @Get('claims') @PortalRequires('pedidos.ver') async claims(@PU() pu: PortalUser) { return (await this.db.select().from(claims).where(eq(claims.customerId, pu.customerId)).orderBy(desc(claims.number))).map((r) => this.svc.claimView(r, false)); }
  @Get('claims/:id') async claim(@PU() pu: PortalUser, @Param('id', ParseUUIDPipe) id: string) { const [r] = await this.db.select().from(claims).where(and(eq(claims.id, id), eq(claims.customerId, pu.customerId))); if (!r) throw new NotFoundException('Reclamo inexistente'); return this.svc.claimView(r); }
  @Post('claims') @PortalRequires('reclamos.crear') async createClaim(@PU() pu: PortalUser, @Body() b: ClaimDto) { return this.svc.claimView(await this.svc.createClaim(pu, b)); }

  @Get('business') business(@PU() pu: PortalUser) { return this.svc.business(pu); }
  @Post('business/changes') @HttpCode(200) @PortalRequires('datos.editar') changes(@PU() pu: PortalUser, @Body() b: ChangesDto) { return this.svc.requestChanges(pu, b.changes); }
  @Get('contacts') contacts(@PU() pu: PortalUser) { return this.db.select().from(customerContacts).where(eq(customerContacts.customerId, pu.customerId)).orderBy(asc(customerContacts.name)); }
  @Post('contacts') @PortalRequires('datos.editar') async addContact(@PU() pu: PortalUser, @Body() b: ContactDto) { const [r] = await this.db.insert(customerContacts).values({ ...b, companyId: pu.companyId, customerId: pu.customerId }).returning(); return r; }
  @Delete('contacts/:id') @PortalRequires('datos.editar') async delContact(@PU() pu: PortalUser, @Param('id', ParseUUIDPipe) id: string) { await this.db.delete(customerContacts).where(and(eq(customerContacts.id, id), eq(customerContacts.customerId, pu.customerId))); return { ok: true }; }

  @Get('users') @PortalRequires('usuarios.gestionar') async users(@PU() pu: PortalUser) { return (await this.db.select().from(portalUsers).where(eq(portalUsers.customerId, pu.customerId)).orderBy(asc(portalUsers.createdAt))).map((u) => ({ id: u.id, username: u.username, fullName: u.fullName, role: u.role, perms: u.perms, status: u.status, active: u.active, lastLoginAt: u.lastLoginAt })); }
  @Post('users') @PortalRequires('usuarios.gestionar') async addUser(@PU() pu: PortalUser, @Body() b: SubUserDto) {
    if (b.role === 'DUENO' && pu.role !== 'DUENO') throw new ForbiddenException('Solo un dueño puede crear otro dueño');
    const username = b.username.trim().toLowerCase(); if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new BadRequestException('El usuario solo puede tener letras, números, punto, guion y guion bajo');
    const [t] = await this.db.select({ id: portalUsers.id }).from(portalUsers).where(eq(portalUsers.username, username)); if (t) throw new ConflictException('Ese nombre de usuario ya está en uso');
    const [u] = await this.db.insert(portalUsers).values({ companyId: pu.companyId, customerId: pu.customerId, username, fullName: b.fullName, role: b.role, perms: b.perms ?? PORTAL_ROLES[b.role], passwordHash: await bcrypt.hash(b.password, 12), status: 'ACTIVO' }).returning();
    await this.audit.log(this.db, null, { action: 'PORTAL_USUARIO_CREAR', entity: 'portal_user', entityId: u.id, reason: `por ${pu.username}: rol ${b.role}` }); return { id: u.id, username: u.username, role: u.role };
  }
  @Patch('users/:id') @PortalRequires('usuarios.gestionar') async updUser(@PU() pu: PortalUser, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateSubUserDto) {
    const [u] = await this.db.select().from(portalUsers).where(and(eq(portalUsers.id, id), eq(portalUsers.customerId, pu.customerId))); if (!u) throw new NotFoundException('Usuario inexistente');
    if ((u.role === 'DUENO' || b.role === 'DUENO') && pu.role !== 'DUENO') throw new ForbiddenException('Solo un dueño puede modificar a un dueño');
    if (id === pu.id && (b.active === false || (b.role && b.role !== u.role))) throw new BadRequestException('No podés desactivarte ni cambiarte el rol a vos mismo');
    const set: any = {}; if (b.role) { set.role = b.role; if (!b.perms) set.perms = PORTAL_ROLES[b.role]; } if (b.perms) set.perms = b.perms; if (b.active !== undefined) set.active = b.active; if (b.password) set.passwordHash = await bcrypt.hash(b.password, 12);
    if (!Object.keys(set).length) throw new BadRequestException('No hay cambios'); await this.db.update(portalUsers).set(set).where(eq(portalUsers.id, id)); return { ok: true };
  }
  @Get('notifications') notifications(@PU() pu: PortalUser) { return this.svc.notifications(pu); }
  @Post('notifications/read') @HttpCode(200) read(@PU() pu: PortalUser, @Body() b: ReadDto) { return this.svc.markRead(pu, b); }
}

/** Las fotos del catálogo no son sensibles: se sirven sin sesión para poder usarlas en <img>. */
@Public() @Controller('portal/images')
class PortalImageController {
  constructor(@Inject(DB) private readonly db: Db) {}
  @Get(':id') async image(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: any) {
    const [p] = await this.db.select({ img: products.imageUrl }).from(products).where(eq(products.id, id)); const m = p?.img?.match(/^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/); if (!m) throw new NotFoundException();
    res.set({ 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }); return new StreamableFile(Buffer.from(m[2], 'base64'), { type: m[1] });
  }
}

// ------------------------------------------------------------------ administración (personal de la distribuidora)
@Controller('portal/admin')
class PortalAdminController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: PortalService, private readonly audit: AuditService, private readonly comms: CommsService) {}
  private async mailCode(a: Actor, customerId: string, subject: string, body: string) { const [c] = await this.db.select().from(customers).where(eq(customers.id, customerId)); const m = await this.comms.queue(this.db, { companyId: a.companyId, channel: 'EMAIL', to: c?.email, toName: c?.tradeName, subject, body, kind: 'PORTAL_CODIGO', customerId, createdById: a.id }); await this.comms.process(a.companyId); return { status: (await this.db.select().from(messages).where(eq(messages.id, m.id)))[0].status }; }
  private code() { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(randomBytes(8), (b) => A[b % A.length]).join(''); }
  @Get('summary') @Requires('portal.gestionar') async summary(@CurrentActor() a: Actor) {
    const n = async (t: any, w: any) => (await this.db.select({ n: sql<number>`count(*)::int` }).from(t).where(w))[0].n;
    return { pendingUsers: await n(portalUsers, and(eq(portalUsers.companyId, a.companyId), eq(portalUsers.status, 'PENDIENTE'))), pendingChanges: await n(customerChangeRequests, and(eq(customerChangeRequests.companyId, a.companyId), eq(customerChangeRequests.status, 'PENDIENTE'))), openClaims: await n(claims, and(eq(claims.companyId, a.companyId), inArray(claims.status, ['ABIERTO', 'EN_REVISION']))) };
  }
  @Get('settings') @Requires('portal.gestionar') async settings(@CurrentActor() a: Actor) { const [c] = await this.db.select().from(companies).where(eq(companies.id, a.companyId)); return { portalEnabled: c.portalEnabled, portalMinOrder: c.portalMinOrder, portalPointOfSaleId: c.portalPointOfSaleId }; }
  @Put('settings') @Requires('portal.gestionar') async setSettings(@CurrentActor() a: Actor, @Body() b: SettingsDto) {
    const set: any = {}; if (b.portalEnabled !== undefined) set.portalEnabled = b.portalEnabled; if (b.portalMinOrder !== undefined) set.portalMinOrder = money(b.portalMinOrder); if (b.portalPointOfSaleId) set.portalPointOfSaleId = b.portalPointOfSaleId;
    if (!Object.keys(set).length) throw new BadRequestException('No hay cambios'); await this.db.update(companies).set(set).where(eq(companies.id, a.companyId)); await this.audit.log(this.db, a, { action: 'PORTAL_CONFIG', entity: 'company', entityId: a.companyId, after: set }); return set;
  }
  @Get('users') @Requires('portal.gestionar') async users(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return this.db.select({ id: portalUsers.id, username: portalUsers.username, fullName: portalUsers.fullName, role: portalUsers.role, status: portalUsers.status, active: portalUsers.active, phone: portalUsers.phone, lastLoginAt: portalUsers.lastLoginAt, createdAt: portalUsers.createdAt, customerId: portalUsers.customerId, customer: customers.tradeName, cuit: customers.cuit })
      .from(portalUsers).innerJoin(customers, eq(customers.id, portalUsers.customerId)).where(and(eq(portalUsers.companyId, a.companyId), status ? eq(portalUsers.status, status) : undefined)).orderBy(desc(portalUsers.createdAt)).limit(300);
  }
  private async decideUser(a: Actor, id: string, status: 'ACTIVO' | 'RECHAZADO', note?: string) {
    const [u] = await this.db.select().from(portalUsers).where(and(eq(portalUsers.id, id), eq(portalUsers.companyId, a.companyId))); if (!u) throw new NotFoundException('Usuario inexistente'); if (u.status !== 'PENDIENTE') throw new ConflictException('La solicitud ya fue resuelta');
    await this.db.update(portalUsers).set({ status }).where(eq(portalUsers.id, id)); await this.audit.log(this.db, a, { action: status === 'ACTIVO' ? 'PORTAL_USUARIO_APROBAR' : 'PORTAL_USUARIO_RECHAZAR', entity: 'portal_user', entityId: id, reason: note }); return { ok: true };
  }
  @Post('users/:id/approve') @HttpCode(200) @Requires('portal.gestionar') approve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.decideUser(a, id, 'ACTIVO'); }
  @Post('users/:id/reject') @HttpCode(200) @Requires('portal.gestionar') reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DecideDto) { return this.decideUser(a, id, 'RECHAZADO', b.note); }
  @Post('users/:id/active') @HttpCode(200) @Requires('portal.gestionar') async active(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: { active: boolean }) { await this.db.update(portalUsers).set({ active: !!b.active }).where(and(eq(portalUsers.id, id), eq(portalUsers.companyId, a.companyId))); await this.audit.log(this.db, a, { action: 'PORTAL_USUARIO_ACTIVO', entity: 'portal_user', entityId: id, after: { active: !!b.active } }); return { ok: true }; }
  @Post('users/:id/reset-code') @HttpCode(200) @Requires('portal.gestionar') async resetCode(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ResetCodeDto) {
    const [u] = await this.db.select().from(portalUsers).where(and(eq(portalUsers.id, id), eq(portalUsers.companyId, a.companyId))); if (!u) throw new NotFoundException('Usuario inexistente');
    const code = this.code(); await this.db.update(portalUsers).set({ resetHash: await bcrypt.hash(code, 10), resetExpires: new Date(Date.now() + 24 * 3600_000) }).where(eq(portalUsers.id, id)); await this.audit.log(this.db, a, { action: 'PORTAL_CODIGO_RECUPERO', entity: 'portal_user', entityId: id });
    const email = b?.sendEmail ? await this.mailCode(a, u.customerId, 'Código para recuperar tu contraseña', `Hola ${u.fullName}. Tu código para cambiar la contraseña del portal es ${code}. Vale 24 horas.`) : undefined;
    return { code, email, expiresInHours: 24, note: 'Entregá el código al cliente por un canal seguro (se muestra una sola vez).' };
  }
  @Post('invites') @Requires('portal.gestionar') async invite(@CurrentActor() a: Actor, @Body() b: InviteDto) {
    const [c] = await this.db.select().from(customers).where(and(eq(customers.id, b.customerId), eq(customers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cliente inexistente'); if (!c.cuit) throw new BadRequestException('El cliente necesita CUIT para registrarse en el portal');
    const code = this.code(); await this.db.insert(portalInvites).values({ companyId: a.companyId, customerId: c.id, codeHash: await bcrypt.hash(code, 10), expiresAt: new Date(Date.now() + 7 * 86400_000), createdById: a.id }); await this.audit.log(this.db, a, { action: 'PORTAL_INVITACION', entity: 'customer', entityId: c.id });
    const email = b.sendEmail ? await this.mailCode(a, c.id, 'Tu acceso al portal de clientes', `Hola ${c.tradeName}. Para registrarte en el portal de pedidos usá tu CUIT y este código de invitación: ${code}. Vale 7 días.`) : undefined;
    return { code, email, cuit: c.cuit, customer: c.tradeName, expiresInDays: 7, note: 'El código se muestra una sola vez. El cliente se registra con su CUIT y este código.' };
  }
  @Get('change-requests') @Requires('portal.gestionar') async changeRequests(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return this.db.select({ r: customerChangeRequests, customer: customers.tradeName, current: sql`jsonb_build_object('tradeName', ${customers.tradeName}, 'legalName', ${customers.legalName}, 'cuit', ${customers.cuit}, 'taxStatus', ${customers.taxStatus}, 'address', ${customers.address})` }).from(customerChangeRequests).innerJoin(customers, eq(customers.id, customerChangeRequests.customerId)).where(and(eq(customerChangeRequests.companyId, a.companyId), eq(customerChangeRequests.status, status ?? 'PENDIENTE'))).orderBy(desc(customerChangeRequests.createdAt));
  }
  private async decideChange(a: Actor, id: string, approve: boolean, note?: string) {
    const [r] = await this.db.select().from(customerChangeRequests).where(and(eq(customerChangeRequests.id, id), eq(customerChangeRequests.companyId, a.companyId))); if (!r) throw new NotFoundException('Solicitud inexistente'); if (r.status !== 'PENDIENTE') throw new ConflictException('La solicitud ya fue resuelta');
    await this.db.transaction(async (tx) => {
      if (approve) {
        const ch = r.changes as Record<string, string>; if (ch.cuit) { const [dup] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.companyId, a.companyId), eq(customers.cuit, ch.cuit), sql`${customers.id} <> ${r.customerId}`)); if (dup) throw new ConflictException('Ya existe otro cliente con ese CUIT'); }
        const set: any = { ...ch }; if (ch.cuit) set.kind = 'NORMAL'; await tx.update(customers).set(set).where(eq(customers.id, r.customerId));
      }
      await tx.update(customerChangeRequests).set({ status: approve ? 'APROBADA' : 'RECHAZADA', decidedById: a.id, decidedAt: new Date(), note }).where(eq(customerChangeRequests.id, id));
      await notify(tx, a.companyId, r.customerId, 'servicio', approve ? 'Actualizamos los datos de tu comercio' : 'No pudimos aplicar el cambio de datos solicitado', note);
      await this.audit.log(tx, a, { action: approve ? 'CLIENTE_CAMBIO_APROBADO' : 'CLIENTE_CAMBIO_RECHAZADO', entity: 'customer', entityId: r.customerId, after: r.changes as any, reason: note });
    }); return { ok: true };
  }
  @Post('change-requests/:id/approve') @HttpCode(200) @Requires('portal.gestionar') approveChange(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.decideChange(a, id, true); }
  @Post('change-requests/:id/reject') @HttpCode(200) @Requires('portal.gestionar') rejectChange(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DecideDto) { return this.decideChange(a, id, false, b.note); }

  @Get('promotions') @Requires('portal.gestionar') promos(@CurrentActor() a: Actor) { return this.db.select().from(promotions).where(eq(promotions.companyId, a.companyId)).orderBy(desc(promotions.createdAt)); }
  @Post('promotions') @Requires('portal.gestionar') async addPromo(@CurrentActor() a: Actor, @Body() b: PromoDto) {
    if (D(b.discountPct).lte(0) || D(b.discountPct).gt(100)) throw new BadRequestException('El descuento debe estar entre 0 y 100'); if (b.validTo < b.validFrom) throw new BadRequestException('La vigencia es inválida');
    const [r] = await this.db.insert(promotions).values({ ...b, companyId: a.companyId, minQuantity: b.minQuantity ?? '0' }).returning(); await this.audit.log(this.db, a, { action: 'PROMOCION_CREAR', entity: 'promotion', entityId: r.id, after: { name: b.name, pct: b.discountPct } }); return r;
  }
  @Patch('promotions/:id') @Requires('portal.gestionar') async updPromo(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdatePromoDto) { const [r] = await this.db.update(promotions).set(b as any).where(and(eq(promotions.id, id), eq(promotions.companyId, a.companyId))).returning(); if (!r) throw new NotFoundException('Promoción inexistente'); return r; }
  @Post('promotions/:id/notify') @HttpCode(200) @Requires('portal.gestionar') async notifyPromo(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [p] = await this.db.select().from(promotions).where(and(eq(promotions.id, id), eq(promotions.companyId, a.companyId))); if (!p) throw new NotFoundException('Promoción inexistente');
    const cs = await this.db.selectDistinct({ id: portalUsers.customerId }).from(portalUsers).where(and(eq(portalUsers.companyId, a.companyId), eq(portalUsers.status, 'ACTIVO'), eq(portalUsers.active, true)));
    await this.db.transaction(async (tx) => { for (const c of cs) await notify(tx, a.companyId, c.id, 'promociones', `Promoción: ${p.name}`, `${p.discountPct}% de descuento${D(p.minQuantity).gt(0) ? ` desde ${p.minQuantity} unidades/kg` : ''}, hasta el ${p.validTo}.`); }); return { notified: cs.length };
  }

  @Get('claims') @Requires('reclamos.gestionar') async claims(@CurrentActor() a: Actor, @Query('status') status?: string) {
    const rows = await this.db.select({ c: claims, customer: customers.tradeName, saleNumber: sales.number, assignee: users.fullName }).from(claims).innerJoin(customers, eq(customers.id, claims.customerId)).leftJoin(sales, eq(sales.id, claims.saleId)).leftJoin(users, eq(users.id, claims.assignedToId)).where(and(eq(claims.companyId, a.companyId), status ? eq(claims.status, status) : undefined)).orderBy(desc(claims.number)).limit(300);
    return rows.map((r) => ({ ...this.svc.claimView(r.c, false), customer: r.customer, customerId: r.c.customerId, saleNumber: r.saleNumber, assignee: r.assignee, assignedToId: r.c.assignedToId }));
  }
  @Get('claims/:id') @Requires('reclamos.gestionar') async claim(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { const [r] = await this.db.select().from(claims).where(and(eq(claims.id, id), eq(claims.companyId, a.companyId))); if (!r) throw new NotFoundException('Reclamo inexistente'); return this.svc.claimView(r); }
  @Patch('claims/:id') @Requires('reclamos.gestionar') async updClaim(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ClaimUpdateDto) {
    const [r] = await this.db.select().from(claims).where(and(eq(claims.id, id), eq(claims.companyId, a.companyId))); if (!r) throw new NotFoundException('Reclamo inexistente');
    if ((b.status === 'RESUELTO' || b.status === 'RECHAZADO') && !(b.resolution ?? r.resolution)) throw new BadRequestException('Escribí la resolución para cerrar el reclamo');
    const set: any = { ...b }; if (b.status === 'RESUELTO' || b.status === 'RECHAZADO') set.resolvedAt = new Date(); if (b.status === 'ABIERTO' || b.status === 'EN_REVISION') set.resolvedAt = null; if (!b.assignedToId && !r.assignedToId && b.status) set.assignedToId = a.id;
    await this.db.transaction(async (tx) => {
      await tx.update(claims).set(set).where(eq(claims.id, id)); if (b.status && b.status !== r.status) await notify(tx, a.companyId, r.customerId, 'servicio', `Reclamo #${r.number}: ${({ EN_REVISION: 'en revisión', RESUELTO: 'resuelto', RECHAZADO: 'rechazado', ABIERTO: 'reabierto' } as any)[b.status]}`, b.resolution ?? undefined);
      await this.audit.log(tx, a, { action: 'RECLAMO_ACTUALIZAR', entity: 'claim', entityId: id, before: { status: r.status }, after: set });
    }); const [n] = await this.db.select().from(claims).where(eq(claims.id, id)); return this.svc.claimView(n, false);
  }
  @Get('customers/:id/contacts') @Requires('clientes.ver') contacts(@Param('id', ParseUUIDPipe) id: string) { return this.db.select().from(customerContacts).where(eq(customerContacts.customerId, id)).orderBy(asc(customerContacts.name)); }
  @Post('customers/:id/contacts') @Requires('clientes.gestionar') async addContact(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ContactDto) { const [r] = await this.db.insert(customerContacts).values({ ...b, companyId: a.companyId, customerId: id }).returning(); return r; }
  @Delete('customers/:id/contacts/:contactId') @Requires('clientes.gestionar') async delContact(@Param('id', ParseUUIDPipe) id: string, @Param('contactId', ParseUUIDPipe) contactId: string) { await this.db.delete(customerContacts).where(and(eq(customerContacts.id, contactId), eq(customerContacts.customerId, id))); return { ok: true }; }
}

@Module({ imports: [AccountsModule, SalesModule, CommsModule], providers: [PortalService, PortalGuard], controllers: [PortalAuthController, PortalController, PortalImageController, PortalAdminController] })
export class PortalModule {}
