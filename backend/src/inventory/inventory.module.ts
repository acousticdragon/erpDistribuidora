import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsNumberString, IsOptional, IsString, IsUUID, Length, ValidateNested } from 'class-validator';
import { SQL, and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { DB, Db, Executor } from '../db/db';
import { branches, quarantineHolds, lotBalances, lots, products, stockBalances, stockMovements, warehouses } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { assertBranch, branchScope, NIL } from '../common/scope';
import { D, qty3, todayAR } from '../common/money';

export interface MoveInput { warehouseId: string; productId: string; delta: string; kind: string; referenceType?: string; referenceId?: string; reason?: string; userId?: string }

@Injectable()
export class InventoryService {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}

  /** Mueve el stock total del producto en un depósito. No permite saldos negativos. */
  async move(ex: Executor, m: MoveInput & { allowNegative?: boolean }) {
    const [row] = await ex.insert(stockBalances).values({ warehouseId: m.warehouseId, productId: m.productId, onHand: qty3(m.delta) })
      .onConflictDoUpdate({ target: [stockBalances.warehouseId, stockBalances.productId], set: { onHand: sql`${stockBalances.onHand} + ${qty3(m.delta)}::numeric` } }).returning({ onHand: stockBalances.onHand });
    if (D(row.onHand).lt(0) && !m.allowNegative) throw new ConflictException('Stock insuficiente');
    await ex.insert(stockMovements).values({ warehouseId: m.warehouseId, productId: m.productId, delta: qty3(m.delta), kind: m.kind, referenceType: m.referenceType, referenceId: m.referenceId, reason: m.reason, userId: m.userId });
  }
  private async lotBalanceAdd(ex: Executor, lotId: string, warehouseId: string, delta: string) {
    const [r] = await ex.insert(lotBalances).values({ lotId, warehouseId, onHand: qty3(delta) }).onConflictDoUpdate({ target: [lotBalances.lotId, lotBalances.warehouseId], set: { onHand: sql`${lotBalances.onHand} + ${qty3(delta)}::numeric` } }).returning({ onHand: lotBalances.onHand });
    if (D(r.onHand).lt(0)) throw new ConflictException('El lote no tiene esa cantidad');
  }
  async product(ex: Executor, companyId: string, productId: string) {
    const [p] = await ex.select().from(products).where(and(eq(products.id, productId), eq(products.companyId, companyId)));
    if (!p) throw new NotFoundException('Producto inexistente'); return p;
  }
  /** Ingreso de mercadería (con lote si el producto lo controla). */
  async receive(ex: Executor, a: { companyId: string; userId: string }, i: { warehouseId: string; productId: string; quantity: string; lotCode?: string | null; expiryDate?: string | null; supplierId?: string; referenceType?: string; referenceId?: string; kind?: string }) {
    if (!D(i.quantity).gt(0)) throw new BadRequestException('La cantidad debe ser mayor a cero');
    const p = await this.product(ex, a.companyId, i.productId);
    if (p.tracksLots) {
      if (!i.lotCode) throw new BadRequestException(`"${p.name}" se controla por lote: indicá el número de lote`);
      if (!i.expiryDate) throw new BadRequestException(`"${p.name}" se controla por lote: indicá el vencimiento`);
      let [lot] = await ex.select().from(lots).where(and(eq(lots.productId, p.id), eq(lots.lotCode, i.lotCode)));
      if (lot && lot.expiryDate !== i.expiryDate) throw new BadRequestException(`El lote ${i.lotCode} ya existe con otro vencimiento (${lot.expiryDate})`);
      if (lot && lot.status !== 'ACTIVO' && lot.status !== 'AGOTADO') throw new BadRequestException(`El lote ${i.lotCode} está ${lot.status.toLowerCase()}`);
      if (!lot) [lot] = await ex.insert(lots).values({ productId: p.id, lotCode: i.lotCode, expiryDate: i.expiryDate, supplierId: i.supplierId }).returning();
      await this.lotBalanceAdd(ex, lot.id, i.warehouseId, i.quantity);
      if (lot.status === 'AGOTADO') await ex.update(lots).set({ status: 'ACTIVO' }).where(eq(lots.id, lot.id));
    }
    await this.move(ex, { warehouseId: i.warehouseId, productId: p.id, delta: i.quantity, kind: i.kind ?? 'INGRESO', referenceType: i.referenceType, referenceId: i.referenceId, userId: a.userId });
  }
  /** Egreso por venta: primero lo que vence antes (FEFO), sin tocar lotes bloqueados ni vencidos. Devuelve de qué lotes salió. */
  async consume(ex: Executor, a: { companyId: string; userId: string }, i: { warehouseId: string; productId: string; quantity: string; referenceType: string; referenceId: string; kind?: string; allowNegative?: boolean }) {
    const p = await this.product(ex, a.companyId, i.productId); const taken: { lotId: string; quantity: string }[] = [];
    if (p.tracksLots) {
      const cand = await ex.select({ lotId: lots.id, onHand: lotBalances.onHand }).from(lotBalances).innerJoin(lots, eq(lots.id, lotBalances.lotId))
        .where(and(eq(lotBalances.warehouseId, i.warehouseId), eq(lots.productId, p.id), eq(lots.status, 'ACTIVO'), gt(lotBalances.onHand, '0'), sql`(${lots.expiryDate} is null or ${lots.expiryDate} >= ${todayAR()})`))
        .orderBy(sql`${lots.expiryDate} asc nulls last`, asc(lots.receivedAt));
      let left = D(i.quantity);
      for (const c of cand) { if (left.lte(0)) break; const t = D(c.onHand).lt(left) ? D(c.onHand) : left; taken.push({ lotId: c.lotId, quantity: qty3(t) }); left = left.minus(t); }
      if (left.gt(0) && !i.allowNegative) throw new ConflictException(`Stock insuficiente de "${p.name}" en lotes vendibles (los vencidos o bloqueados no se venden)`);
      for (const t of taken) await this.lotBalanceAdd(ex, t.lotId, i.warehouseId, D(t.quantity).neg().toString());
    }
    try { await this.move(ex, { warehouseId: i.warehouseId, productId: p.id, delta: D(i.quantity).neg().toString(), kind: i.allowNegative ? (i.kind ?? 'VENTA') : (i.kind ?? 'VENTA'), referenceType: i.referenceType, referenceId: i.referenceId, userId: a.userId, allowNegative: i.allowNegative }); }
    catch (e) { if (e instanceof ConflictException) throw new ConflictException(`Stock insuficiente de "${p.name}"`); throw e; }
    return taken;
  }
  /** Reingresa a los lotes de origen (anulaciones, faltantes de entrega). */
  async restore(ex: Executor, a: { userId: string; companyId: string }, i: { warehouseId: string; productId: string; quantity: string; lots: { lotId: string; quantity: string }[]; referenceType: string; referenceId: string; kind: string }) {
    for (const l of i.lots) { await this.lotBalanceAdd(ex, l.lotId, i.warehouseId, l.quantity); await ex.update(lots).set({ status: 'ACTIVO' }).where(and(eq(lots.id, l.lotId), eq(lots.status, 'AGOTADO'))); }
    await this.move(ex, { warehouseId: i.warehouseId, productId: i.productId, delta: i.quantity, kind: i.kind, referenceType: i.referenceType, referenceId: i.referenceId, userId: a.userId, allowNegative: true }); // devolver stock nunca se rechaza, aunque el saldo siga negativo (mercadería vendida antes de cargar la boleta)
  }
  async warehouse(ex: Executor, a: Actor, id: string) {
    const [w] = await ex.select({ w: warehouses, companyId: branches.companyId }).from(warehouses).innerJoin(branches, eq(branches.id, warehouses.branchId)).where(eq(warehouses.id, id));
    if (!w || w.companyId !== a.companyId) throw new NotFoundException('Depósito inexistente'); assertBranch(a, w.w.branchId); return w.w;
  }
}

class ReceiptDto { @IsUUID() warehouseId!: string; @IsUUID() productId!: string; @IsNumberString() quantity!: string; @IsOptional() @IsString() lotCode?: string; @IsOptional() @IsString() expiryDate?: string }
class CountLineDto { @IsUUID() productId!: string; @IsNumberString() counted!: string }
class CountDto { @IsUUID() warehouseId!: string; @IsOptional() @IsString() @Length(0, 150) reason?: string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => CountLineDto) lines!: CountLineDto[] }
class AdjustDto { @IsUUID() warehouseId!: string; @IsUUID() productId!: string; @IsNumberString() delta!: string; @IsString() @Length(5, 200, { message: 'Indicá el motivo (mínimo 5 caracteres)' }) reason!: string; @IsOptional() @IsUUID() lotId?: string }
class TransferDto { @IsUUID() fromWarehouseId!: string; @IsUUID() toWarehouseId!: string; @IsUUID() productId!: string; @IsNumberString() quantity!: string; @IsOptional() @IsUUID() lotId?: string }
class LotStatusDto { @IsIn(['ACTIVO', 'BLOQUEADO', 'BAJA']) status!: string; @IsString() @Length(5, 200) reason!: string }

@Controller('inventory')
class InventoryController {
  constructor(@Inject(DB) private readonly db: Db, private readonly inv: InventoryService, private readonly audit: AuditService) {}
  private user(a: Actor) { return { companyId: a.companyId, userId: a.id }; }

  @Get('stock') @Requires('inventario.ver')
  async stock(@CurrentActor() a: Actor, @Query('warehouseId') warehouseId?: string, @Query('productId') productId?: string, @Query('q') q?: string) {
    const sc = branchScope(a); const c: SQL[] = [eq(branches.companyId, a.companyId)];
    if (sc) c.push(inArray(warehouses.branchId, sc.length ? sc : [NIL])); if (warehouseId) c.push(eq(warehouses.id, warehouseId)); if (productId) c.push(eq(products.id, productId));
    if (q) c.push(sql`(${products.name} ilike ${'%' + q + '%'} or ${products.code} ilike ${'%' + q + '%'})`);
    return this.db.select({ warehouseId: warehouses.id, warehouse: warehouses.name, productId: products.id, code: products.code, name: products.name, onHand: stockBalances.onHand, minStock: products.minStock, soldByWeight: products.soldByWeight })
      .from(stockBalances).innerJoin(warehouses, eq(warehouses.id, stockBalances.warehouseId)).innerJoin(branches, eq(branches.id, warehouses.branchId)).innerJoin(products, eq(products.id, stockBalances.productId)).where(and(...c)).orderBy(asc(products.name)).limit(500);
  }
  @Get('lots') @Requires('inventario.ver')
  async lotList(@CurrentActor() a: Actor, @Query('productId') productId?: string, @Query('expiringDays') days?: string) {
    const sc = branchScope(a); const c: SQL[] = [eq(branches.companyId, a.companyId), gt(lotBalances.onHand, '0')];
    if (sc) c.push(inArray(warehouses.branchId, sc.length ? sc : [NIL])); if (productId) c.push(eq(lots.productId, productId));
    if (days) c.push(sql`${lots.expiryDate} <= (${todayAR()}::date + ${Number(days) || 0}::int)::text`);
    return this.db.select({ id: lots.id, productId: lots.productId, product: products.name, lotCode: lots.lotCode, expiryDate: lots.expiryDate, status: lots.status, warehouseId: warehouses.id, warehouse: warehouses.name, onHand: lotBalances.onHand })
      .from(lotBalances).innerJoin(lots, eq(lots.id, lotBalances.lotId)).innerJoin(products, eq(products.id, lots.productId)).innerJoin(warehouses, eq(warehouses.id, lotBalances.warehouseId)).innerJoin(branches, eq(branches.id, warehouses.branchId))
      .where(and(...c)).orderBy(sql`${lots.expiryDate} asc nulls last`);
  }
  @Get('movements') @Requires('inventario.ver')
  async movements(@CurrentActor() a: Actor, @Query('productId') productId: string, @Query('limit') limit = '100') {
    if (!productId) throw new BadRequestException('Indicá el producto'); await this.inv.product(this.db, a.companyId, productId);
    const sc = branchScope(a);
    return this.db.select({ id: stockMovements.id, at: stockMovements.at, warehouse: warehouses.name, delta: stockMovements.delta, kind: stockMovements.kind, reason: stockMovements.reason, referenceType: stockMovements.referenceType, referenceId: stockMovements.referenceId })
      .from(stockMovements).innerJoin(warehouses, eq(warehouses.id, stockMovements.warehouseId)).where(and(eq(stockMovements.productId, productId), ...(sc ? [inArray(warehouses.branchId, sc.length ? sc : [NIL])] : []))).orderBy(sql`${stockMovements.at} desc`).limit(Math.min(Number(limit) || 100, 500));
  }
  @Post('receipts') @Requires('inventario.ingresar')
  async receipt(@CurrentActor() a: Actor, @Body() b: ReceiptDto) {
    await this.inv.warehouse(this.db, a, b.warehouseId);
    await this.db.transaction(async (tx) => { await this.inv.receive(tx, this.user(a), { ...b, kind: 'INGRESO_MANUAL' }); await this.audit.log(tx, a, { action: 'STOCK_INGRESO', entity: 'product', entityId: b.productId, after: b }); });
    return { ok: true };
  }
  /** Toma de inventario: se carga lo contado y el sistema ajusta solo las diferencias (calculadas contra el stock actual, no contra el que se vio al empezar). */
  @Post('counts') @Requires('inventario.ajustar')
  async count(@CurrentActor() a: Actor, @Body() b: CountDto) {
    await this.inv.warehouse(this.db, a, b.warehouseId); const reason = `Toma de inventario${b.reason ? `: ${b.reason}` : ''}`;
    const prods = await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), inArray(products.id, b.lines.map((l) => l.productId))));
    if (prods.length !== new Set(b.lines.map((l) => l.productId)).size) throw new BadRequestException('Hay productos inexistentes o repetidos en el conteo');
    const lotted = prods.filter((p) => p.tracksLots); if (lotted.length) throw new BadRequestException(`Se controlan por lote y se ajustan desde "Ajuste de stock": ${lotted.map((p) => p.name).join(', ')}`);
    const out: { productId: string; before: string; after: string; delta: string }[] = [];
    await this.db.transaction(async (tx) => {
      for (const l of b.lines) {
        const [bal] = await tx.select({ onHand: stockBalances.onHand }).from(stockBalances).where(and(eq(stockBalances.warehouseId, b.warehouseId), eq(stockBalances.productId, l.productId)));
        const before = D(bal?.onHand ?? 0); const after = D(l.counted); if (after.lt(0)) throw new BadRequestException('La cantidad contada no puede ser negativa'); const delta = after.minus(before); if (delta.isZero()) continue;
        await this.inv.move(tx, { warehouseId: b.warehouseId, productId: l.productId, delta: qty3(delta.toString()), kind: 'AJUSTE', reason, userId: a.id, allowNegative: true });
        out.push({ productId: l.productId, before: before.toString(), after: after.toString(), delta: delta.toString() });
      }
      await this.audit.log(tx, a, { action: 'STOCK_CONTEO', entity: 'warehouse', entityId: b.warehouseId, reason, after: { contados: b.lines.length, ajustados: out.length } });
    });
    return { counted: b.lines.length, adjusted: out.length, details: out };
  }
  @Post('adjustments') @Requires('inventario.ajustar')
  async adjust(@CurrentActor() a: Actor, @Body() b: AdjustDto) {
    if (D(b.delta).isZero()) throw new BadRequestException('El ajuste no puede ser cero'); await this.inv.warehouse(this.db, a, b.warehouseId);
    const p = await this.inv.product(this.db, a.companyId, b.productId);
    await this.db.transaction(async (tx) => {
      if (p.tracksLots) {
        if (!b.lotId) throw new BadRequestException('Este producto se controla por lote: elegí el lote a ajustar');
        const [bal] = await tx.update(lotBalances).set({ onHand: sql`${lotBalances.onHand} + ${qty3(b.delta)}::numeric` }).where(and(eq(lotBalances.lotId, b.lotId), eq(lotBalances.warehouseId, b.warehouseId))).returning();
        if (!bal) throw new NotFoundException('El lote no está en ese depósito'); if (D(bal.onHand).lt(0)) throw new ConflictException('El lote no tiene esa cantidad');
      }
      await this.inv.move(tx, { warehouseId: b.warehouseId, productId: b.productId, delta: b.delta, kind: 'AJUSTE', reason: b.reason, userId: a.id });
      await this.audit.log(tx, a, { action: 'STOCK_AJUSTE', entity: 'product', entityId: b.productId, reason: b.reason, after: b });
    });
    return { ok: true };
  }
  @Post('transfers') @Requires('inventario.ajustar')
  async transfer(@CurrentActor() a: Actor, @Body() b: TransferDto) {
    if (b.fromWarehouseId === b.toWarehouseId) throw new BadRequestException('El origen y el destino deben ser distintos');
    if (!D(b.quantity).gt(0)) throw new BadRequestException('La cantidad debe ser mayor a cero');
    await this.inv.warehouse(this.db, a, b.fromWarehouseId); await this.inv.warehouse(this.db, a, b.toWarehouseId);
    const p = await this.inv.product(this.db, a.companyId, b.productId);
    await this.db.transaction(async (tx) => {
      const ref = `${b.fromWarehouseId}>${b.toWarehouseId}`;
      if (p.tracksLots) {
        if (!b.lotId) throw new BadRequestException('Elegí el lote a transferir');
        const [lot] = await tx.select().from(lots).where(and(eq(lots.id, b.lotId), eq(lots.productId, p.id))); if (!lot) throw new NotFoundException('Lote inexistente');
        const [o] = await tx.update(lotBalances).set({ onHand: sql`${lotBalances.onHand} - ${qty3(b.quantity)}::numeric` }).where(and(eq(lotBalances.lotId, lot.id), eq(lotBalances.warehouseId, b.fromWarehouseId))).returning();
        if (!o || D(o.onHand).lt(0)) throw new ConflictException('El lote no tiene esa cantidad en el depósito de origen');
        await tx.insert(lotBalances).values({ lotId: lot.id, warehouseId: b.toWarehouseId, onHand: qty3(b.quantity) }).onConflictDoUpdate({ target: [lotBalances.lotId, lotBalances.warehouseId], set: { onHand: sql`${lotBalances.onHand} + ${qty3(b.quantity)}::numeric` } });
      }
      await this.inv.move(tx, { warehouseId: b.fromWarehouseId, productId: p.id, delta: D(b.quantity).neg().toString(), kind: 'TRANSFERENCIA_SALIDA', referenceType: 'transfer', referenceId: ref, userId: a.id });
      await this.inv.move(tx, { warehouseId: b.toWarehouseId, productId: p.id, delta: b.quantity, kind: 'TRANSFERENCIA_ENTRADA', referenceType: 'transfer', referenceId: ref, userId: a.id });
      await this.audit.log(tx, a, { action: 'STOCK_TRANSFERENCIA', entity: 'product', entityId: p.id, after: b });
    });
    return { ok: true };
  }
  @Post('lots/:id/status') @Requires('inventario.ajustar')
  async lotStatus(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: LotStatusDto) {
    const [l] = await this.db.select({ l: lots, companyId: products.companyId }).from(lots).innerJoin(products, eq(products.id, lots.productId)).where(eq(lots.id, id));
    if (!l || l.companyId !== a.companyId) throw new NotFoundException('Lote inexistente');
    if (b.status === 'ACTIVO') {
      const [h] = await this.db.select({ id: quarantineHolds.id }).from(quarantineHolds).where(and(eq(quarantineHolds.lotId, id), eq(quarantineHolds.status, 'ACTIVA'))).limit(1);
      if (h) throw new ConflictException('El lote tiene un bloqueo de calidad activo: se libera desde Calidad → Cuarentena');
      if (l.l.expiryDate && l.l.expiryDate < todayAR()) throw new ConflictException('El lote está vencido: no se puede reactivar');
    }
    await this.db.transaction(async (tx) => {
      if (b.status === 'BAJA') { // se da de baja el saldo que queda (vencido o en mal estado)
        const bals = await tx.select().from(lotBalances).where(and(eq(lotBalances.lotId, id), gt(lotBalances.onHand, '0')));
        for (const bal of bals) { await tx.update(lotBalances).set({ onHand: '0' }).where(and(eq(lotBalances.lotId, id), eq(lotBalances.warehouseId, bal.warehouseId))); await this.inv.move(tx, { warehouseId: bal.warehouseId, productId: l.l.productId, delta: D(bal.onHand).neg().toString(), kind: 'BAJA_LOTE', reason: b.reason, referenceType: 'lot', referenceId: id, userId: a.id }); }
      }
      await tx.update(lots).set({ status: b.status }).where(eq(lots.id, id));
      await this.audit.log(tx, a, { action: 'LOTE_ESTADO', entity: 'lot', entityId: id, reason: b.reason, before: { status: l.l.status }, after: { status: b.status } });
    });
    return { id, status: b.status };
  }
}
@Module({ providers: [InventoryService], controllers: [InventoryController], exports: [InventoryService] }) export class InventoryModule {}
