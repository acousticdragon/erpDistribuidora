import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { IsIn, IsNumberString, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DB, Db, Executor } from '../db/db';
import { branches, cashMovements, cashRegisters, cashSessions, pointsOfSale } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { assertBranch, branchScope, NIL } from '../common/scope';
import { D, money } from '../common/money';

export interface CashRecord { sessionId: string; kind: string; method?: string; amount: string; referenceType?: string; referenceId?: string; note?: string; userId?: string }

@Injectable()
export class CashService {
  constructor(@Inject(DB) private readonly db: Db) {}
  /** Registra un movimiento (con signo) en una sesión abierta. */
  async record(ex: Executor, r: CashRecord) {
    const [s] = await ex.select().from(cashSessions).where(eq(cashSessions.id, r.sessionId));
    if (!s) throw new NotFoundException('Sesión de caja inexistente'); if (s.status !== 'ABIERTA') throw new ConflictException('La caja está cerrada');
    await ex.insert(cashMovements).values({ sessionId: r.sessionId, kind: r.kind, method: r.method ?? 'EFECTIVO', amount: money(r.amount), referenceType: r.referenceType, referenceId: r.referenceId, note: r.note, userId: r.userId });
  }
  /** La sesión abierta del usuario (o la indicada, si le pertenece o supervisa). */
  async openSessionFor(ex: Executor, a: Actor, sessionId?: string) {
    const c = [eq(cashSessions.status, 'ABIERTA')]; if (sessionId) c.push(eq(cashSessions.id, sessionId)); else c.push(eq(cashSessions.openedById, a.id));
    const rows = await ex.select({ s: cashSessions, branchId: pointsOfSale.branchId }).from(cashSessions).innerJoin(cashRegisters, eq(cashRegisters.id, cashSessions.cashRegisterId)).innerJoin(pointsOfSale, eq(pointsOfSale.id, cashRegisters.pointOfSaleId)).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(and(...c, eq(branches.companyId, a.companyId)));
    const r = rows[0]; if (!r) return null;
    if (r.s.openedById !== a.id && !can(a, 'cajas.supervisar')) throw new ForbiddenException('Esa caja es de otra persona'); return r.s;
  }
  async summary(ex: Executor, sessionId: string) {
    const rows = await ex.select({ kind: cashMovements.kind, method: cashMovements.method, total: sql<string>`sum(${cashMovements.amount})::text`, n: sql<number>`count(*)::int` }).from(cashMovements).where(eq(cashMovements.sessionId, sessionId)).groupBy(cashMovements.kind, cashMovements.method);
    const cash = rows.filter((r) => r.method === 'EFECTIVO').reduce((s, r) => s.plus(r.total), D(0));
    return { byKind: rows.map((r) => ({ kind: r.kind, method: r.method, total: money(r.total), count: r.n })), cashMovements: money(cash) };
  }
}

class OpenDto { @IsUUID() cashRegisterId!: string; @IsNumberString() openingAmount!: string }
class CloseDto { @IsNumberString() countedAmount!: string; @IsOptional() @IsString() note?: string }
class MovementDto { @IsIn(['INGRESO', 'EGRESO']) kind!: string; @IsNumberString() amount!: string; @IsString() @Length(3, 200) note!: string }

@Controller('cash')
class CashController {
  constructor(@Inject(DB) private readonly db: Db, private readonly cash: CashService, private readonly audit: AuditService) {}
  private async load(a: Actor, id: string) {
    const [r] = await this.db.select({ s: cashSessions, branchId: pointsOfSale.branchId, register: cashRegisters.name }).from(cashSessions).innerJoin(cashRegisters, eq(cashRegisters.id, cashSessions.cashRegisterId)).innerJoin(pointsOfSale, eq(pointsOfSale.id, cashRegisters.pointOfSaleId)).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(and(eq(cashSessions.id, id), eq(branches.companyId, a.companyId)));
    if (!r) throw new NotFoundException('Sesión de caja inexistente'); assertBranch(a, r.branchId);
    if (r.s.openedById !== a.id && !can(a, 'cajas.supervisar')) throw new ForbiddenException('Esa caja es de otra persona'); return r;
  }
  @Post('sessions') @Requires('cajas.operar')
  async open(@CurrentActor() a: Actor, @Body() b: OpenDto) {
    const [r] = await this.db.select({ branchId: pointsOfSale.branchId }).from(cashRegisters).innerJoin(pointsOfSale, eq(pointsOfSale.id, cashRegisters.pointOfSaleId)).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(and(eq(cashRegisters.id, b.cashRegisterId), eq(branches.companyId, a.companyId)));
    if (!r) throw new NotFoundException('La caja no existe'); assertBranch(a, r.branchId);
    if (D(b.openingAmount).lt(0)) throw new BadRequestException('El monto inicial no puede ser negativo');
    const [open] = await this.db.select().from(cashSessions).where(and(eq(cashSessions.cashRegisterId, b.cashRegisterId), eq(cashSessions.status, 'ABIERTA'))); if (open) throw new ConflictException('Esa caja ya está abierta');
    const [mine] = await this.db.select().from(cashSessions).where(and(eq(cashSessions.openedById, a.id), eq(cashSessions.status, 'ABIERTA'))); if (mine) throw new ConflictException('Ya tenés una caja abierta: cerrala antes de abrir otra');
    const [s] = await this.db.insert(cashSessions).values({ cashRegisterId: b.cashRegisterId, openedById: a.id, openingAmount: money(b.openingAmount) }).returning();
    await this.audit.log(this.db, a, { action: 'CAJA_ABRIR', entity: 'cash_session', entityId: s.id, after: { openingAmount: s.openingAmount } }); return s;
  }
  @Get('sessions/current') @Requires('cajas.operar')
  async current(@CurrentActor() a: Actor) { const s = await this.cash.openSessionFor(this.db, a); return s ? { ...s, ...(await this.cash.summary(this.db, s.id)) } : null; }
  @Get('sessions') @Requires('cajas.supervisar')
  async list(@CurrentActor() a: Actor, @Query('status') status?: string) {
    const sc = branchScope(a); const c = [eq(branches.companyId, a.companyId)]; if (status) c.push(eq(cashSessions.status, status)); if (sc) c.push(inArray(pointsOfSale.branchId, sc.length ? sc : [NIL]));
    return this.db.select({ id: cashSessions.id, register: cashRegisters.name, openedAt: cashSessions.openedAt, status: cashSessions.status, openingAmount: cashSessions.openingAmount, difference: cashSessions.difference, openedById: cashSessions.openedById, closedAt: cashSessions.closedAt, countedAmount: cashSessions.countedAmount, expectedAmount: cashSessions.expectedAmount, closeNote: cashSessions.closeNote })
      .from(cashSessions).innerJoin(cashRegisters, eq(cashRegisters.id, cashSessions.cashRegisterId)).innerJoin(pointsOfSale, eq(pointsOfSale.id, cashRegisters.pointOfSaleId)).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(and(...c)).orderBy(desc(cashSessions.openedAt)).limit(100);
  }
  @Get('sessions/:id') @Requires('cajas.operar')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.load(a, id); const movements = await this.db.select().from(cashMovements).where(eq(cashMovements.sessionId, id)).orderBy(desc(cashMovements.at));
    return { ...r.s, register: r.register, ...(await this.cash.summary(this.db, id)), movements };
  }
  @Post('sessions/:id/movements') @Requires('cajas.movimientos')
  async movement(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: MovementDto) {
    await this.load(a, id); if (!D(b.amount).gt(0)) throw new BadRequestException('El importe debe ser mayor a cero');
    await this.db.transaction(async (tx) => { await this.cash.record(tx, { sessionId: id, kind: b.kind, amount: b.kind === 'EGRESO' ? D(b.amount).neg().toString() : b.amount, note: b.note, userId: a.id }); await this.audit.log(tx, a, { action: `CAJA_${b.kind}`, entity: 'cash_session', entityId: id, reason: b.note, after: { amount: b.amount } }); });
    return { ok: true };
  }
  @Post('sessions/:id/close') @Requires('cajas.operar')
  async close(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: CloseDto) {
    const r = await this.load(a, id); if (r.s.status !== 'ABIERTA') throw new ConflictException('La caja ya está cerrada'); if (D(b.countedAmount).lt(0)) throw new BadRequestException('El conteo no puede ser negativo');
    const sum = await this.cash.summary(this.db, id); const expected = D(r.s.openingAmount).plus(sum.cashMovements); const diff = D(b.countedAmount).minus(expected);
    if (!diff.isZero() && !b.note?.trim()) throw new BadRequestException(`Hay una diferencia de ${money(diff)}: explicá el motivo en la nota`);
    const [s] = await this.db.update(cashSessions).set({ status: 'CERRADA', closedAt: new Date(), countedAmount: money(b.countedAmount), expectedAmount: money(expected), difference: money(diff), closeNote: b.note }).where(and(eq(cashSessions.id, id), eq(cashSessions.status, 'ABIERTA'))).returning();
    await this.audit.log(this.db, a, { action: 'CAJA_CERRAR', entity: 'cash_session', entityId: id, reason: b.note, after: { expected: money(expected), counted: money(b.countedAmount), difference: money(diff) } }); return s;
  }
}
@Module({ providers: [CashService], controllers: [CashController], exports: [CashService] }) export class CashModule {}
