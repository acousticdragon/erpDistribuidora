import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsNumberString, IsObject, IsOptional, IsString, IsUUID, Length, ValidateNested } from 'class-validator';
import { SQL, and, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { branches, cashMovements, companies, customers, pointsOfSale, products, saleLineLots, saleLines, sales, users, warehouses } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { assertBranch, branchScope, NIL } from '../common/scope';
import { D, money, price4, qty3, todayAR } from '../common/money';
import { notify } from '../portal/notify';
import { onMyRoute } from '../common/portfolio';
import { AccountsModule, AccountsService, ownPortfolio, resolvePrices } from '../accounts/accounts.module';
import { CashModule, CashService } from '../cash/cash.module';
import { InventoryModule, InventoryService } from '../inventory/inventory.module';

export const SALE_FLOW = ['CONFIRMADA', 'PREPARADA', 'DESPACHADA', 'ENTREGADA', 'COMPLETA'] as const;
const TERMS = ['CONTADO', 'TRANSFERENCIA', 'DEBITO', 'CREDITO', 'CUENTA_CORRIENTE'];
const ORIGINS = ['ONLINE', 'OFFLINE', 'PREVENTA', 'PORTAL'];

export class SaleLineDto { @IsUUID() productId!: string; @IsNumberString() quantity!: string; @IsOptional() @IsNumberString() unitPrice?: string; @IsOptional() @IsNumberString() discountPct?: string }
const okGeo = (v: unknown, max: number) => { const n = Number(v); return v !== undefined && v !== null && v !== '' && Number.isFinite(n) && Math.abs(n) <= max ? n.toFixed(6) : undefined; };
export class CreateSaleDto {
  @IsUUID() pointOfSaleId!: string; @IsUUID() customerId!: string; @IsIn(TERMS) paymentTerm!: string; @IsOptional() @IsString() @Length(8, 80) clientRequestId?: string;
  @IsOptional() @IsObject() geo?: { lat?: string; lng?: string; accuracy?: string }; @IsOptional() @IsString() @Length(0, 300) notes?: string; @IsOptional() @IsIn(ORIGINS) origin?: string; @IsOptional() @IsString() deviceId?: string; @IsOptional() @IsDateString() clientCreatedAt?: string; @IsOptional() @IsString() deliveryDate?: string;
  @IsArray() @ArrayMinSize(1, { message: 'La venta necesita al menos un producto' }) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => SaleLineDto) lines!: SaleLineDto[];
}
class DeliverLineDto { @IsUUID() lineId!: string; @IsNumberString() delivered!: string }
class DeliverDto { @IsArray() @ValidateNested({ each: true }) @Type(() => DeliverLineDto) lines!: DeliverLineDto[]; @IsOptional() @IsNumberString() collect?: string; @IsOptional() @IsIn(['EFECTIVO', 'TRANSFERENCIA', 'OTRO']) collectMethod?: string; @IsOptional() @IsString() @Length(8, 80) clientRequestId?: string }
class StatusDto { @IsIn(['PREPARADA', 'DESPACHADA']) status!: string }
class CancelLineDto { @IsUUID() lineId!: string; @IsNumberString() quantity!: string }
class CancelDto { @IsString() @Length(5, 200, { message: 'Indicá el motivo (mínimo 5 caracteres)' }) reason!: string; @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => CancelLineDto) lines?: CancelLineDto[] }

const short0 = (n: number, diff: { isZero(): boolean }) => diff.isZero() ? `Pedido #${n} entregado` : `Pedido #${n} entregado parcialmente`;
@Injectable()
export class SalesService {
  constructor(@Inject(DB) private readonly db: Db, private readonly acc: AccountsService, private readonly inv: InventoryService, private readonly cash: CashService, private readonly audit: AuditService) {}
  private u(a: Actor) { return { companyId: a.companyId, userId: a.id }; }

  /** `force`: ventas que ya ocurrieron fuera del sistema (sin conexión / preventa): se registran siempre, aunque falte stock o crédito. */
  async create(a: Actor, b: CreateSaleDto, opts: { force?: boolean } = {}) {
    if (b.clientRequestId) { const [dup] = await this.db.select().from(sales).where(eq(sales.clientRequestId, b.clientRequestId)); if (dup) return { ...(await this.get(a, dup.id)), duplicate: true }; }
    const origin = b.origin ?? 'ONLINE'; const force = !!opts.force;
    if (origin === 'PREVENTA') { if (!can(a, 'pedidos.tomar') && !can(a, 'ventas.mostrador')) throw new ForbiddenException('Tu usuario no puede levantar pedidos'); }
    else if (origin !== 'PORTAL' && !can(a, 'ventas.mostrador')) throw new ForbiddenException('Tu usuario solo puede levantar pedidos, no vender en el mostrador');
    if (origin === 'PREVENTA' && !b.deliveryDate) { const t = new Date(`${todayAR()}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); b = { ...b, deliveryDate: t.toISOString().slice(0, 10) }; } // el pedido sale a entregar al dia siguiente
    const [pos] = await this.db.select({ p: pointsOfSale, companyId: branches.companyId }).from(pointsOfSale).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(eq(pointsOfSale.id, b.pointOfSaleId));
    if (!pos || pos.companyId !== a.companyId) throw new NotFoundException('El punto de venta no existe'); if (!pos.p.active) throw new BadRequestException('El punto de venta está inactivo'); assertBranch(a, pos.p.branchId);
    const customer = await this.acc.customer(this.db, a, b.customerId); if (!customer.active) throw new BadRequestException('El cliente está inactivo');
    if (ownPortfolio(a) && customer.kind !== 'CONSUMIDOR_FINAL' && customer.salespersonId !== a.id && !(await onMyRoute(this.db, a, customer.id))) throw new ForbiddenException('Ese cliente no es de tu cartera');
    const deferred = b.paymentTerm === 'CUENTA_CORRIENTE' || origin === 'PREVENTA' || origin === 'PORTAL';
    if (b.paymentTerm === 'CUENTA_CORRIENTE' && customer.kind === 'CONSUMIDOR_FINAL') throw new BadRequestException('Consumidor final no puede comprar a cuenta corriente');
    const [co] = await this.db.select().from(companies).where(eq(companies.id, a.companyId));
    if (!force && (origin === 'OFFLINE') && b.clientCreatedAt && Date.now() - new Date(b.clientCreatedAt).getTime() > co.offlinePriceHours * 3600_000) throw new ConflictException('Los precios del dispositivo están vencidos: sincronizá antes de vender');

    const ids = [...new Set(b.lines.map((l) => l.productId))]; const ps = await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), inArray(products.id, ids))); const pm = new Map(ps.map((p) => [p.id, p]));
    const prices = await resolvePrices(this.db, customer, ps.map((p) => ({ id: p.id, price: p.price })));
    const deviceLine = origin === 'OFFLINE' || origin === 'PREVENTA';
    let subtotal = D(0), discount = D(0);
    const lines = b.lines.map((l) => {
      const p = pm.get(l.productId); if (!p) throw new BadRequestException('Hay un producto que no existe'); if (!p.active && !force) throw new BadRequestException(`"${p.name}" está inactivo`);
      const q = D(l.quantity); if (!q.gt(0)) throw new BadRequestException(`La cantidad de "${p.name}" debe ser mayor a cero`);
      if (!p.soldByWeight && !q.isInteger()) throw new BadRequestException(`"${p.name}" se vende por unidad: la cantidad debe ser entera`);
      let price = D(prices.get(p.id) ?? p.price);
      if (l.unitPrice !== undefined && !D(l.unitPrice).eq(price)) { if (!(deviceLine || can(a, 'ventas.cambiar_precio'))) throw new ForbiddenException('No tenés permiso para cambiar precios'); if (D(l.unitPrice).lt(0)) throw new BadRequestException('El precio no puede ser negativo'); price = D(l.unitPrice); }
      const pct = D(l.discountPct ?? 0); if (pct.lt(0) || pct.gt(100)) throw new BadRequestException('El descuento debe estar entre 0 y 100');
      if (pct.gt(0) && !can(a, 'ventas.descuentos') && !deviceLine) throw new ForbiddenException('No tenés permiso para aplicar descuentos');
      const gross = q.times(price); const disc = gross.times(pct).div(100).toDecimalPlaces(2); const total = gross.minus(disc).toDecimalPlaces(2); subtotal = subtotal.plus(gross.toDecimalPlaces(2)); discount = discount.plus(disc);
      return { p, q, price, disc, total };
    });
    const total = subtotal.minus(discount);
    if (b.paymentTerm === 'CUENTA_CORRIENTE' && !force) await this.acc.checkCredit(this.db, a, customer, total.toString());
    const session = !deferred ? await this.cash.openSessionFor(this.db, a) : null; if (!deferred && b.paymentTerm === 'CONTADO' && !session && !force) throw new BadRequestException('Abrí tu caja para vender al contado');

    try {
      return await this.db.transaction(async (tx) => {
        const [n] = await tx.update(pointsOfSale).set({ lastSaleNumber: sql`${pointsOfSale.lastSaleNumber} + 1` }).where(eq(pointsOfSale.id, pos.p.id)).returning({ n: pointsOfSale.lastSaleNumber });
        const immediate = !deferred; const [s] = await tx.insert(sales).values({ branchId: pos.p.branchId, pointOfSaleId: pos.p.id, cashRegisterId: session?.cashRegisterId, customerId: customer.id, number: n.n, clientRequestId: b.clientRequestId,
          status: immediate ? 'COMPLETA' : 'CONFIRMADA', paymentTerm: b.paymentTerm, subtotal: money(subtotal), discount: money(discount), total: money(total), paid: immediate ? money(total) : '0', notes: b.notes, origin, deviceId: b.deviceId, clientCreatedAt: b.clientCreatedAt ? new Date(b.clientCreatedAt) : undefined, deliveryDate: b.deliveryDate, geoLat: okGeo(b.geo?.lat, 90), geoLng: okGeo(b.geo?.lng, 180), createdById: a.id }).returning();
        for (const l of lines) {
          const [sl] = await tx.insert(saleLines).values({ saleId: s.id, productId: l.p.id, description: l.p.name, quantityRequested: qty3(l.q), quantityDelivered: immediate ? qty3(l.q) : null, unitPrice: price4(l.price), unitCost: l.p.cost, discount: money(l.disc), total: money(l.total) }).returning();
          const taken = await this.inv.consume(tx, this.u(a), { warehouseId: pos.p.warehouseId, productId: l.p.id, quantity: l.q.toString(), referenceType: 'sale', referenceId: s.id, allowNegative: force });
          if (taken.length) await tx.insert(saleLineLots).values(taken.map((t) => ({ saleLineId: sl.id, lotId: t.lotId, warehouseId: pos.p.warehouseId, quantity: t.quantity })));
        }
        if (deferred) await this.acc.ledger(tx, this.u(a), { customerId: customer.id, kind: 'VENTA', amount: total.toString(), saleId: s.id });
        else if (session) await this.cash.record(tx, { sessionId: session.id, kind: 'VENTA', method: b.paymentTerm === 'CONTADO' ? 'EFECTIVO' : b.paymentTerm, amount: total.toString(), referenceType: 'sale', referenceId: s.id, userId: a.id });
        if (deferred) await notify(tx, a.companyId, customer.id, 'pedidos', `Pedido #${s.number} confirmado`, `Total estimado ${money(total)}. El importe final puede variar según el peso despachado.`, s.id);
        await this.audit.log(tx, a, { action: 'VENTA_CREAR', entity: 'sale', entityId: s.id, after: { number: s.number, total: s.total, origin, term: b.paymentTerm } });
        return { ...s, lines: [] as any[] };
      }).then((s) => this.get(a, s.id));
    } catch (e: any) { if (b.clientRequestId && String(e?.message ?? '').includes('client_request_id')) { const [d] = await this.db.select().from(sales).where(eq(sales.clientRequestId, b.clientRequestId)); if (d) return { ...(await this.get(a, d.id)), duplicate: true }; } throw e; }
  }

  async get(a: Actor, id: string) {
    const [s] = await this.db.select().from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).where(and(eq(sales.id, id), eq(branches.companyId, a.companyId)));
    if (!s) throw new NotFoundException('Venta inexistente'); assertBranch(a, s.sales.branchId); if (!can(a, 'ventas.ver') && s.sales.createdById !== a.id && !can(a, 'logistica.ver') && !can(a, 'logistica.repartir')) throw new NotFoundException('Venta inexistente');
    const [c] = await this.db.select({ name: customers.tradeName, code: customers.code }).from(customers).where(eq(customers.id, s.sales.customerId));
    return { ...s.sales, customer: c?.name, customerCode: c?.code, lines: await this.db.select().from(saleLines).where(eq(saleLines.saleId, id)) };
  }

  /** Entrega (total o parcial): ajusta cantidades, devuelve el faltante al stock y corrige la deuda. */
  async deliver(a: Actor, id: string, b: { lines: { lineId: string; delivered: string }[] }) {
    const [s] = await this.db.select().from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).where(and(eq(sales.id, id), eq(branches.companyId, a.companyId))); if (!s) throw new NotFoundException('Venta inexistente');
    const sale = s.sales; if (sale.status === 'ANULADA') throw new ConflictException('La venta está anulada'); if (sale.status === 'ENTREGADA' || sale.status === 'COMPLETA') throw new ConflictException('La venta ya fue entregada');
    const [pos] = await this.db.select().from(pointsOfSale).where(eq(pointsOfSale.id, sale.pointOfSaleId)); const ls = await this.db.select().from(saleLines).where(eq(saleLines.saleId, id)); const given = new Map(b.lines.map((l) => [l.lineId, l.delivered]));
    for (const g of b.lines) if (!ls.some((l) => l.id === g.lineId)) throw new BadRequestException('Una línea no pertenece a esa venta');
    let newTotal = D(0);
    return this.db.transaction(async (tx) => {
      for (const l of ls) {
        const del = D(given.get(l.id) ?? l.quantityRequested); if (del.lt(0) || del.gt(l.quantityRequested)) throw new BadRequestException(`La cantidad entregada de "${l.description}" debe estar entre 0 y ${l.quantityRequested}`);
        const short = D(l.quantityRequested).minus(del);
        if (short.gt(0)) { // vuelve a los lotes de donde salió, últimos primero
          const taken = await tx.select().from(saleLineLots).where(eq(saleLineLots.saleLineId, l.id)); let left = short; const back: { lotId: string; quantity: string }[] = [];
          for (const t of taken.reverse()) { if (left.lte(0)) break; const x = D(t.quantity).lt(left) ? D(t.quantity) : left; back.push({ lotId: t.lotId, quantity: qty3(x) }); left = left.minus(x); }
          await this.inv.restore(tx, this.u(a), { warehouseId: pos.warehouseId, productId: l.productId, quantity: short.toString(), lots: back, referenceType: 'sale', referenceId: id, kind: 'FALTANTE_ENTREGA' });
        }
        const lineTotal = del.times(l.unitPrice).times(D(1).minus(D(l.discount).div(D(l.quantityRequested).times(l.unitPrice).isZero() ? 1 : D(l.quantityRequested).times(l.unitPrice)))).toDecimalPlaces(2);
        newTotal = newTotal.plus(lineTotal); await tx.update(saleLines).set({ quantityDelivered: qty3(del), total: money(lineTotal) }).where(eq(saleLines.id, l.id));
      }
      const diff = newTotal.minus(sale.total); const complete = D(sale.paid).gte(newTotal); const deferred = sale.origin === 'PREVENTA' || sale.origin === 'PORTAL' || sale.paymentTerm === 'CUENTA_CORRIENTE';
      await tx.update(sales).set({ status: complete && !deferred ? 'COMPLETA' : 'ENTREGADA', total: money(newTotal), subtotal: money(D(sale.subtotal).plus(diff)) }).where(eq(sales.id, id));
      if (!diff.isZero() && deferred) await this.acc.ledger(tx, this.u(a), { customerId: sale.customerId, kind: 'AJUSTE_VENTA', amount: diff.toString(), saleId: id, reason: 'Entrega con faltantes' });
      await notify(tx, a.companyId, sale.customerId, 'pedidos', short0(sale.number, diff), diff.isZero() ? undefined : `Total final ${money(newTotal)}.`, id);
      await this.audit.log(tx, a, { action: 'VENTA_ENTREGA', entity: 'sale', entityId: id, after: { total: money(newTotal), faltante: money(diff.neg()) } });
      return { id, total: money(newTotal), difference: money(diff) };
    });
  }

  async cancel(a: Actor, id: string, reason: string) {
    const [s] = await this.db.select().from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).where(and(eq(sales.id, id), eq(branches.companyId, a.companyId))); if (!s) throw new NotFoundException('Venta inexistente');
    const sale = s.sales; assertBranch(a, sale.branchId); if (sale.status === 'ANULADA') throw new ConflictException('La venta ya está anulada');
    if (sale.fiscalStatus !== 'SIN_FACTURAR') throw new ConflictException('La venta tiene comprobante fiscal: emití una nota de crédito en lugar de anularla');
    const deferred = sale.origin === 'PREVENTA' || sale.origin === 'PORTAL' || sale.paymentTerm === 'CUENTA_CORRIENTE';
    const [pos] = await this.db.select().from(pointsOfSale).where(eq(pointsOfSale.id, sale.pointOfSaleId)); const ls = await this.db.select().from(saleLines).where(eq(saleLines.saleId, id));
    if (deferred) { const [paid] = await this.db.select({ n: sql<number>`count(*)::int` }).from(sql`customer_ledger`).where(sql`sale_id = ${id} and kind in ('COBRO')`); if (paid.n) throw new ConflictException('La venta tiene cobros: anulá primero el cobro'); }
    const session = !deferred && D(sale.paid).gt(0) ? await this.cash.openSessionFor(this.db, a) : null;
    const [mv] = !deferred ? await this.db.select().from(cashMovements).where(and(eq(cashMovements.referenceType, 'sale'), eq(cashMovements.referenceId, id))) : [];
    if (mv && !session) throw new BadRequestException('Abrí tu caja: el dinero de la venta sale de la caja al anularla');
    await this.db.transaction(async (tx) => {
      for (const l of ls) { const taken = await tx.select().from(saleLineLots).where(eq(saleLineLots.saleLineId, l.id)); const qty = D(l.quantityDelivered ?? l.quantityRequested);
        if (qty.gt(0)) await this.inv.restore(tx, this.u(a), { warehouseId: pos.warehouseId, productId: l.productId, quantity: qty.toString(), lots: this.scaleLots(taken, qty), referenceType: 'sale', referenceId: id, kind: 'ANULACION_VENTA' }); }
      await tx.update(sales).set({ status: 'ANULADA', cancelReason: reason }).where(eq(sales.id, id));
      if (deferred) await this.acc.ledger(tx, this.u(a), { customerId: sale.customerId, kind: 'ANULACION_VENTA', amount: D(sale.total).neg().toString(), saleId: id, reason });
      if (mv && session) await this.cash.record(tx, { sessionId: session.id, kind: 'ANULACION', method: mv.method, amount: D(mv.amount).neg().toString(), referenceType: 'sale', referenceId: id, note: reason, userId: a.id });
      await notify(tx, a.companyId, sale.customerId, 'pedidos', `Pedido #${sale.number} cancelado`, reason, id);
      await this.audit.log(tx, a, { action: 'VENTA_ANULAR', entity: 'sale', entityId: id, reason });
    }); return { id, status: 'ANULADA' };
  }
  /** Anulación parcial: devuelve al stock (a sus lotes de origen) solo lo indicado y ajusta importes, cuenta corriente y caja. Si se anula todo, es una anulación completa. */
  async cancelLines(a: Actor, id: string, items: { lineId: string; quantity: string }[], reason: string) {
    const [s] = await this.db.select().from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).where(and(eq(sales.id, id), eq(branches.companyId, a.companyId))); if (!s) throw new NotFoundException('Venta inexistente');
    const sale = s.sales; assertBranch(a, sale.branchId); if (sale.status === 'ANULADA') throw new ConflictException('La venta ya está anulada');
    if (sale.fiscalStatus !== 'SIN_FACTURAR') throw new ConflictException('La venta tiene comprobante fiscal: emití una nota de crédito en lugar de anularla');
    const ls = await this.db.select().from(saleLines).where(eq(saleLines.saleId, id)); const eff = (l: typeof ls[number]) => D(l.quantityDelivered ?? l.quantityRequested);
    const want = new Map<string, ReturnType<typeof D>>(); for (const it of items) { const q = D(it.quantity); if (!q.gt(0)) throw new BadRequestException('La cantidad a anular debe ser mayor a cero'); want.set(it.lineId, (want.get(it.lineId) ?? D(0)).plus(q)); }
    for (const [lid, q] of want) { const l = ls.find((x) => x.id === lid); if (!l) throw new BadRequestException('Hay una línea que no es de esta venta'); if (q.gt(eff(l))) throw new ConflictException(`No se puede anular más de lo que tiene la línea ("${l.description}": ${qty3(eff(l))})`); }
    const remaining = ls.reduce((t, l) => t.plus(eff(l).minus(want.get(l.id) ?? 0)), D(0)); if (!remaining.gt(0)) return this.cancel(a, id, reason);
    const deferred = sale.origin === 'PREVENTA' || sale.origin === 'PORTAL' || sale.paymentTerm === 'CUENTA_CORRIENTE';
    const [pos] = await this.db.select().from(pointsOfSale).where(eq(pointsOfSale.id, sale.pointOfSaleId));
    const [mv] = !deferred ? await this.db.select().from(cashMovements).where(and(eq(cashMovements.referenceType, 'sale'), eq(cashMovements.referenceId, id))) : [];
    const session = mv ? await this.cash.openSessionFor(this.db, a) : null; if (mv && !session) throw new BadRequestException('Abrí tu caja: el dinero devuelto sale de la caja');
    return this.db.transaction(async (tx) => {
      let dTotal = D(0), dDisc = D(0);
      for (const [lid, q] of want) {
        const l = ls.find((x) => x.id === lid)!; const e = eff(l); const left = e.minus(q); const ratio = e.gt(0) ? left.div(e) : D(0);
        const newTotal = D(l.total).times(ratio).toDecimalPlaces(2); const newDisc = D(l.discount).times(ratio).toDecimalPlaces(2); dTotal = dTotal.plus(D(l.total).minus(newTotal)); dDisc = dDisc.plus(D(l.discount).minus(newDisc));
        const taken = await tx.select().from(saleLineLots).where(eq(saleLineLots.saleLineId, l.id)); const back = this.scaleLots(taken, q);
        await this.inv.restore(tx, this.u(a), { warehouseId: pos.warehouseId, productId: l.productId, quantity: q.toString(), lots: back, referenceType: 'sale', referenceId: id, kind: 'ANULACION_VENTA' });
        for (const b of back) { const row = taken.find((t) => t.lotId === b.lotId)!; const rest = D(row.quantity).minus(b.quantity); if (rest.gt(0)) await tx.update(saleLineLots).set({ quantity: qty3(rest) }).where(eq(saleLineLots.id, row.id)); else await tx.delete(saleLineLots).where(eq(saleLineLots.id, row.id)); }
        await tx.update(saleLines).set(l.quantityDelivered !== null ? { quantityDelivered: qty3(left), quantityRequested: qty3(D(l.quantityRequested).minus(q).lt(left) ? left : D(l.quantityRequested).minus(q)), total: money(newTotal), discount: money(newDisc) } : { quantityRequested: qty3(left), total: money(newTotal), discount: money(newDisc) }).where(eq(saleLines.id, l.id));
      }
      const newSale = D(sale.total).minus(dTotal); const newPaid = D(sale.paid).gt(newSale) ? newSale : D(sale.paid);
      await tx.update(sales).set({ total: money(newSale), subtotal: money(D(sale.subtotal).minus(dTotal).minus(dDisc)), discount: money(D(sale.discount).minus(dDisc)), paid: money(newPaid) }).where(eq(sales.id, id));
      if (deferred) await this.acc.ledger(tx, this.u(a), { customerId: sale.customerId, kind: 'ANULACION_VENTA', amount: dTotal.neg().toString(), saleId: id, reason: `Anulación parcial: ${reason}` });
      if (mv && session) { const back = D(sale.paid).minus(newPaid); if (back.gt(0)) await this.cash.record(tx, { sessionId: session.id, kind: 'ANULACION', method: mv.method, amount: back.neg().toString(), referenceType: 'sale', referenceId: id, note: `Anulación parcial: ${reason}`, userId: a.id }); }
      await notify(tx, a.companyId, sale.customerId, 'pedidos', `Pedido #${sale.number} modificado`, `Se anuló parte del pedido. Total ${money(newSale)}. ${reason}`, id);
      await this.audit.log(tx, a, { action: 'VENTA_ANULAR_PARCIAL', entity: 'sale', entityId: id, reason, after: { lines: items, total: money(newSale) } });
      return { id, status: sale.status, total: money(newSale), cancelled: money(dTotal) };
    });
  }
  private scaleLots(taken: { lotId: string; quantity: string }[], qty: ReturnType<typeof D>) { // devuelve a los lotes lo que efectivamente quedó con el cliente (cantidad entregada)
    let left = qty; const out: { lotId: string; quantity: string }[] = []; for (const t of taken) { if (left.lte(0)) break; const x = D(t.quantity).lt(left) ? D(t.quantity) : left; out.push({ lotId: t.lotId, quantity: qty3(x) }); left = left.minus(x); } return out;
  }
}

@Controller('sales')
class SalesController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: SalesService, private readonly acc: AccountsService) {}
  @Post() @Requires('ventas.crear') create(@CurrentActor() a: Actor, @Body() b: CreateSaleDto) { return this.svc.create(a, b); }
  @Get() @Requires('ventas.ver_propias')
  async list(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('customerId') customerId?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('origin') origin?: string, @Query('fiscal') fiscal?: string, @Query('limit') limit = '100') {
    const sc = branchScope(a); const c: SQL[] = [eq(branches.companyId, a.companyId)];
    if (sc) c.push(inArray(sales.branchId, sc.length ? sc : [NIL])); if (!can(a, 'ventas.ver')) c.push(eq(sales.createdById, a.id));
    if (status) c.push(eq(sales.status, status)); if (customerId) c.push(eq(sales.customerId, customerId)); if (origin) c.push(eq(sales.origin, origin)); if (fiscal) c.push(eq(sales.fiscalStatus, fiscal));
    if (from) c.push(gte(sales.createdAt, new Date(`${from}T00:00:00-03:00`))); if (to) c.push(lte(sales.createdAt, new Date(`${to}T23:59:59.999-03:00`)));
    const rows = await this.db.select({ s: sales, customer: customers.tradeName }).from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).innerJoin(customers, eq(customers.id, sales.customerId)).where(and(...c)).orderBy(desc(sales.createdAt)).limit(Math.min(Number(limit) || 100, 500));
    return rows.map((r) => ({ ...r.s, customer: r.customer }));
  }
  /** Pedidos del dia con el lugar donde se levantaron (para el mapa). Quien no ve todas las ventas, ve solo los suyos. */
  @Get('map') @Requires('ventas.ver_propias')
  async map(@CurrentActor() a: Actor, @Query('date') date?: string) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ? date! : todayAR(); const sc = branchScope(a);
    const c: SQL[] = [eq(branches.companyId, a.companyId), gte(sales.createdAt, new Date(`${d}T00:00:00-03:00`)), lte(sales.createdAt, new Date(`${d}T23:59:59.999-03:00`)), isNotNull(sales.geoLat), ne(sales.status, 'ANULADA')];
    if (sc) c.push(inArray(sales.branchId, sc.length ? sc : [NIL])); if (!can(a, 'ventas.ver')) c.push(eq(sales.createdById, a.id));
    const rows = await this.db.select({ id: sales.id, number: sales.number, total: sales.total, status: sales.status, lat: sales.geoLat, lng: sales.geoLng, at: sales.createdAt, customer: customers.tradeName, seller: users.fullName }).from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).innerJoin(customers, eq(customers.id, sales.customerId)).innerJoin(users, eq(users.id, sales.createdById)).where(and(...c)).orderBy(desc(sales.createdAt)).limit(300);
    return rows.map((r) => ({ ...r, lat: Number(r.lat), lng: Number(r.lng) }));
  }
  @Get(':id') @Requires('ventas.ver_propias') get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.get(a, id); }
  @Post(':id/status') @HttpCode(200) @Requires('logistica.gestionar')
  async status(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: StatusDto) {
    const s = await this.svc.get(a, id); const from = SALE_FLOW.indexOf(s.status as any), to = SALE_FLOW.indexOf(b.status as any);
    if (to !== from + 1) throw new ConflictException(`No se puede pasar de ${s.status} a ${b.status}`);
    await this.db.transaction(async (tx) => { await tx.update(sales).set({ status: b.status }).where(eq(sales.id, id)); await notify(tx, a.companyId, s.customerId, 'pedidos', `Pedido #${s.number} ${b.status === 'PREPARADA' ? 'preparado' : 'despachado'}`, undefined, id); }); return { id, status: b.status };
  }
  @Post(':id/deliver') @HttpCode(200) @Requires('logistica.repartir')
  async deliver(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DeliverDto) {
    const r = await this.svc.deliver(a, id, b); let payment = null;
    if (b.collect && D(b.collect).gt(0)) { const s = await this.svc.get(a, id); payment = await this.acc.collect(a, { customerId: s.customerId, amount: b.collect, method: b.collectMethod ?? 'EFECTIVO', clientRequestId: b.clientRequestId, note: `Cobro en entrega de la venta #${s.number}`, noSession: true }); }
    return { ...r, paymentId: payment?.id ?? null };
  }
  @Post(':id/cancel') @HttpCode(200) @Requires('ventas.anular') cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: CancelDto) { return b.lines?.length ? this.svc.cancelLines(a, id, b.lines, b.reason) : this.svc.cancel(a, id, b.reason); }
}
@Module({ imports: [AccountsModule, CashModule, InventoryModule], providers: [SalesService], controllers: [SalesController], exports: [SalesService] }) export class SalesModule {}
