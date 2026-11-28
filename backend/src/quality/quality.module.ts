import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumberString, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { and, asc, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import {
  coldChambers, companies, correctiveActions, customers, deliveryRuns, foodRecalls, lotBalances, lots, products, purchaseReceiptLines, purchaseReceipts, qualityIncidents, quarantineHolds, recallCustomers, recallLots, saleLineLots, saleLines, sales, stockMovements,
  suppliers, temperatureLogs, users, vehicles, warehouses,
} from '../db/schema';
import { messages as messagesT } from '../db/schema';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { AuditService } from '../audit/audit.service';
import { D, Decimal, todayAR } from '../common/money';
import { InventoryModule, InventoryService } from '../inventory/inventory.module';
import { notify } from '../portal/notify';
import { CommsModule, CommsService } from '../comms/comms.module';
import { inRange, logTemperature, outOfRangeMinutes } from './temperature';

export const INCIDENT_KINDS = ['RUPTURA_FRIO', 'ENVASE_DANADO', 'CONTAMINACION', 'CALIDAD', 'LOTE_OBSERVADO', 'VENCIMIENTO', 'RECLAMO_PROVEEDOR', 'OTRO'];
const HOLD_KINDS = [...INCIDENT_KINDS, 'RETIRO'];
const PHASES = ['SALIDA', 'RECORRIDO', 'LLEGADA'];
export const DEFAULT_SETTINGS = { expiryAlertDays: [90, 60, 30, 15, 7, 3, 0], missingReadingHours: 12 };

const tempStr = () => IsNumberString({ no_symbols: false }, { message: 'La temperatura debe ser un número (ej. 4.5 o -18)' });
class ChamberDto { @IsString() @Length(1, 20) code!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @IsIn(['CAMARA', 'FREEZER', 'HELADERA', 'OTRO']) kind?: string; @IsOptional() @IsUUID() branchId?: string; @IsOptional() @IsUUID() warehouseId?: string; @IsOptional() @IsString() location?: string; @tempStr() minTemp!: string; @tempStr() maxTemp!: string }
class UpdateChamberDto { @IsOptional() @IsString() name?: string; @IsOptional() @IsString() location?: string; @IsOptional() @tempStr() minTemp?: string; @IsOptional() @tempStr() maxTemp?: string; @IsOptional() @IsBoolean() active?: boolean }
class VehicleDto { @IsString() @Length(3, 12) plate!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @tempStr() minTemp?: string; @IsOptional() @tempStr() maxTemp?: string; @IsOptional() @IsBoolean() hasSensor?: boolean }
class UpdateVehicleDto { @IsOptional() @IsString() name?: string; @IsOptional() @tempStr() minTemp?: string; @IsOptional() @tempStr() maxTemp?: string; @IsOptional() @IsBoolean() hasSensor?: boolean; @IsOptional() @IsBoolean() active?: boolean }
class ReadingDto { @IsUUID() chamberId!: string; @tempStr() temperature!: string; @IsOptional() @IsString() notes?: string }
class RunTempDto { @IsIn(PHASES) phase!: string; @tempStr() temperature!: string; @IsOptional() @IsUUID() vehicleId?: string; @IsOptional() @IsString() notes?: string }
class RunVehicleDto { @IsUUID() vehicleId!: string }
class IncidentDto { @IsIn(INCIDENT_KINDS) kind!: string; @IsString() @Length(5, 1000) description!: string; @IsOptional() @IsUUID() lotId?: string; @IsOptional() @IsUUID() productId?: string; @IsOptional() @IsUUID() chamberId?: string; @IsOptional() @IsUUID() vehicleId?: string; @IsOptional() @IsUUID() runId?: string; @IsOptional() @IsBoolean() quarantine?: boolean }
class IncidentUpdateDto { @IsIn(['ABIERTO', 'EN_INVESTIGACION', 'CERRADO']) status!: string; @IsOptional() @IsString() @Length(5, 1000) resolution?: string }
class ActionDto { @IsString() @Length(5, 500) description!: string; @IsOptional() @IsUUID() responsibleId?: string; @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate?: string }
class DoneDto { @IsString() @Length(3, 500) note!: string }
class HoldDto { @IsUUID() lotId!: string; @IsIn(HOLD_KINDS) kind!: string; @IsString() @Length(5, 300) reason!: string }
class ResolveDto { @IsString() @Length(5, 300, { message: 'Indicá el motivo o la evidencia (mínimo 5 caracteres)' }) note!: string }
class RecallDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsUUID('all', { each: true }) lotIds!: string[]; @IsString() @Length(5, 500) reason!: string }
class NotifyDto { @IsIn(['TELEFONO', 'WHATSAPP', 'EMAIL', 'PORTAL', 'PRESENCIAL']) channel!: string; @IsString() @Length(3, 300) note!: string }
class ReturnDto { @IsNumberString() quantity!: string; @IsOptional() @IsString() note?: string }
class CloseRecallDto { @IsString() @Length(5, 500) disposition!: string }
class SettingsDto { @IsOptional() @IsArray() @ArrayMaxSize(12) @IsInt({ each: true }) @Min(0, { each: true }) @Max(730, { each: true }) expiryAlertDays?: number[]; @IsOptional() @IsInt() @Min(1) @Max(72) missingReadingHours?: number }

@Injectable()
export class QualityService {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService, private readonly inv: InventoryService) {}

  async settings(companyId: string) { const [c] = await this.db.select({ q: companies.qualitySettings }).from(companies).where(eq(companies.id, companyId)); return { ...DEFAULT_SETTINGS, ...(c?.q as object) } as typeof DEFAULT_SETTINGS; }
  async nextNumber(tx: Pick<Db, 'update'>, companyId: string, col: 'lastIncidentNumber' | 'lastRecallNumber') {
    const [n] = await tx.update(companies).set({ [col]: sql`${companies[col]} + 1` } as any).where(eq(companies.id, companyId)).returning({ n: companies[col] }); return n.n;
  }
  async lotOf(companyId: string, lotId: string) {
    const [r] = await this.db.select({ l: lots, p: products }).from(lots).innerJoin(products, eq(products.id, lots.productId)).where(and(eq(lots.id, lotId), eq(products.companyId, companyId))); if (!r) throw new NotFoundException('Lote inexistente'); return r;
  }

  /** Bloquea un lote: queda registrada la causa, quién lo bloqueó y cuándo. Sin stock negativo ni ventas del lote mientras dure. */
  async hold(tx: Db | Parameters<Parameters<Db['transaction']>[0]>[0], a: Actor | { companyId: string; id: string }, i: { lotId: string; kind: string; reason: string; incidentId?: string; recallId?: string }) {
    const [l] = await tx.select().from(lots).where(eq(lots.id, i.lotId)); if (!l) throw new NotFoundException('Lote inexistente'); if (l.status === 'BAJA') throw new ConflictException('El lote ya fue dado de baja');
    const [h] = await tx.insert(quarantineHolds).values({ companyId: a.companyId, lotId: i.lotId, kind: i.kind, reason: i.reason, incidentId: i.incidentId, recallId: i.recallId, placedById: a.id }).returning();
    if (l.status !== 'BLOQUEADO') await tx.update(lots).set({ status: 'BLOQUEADO' }).where(eq(lots.id, i.lotId));
    await this.audit.log(tx as any, a as Actor, { action: 'CUARENTENA_BLOQUEAR', entity: 'lot', entityId: i.lotId, reason: `${i.kind}: ${i.reason}`, before: { status: l.status }, after: { status: 'BLOQUEADO' } });
    return h;
  }
  async activeHolds(lotId: string) { return this.db.select().from(quarantineHolds).where(and(eq(quarantineHolds.lotId, lotId), eq(quarantineHolds.status, 'ACTIVA'))); }

  /** Incidente con número correlativo; evita duplicar si ya hay uno abierto para el mismo origen (cámara o reparto). */
  async openIncident(tx: any, a: { companyId: string; id?: string }, i: { kind: string; description: string; lotId?: string; productId?: string; chamberId?: string; vehicleId?: string; runId?: string }): Promise<typeof qualityIncidents.$inferSelect> {
    return (await this.openIncidentX(tx, a, i, false))!;
  }
  async openIncidentX(tx: any, a: { companyId: string; id?: string }, i: { kind: string; description: string; lotId?: string; productId?: string; chamberId?: string; vehicleId?: string; runId?: string }, dedupe = false) {
    if (dedupe) {
      const where = [eq(qualityIncidents.companyId, a.companyId), eq(qualityIncidents.kind, i.kind), ne(qualityIncidents.status, 'CERRADO')]; if (i.chamberId) where.push(eq(qualityIncidents.chamberId, i.chamberId)); else if (i.runId) where.push(eq(qualityIncidents.runId, i.runId)); else return null;
      const [ex] = await tx.select({ id: qualityIncidents.id }).from(qualityIncidents).where(and(...where)).limit(1); if (ex) return null;
    }
    const number = await this.nextNumber(tx, a.companyId, 'lastIncidentNumber');
    const [r] = await tx.insert(qualityIncidents).values({ ...i, companyId: a.companyId, number, reportedById: a.id }).returning(); return r as typeof qualityIncidents.$inferSelect;
  }

  /** Cadena de frío en la recepción: registra la temperatura y, si el producto tiene rango y está fuera, abre incidente y manda el lote a cuarentena. */
  async onReception(tx: any, a: Actor, lines: { productId: string; lotCode?: string | null; temperature?: string | null }[], docRef: string) {
    const out: { productId: string; temperature: string; quarantined: boolean }[] = [];
    for (const l of lines) {
      if (l.temperature == null || l.temperature === '') continue;
      const [p] = await tx.select().from(products).where(eq(products.id, l.productId)); const ok = inRange(l.temperature, p.minTemp, p.maxTemp);
      await logTemperature(tx, { companyId: a.companyId, userId: a.id }, { phase: 'RECEPCION', temperature: l.temperature, min: p.minTemp, max: p.maxTemp, notes: `${p.name} — ${docRef}` });
      if (ok) continue;
      let lot: typeof lots.$inferSelect | undefined; if (l.lotCode) [lot] = await tx.select().from(lots).where(and(eq(lots.productId, l.productId), eq(lots.lotCode, l.lotCode)));
      const inc = await this.openIncident(tx, a, { kind: 'RUPTURA_FRIO', description: `Recepción fuera de rango (${D(l.temperature).toFixed(1)} °C; permitido ${p.minTemp ?? '—'} a ${p.maxTemp ?? '—'}) — ${p.name}, ${docRef}`, lotId: lot?.id, productId: p.id });
      if (lot) await this.hold(tx, a, { lotId: lot.id, kind: 'RUPTURA_FRIO', reason: `Temperatura de recepción ${D(l.temperature).toFixed(1)} °C fuera de rango`, incidentId: inc.id });
      out.push({ productId: p.id, temperature: D(l.temperature).toFixed(1), quarantined: !!lot });
    }
    return out;
  }

  async trace(a: Actor, lotId: string) {
    const { l, p } = await this.lotOf(a.companyId, lotId);
    const supplier = l.supplierId ? (await this.db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, l.supplierId)))[0] ?? null : null;
    const receipts = await this.db.select({ id: purchaseReceipts.id, doc: purchaseReceipts.docNumber, docType: purchaseReceipts.docType, date: purchaseReceipts.docDate, qty: purchaseReceiptLines.quantity, temperature: purchaseReceiptLines.temperature, warehouseId: purchaseReceipts.warehouseId, supplier: suppliers.name })
      .from(purchaseReceiptLines).innerJoin(purchaseReceipts, eq(purchaseReceipts.id, purchaseReceiptLines.receiptId)).innerJoin(suppliers, eq(suppliers.id, purchaseReceipts.supplierId)).where(and(eq(purchaseReceiptLines.productId, l.productId), eq(purchaseReceiptLines.lotCode, l.lotCode), ne(purchaseReceipts.status, 'ANULADA')));
    const bal = await this.db.select({ warehouseId: lotBalances.warehouseId, name: warehouses.name, onHand: lotBalances.onHand }).from(lotBalances).innerJoin(warehouses, eq(warehouses.id, lotBalances.warehouseId)).where(eq(lotBalances.lotId, lotId));
    const sold = await this.db.select({ customerId: customers.id, customer: customers.tradeName, phone: customers.phone, saleId: sales.id, number: sales.number, date: sales.createdAt, status: sales.status, qty: saleLineLots.quantity })
      .from(saleLineLots).innerJoin(saleLines, eq(saleLines.id, saleLineLots.saleLineId)).innerJoin(sales, eq(sales.id, saleLines.saleId)).innerJoin(customers, eq(customers.id, sales.customerId)).where(and(eq(saleLineLots.lotId, lotId), ne(sales.status, 'ANULADA'))).orderBy(asc(sales.createdAt));
    const [baja] = await this.db.select({ q: sql<string>`coalesce(sum(-${stockMovements.delta}),0)::text` }).from(stockMovements).where(and(eq(stockMovements.referenceType, 'lot'), eq(stockMovements.referenceId, lotId), eq(stockMovements.kind, 'BAJA_LOTE')));
    const holds = await this.db.select().from(quarantineHolds).where(eq(quarantineHolds.lotId, lotId)).orderBy(desc(quarantineHolds.placedAt));
    const incidents = await this.db.select().from(qualityIncidents).where(eq(qualityIncidents.lotId, lotId)).orderBy(desc(qualityIncidents.createdAt));
    const rc = await this.db.select({ q: recallCustomers.quantityReturned, r: recallCustomers.recallId, c: recallCustomers.customerId }).from(recallCustomers).where(eq(recallCustomers.lotId, lotId));
    const recalls = await this.db.select({ id: foodRecalls.id, number: foodRecalls.number, status: foodRecalls.status }).from(recallLots).innerJoin(foodRecalls, eq(foodRecalls.id, recallLots.recallId)).where(eq(recallLots.lotId, lotId));
    const byCustomer = new Map<string, { customerId: string; customer: string; phone: string | null; qty: ReturnType<typeof D>; sales: { saleId: string; number: number; date: Date; qty: string }[] }>();
    for (const s of sold) { const e = byCustomer.get(s.customerId) ?? { customerId: s.customerId, customer: s.customer, phone: s.phone, qty: D(0), sales: [] }; e.qty = e.qty.plus(s.qty); e.sales.push({ saleId: s.saleId, number: s.number, date: s.date, qty: s.qty }); byCustomer.set(s.customerId, e); }
    const totalSold = sold.reduce((t, s) => t.plus(s.qty), D(0)); const onHand = bal.reduce((t, b) => t.plus(b.onHand), D(0)); const returned = rc.reduce((t, r) => t.plus(r.q), D(0)); const dispatched = D(baja.q);
    return { lot: { id: l.id, lotCode: l.lotCode, status: l.status, expiryDate: l.expiryDate, receivedAt: l.receivedAt, expired: !!l.expiryDate && l.expiryDate < todayAR() }, product: { id: p.id, name: p.name, code: p.code }, supplier, receipts, warehouses: bal,
      totals: { received: receipts.reduce((t, r) => t.plus(r.qty), D(0)).toFixed(3), sold: totalSold.toFixed(3), available: onHand.toFixed(3), returned: returned.toFixed(3), writtenOff: dispatched.toFixed(3) }, customers: [...byCustomer.values()].map((c) => ({ ...c, qty: c.qty.toFixed(3) })), holds, incidents, recalls };
  }

  /** Quita el bloqueo de cuarentena de un lote; vuelve a vendible solo si no le quedan otros bloqueos. */
  async afterHoldResolved(tx: any, lotId: string) {
    const [other] = await tx.select({ id: quarantineHolds.id }).from(quarantineHolds).where(and(eq(quarantineHolds.lotId, lotId), eq(quarantineHolds.status, 'ACTIVA'))).limit(1);
    if (!other) await tx.update(lots).set({ status: 'ACTIVO' }).where(and(eq(lots.id, lotId), eq(lots.status, 'BLOQUEADO')));
    return !other;
  }
  /** Da de baja el saldo del lote (merma / destrucción) con su movimiento de stock. */
  async writeOff(tx: any, a: Actor, lotId: string, reason: string) {
    const [l] = await tx.select().from(lots).where(eq(lots.id, lotId)); const bals = await tx.select().from(lotBalances).where(eq(lotBalances.lotId, lotId)); let total = D(0);
    for (const b of bals) { if (D(b.onHand).lte(0)) continue; total = total.plus(b.onHand); await tx.update(lotBalances).set({ onHand: '0' }).where(and(eq(lotBalances.lotId, lotId), eq(lotBalances.warehouseId, b.warehouseId))); await this.inv.move(tx, { warehouseId: b.warehouseId, productId: l.productId, delta: D(b.onHand).neg().toString(), kind: 'BAJA_LOTE', reason, referenceType: 'lot', referenceId: lotId, userId: a.id }); }
    await tx.update(lots).set({ status: 'BAJA' }).where(eq(lots.id, lotId)); return total;
  }
}

@Controller('quality')
class QualityController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: QualityService, private readonly audit: AuditService, private readonly comms: CommsService) {}

  // ------------------------------------------------------------- configuración
  @Get('settings') @Requires('calidad.ver') settings(@CurrentActor() a: Actor) { return this.svc.settings(a.companyId); }
  @Put('settings') @Requires('calidad.gestionar') async setSettings(@CurrentActor() a: Actor, @Body() b: SettingsDto) {
    const cur = await this.svc.settings(a.companyId); const next = { ...cur, ...(b.expiryAlertDays ? { expiryAlertDays: [...new Set(b.expiryAlertDays)].sort((x, y) => y - x) } : {}), ...(b.missingReadingHours ? { missingReadingHours: b.missingReadingHours } : {}) };
    await this.db.update(companies).set({ qualitySettings: next }).where(eq(companies.id, a.companyId)); await this.audit.log(this.db, a, { action: 'CALIDAD_CONFIG', entity: 'company', entityId: a.companyId, after: next }); return next;
  }
  @Get('chambers') @Requires('calidad.ver') async chambers(@CurrentActor() a: Actor) {
    const cs = await this.db.select().from(coldChambers).where(eq(coldChambers.companyId, a.companyId)).orderBy(asc(coldChambers.code)); const st = await this.svc.settings(a.companyId); const out = [];
    for (const c of cs) {
      const [last] = await this.db.select().from(temperatureLogs).where(eq(temperatureLogs.chamberId, c.id)).orderBy(desc(temperatureLogs.measuredAt)).limit(1);
      const stale = !last || Date.now() - last.measuredAt.getTime() > st.missingReadingHours * 3600_000;
      out.push({ ...c, last: last ? { temperature: last.temperature, at: last.measuredAt, inRange: last.inRange, source: last.source } : null, state: !c.active ? 'INACTIVA' : !last ? 'SIN_LECTURAS' : !last.inRange ? 'FUERA_DE_RANGO' : stale ? 'LECTURA_ATRASADA' : 'OK' });
    }
    return out;
  }
  @Post('chambers') @Requires('calidad.gestionar') async addChamber(@CurrentActor() a: Actor, @Body() b: ChamberDto) {
    if (D(b.minTemp).gt(b.maxTemp)) throw new BadRequestException('La temperatura mínima no puede ser mayor que la máxima');
    const [dup] = await this.db.select({ id: coldChambers.id }).from(coldChambers).where(and(eq(coldChambers.companyId, a.companyId), eq(coldChambers.code, b.code))); if (dup) throw new ConflictException('Ya existe una cámara con ese código');
    const [r] = await this.db.insert(coldChambers).values({ ...b, companyId: a.companyId }).returning(); await this.audit.log(this.db, a, { action: 'CAMARA_CREAR', entity: 'cold_chamber', entityId: r.id, after: b as any }); return r;
  }
  @Patch('chambers/:id') @Requires('calidad.gestionar') async updChamber(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateChamberDto) {
    const [c] = await this.db.select().from(coldChambers).where(and(eq(coldChambers.id, id), eq(coldChambers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cámara inexistente');
    if (D(b.minTemp ?? c.minTemp).gt(b.maxTemp ?? c.maxTemp)) throw new BadRequestException('La temperatura mínima no puede ser mayor que la máxima');
    const [r] = await this.db.update(coldChambers).set(b).where(eq(coldChambers.id, id)).returning(); await this.audit.log(this.db, a, { action: 'CAMARA_EDITAR', entity: 'cold_chamber', entityId: id, after: b as any }); return r;
  }
  @Get('vehicles') @Requires('calidad.ver') vehicles(@CurrentActor() a: Actor) { return this.db.select().from(vehicles).where(eq(vehicles.companyId, a.companyId)).orderBy(asc(vehicles.plate)); }
  @Post('vehicles') @Requires('calidad.gestionar') async addVehicle(@CurrentActor() a: Actor, @Body() b: VehicleDto) {
    if (b.minTemp && b.maxTemp && D(b.minTemp).gt(b.maxTemp)) throw new BadRequestException('La temperatura mínima no puede ser mayor que la máxima');
    const plate = b.plate.toUpperCase().replace(/\s/g, ''); const [dup] = await this.db.select({ id: vehicles.id }).from(vehicles).where(and(eq(vehicles.companyId, a.companyId), eq(vehicles.plate, plate))); if (dup) throw new ConflictException('Ya existe un vehículo con esa patente');
    const [r] = await this.db.insert(vehicles).values({ ...b, plate, companyId: a.companyId }).returning(); return r;
  }
  @Patch('vehicles/:id') @Requires('calidad.gestionar') async updVehicle(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateVehicleDto) { const [r] = await this.db.update(vehicles).set(b).where(and(eq(vehicles.id, id), eq(vehicles.companyId, a.companyId))).returning(); if (!r) throw new NotFoundException('Vehículo inexistente'); return r; }

  // ------------------------------------------------------------- temperaturas
  @Post('temperatures') @Requires('calidad.registrar') async reading(@CurrentActor() a: Actor, @Body() b: ReadingDto) {
    const [c] = await this.db.select().from(coldChambers).where(and(eq(coldChambers.id, b.chamberId), eq(coldChambers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cámara inexistente'); if (!c.active) throw new ConflictException('La cámara está inactiva');
    return this.db.transaction(async (tx) => {
      const r = await logTemperature(tx, { companyId: a.companyId, userId: a.id }, { chamberId: c.id, phase: 'CAMARA', temperature: b.temperature, min: c.minTemp, max: c.maxTemp, notes: b.notes });
      let incident = null; if (!r.inRange) incident = await this.svc.openIncidentX(tx, a, { kind: 'RUPTURA_FRIO', description: `${c.name}: ${r.temperature} °C fuera de rango (${c.minTemp} a ${c.maxTemp} °C)`, chamberId: c.id }, true);
      return { ...r, incidentNumber: incident?.number ?? null };
    });
  }
  @Get('chambers/:id/readings') @Requires('calidad.ver') async readings(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Query('days') days = '2') {
    const since = new Date(Date.now() - Math.min(Number(days) || 2, 90) * 86400000);
    return this.db.select({ l: temperatureLogs, user: users.fullName }).from(temperatureLogs).leftJoin(users, eq(users.id, temperatureLogs.userId)).where(and(eq(temperatureLogs.companyId, a.companyId), eq(temperatureLogs.chamberId, id), gte(temperatureLogs.measuredAt, since))).orderBy(desc(temperatureLogs.measuredAt)).limit(500)
      .then((rows) => rows.map((r) => ({ ...r.l, user: r.user })));
  }
  @Get('chambers/:id/summary') @Requires('calidad.ver') async summary(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Query('days') days = '7') {
    const [c] = await this.db.select().from(coldChambers).where(and(eq(coldChambers.id, id), eq(coldChambers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cámara inexistente');
    const logs = await this.db.select().from(temperatureLogs).where(and(eq(temperatureLogs.chamberId, id), gte(temperatureLogs.measuredAt, new Date(Date.now() - (Number(days) || 7) * 86400000))));
    const ts = logs.map((l) => D(l.temperature)); const out = logs.filter((l) => !l.inRange);
    return { chamber: c.name, days: Number(days) || 7, readings: logs.length, min: ts.length ? Decimal.min(...ts).toFixed(1) : null, max: ts.length ? Decimal.max(...ts).toFixed(1) : null, avg: ts.length ? ts.reduce((s, t) => s.plus(t), D(0)).div(ts.length).toFixed(1) : null, outOfRange: out.length, outOfRangeMinutes: outOfRangeMinutes(logs) };
  }

  // reparto / vehículo
  private async run(a: Actor, runId: string) { const [r] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.id, runId), eq(deliveryRuns.companyId, a.companyId))); if (!r) throw new NotFoundException('Reparto inexistente'); if (r.driverId !== a.id && !can(a, 'calidad.gestionar') && !can(a, 'logistica.gestionar')) throw new ForbiddenException('Solo el chofer asignado puede registrar temperaturas de este reparto'); return r; }
  @Patch('runs/:runId/vehicle') @Requires('calidad.gestionar') async setVehicle(@CurrentActor() a: Actor, @Param('runId', ParseUUIDPipe) runId: string, @Body() b: RunVehicleDto) {
    const r = await this.run(a, runId); const [v] = await this.db.select().from(vehicles).where(and(eq(vehicles.id, b.vehicleId), eq(vehicles.companyId, a.companyId))); if (!v) throw new NotFoundException('Vehículo inexistente');
    await this.db.update(deliveryRuns).set({ vehicleId: v.id }).where(eq(deliveryRuns.id, r.id)); return { ok: true };
  }
  @Post('runs/:runId/temperatures') @Requires('calidad.registrar') async runTemp(@CurrentActor() a: Actor, @Param('runId', ParseUUIDPipe) runId: string, @Body() b: RunTempDto) {
    const run = await this.run(a, runId); const vid = b.vehicleId ?? run.vehicleId ?? undefined; let v: typeof vehicles.$inferSelect | undefined;
    if (vid) { [v] = await this.db.select().from(vehicles).where(and(eq(vehicles.id, vid), eq(vehicles.companyId, a.companyId))); if (!v) throw new NotFoundException('Vehículo inexistente'); if (!run.vehicleId) await this.db.update(deliveryRuns).set({ vehicleId: v.id }).where(eq(deliveryRuns.id, run.id)); }
    return this.db.transaction(async (tx) => {
      const r = await logTemperature(tx, { companyId: a.companyId, userId: a.id }, { vehicleId: v?.id, runId, phase: b.phase, temperature: b.temperature, min: v?.minTemp, max: v?.maxTemp, notes: b.notes });
      let incident = null; if (!r.inRange) incident = await this.svc.openIncidentX(tx, a, { kind: 'RUPTURA_FRIO', description: `Reparto ${run.date}: ${r.temperature} °C en ${b.phase.toLowerCase()} (permitido ${v?.minTemp ?? '—'} a ${v?.maxTemp ?? '—'} °C)`, vehicleId: v?.id, runId }, true);
      return { ...r, incidentNumber: incident?.number ?? null, withoutRange: !v || (v.minTemp == null && v.maxTemp == null) };
    });
  }
  @Get('runs/:runId/temperatures') @Requires('calidad.ver') async runTemps(@CurrentActor() a: Actor, @Param('runId', ParseUUIDPipe) runId: string) {
    const [run] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.id, runId), eq(deliveryRuns.companyId, a.companyId))); if (!run) throw new NotFoundException('Reparto inexistente');
    const logs = await this.db.select().from(temperatureLogs).where(eq(temperatureLogs.runId, runId)).orderBy(asc(temperatureLogs.measuredAt)); const pick = (ph: string) => logs.find((l) => l.phase === ph)?.temperature ?? null;
    const incidents = await this.db.select().from(qualityIncidents).where(eq(qualityIncidents.runId, runId));
    return { vehicleId: run.vehicleId, departure: pick('SALIDA'), arrival: [...logs].reverse().find((l) => l.phase === 'LLEGADA')?.temperature ?? null, outOfRangeReadings: logs.filter((l) => !l.inRange).length, outOfRangeMinutes: outOfRangeMinutes(logs), logs, incidents };
  }

  // ------------------------------------------------------------- incidentes y acciones correctivas
  @Post('incidents') @Requires('calidad.registrar') async addIncident(@CurrentActor() a: Actor, @Body() b: IncidentDto) {
    if (b.quarantine && !b.lotId) throw new BadRequestException('Para poner mercadería en cuarentena indicá el lote');
    let productId = b.productId; if (b.lotId) { const { l } = await this.svc.lotOf(a.companyId, b.lotId); productId = productId ?? l.productId; }
    return this.db.transaction(async (tx) => {
      const { quarantine, ...rest } = b; const inc = await this.svc.openIncident(tx, a, { ...rest, productId }); let hold = null;
      if (quarantine && b.lotId) hold = await this.svc.hold(tx, a, { lotId: b.lotId, kind: b.kind, reason: b.description.slice(0, 280), incidentId: inc.id });
      await this.audit.log(tx, a, { action: 'INCIDENTE_CREAR', entity: 'quality_incident', entityId: inc.id, after: { number: inc.number, kind: b.kind, quarantine: !!hold } }); return { ...inc, holdId: hold?.id ?? null };
    });
  }
  @Get('incidents') @Requires('calidad.ver') async incidents(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return this.db.select({ i: qualityIncidents, product: products.name, lotCode: lots.lotCode, reporter: users.fullName }).from(qualityIncidents).leftJoin(products, eq(products.id, qualityIncidents.productId)).leftJoin(lots, eq(lots.id, qualityIncidents.lotId)).leftJoin(users, eq(users.id, qualityIncidents.reportedById))
      .where(and(eq(qualityIncidents.companyId, a.companyId), status ? eq(qualityIncidents.status, status) : undefined)).orderBy(desc(qualityIncidents.number)).limit(200).then((rows) => rows.map((r) => ({ ...r.i, product: r.product, lotCode: r.lotCode, reporter: r.reporter })));
  }
  @Get('incidents/:id') @Requires('calidad.ver') async incident(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [i] = await this.db.select().from(qualityIncidents).where(and(eq(qualityIncidents.id, id), eq(qualityIncidents.companyId, a.companyId))); if (!i) throw new NotFoundException('Incidente inexistente');
    return { ...i, actions: await this.db.select().from(correctiveActions).where(eq(correctiveActions.incidentId, id)).orderBy(asc(correctiveActions.createdAt)), holds: await this.db.select().from(quarantineHolds).where(eq(quarantineHolds.incidentId, id)) };
  }
  @Patch('incidents/:id') @Requires('calidad.gestionar') async updIncident(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: IncidentUpdateDto) {
    const [i] = await this.db.select().from(qualityIncidents).where(and(eq(qualityIncidents.id, id), eq(qualityIncidents.companyId, a.companyId))); if (!i) throw new NotFoundException('Incidente inexistente');
    if (b.status === 'CERRADO') {
      if (!(b.resolution ?? i.resolution)) throw new BadRequestException('Escribí la resolución para cerrar el incidente');
      const [h] = await this.db.select({ id: quarantineHolds.id }).from(quarantineHolds).where(and(eq(quarantineHolds.incidentId, id), eq(quarantineHolds.status, 'ACTIVA'))).limit(1); if (h) throw new ConflictException('Hay mercadería en cuarentena asociada: liberala o descartala antes de cerrar el incidente');
      const [pa] = await this.db.select({ id: correctiveActions.id }).from(correctiveActions).where(and(eq(correctiveActions.incidentId, id), eq(correctiveActions.status, 'PENDIENTE'))).limit(1); if (pa) throw new ConflictException('Quedan acciones correctivas pendientes');
    }
    const set: any = { status: b.status, resolution: b.resolution ?? i.resolution }; if (b.status === 'CERRADO') { set.closedAt = new Date(); set.closedById = a.id; } else { set.closedAt = null; set.closedById = null; }
    await this.db.transaction(async (tx) => { await tx.update(qualityIncidents).set(set).where(eq(qualityIncidents.id, id)); await this.audit.log(tx, a, { action: 'INCIDENTE_ESTADO', entity: 'quality_incident', entityId: id, before: { status: i.status }, after: { status: b.status }, reason: b.resolution }); });
    return { ok: true };
  }
  @Post('incidents/:id/actions') @Requires('calidad.gestionar') async addAction(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ActionDto) {
    const [i] = await this.db.select({ id: qualityIncidents.id }).from(qualityIncidents).where(and(eq(qualityIncidents.id, id), eq(qualityIncidents.companyId, a.companyId))); if (!i) throw new NotFoundException('Incidente inexistente');
    const [r] = await this.db.insert(correctiveActions).values({ ...b, companyId: a.companyId, incidentId: id, createdById: a.id }).returning(); return r;
  }
  @Get('actions') @Requires('calidad.ver') async actions(@CurrentActor() a: Actor, @Query('status') status = 'PENDIENTE') {
    return this.db.select({ x: correctiveActions, number: qualityIncidents.number, responsible: users.fullName }).from(correctiveActions).innerJoin(qualityIncidents, eq(qualityIncidents.id, correctiveActions.incidentId)).leftJoin(users, eq(users.id, correctiveActions.responsibleId)).where(and(eq(correctiveActions.companyId, a.companyId), eq(correctiveActions.status, status))).orderBy(asc(correctiveActions.dueDate)).then((rows) => rows.map((r) => ({ ...r.x, incidentNumber: r.number, responsible: r.responsible })));
  }
  @Post('actions/:id/done') @HttpCode(200) @Requires('calidad.gestionar') async doneAction(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DoneDto) {
    const [r] = await this.db.update(correctiveActions).set({ status: 'HECHA', doneNote: b.note, doneAt: new Date() }).where(and(eq(correctiveActions.id, id), eq(correctiveActions.companyId, a.companyId), eq(correctiveActions.status, 'PENDIENTE'))).returning(); if (!r) throw new NotFoundException('Acción inexistente o ya realizada'); return r;
  }

  // ------------------------------------------------------------- cuarentena
  @Post('quarantine') @Requires('calidad.registrar') async quarantine(@CurrentActor() a: Actor, @Body() b: HoldDto) { await this.svc.lotOf(a.companyId, b.lotId); return this.db.transaction((tx) => this.svc.hold(tx, a, b)); }
  @Get('quarantine') @Requires('calidad.ver') async holds(@CurrentActor() a: Actor, @Query('status') status = 'ACTIVA') {
    const rows = await this.db.select({ h: quarantineHolds, lotCode: lots.lotCode, expiry: lots.expiryDate, product: products.name, productId: products.id, by: users.fullName }).from(quarantineHolds).innerJoin(lots, eq(lots.id, quarantineHolds.lotId)).innerJoin(products, eq(products.id, lots.productId)).leftJoin(users, eq(users.id, quarantineHolds.placedById))
      .where(and(eq(quarantineHolds.companyId, a.companyId), eq(quarantineHolds.status, status))).orderBy(asc(quarantineHolds.placedAt)); const out = [];
    for (const r of rows) { const [b] = await this.db.select({ q: sql<string>`coalesce(sum(${lotBalances.onHand}),0)::text` }).from(lotBalances).where(eq(lotBalances.lotId, r.h.lotId)); out.push({ ...r.h, lotCode: r.lotCode, expiryDate: r.expiry, expired: !!r.expiry && r.expiry < todayAR(), product: r.product, productId: r.productId, placedBy: r.by, onHand: b.q }); }
    return out;
  }
  @Post('quarantine/:id/release') @HttpCode(200) @Requires('calidad.liberar') async release(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ResolveDto) {
    const [h] = await this.db.select().from(quarantineHolds).where(and(eq(quarantineHolds.id, id), eq(quarantineHolds.companyId, a.companyId))); if (!h) throw new NotFoundException('Bloqueo inexistente'); if (h.status !== 'ACTIVA') throw new ConflictException('El bloqueo ya fue resuelto');
    const { l } = await this.svc.lotOf(a.companyId, h.lotId);
    if (l.expiryDate && l.expiryDate < todayAR()) throw new ConflictException('El lote está vencido: no se puede liberar, solo descartar');
    if (h.recallId) { const [r] = await this.db.select().from(foodRecalls).where(eq(foodRecalls.id, h.recallId)); if (r?.status === 'ABIERTO') throw new ConflictException(`El lote pertenece al retiro #${r.number}, que sigue abierto`); }
    const free = await this.db.transaction(async (tx) => {
      await tx.update(quarantineHolds).set({ status: 'LIBERADA', resolvedById: a.id, resolvedAt: new Date(), resolutionNote: b.note }).where(eq(quarantineHolds.id, id));
      const f = await this.svc.afterHoldResolved(tx, h.lotId); await this.audit.log(tx, a, { action: 'CUARENTENA_LIBERAR', entity: 'lot', entityId: h.lotId, reason: b.note, after: { vendible: f } }); return f;
    });
    return { ok: true, lotSellable: free };
  }
  @Post('quarantine/:id/discard') @HttpCode(200) @Requires('calidad.gestionar') async discard(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ResolveDto) {
    const [h] = await this.db.select().from(quarantineHolds).where(and(eq(quarantineHolds.id, id), eq(quarantineHolds.companyId, a.companyId))); if (!h) throw new NotFoundException('Bloqueo inexistente'); if (h.status !== 'ACTIVA') throw new ConflictException('El bloqueo ya fue resuelto');
    const qty = await this.db.transaction(async (tx) => {
      const q = await this.svc.writeOff(tx, a, h.lotId, `Descarte de cuarentena: ${b.note}`);
      await tx.update(quarantineHolds).set({ status: 'DESCARTADA', resolvedById: a.id, resolvedAt: new Date(), resolutionNote: b.note }).where(and(eq(quarantineHolds.lotId, h.lotId), eq(quarantineHolds.status, 'ACTIVA')));
      await this.audit.log(tx, a, { action: 'CUARENTENA_DESCARTAR', entity: 'lot', entityId: h.lotId, reason: b.note, after: { baja: q.toString() } }); return q;
    });
    return { ok: true, writtenOff: qty.toFixed(3) };
  }

  // ------------------------------------------------------------- trazabilidad y retiros
  @Get('trace') @Requires('calidad.ver') async findLots(@CurrentActor() a: Actor, @Query('q') q = '') {
    if (q.trim().length < 2) return [];
    return this.db.select({ id: lots.id, lotCode: lots.lotCode, expiryDate: lots.expiryDate, status: lots.status, product: products.name, productCode: products.code }).from(lots).innerJoin(products, eq(products.id, lots.productId)).where(and(eq(products.companyId, a.companyId), sql`(${lots.lotCode} ilike ${'%' + q.trim() + '%'} or ${products.name} ilike ${'%' + q.trim() + '%'} or ${products.code} ilike ${'%' + q.trim() + '%'})`)).orderBy(desc(lots.receivedAt)).limit(50);
  }
  @Get('trace/lots/:id') @Requires('calidad.ver') trace(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.trace(a, id); }

  @Post('recalls') @Requires('calidad.gestionar') async openRecall(@CurrentActor() a: Actor, @Body() b: RecallDto) {
    const ids = [...new Set(b.lotIds)]; for (const id of ids) await this.svc.lotOf(a.companyId, id);
    const [busy] = await this.db.select({ n: foodRecalls.number }).from(recallLots).innerJoin(foodRecalls, eq(foodRecalls.id, recallLots.recallId)).where(and(inArray(recallLots.lotId, ids), eq(foodRecalls.status, 'ABIERTO'))).limit(1); if (busy) throw new ConflictException(`Alguno de los lotes ya está en el retiro abierto #${busy.n}`);
    return this.db.transaction(async (tx) => {
      const number = await this.svc.nextNumber(tx, a.companyId, 'lastRecallNumber'); const [rc] = await tx.insert(foodRecalls).values({ companyId: a.companyId, number, reason: b.reason, createdById: a.id }).returning(); let customersFound = 0;
      for (const lotId of ids) {
        const [bal] = await tx.select({ q: sql<string>`coalesce(sum(${lotBalances.onHand}),0)::text` }).from(lotBalances).where(eq(lotBalances.lotId, lotId));
        await tx.insert(recallLots).values({ recallId: rc.id, lotId, onHandAtStart: bal.q }); await this.svc.hold(tx, a, { lotId, kind: 'RETIRO', reason: `Retiro #${number}: ${b.reason}`.slice(0, 290), recallId: rc.id });
        const sold = await tx.select({ customerId: sales.customerId, saleId: sales.id, qty: saleLineLots.quantity }).from(saleLineLots).innerJoin(saleLines, eq(saleLines.id, saleLineLots.saleLineId)).innerJoin(sales, eq(sales.id, saleLines.saleId)).where(and(eq(saleLineLots.lotId, lotId), ne(sales.status, 'ANULADA')));
        const per = new Map<string, { customerId: string; saleId: string; qty: ReturnType<typeof D> }>(); for (const s of sold) { const k = s.saleId; const e = per.get(k) ?? { customerId: s.customerId, saleId: s.saleId, qty: D(0) }; e.qty = e.qty.plus(s.qty); per.set(k, e); }
        for (const e of per.values()) { await tx.insert(recallCustomers).values({ recallId: rc.id, customerId: e.customerId, lotId, saleId: e.saleId, quantityDelivered: e.qty.toFixed(3) }); customersFound++; }
      }
      await this.audit.log(tx, a, { action: 'RETIRO_ABRIR', entity: 'food_recall', entityId: rc.id, after: { number, lots: ids.length, clientes: customersFound }, reason: b.reason }); return { ...rc, lots: ids.length, affectedDeliveries: customersFound };
    });
  }
  @Get('recalls') @Requires('calidad.ver') async recalls(@CurrentActor() a: Actor) {
    const rs = await this.db.select().from(foodRecalls).where(eq(foodRecalls.companyId, a.companyId)).orderBy(desc(foodRecalls.number)).limit(100); const out = [];
    for (const r of rs) { const cs = await this.db.select({ s: recallCustomers.status }).from(recallCustomers).where(eq(recallCustomers.recallId, r.id)); out.push({ ...r, customers: cs.length, pending: cs.filter((c) => c.s === 'PENDIENTE').length }); } return out;
  }
  @Get('recalls/:id') @Requires('calidad.ver') async recall(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [r] = await this.db.select().from(foodRecalls).where(and(eq(foodRecalls.id, id), eq(foodRecalls.companyId, a.companyId))); if (!r) throw new NotFoundException('Retiro inexistente');
    const ls = await this.db.select({ x: recallLots, lotCode: lots.lotCode, product: products.name, status: lots.status, expiry: lots.expiryDate }).from(recallLots).innerJoin(lots, eq(lots.id, recallLots.lotId)).innerJoin(products, eq(products.id, lots.productId)).where(eq(recallLots.recallId, id)); const lotsOut = [];
    for (const l of ls) { const [b] = await this.db.select({ q: sql<string>`coalesce(sum(${lotBalances.onHand}),0)::text` }).from(lotBalances).where(eq(lotBalances.lotId, l.x.lotId)); lotsOut.push({ lotId: l.x.lotId, lotCode: l.lotCode, product: l.product, status: l.status, expiryDate: l.expiry, onHandAtStart: l.x.onHandAtStart, onHandNow: b.q, disposedAt: l.x.disposedAt }); }
    const cs = await this.db.select({ c: recallCustomers, customer: customers.tradeName, phone: customers.phone, whatsapp: customers.whatsapp, saleNumber: sales.number, lotCode: lots.lotCode }).from(recallCustomers).innerJoin(customers, eq(customers.id, recallCustomers.customerId)).leftJoin(sales, eq(sales.id, recallCustomers.saleId)).innerJoin(lots, eq(lots.id, recallCustomers.lotId)).where(eq(recallCustomers.recallId, id)).orderBy(asc(customers.tradeName));
    const customersOut = cs.map((x) => ({ ...x.c, customer: x.customer, phone: x.phone, whatsapp: x.whatsapp, saleNumber: x.saleNumber, lotCode: x.lotCode }));
    return { ...r, lots: lotsOut, customers: customersOut, totals: { delivered: customersOut.reduce((t, c) => t.plus(c.quantityDelivered), D(0)).toFixed(3), returned: customersOut.reduce((t, c) => t.plus(c.quantityReturned), D(0)).toFixed(3), available: lotsOut.reduce((t, l) => t.plus(l.onHandNow), D(0)).toFixed(3), pendingCustomers: customersOut.filter((c) => c.status === 'PENDIENTE').length } };
  }
  private async rc(a: Actor, id: string, rcId: string) {
    const [r] = await this.db.select().from(foodRecalls).where(and(eq(foodRecalls.id, id), eq(foodRecalls.companyId, a.companyId))); if (!r) throw new NotFoundException('Retiro inexistente'); if (r.status !== 'ABIERTO') throw new ConflictException('El retiro ya está cerrado');
    const [c] = await this.db.select().from(recallCustomers).where(and(eq(recallCustomers.id, rcId), eq(recallCustomers.recallId, id))); if (!c) throw new NotFoundException('Cliente del retiro inexistente'); return { r, c };
  }
  @Post('recalls/:id/customers/:rcId/notify') @HttpCode(200) @Requires('calidad.gestionar') async notifyCustomer(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('rcId', ParseUUIDPipe) rcId: string, @Body() b: NotifyDto) {
    const { r, c } = await this.rc(a, id, rcId); const [lot] = await this.db.select({ code: lots.lotCode, p: products.name }).from(lots).innerJoin(products, eq(products.id, lots.productId)).where(eq(lots.id, c.lotId));
    let msg: any = null;
    await this.db.transaction(async (tx) => {
      await tx.update(recallCustomers).set({ status: c.status === 'DEVUELTO' ? 'DEVUELTO' : 'NOTIFICADO', notifiedAt: new Date(), notifyChannel: b.channel, notifyNote: b.note }).where(eq(recallCustomers.id, rcId));
      const text = `Lote ${lot.code}. ${r.reason}. Por favor dejá de venderlo/usarlo y comunicate con la distribuidora.`; await notify(tx, a.companyId, c.customerId, 'servicio', `Aviso de retiro de producto: ${lot.p}`, text);
      if (b.channel === 'EMAIL' || b.channel === 'WHATSAPP') { const [cu] = await tx.select().from(customers).where(eq(customers.id, c.customerId)); msg = await this.comms.queue(tx, { companyId: a.companyId, channel: b.channel, to: b.channel === 'EMAIL' ? cu.email : cu.whatsapp ?? cu.phone, toName: cu.tradeName, subject: `Aviso de retiro de producto: ${lot.p}`, body: `Hola ${cu.tradeName}. ${text}`, kind: 'RETIRO', customerId: cu.id, refType: 'recall', refId: id, createdById: a.id }); }
      await this.audit.log(tx, a, { action: 'RETIRO_COMUNICACION', entity: 'food_recall', entityId: id, reason: `${b.channel}: ${b.note}`, after: { customerId: c.customerId } });
    });
    if (msg?.channel === 'EMAIL') await this.comms.process(a.companyId);
    return { ok: true, message: msg ? (await this.db.select().from(messagesT).where(eq(messagesT.id, msg.id)).then((r) => this.comms.view(r[0]))) : null };
  }
  @Post('recalls/:id/customers/:rcId/return') @HttpCode(200) @Requires('calidad.gestionar') async returned(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('rcId', ParseUUIDPipe) rcId: string, @Body() b: ReturnDto) {
    const { c } = await this.rc(a, id, rcId); const q = D(b.quantity); if (!q.gt(0)) throw new BadRequestException('La cantidad devuelta debe ser mayor a cero');
    const total = D(c.quantityReturned).plus(q); if (total.gt(c.quantityDelivered)) throw new ConflictException(`No se puede devolver más de lo entregado (${c.quantityDelivered})`);
    await this.db.transaction(async (tx) => { await tx.update(recallCustomers).set({ quantityReturned: total.toFixed(3), returnNote: b.note ?? c.returnNote, returnedAt: new Date(), status: total.gte(c.quantityDelivered) ? 'DEVUELTO' : c.status }).where(eq(recallCustomers.id, rcId)); await this.audit.log(tx, a, { action: 'RETIRO_DEVOLUCION', entity: 'food_recall', entityId: id, after: { customerId: c.customerId, quantity: q.toFixed(3) }, reason: b.note }); });
    return { ok: true, returned: total.toFixed(3) };
  }
  @Post('recalls/:id/lots/:lotId/dispose') @HttpCode(200) @Requires('calidad.gestionar') async disposeLot(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('lotId', ParseUUIDPipe) lotId: string, @Body() b: ResolveDto) {
    const [r] = await this.db.select().from(foodRecalls).where(and(eq(foodRecalls.id, id), eq(foodRecalls.companyId, a.companyId))); if (!r) throw new NotFoundException('Retiro inexistente'); if (r.status !== 'ABIERTO') throw new ConflictException('El retiro ya está cerrado');
    const [rl] = await this.db.select().from(recallLots).where(and(eq(recallLots.recallId, id), eq(recallLots.lotId, lotId))); if (!rl) throw new NotFoundException('El lote no pertenece al retiro');
    const q = await this.db.transaction(async (tx) => { const x = await this.svc.writeOff(tx, a, lotId, `Disposición final retiro #${r.number}: ${b.note}`); await tx.update(recallLots).set({ disposedAt: new Date() }).where(and(eq(recallLots.recallId, id), eq(recallLots.lotId, lotId))); await tx.update(quarantineHolds).set({ status: 'DESCARTADA', resolvedById: a.id, resolvedAt: new Date(), resolutionNote: b.note }).where(and(eq(quarantineHolds.lotId, lotId), eq(quarantineHolds.status, 'ACTIVA'))); await this.audit.log(tx, a, { action: 'RETIRO_DISPOSICION', entity: 'lot', entityId: lotId, reason: b.note, after: { baja: x.toString() } }); return x; });
    return { ok: true, writtenOff: q.toFixed(3) };
  }
  @Post('recalls/:id/close') @HttpCode(200) @Requires('calidad.gestionar') async closeRecall(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: CloseRecallDto) {
    const [r] = await this.db.select().from(foodRecalls).where(and(eq(foodRecalls.id, id), eq(foodRecalls.companyId, a.companyId))); if (!r) throw new NotFoundException('Retiro inexistente'); if (r.status !== 'ABIERTO') throw new ConflictException('El retiro ya está cerrado');
    const pend = await this.db.select({ id: recallCustomers.id }).from(recallCustomers).where(and(eq(recallCustomers.recallId, id), eq(recallCustomers.status, 'PENDIENTE')));
    const undisposed = await this.db.select({ id: recallLots.lotId }).from(recallLots).where(and(eq(recallLots.recallId, id), isNull(recallLots.disposedAt)));
    if (pend.length || undisposed.length) throw new ConflictException(`No se puede cerrar: ${pend.length} cliente(s) sin notificar y ${undisposed.length} lote(s) sin disposición final`);
    await this.db.transaction(async (tx) => { await tx.update(foodRecalls).set({ status: 'CERRADO', disposition: b.disposition, closedAt: new Date(), closedById: a.id }).where(eq(foodRecalls.id, id)); await this.audit.log(tx, a, { action: 'RETIRO_CERRAR', entity: 'food_recall', entityId: id, reason: b.disposition }); });
    return { ok: true };
  }
}

@Module({ imports: [InventoryModule, CommsModule], providers: [QualityService], controllers: [QualityController], exports: [QualityService] })
export class QualityModule {}
