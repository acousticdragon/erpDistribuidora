import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Headers, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNumberString, IsObject, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from 'class-validator';
import { SQL, and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { DB, Db, Executor } from '../db/db';
import { notify } from '../portal/notify';
import { customerLedger, customers, payments, priceListItems, priceLists, products, supplierLedger, suppliers, users } from '../db/schema';
import { bankMove, reverseBankMoves } from '../treasury/bank-move';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { D, money, price4 } from '../common/money';
import { CashModule, CashService } from '../cash/cash.module';

export function validCuit(raw: string) {
  const c = raw.replace(/\D/g, ''); if (c.length !== 11) return false; const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const s = w.reduce((t, x, i) => t + x * Number(c[i]), 0); let v = 11 - (s % 11); if (v === 11) v = 0; if (v === 10) return false; return v === Number(c[10]);
}
/** El preventista trabaja solo con su cartera; el resto (mostrador, depósito, gerencia) ve todos los clientes. */
import { onMyRoute } from '../common/portfolio';
export const ownPortfolio = (a: Actor) => can(a, 'visitas.registrar') && !can(a, 'ventas.ver');
export const fmtCuit = (raw: string) => { const c = raw.replace(/\D/g, ''); return `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}`; };

/** Precios del cliente: los de su lista, y el precio general donde la lista no define el producto. */
export async function resolvePrices(ex: Executor, customer: { priceListId: string | null }, prods: { id: string; price: string }[]) {
  const out = new Map<string, string>(prods.map((p) => [p.id, p.price]));
  if (!customer.priceListId || !prods.length) return out;
  const [pl] = await ex.select().from(priceLists).where(eq(priceLists.id, customer.priceListId)); if (!pl?.active) return out;
  const items = await ex.select().from(priceListItems).where(and(eq(priceListItems.priceListId, customer.priceListId), inArray(priceListItems.productId, prods.map((p) => p.id))));
  for (const i of items) out.set(i.productId, i.price); return out;
}

@Injectable()
export class AccountsService {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService, private readonly cash: CashService) {}
  async balance(ex: Executor, customerId: string) { const [r] = await ex.select({ b: sql<string>`coalesce(sum(${customerLedger.amount}),0)::text` }).from(customerLedger).where(eq(customerLedger.customerId, customerId)); return D(r.b); }
  async supplierBalance(ex: Executor, supplierId: string) { const [r] = await ex.select({ b: sql<string>`coalesce(sum(${supplierLedger.amount}),0)::text` }).from(supplierLedger).where(eq(supplierLedger.supplierId, supplierId)); return D(r.b); }
  async ledger(ex: Executor, a: { companyId: string; userId: string }, e: { customerId: string; kind: string; amount: string; saleId?: string; paymentId?: string; reason?: string }) {
    await ex.insert(customerLedger).values({ companyId: a.companyId, customerId: e.customerId, kind: e.kind, amount: money(e.amount), saleId: e.saleId, paymentId: e.paymentId, reason: e.reason, userId: a.userId });
  }
  async supplierLedgerAdd(ex: Executor, a: { companyId: string; userId: string }, e: { supplierId: string; kind: string; amount: string; receiptId?: string; paymentId?: string; reason?: string }) {
    await ex.insert(supplierLedger).values({ companyId: a.companyId, supplierId: e.supplierId, kind: e.kind, amount: money(e.amount), receiptId: e.receiptId, paymentId: e.paymentId, reason: e.reason, userId: a.userId });
  }
  /** Valida crédito antes de vender a cuenta corriente. */
  async checkCredit(ex: Executor, a: Actor, c: typeof customers.$inferSelect, add: string) {
    if (c.kind === 'CONSUMIDOR_FINAL') throw new BadRequestException('Consumidor final no puede comprar a cuenta corriente');
    if (can(a, 'ventas.exceder_credito')) return;
    if (c.creditBlocked) throw new ConflictException(`${c.tradeName} tiene el crédito bloqueado`);
    if (c.creditLimit != null) { const bal = await this.balance(ex, c.id); if (bal.plus(add).gt(c.creditLimit)) throw new ConflictException(`Supera el límite de crédito de ${c.tradeName} (límite ${money(c.creditLimit)}, debe ${money(bal)})`); }
  }
  /** Registra un cobro (cuenta corriente + caja). Abre su propia transacción: no llamar desde dentro de otra. */
  async collect(a: Actor, b: { customerId: string; amount: string; method: string; sessionId?: string; note?: string; clientRequestId?: string; bankAccountId?: string; chequeId?: string; noSession?: boolean }) {
    if (b.clientRequestId) { const [dup] = await this.db.select().from(payments).where(eq(payments.clientRequestId, b.clientRequestId)); if (dup) return dup; }
    const c = await this.customer(this.db, a, b.customerId); if (!D(b.amount).gt(0)) throw new BadRequestException('El importe debe ser mayor a cero');
    if (c.kind === 'CONSUMIDOR_FINAL') throw new BadRequestException('Consumidor final no tiene cuenta corriente');
    const session = b.method === 'EFECTIVO' ? await this.cash.openSessionFor(this.db, a, b.sessionId) : null; if (b.method === 'EFECTIVO' && !session && !b.noSession) throw new BadRequestException('Abrí tu caja para cobrar en efectivo');
    return this.db.transaction(async (tx) => {
      const [p] = await tx.insert(payments).values({ companyId: a.companyId, customerId: c.id, amount: money(b.amount), method: b.method, sessionId: session?.id, bankAccountId: b.bankAccountId, chequeId: b.chequeId, note: b.note, clientRequestId: b.clientRequestId, userId: a.id }).returning();
      if (b.bankAccountId && b.method === 'TRANSFERENCIA') await bankMove(tx, { companyId: a.companyId, userId: a.id }, { bankAccountId: b.bankAccountId, direction: 'IN', amount: b.amount, kind: 'COBRO', concept: `Cobro de ${c.tradeName}`, referenceType: 'payment', referenceId: p.id });
      await this.ledger(tx, { companyId: a.companyId, userId: a.id }, { customerId: c.id, kind: 'COBRO', amount: D(b.amount).neg().toString(), paymentId: p.id });
      if (session) await this.cash.record(tx, { sessionId: session.id, kind: 'COBRO', method: 'EFECTIVO', amount: b.amount, referenceType: 'payment', referenceId: p.id, userId: a.id });
      await notify(tx, a.companyId, c.id, 'pagos', `Registramos tu pago de $${money(b.amount)}`, undefined);
      await this.audit.log(tx, a, { action: 'COBRO', entity: 'payment', entityId: p.id, after: { customerId: c.id, amount: b.amount, method: b.method } }); return p;
    });
  }
  async customer(ex: Executor, a: Actor, id: string) {
    const [c] = await ex.select().from(customers).where(and(eq(customers.id, id), eq(customers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cliente inexistente');
    if (ownPortfolio(a) && c.salespersonId !== a.id && c.kind !== 'CONSUMIDOR_FINAL' && !(await onMyRoute(ex as any, a, c.id))) throw new NotFoundException('Cliente inexistente'); return c;
  }
}

class HoursDto { @IsOptional() @IsString() whatsapp?: string; @IsOptional() @IsString() contactName?: string; @IsOptional() @IsString() businessType?: string; @IsOptional() @IsArray() @IsString({ each: true }) visitDays?: string[]; @IsOptional() @IsString() visitWindow?: string; @IsOptional() @IsObject() openingHours?: Record<string, [string, string][]>; @IsOptional() @IsObject() receivingHours?: Record<string, [string, string][]> }
class CustomerDto extends HoursDto {
  @IsString() @Length(2, 120) tradeName!: string; @IsOptional() @IsString() legalName?: string; @IsOptional() @IsString() cuit?: string; @IsOptional() @IsString() taxStatus?: string; @IsOptional() @IsString() phone?: string; @IsOptional() @IsString() address?: string; @IsOptional() @IsEmail() email?: string; @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsIn(['NORMAL', 'PROVISORIO']) kind?: string; @IsOptional() @IsUUID() priceListId?: string; @IsOptional() @IsNumberString() creditLimit?: string; @IsOptional() @IsUUID() salespersonId?: string; @IsOptional() @IsNumberString() lat?: string; @IsOptional() @IsNumberString() lng?: string;
  @IsOptional() @IsInt() @Min(1) @Max(240) serviceMinutes?: number; @IsOptional() @IsUUID() deliveryRouteId?: string; @IsOptional() @IsInt() @Min(0) @Max(180) paymentTermDays?: number;
}
class UpdateCustomerDto extends HoursDto {
  @IsOptional() @IsString() @Length(2, 120) tradeName?: string; @IsOptional() @IsString() legalName?: string; @IsOptional() @IsString() cuit?: string; @IsOptional() @IsString() taxStatus?: string; @IsOptional() @IsString() phone?: string; @IsOptional() @IsString() address?: string; @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsUUID() priceListId?: string; @IsOptional() @IsNumberString() creditLimit?: string; @IsOptional() @IsBoolean() creditBlocked?: boolean; @IsOptional() @IsUUID() salespersonId?: string; @IsOptional() @IsNumberString() lat?: string; @IsOptional() @IsNumberString() lng?: string;
  @IsOptional() @IsInt() serviceMinutes?: number; @IsOptional() @IsUUID() deliveryRouteId?: string; @IsOptional() @IsInt() @Min(0) paymentTermDays?: number; @IsOptional() @IsBoolean() active?: boolean;
}
class AdjustDto { @IsNumberString() amount!: string; @IsString() @Length(5, 200, { message: 'Indicá el motivo (mínimo 5 caracteres)' }) reason!: string }
class PaymentDto { @IsUUID() customerId!: string; @IsNumberString() amount!: string; @IsIn(['EFECTIVO', 'TRANSFERENCIA', 'OTRO']) method!: string; @IsOptional() @IsUUID() sessionId?: string; @IsOptional() @IsString() note?: string; @IsOptional() @IsUUID() bankAccountId?: string; @IsOptional() @IsString() @Length(8, 80) clientRequestId?: string }
class AnnulDto { @IsString() @Length(5, 200) reason!: string }
class SupplierDto { @IsString() @Length(2, 120) name!: string; @IsOptional() @IsString() cuit?: string; @IsOptional() @IsString() phone?: string; @IsOptional() @IsEmail() email?: string; @IsOptional() @IsString() address?: string; @IsOptional() @IsInt() @Min(0) @Max(180) paymentTermDays?: number; @IsOptional() @IsBoolean() active?: boolean }
class PriceListDto { @IsString() @Length(2, 60) name!: string }
class PriceItemDto { @IsUUID() productId!: string; @IsNumberString() price!: string }
class PriceItemsDto { @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => PriceItemDto) items!: PriceItemDto[] }

@Controller()
class AccountsController {
  constructor(@Inject(DB) private readonly db: Db, private readonly acc: AccountsService, private readonly audit: AuditService, private readonly cash: CashService) {}
  private user(a: Actor) { return { companyId: a.companyId, userId: a.id }; }
  private async nextCode(a: Actor, skip = 0) { const [r] = await this.db.select({ n: sql<number>`coalesce(max(nullif(regexp_replace(${customers.code}, '\\D', '', 'g'), '')::int), 0)::int` }).from(customers).where(and(eq(customers.companyId, a.companyId), sql`${customers.code} ~ '^C[0-9]+$'`)); return `C${String(r.n + 1 + skip).padStart(4, '0')}`; }

  // ----- Clientes
  @Get('customers') @Requires('clientes.ver')
  async list(@CurrentActor() a: Actor, @Query('q') q?: string, @Query('kind') kind?: string, @Query('all') all?: string) {
    const c: SQL[] = [eq(customers.companyId, a.companyId)]; if (all !== '1') c.push(eq(customers.active, true)); if (kind) c.push(eq(customers.kind, kind));
    if (ownPortfolio(a)) c.push(or(eq(customers.salespersonId, a.id), eq(customers.kind, 'CONSUMIDOR_FINAL'))!);
    if (q) c.push(or(ilike(customers.tradeName, `%${q}%`), ilike(customers.code, `%${q}%`), ilike(customers.cuit, `%${q.replace(/\D/g, '') || q}%`))!);
    const rows = await this.db.select().from(customers).where(and(...c)).orderBy(asc(customers.tradeName)).limit(1000);
    if (!can(a, 'cuentacorriente.ver') || !rows.length) return rows;
    const bal = await this.db.select({ id: customerLedger.customerId, b: sql<string>`sum(${customerLedger.amount})::text` }).from(customerLedger).where(inArray(customerLedger.customerId, rows.map((r) => r.id))).groupBy(customerLedger.customerId); const bm = new Map(bal.map((x) => [x.id, x.b]));
    return rows.map((r) => ({ ...r, balance: money(bm.get(r.id) ?? 0) }));
  }
  @Get('customers/:id') @Requires('clientes.ver')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.acc.customer(this.db, a, id); if (!can(a, 'cuentacorriente.ver')) return c;
    const b = await this.acc.balance(this.db, id); return { ...c, balance: money(b), creditAvailable: c.creditLimit != null ? money(D(c.creditLimit).minus(b)) : null };
  }
  @Post('customers') @Requires('clientes.gestionar')
  async create(@CurrentActor() a: Actor, @Body() b: CustomerDto, @Headers('x-app') app?: string) {
    // Desde la app del celular solo pueden dar de alta clientes el Administrador y el Preventista (permiso 'clientes.crear_movil'); el resto ni usa esa app.
    if (app === 'movil' && !(can(a, 'app.movil') && can(a, 'clientes.crear_movil'))) throw new ForbiddenException('Desde el celular solo el Administrador y el Preventista pueden crear clientes');
    let cuit: string | undefined;
    if (b.cuit) { if (!validCuit(b.cuit)) throw new BadRequestException('El CUIT no es válido'); cuit = fmtCuit(b.cuit); const [ex] = await this.db.select().from(customers).where(and(eq(customers.companyId, a.companyId), eq(customers.cuit, cuit))); if (ex) throw new ConflictException(`Ya existe un cliente con ese CUIT: ${ex.tradeName}`); }
    const kind = b.kind ?? (cuit ? 'NORMAL' : 'PROVISORIO'); if (kind === 'NORMAL' && !cuit) throw new BadRequestException('Un cliente definitivo necesita CUIT; si no lo tenés, cargalo como provisorio');
    if (b.creditLimit !== undefined && !can(a, 'clientes.credito')) throw new BadRequestException('No tenés permiso para fijar límites de crédito');
    const salespersonId = b.salespersonId ?? (ownPortfolio(a) ? a.id : undefined);
    // El código lo asigna siempre el sistema (nadie lo elige). Si dos altas simultáneas (p. ej. dos celulares que sincronizan a la vez) toman el mismo número, se prueba con el siguiente hasta que no choque.
    let r: any;
    for (let i = 0; ; i++) {
      try { [r] = await this.db.insert(customers).values({ ...b, kind, cuit, salespersonId, companyId: a.companyId, code: await this.nextCode(a, i), creditLimit: b.creditLimit ? money(b.creditLimit) : undefined } as any).returning(); break; }
      catch (e: any) { const c = e?.code ?? e?.cause?.code; if (c !== '23505' || i >= 8 || !/customers_company_code/.test(String(e?.constraint ?? e?.constraint_name ?? e?.cause?.constraint ?? e?.message ?? e?.cause?.message ?? ''))) throw e; }
    }
    await this.audit.log(this.db, a, { action: 'CLIENTE_CREAR', entity: 'customer', entityId: r.id, after: { tradeName: r.tradeName, kind } }); return r;
  }
  @Patch('customers/:id') @Requires('clientes.gestionar')
  async update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateCustomerDto) {
    const c = await this.acc.customer(this.db, a, id); const set: any = { ...b };
    if (b.cuit) { if (!validCuit(b.cuit)) throw new BadRequestException('El CUIT no es válido'); set.cuit = fmtCuit(b.cuit); const [ex] = await this.db.select().from(customers).where(and(eq(customers.companyId, a.companyId), eq(customers.cuit, set.cuit))); if (ex && ex.id !== id) throw new ConflictException(`Ya existe un cliente con ese CUIT: ${ex.tradeName}`); if (c.kind === 'PROVISORIO') set.kind = 'NORMAL'; }
    if ((b.creditLimit !== undefined || b.creditBlocked !== undefined) && !can(a, 'clientes.credito')) throw new BadRequestException('No tenés permiso para cambiar el crédito');
    if (b.creditLimit !== undefined) set.creditLimit = money(b.creditLimit);
    if (b.active === false && (await this.acc.balance(this.db, id)).abs().gt(0.004)) throw new ConflictException('No se puede desactivar un cliente con saldo en cuenta corriente');
    const [r] = await this.db.update(customers).set(set).where(eq(customers.id, id)).returning();
    await this.audit.log(this.db, a, { action: b.creditLimit !== undefined || b.creditBlocked !== undefined ? 'CLIENTE_CREDITO' : 'CLIENTE_EDITAR', entity: 'customer', entityId: id, before: { creditLimit: c.creditLimit, creditBlocked: c.creditBlocked, kind: c.kind }, after: { creditLimit: r.creditLimit, creditBlocked: r.creditBlocked, kind: r.kind } }); return r;
  }
  @Get('customers/:id/ledger') @Requires('cuentacorriente.ver')
  async customerLedger(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.acc.customer(this.db, a, id);
    const rows = await this.db.select().from(customerLedger).where(eq(customerLedger.customerId, id)).orderBy(asc(customerLedger.createdAt), asc(customerLedger.id)); let run = D(0);
    return { balance: money(rows.reduce((s, r) => s.plus(r.amount), D(0))), rows: rows.map((r) => { run = run.plus(r.amount); return { ...r, runningBalance: money(run) }; }).reverse() };
  }
  @Post('customers/:id/adjustments') @Requires('clientes.credito')
  async adjustment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: AdjustDto) {
    await this.acc.customer(this.db, a, id); if (D(b.amount).isZero()) throw new BadRequestException('El ajuste no puede ser cero');
    await this.db.transaction(async (tx) => { await this.acc.ledger(tx, this.user(a), { customerId: id, kind: 'AJUSTE', amount: b.amount, reason: b.reason }); await this.audit.log(tx, a, { action: 'CUENTA_AJUSTE', entity: 'customer', entityId: id, reason: b.reason, after: { amount: b.amount } }); });
    return { balance: money(await this.acc.balance(this.db, id)) };
  }

  // ----- Cobros
  @Post('payments') @Requires('cobranzas.registrar')
  async pay(@CurrentActor() a: Actor, @Body() b: PaymentDto) { return this.acc.collect(a, b); }
  @Get('payments') @Requires('cuentacorriente.ver')
  async payList(@CurrentActor() a: Actor, @Query('customerId') customerId?: string) { return this.db.select().from(payments).where(and(eq(payments.companyId, a.companyId), ...(customerId ? [eq(payments.customerId, customerId)] : []))).orderBy(desc(payments.createdAt)).limit(200); }
  @Post('payments/:id/annul') @Requires('cobranzas.registrar', 'ventas.anular')
  async annul(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: AnnulDto) {
    const [p] = await this.db.select().from(payments).where(and(eq(payments.id, id), eq(payments.companyId, a.companyId))); if (!p) throw new NotFoundException('Cobro inexistente'); if (p.status !== 'VIGENTE') throw new ConflictException('El cobro ya está anulado');
    if (p.chequeId) throw new BadRequestException('Un cobro con cheque se revierte rechazando o anulando el cheque');
    const session = p.method === 'EFECTIVO' ? await this.cash.openSessionFor(this.db, a) : null; if (p.method === 'EFECTIVO' && !session) throw new BadRequestException('Abrí tu caja para anular un cobro en efectivo (el dinero sale de la caja)');
    await this.db.transaction(async (tx) => {
      await tx.update(payments).set({ status: 'ANULADO' }).where(eq(payments.id, id)); await reverseBankMoves(tx, this.user(a), 'payment', id, b.reason); await this.acc.ledger(tx, this.user(a), { customerId: p.customerId, kind: 'ANULACION_COBRO', amount: p.amount, paymentId: id, reason: b.reason });
      if (session) await this.cash.record(tx, { sessionId: session.id, kind: 'ANULACION', method: 'EFECTIVO', amount: D(p.amount).neg().toString(), referenceType: 'payment', referenceId: id, note: b.reason, userId: a.id });
      await this.audit.log(tx, a, { action: 'COBRO_ANULAR', entity: 'payment', entityId: id, reason: b.reason });
    }); return { id, status: 'ANULADO' };
  }

  // ----- Proveedores
  @Get('suppliers') @Requires('proveedores.ver')
  async suppliers(@CurrentActor() a: Actor, @Query('all') all?: string) {
    const rows = await this.db.select().from(suppliers).where(and(eq(suppliers.companyId, a.companyId), ...(all === '1' ? [] : [eq(suppliers.active, true)]))).orderBy(asc(suppliers.name));
    if (!can(a, 'proveedores.cuenta_corriente') || !rows.length) return rows;
    const bal = await this.db.select({ id: supplierLedger.supplierId, b: sql<string>`sum(${supplierLedger.amount})::text` }).from(supplierLedger).where(inArray(supplierLedger.supplierId, rows.map((r) => r.id))).groupBy(supplierLedger.supplierId); const bm = new Map(bal.map((x) => [x.id, x.b]));
    return rows.map((r) => ({ ...r, balance: money(bm.get(r.id) ?? 0) }));
  }
  @Post('suppliers') @Requires('proveedores.gestionar')
  async createSupplier(@CurrentActor() a: Actor, @Body() b: SupplierDto) {
    let cuit: string | undefined; if (b.cuit) { if (!validCuit(b.cuit)) throw new BadRequestException('El CUIT no es válido'); cuit = fmtCuit(b.cuit); const [ex] = await this.db.select().from(suppliers).where(and(eq(suppliers.companyId, a.companyId), eq(suppliers.cuit, cuit))); if (ex) throw new ConflictException('Ya existe un proveedor con ese CUIT'); }
    const [r] = await this.db.insert(suppliers).values({ ...b, cuit, companyId: a.companyId }).returning(); await this.audit.log(this.db, a, { action: 'PROVEEDOR_CREAR', entity: 'supplier', entityId: r.id, after: b }); return r;
  }
  @Patch('suppliers/:id') @Requires('proveedores.gestionar')
  async patchSupplier(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: Partial<SupplierDto>) {
    const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, id), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente');
    const set: any = { ...b }; if (b.cuit) { if (!validCuit(b.cuit)) throw new BadRequestException('El CUIT no es válido'); set.cuit = fmtCuit(b.cuit); }
    const [r] = await this.db.update(suppliers).set(set).where(eq(suppliers.id, id)).returning(); return r;
  }
  @Get('suppliers/:id/ledger') @Requires('proveedores.cuenta_corriente')
  async supplierLedgerList(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, id), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente');
    const rows = await this.db.select().from(supplierLedger).where(eq(supplierLedger.supplierId, id)).orderBy(asc(supplierLedger.createdAt), asc(supplierLedger.id)); let run = D(0);
    return { balance: money(rows.reduce((t, r) => t.plus(r.amount), D(0))), rows: rows.map((r) => { run = run.plus(r.amount); return { ...r, runningBalance: money(run) }; }).reverse() };
  }

  // ----- Listas de precios
  @Get('price-lists') @Requires('productos.ver')
  async lists(@CurrentActor() a: Actor) {
    return this.db.select({ id: priceLists.id, name: priceLists.name, active: priceLists.active, items: sql<number>`(select count(*)::int from price_list_items i where i.price_list_id = ${priceLists.id})`, customers: sql<number>`(select count(*)::int from customers c where c.price_list_id = ${priceLists.id})` }).from(priceLists).where(eq(priceLists.companyId, a.companyId)).orderBy(asc(priceLists.name));
  }
  @Post('price-lists') @Requires('productos.gestionar')
  async createList(@CurrentActor() a: Actor, @Body() b: PriceListDto) { const [r] = await this.db.insert(priceLists).values({ companyId: a.companyId, name: b.name.trim() }).returning(); await this.audit.log(this.db, a, { action: 'LISTA_CREAR', entity: 'price_list', entityId: r.id, after: b }); return r; }
  @Get('price-lists/:id/items') @Requires('productos.ver')
  async listItems(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownList(a, id); return this.db.select({ productId: priceListItems.productId, code: products.code, name: products.name, price: priceListItems.price, basePrice: products.price }).from(priceListItems).innerJoin(products, eq(products.id, priceListItems.productId)).where(eq(priceListItems.priceListId, id)).orderBy(asc(products.name));
  }
  @Put('price-lists/:id/items') @Requires('productos.gestionar')
  async setItems(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: PriceItemsDto) {
    await this.ownList(a, id); const ids = [...new Set(b.items.map((i) => i.productId))];
    const ok = ids.length ? await this.db.select({ id: products.id }).from(products).where(and(eq(products.companyId, a.companyId), inArray(products.id, ids))) : []; if (ok.length !== ids.length) throw new BadRequestException('Hay productos que no existen');
    if (b.items.some((i) => D(i.price).lt(0))) throw new BadRequestException('Los precios no pueden ser negativos');
    await this.db.transaction(async (tx) => { await tx.delete(priceListItems).where(eq(priceListItems.priceListId, id)); if (b.items.length) await tx.insert(priceListItems).values(b.items.map((i) => ({ priceListId: id, productId: i.productId, price: price4(i.price) }))); await this.audit.log(tx, a, { action: 'LISTA_PRECIOS', entity: 'price_list', entityId: id, after: { items: b.items.length } }); });
    return { items: b.items.length };
  }
  private async ownList(a: Actor, id: string) { const [l] = await this.db.select().from(priceLists).where(and(eq(priceLists.id, id), eq(priceLists.companyId, a.companyId))); if (!l) throw new NotFoundException('Lista inexistente'); return l; }
}
@Module({ imports: [CashModule], providers: [AccountsService], controllers: [AccountsController], exports: [AccountsService] }) export class AccountsModule {}
