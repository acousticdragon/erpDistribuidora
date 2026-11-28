import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsNumberString, IsOptional, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { createHash } from 'crypto';
import { DB, Db } from '../db/db';
import { companies, customers, deliveryRoutes, deliveryRuns, routeSuggestions, runStops, sales, users, visits } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { todayAR } from '../common/money';
import { AccountsModule, AccountsService } from '../accounts/accounts.module';
import { SalesModule, SalesService } from '../sales/sales.module';
import { Pt, etas, optimize, pathKm } from './vrp';

class RouteDto { @IsString() @Length(1, 20) code!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @Matches(/^\d{2}:\d{2}$/) startTime?: string }
class RunDto { @IsUUID() routeId!: string; @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string; @IsOptional() @IsUUID() driverId?: string }
class AddStopDto { @IsUUID() saleId!: string }
class StopLineDto { @IsUUID() lineId!: string; @IsNumberString() delivered!: string }
export class StopUpdateDto { @IsUUID() stopId!: string; @IsIn(['ENTREGADA', 'PARCIAL', 'NO_ENTREGADA']) status!: string; @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => StopLineDto) lines?: StopLineDto[]; @IsOptional() @IsNumberString() collect?: string; @IsOptional() @IsIn(['EFECTIVO', 'TRANSFERENCIA', 'OTRO']) collectMethod?: string; @IsOptional() @IsString() @Length(0, 300) note?: string; @IsOptional() @IsString() clientRequestId?: string }
class DecideDto { @IsBoolean() accept!: boolean }
const sig = (ids: string[]) => createHash('sha1').update(ids.join('|')).digest('hex').slice(0, 20);
const pt = (c: { lat: string | null; lng: string | null }): Pt | null => (c.lat && c.lng ? { lat: Number(c.lat), lng: Number(c.lng) } : null);

@Injectable()
export class LogisticsService {
  constructor(@Inject(DB) private readonly db: Db, private readonly sales: SalesService, private readonly acc: AccountsService, private readonly audit: AuditService) {}

  async depot(a: Actor): Promise<Pt | null> { const [c] = await this.db.select().from(companies).where(eq(companies.id, a.companyId)); return pt({ lat: c.depotLat, lng: c.depotLng }); }
  async run(a: Actor, id: string) { const [r] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.id, id), eq(deliveryRuns.companyId, a.companyId))); if (!r) throw new NotFoundException('Reparto inexistente'); return r; }
  private assertDriverOrManager(a: Actor, run: { driverId: string | null }) { if (!can(a, 'logistica.gestionar') && run.driverId !== a.id) throw new ForbiddenException('Ese reparto no está asignado a vos'); }

  async stops(runId: string) {
    return this.db.select({ s: runStops, customer: customers.tradeName, address: customers.address, lat: customers.lat, lng: customers.lng, phone: customers.phone, saleNumber: sales.number, saleTotal: sales.total, saleStatus: sales.status, paymentTerm: sales.paymentTerm })
      .from(runStops).innerJoin(customers, eq(customers.id, runStops.customerId)).leftJoin(sales, eq(sales.id, runStops.saleId)).where(eq(runStops.runId, runId)).orderBy(runStops.seq)
      .then((rows) => rows.map((r) => ({ ...r.s, customer: r.customer, address: r.address, lat: r.lat, lng: r.lng, phone: r.phone, saleNumber: r.saleNumber, saleTotal: r.saleTotal, saleStatus: r.saleStatus, paymentTerm: r.paymentTerm })));
  }
  /** Ventas pendientes de entrega para esa ruta y fecha que todavía no están en ningún reparto vigente. */
  private async candidateSales(a: Actor, routeId: string, date: string) {
    const taken = await this.db.select({ id: runStops.saleId }).from(runStops).where(inArray(runStops.status, ['PENDIENTE', 'ENTREGADA', 'PARCIAL']));
    const takenIds = taken.map((t) => t.id).filter(Boolean) as string[];
    const rows = await this.db.select({ s: sales, c: customers }).from(sales).innerJoin(customers, eq(customers.id, sales.customerId))
      .where(and(eq(customers.companyId, a.companyId), eq(customers.deliveryRouteId, routeId), eq(sales.deliveryDate, date), inArray(sales.status, ['CONFIRMADA', 'PREPARADA', 'DESPACHADA'])));
    return rows.filter((r) => !takenIds.includes(r.s.id));
  }
  async createRun(a: Actor, b: RunDto) {
    const [route] = await this.db.select().from(deliveryRoutes).where(and(eq(deliveryRoutes.id, b.routeId), eq(deliveryRoutes.companyId, a.companyId))); if (!route) throw new NotFoundException('Ruta inexistente');
    if (b.driverId) { const [d] = await this.db.select().from(users).where(and(eq(users.id, b.driverId), eq(users.companyId, a.companyId))); if (!d) throw new NotFoundException('Chofer inexistente'); }
    const [dup] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.routeId, b.routeId), eq(deliveryRuns.date, b.date))); if (dup) throw new ConflictException('Ya existe un reparto para esa ruta y fecha');
    const cands = await this.candidateSales(a, b.routeId, b.date);
    return this.db.transaction(async (tx) => {
      const [r] = await tx.insert(deliveryRuns).values({ companyId: a.companyId, routeId: b.routeId, date: b.date, driverId: b.driverId }).returning();
      let seq = 1; for (const c of cands) await tx.insert(runStops).values({ runId: r.id, customerId: c.c.id, saleId: c.s.id, seq: seq++ });
      await this.audit.log(tx, a, { action: 'REPARTO_CREAR', entity: 'delivery_run', entityId: r.id, after: { date: b.date, stops: cands.length } });
      return { ...r, stops: cands.length };
    });
  }
  async addStop(a: Actor, runId: string, saleId: string) {
    const run = await this.run(a, runId); if (run.status === 'CERRADA') throw new ConflictException('El reparto está cerrado');
    const [s] = await this.db.select().from(sales).where(eq(sales.id, saleId)); if (!s) throw new NotFoundException('Venta inexistente');
    if (!['CONFIRMADA', 'PREPARADA', 'DESPACHADA'].includes(s.status)) throw new ConflictException('La venta no está pendiente de entrega');
    const [ex] = await this.db.select().from(runStops).where(and(eq(runStops.saleId, saleId), inArray(runStops.status, ['PENDIENTE', 'PARCIAL', 'ENTREGADA']))); if (ex) throw new ConflictException('La venta ya está en un reparto');
    const [m] = await this.db.select({ n: sql<number>`coalesce(max(${runStops.seq}),0)::int` }).from(runStops).where(eq(runStops.runId, runId));
    const [st] = await this.db.insert(runStops).values({ runId, customerId: s.customerId, saleId, seq: m.n + 1 }).returning(); return st;
  }
  /** Calcula el orden óptimo de las paradas pendientes partiendo de la base (o de la última parada hecha). Paradas sin coordenadas van al final. */
  async solve(a: Actor, runId: string) {
    const all = await this.stops(runId); const done = all.filter((s) => s.status !== 'PENDIENTE'); const pend = all.filter((s) => s.status === 'PENDIENTE');
    const lastDone = [...done].filter((s) => s.doneAt).sort((x, y) => +new Date(y.doneAt!) - +new Date(x.doneAt!))[0]; const depot = await this.depot(a);
    const start = (lastDone && pt(lastDone)) || depot; if (!start) throw new BadRequestException('Configurá la ubicación de la base (depósito) para optimizar recorridos');
    const geo = pend.filter((s) => pt(s)); const nogeo = pend.filter((s) => !pt(s)); const pts = geo.map((s) => pt(s)!);
    const order = optimize(start, pts); const ordered = [...order.map((i) => geo[i]), ...nogeo]; const [cs] = await this.db.select({ m: customers.serviceMinutes }).from(customers).limit(1);
    const svc = await this.db.select({ id: customers.id, m: customers.serviceMinutes }).from(customers).where(inArray(customers.id, geo.map((g) => g.customerId).concat(['00000000-0000-0000-0000-000000000000'])));
    const eta = etas(start, pts, order, geo.map((g) => svc.find((x) => x.id === g.customerId)?.m ?? 10));
    const current = pathKm(start, pts, geo.map((_, i) => i)); const best = pathKm(start, pts, order);
    return { start, ordered, etaByStop: new Map(order.map((i) => [geo[i].id, eta.get(i)!])), currentKm: Math.round(current * 10) / 10, optimizedKm: Math.round(best * 10) / 10, savedKm: Math.round((current - best) * 10) / 10, unlocated: nogeo.length, done: done.length };
  }
  private async applyOrder(runId: string, orderedIds: string[], eta?: Map<string, number>) {
    const all = await this.stops(runId); const doneMax = Math.max(0, ...all.filter((s) => s.status !== 'PENDIENTE').map((s) => s.seq));
    // las paradas ya hechas conservan su lugar; las pendientes se renumeran a continuación
    await this.db.transaction(async (tx) => { let seq = Math.max(doneMax, all.length) + 1000; for (const id of orderedIds) await tx.update(runStops).set({ seq: seq++ }).where(eq(runStops.id, id));
      const after = await tx.select().from(runStops).where(eq(runStops.runId, runId)).orderBy(runStops.seq); let n = 1; for (const s of after) { await tx.update(runStops).set({ seq: n++, etaSeconds: eta?.get(s.id) ?? s.etaSeconds }).where(eq(runStops.id, s.id)); } });
  }
  /** Planificación inicial (la decide el coordinador): aplica el orden óptimo directamente. */
  async plan(a: Actor, runId: string) { const run = await this.run(a, runId); if (run.status === 'CERRADA') throw new ConflictException('El reparto está cerrado'); const r = await this.solve(a, runId); await this.applyOrder(runId, r.ordered.map((s) => s.id), r.etaByStop); return { runId, stops: r.ordered.length, currentKm: r.currentKm, optimizedKm: r.optimizedKm, savedKm: r.savedKm, unlocated: r.unlocated }; }
  /** Durante el reparto: no se reordena solo, se le SUGIERE al chofer, que acepta o rechaza libremente. */
  async suggestReorder(a: Actor, runId: string) {
    const run = await this.run(a, runId); this.assertDriverOrManager(a, run); if (run.status !== 'EN_CURSO') throw new ConflictException('El reparto no está en curso');
    const r = await this.solve(a, runId); const pend = (await this.stops(runId)).filter((s) => s.status === 'PENDIENTE'); const newIds = r.ordered.map((s) => s.id);
    if (newIds.join() === pend.map((s) => s.id).join() || r.savedKm < 0.3) return { suggestion: null, savedKm: Math.max(0, r.savedKm), reason: 'El orden actual ya es prácticamente el mejor' };
    const userId = run.driverId ?? a.id; const sg = sig(newIds);
    const [ex] = await this.db.select().from(routeSuggestions).where(and(eq(routeSuggestions.userId, userId), eq(routeSuggestions.kind, 'REORDEN_REPARTO'), eq(routeSuggestions.signature, sg)));
    if (ex) return { suggestion: ex, savedKm: r.savedKm, existing: true };
    const [s] = await this.db.insert(routeSuggestions).values({ companyId: a.companyId, runId, userId, kind: 'REORDEN_REPARTO', signature: sg, payload: { order: newIds, savedKm: r.savedKm, currentKm: r.currentKm, optimizedKm: r.optimizedKm } }).returning(); return { suggestion: s, savedKm: r.savedKm };
  }
  async decide(a: Actor, id: string, accept: boolean) {
    const [s] = await this.db.select().from(routeSuggestions).where(and(eq(routeSuggestions.id, id), eq(routeSuggestions.companyId, a.companyId))); if (!s) throw new NotFoundException('Sugerencia inexistente');
    if (s.userId !== a.id && !can(a, 'logistica.gestionar')) throw new ForbiddenException('Esa sugerencia no es tuya'); if (s.status !== 'PENDIENTE') return { ...s, duplicate: true };
    if (accept && s.kind === 'REORDEN_REPARTO' && s.runId) {
      const pend = (await this.stops(s.runId)).filter((x) => x.status === 'PENDIENTE').map((x) => x.id); const order = ((s.payload as any).order as string[]).filter((x) => pend.includes(x)); const rest = pend.filter((x) => !order.includes(x));
      await this.applyOrder(s.runId, [...order, ...rest]);
    }
    const [u] = await this.db.update(routeSuggestions).set({ status: accept ? 'ACEPTADA' : 'RECHAZADA', decidedAt: new Date() }).where(eq(routeSuggestions.id, id)).returning(); return u;
  }
  /** Plan de visitas del preventista: clientes de su cartera ordenados por cuánto se pasó su ritmo habitual de compra. */
  async visitPlan(a: Actor, limit = 12) {
    const rows = await this.db.execute(sql`select c.id, c.trade_name, c.lat, c.lng, max(s.created_at) as last_sale, count(s.id)::int as n, min(s.created_at) as first_sale, max(v.created_at) as last_visit
      from customers c left join sales s on s.customer_id = c.id and s.status <> 'ANULADA' left join visits v on v.customer_id = c.id
      where c.company_id = ${a.companyId} and c.active and c.salesperson_id = ${a.id} and c.kind <> 'CONSUMIDOR_FINAL' group by c.id`);
    const now = Date.now(); const list = (((rows as any).rows ?? rows) as any[]).map((r: any) => {
      const n = Number(r.n); const last = r.last_sale ? new Date(r.last_sale).getTime() : null; const first = r.first_sale ? new Date(r.first_sale).getTime() : null;
      const interval = n >= 2 && last && first ? (last - first) / 86400000 / (n - 1) : 14; const since = last ? (now - last) / 86400000 : 999; const visitedRecently = r.last_visit && now - new Date(r.last_visit).getTime() < 2 * 86400000;
      return { customerId: r.id, name: r.trade_name, lat: r.lat, lng: r.lng, daysSince: Math.round(since), usualEvery: Math.round(interval), overdue: since / Math.max(interval, 3), visitedRecently };
    }).filter((x: any) => !x.visitedRecently && x.overdue >= 0.8).sort((x: any, y: any) => y.overdue - x.overdue).slice(0, limit);
    const depot = await this.depot(a); const geo = list.filter((x: any) => x.lat && x.lng); const start = depot ?? (geo[0] ? pt(geo[0]) : null);
    let ordered = list; if (start && geo.length > 1) { const order = optimize(start, geo.map((g: any) => pt(g)!)); ordered = [...order.map((i: number) => geo[i]), ...list.filter((x: any) => !(x.lat && x.lng))]; }
    return ordered;
  }
  async suggestVisitPlan(a: Actor) {
    const plan = await this.visitPlan(a); if (!plan.length) return { suggestion: null, plan };
    const day = todayAR(); const sg = sig([day, ...plan.map((p: any) => p.customerId)]);
    const [ex] = await this.db.select().from(routeSuggestions).where(and(eq(routeSuggestions.userId, a.id), eq(routeSuggestions.kind, 'PLAN_VISITAS'), eq(routeSuggestions.signature, sg)));
    if (ex) return { suggestion: ex, plan, existing: true };
    const [s] = await this.db.insert(routeSuggestions).values({ companyId: a.companyId, userId: a.id, kind: 'PLAN_VISITAS', signature: sg, payload: { day, customers: plan } }).returning(); return { suggestion: s, plan };
  }

  /** Parada resuelta por el chofer (en línea o desde la bandeja sin conexión). Idempotente. */
  async stop(a: Actor, b: StopUpdateDto) {
    if (b.clientRequestId) { const [d] = await this.db.select().from(runStops).where(eq(runStops.clientRequestId, b.clientRequestId)); if (d) return { ...d, duplicate: true }; }
    const [st] = await this.db.select().from(runStops).where(eq(runStops.id, b.stopId)); if (!st) throw new NotFoundException('Parada inexistente');
    const run = await this.run(a, st.runId); this.assertDriverOrManager(a, run); if (run.status === 'CERRADA') throw new ConflictException('El reparto está cerrado');
    if (st.status !== 'PENDIENTE') throw new ConflictException('Esa parada ya fue resuelta');
    let paymentId: string | null = null;
    if (st.saleId && b.status !== 'NO_ENTREGADA') {
      const sl = await this.sales.get(a, st.saleId);
      const lines = b.status === 'ENTREGADA' && !b.lines ? sl.lines.map((l: any) => ({ lineId: l.id, delivered: l.quantityRequested })) : b.lines;
      if (!lines) throw new BadRequestException('Indicá lo entregado en cada producto');
      await this.sales.deliver(a, st.saleId, { lines });
      if (b.collect && Number(b.collect) > 0) { const p = await this.acc.collect(a, { customerId: sl.customerId, amount: b.collect, method: b.collectMethod ?? 'EFECTIVO', clientRequestId: b.clientRequestId ? `${b.clientRequestId}-cobro` : undefined, note: `Cobro en entrega de la venta #${sl.number}`, noSession: true }); paymentId = p.id; }
    }
    const [u] = await this.db.update(runStops).set({ status: b.status, doneAt: new Date(), note: b.note, clientRequestId: b.clientRequestId }).where(eq(runStops.id, st.id)).returning(); return { ...u, paymentId };
  }
  decision(a: Actor, p: { suggestionId: string; accept: boolean }) { return this.decide(a, p.suggestionId, !!p.accept); }
}

@Controller()
class LogisticsController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: LogisticsService, private readonly audit: AuditService) {}
  @Get('delivery-routes') @Requires('logistica.ver') list(@CurrentActor() a: Actor) { return this.db.select().from(deliveryRoutes).where(eq(deliveryRoutes.companyId, a.companyId)).orderBy(deliveryRoutes.code); }
  @Post('delivery-routes') @Requires('logistica.gestionar')
  async createRoute(@CurrentActor() a: Actor, @Body() b: RouteDto) {
    try { const [r] = await this.db.insert(deliveryRoutes).values({ companyId: a.companyId, code: b.code.toUpperCase(), name: b.name, startTime: b.startTime ?? '07:00' }).returning(); return r; }
    catch (e: any) { if (e?.code === '23505' || String(e?.message).includes('routes_company_code')) throw new ConflictException('Ya existe una ruta con ese código'); throw e; }
  }
  @Patch('delivery-routes/:id') @Requires('logistica.gestionar') async updateRoute(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: { name?: string; startTime?: string; active?: boolean }) {
    const [r] = await this.db.update(deliveryRoutes).set({ ...(b.name ? { name: b.name } : {}), ...(b.startTime ? { startTime: b.startTime } : {}), ...(typeof b.active === 'boolean' ? { active: b.active } : {}) }).where(and(eq(deliveryRoutes.id, id), eq(deliveryRoutes.companyId, a.companyId))).returning(); if (!r) throw new NotFoundException('Ruta inexistente'); return r;
  }
  @Post('runs') @Requires('logistica.gestionar') createRun(@CurrentActor() a: Actor, @Body() b: RunDto) { return this.svc.createRun(a, b); }
  @Get('runs') @Requires('logistica.ver')
  async runs(@CurrentActor() a: Actor, @Query('date') date?: string, @Query('mine') mine?: string) {
    const c = [eq(deliveryRuns.companyId, a.companyId)]; if (date) c.push(eq(deliveryRuns.date, date)); if (mine === '1' || !can(a, 'logistica.gestionar')) c.push(eq(deliveryRuns.driverId, a.id));
    const rows = await this.db.select({ r: deliveryRuns, route: deliveryRoutes.name, total: sql<number>`(select count(*)::int from run_stops where run_id = ${deliveryRuns.id})`, done: sql<number>`(select count(*)::int from run_stops where run_id = ${deliveryRuns.id} and status <> 'PENDIENTE')` })
      .from(deliveryRuns).innerJoin(deliveryRoutes, eq(deliveryRoutes.id, deliveryRuns.routeId)).where(and(...c)).orderBy(desc(deliveryRuns.date)).limit(100);
    return rows.map((x) => ({ ...x.r, route: x.route, stops: x.total, done: x.done }));
  }
  @Get('runs/:id') @Requires('logistica.ver') async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { const r = await this.svc.run(a, id); if (!can(a, 'logistica.gestionar') && r.driverId !== a.id) throw new ForbiddenException('Ese reparto no está asignado a vos'); return { ...r, stops: await this.svc.stops(id) }; }
  @Post('runs/:id/stops') @Requires('logistica.gestionar') addStop(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: AddStopDto) { return this.svc.addStop(a, id, b.saleId); }
  @Post('runs/:id/plan') @HttpCode(200) @Requires('logistica.gestionar') plan(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.plan(a, id); }
  @Get('runs/:id/solve') @Requires('logistica.gestionar') async solve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { const r = await this.svc.solve(a, id); return { currentKm: r.currentKm, optimizedKm: r.optimizedKm, savedKm: r.savedKm, unlocated: r.unlocated, order: r.ordered.map((s) => s.id) }; }
  @Put('runs/:id/driver') @Requires('logistica.gestionar') async driver(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: { driverId: string }) { await this.svc.run(a, id); const [r] = await this.db.update(deliveryRuns).set({ driverId: b.driverId }).where(eq(deliveryRuns.id, id)).returning(); return r; }
  @Post('runs/:id/start') @HttpCode(200) @Requires('logistica.repartir')
  async start(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.svc.run(a, id); if (!can(a, 'logistica.gestionar') && r.driverId !== a.id) throw new ForbiddenException('Ese reparto no está asignado a vos'); if (r.status !== 'PLANIFICADA') throw new ConflictException('El reparto ya fue iniciado');
    const stops = await this.svc.stops(id); await this.db.update(deliveryRuns).set({ status: 'EN_CURSO', startedAt: new Date() }).where(eq(deliveryRuns.id, id));
    const sIds = stops.map((s) => s.saleId).filter(Boolean) as string[]; if (sIds.length) await this.db.update(sales).set({ status: 'DESPACHADA' }).where(and(inArray(sales.id, sIds), inArray(sales.status, ['CONFIRMADA', 'PREPARADA']))); return { id, status: 'EN_CURSO' };
  }
  @Post('runs/:id/close') @HttpCode(200) @Requires('logistica.repartir')
  async close(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.svc.run(a, id); if (!can(a, 'logistica.gestionar') && r.driverId !== a.id) throw new ForbiddenException('Ese reparto no está asignado a vos'); if (r.status === 'CERRADA') throw new ConflictException('El reparto ya está cerrado');
    const pend = (await this.svc.stops(id)).filter((s) => s.status === 'PENDIENTE'); if (pend.length) throw new ConflictException(`Quedan ${pend.length} paradas sin resolver`);
    await this.db.update(deliveryRuns).set({ status: 'CERRADA', closedAt: new Date() }).where(eq(deliveryRuns.id, id)); return { id, status: 'CERRADA' };
  }
  @Post('runs/stops/update') @HttpCode(200) @Requires('logistica.repartir') stop(@CurrentActor() a: Actor, @Body() b: StopUpdateDto) { return this.svc.stop(a, b); }
  @Post('runs/:id/suggest-reorder') @HttpCode(200) @Requires('logistica.repartir') suggest(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.suggestReorder(a, id); }
  @Get('suggestions') @Requires('logistica.ver') mine(@CurrentActor() a: Actor, @Query('status') status = 'PENDIENTE') { return this.db.select().from(routeSuggestions).where(and(eq(routeSuggestions.userId, a.id), eq(routeSuggestions.status, status))).orderBy(desc(routeSuggestions.createdAt)).limit(50); }
  @Post('suggestions/:id/decide') @HttpCode(200) @Requires('logistica.ver') decide(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DecideDto) { return this.svc.decide(a, id, b.accept); }
  @Get('visit-plan') @Requires('visitas.registrar') plan2(@CurrentActor() a: Actor) { return this.svc.visitPlan(a); }
  @Post('visit-plan/suggest') @HttpCode(200) @Requires('visitas.registrar') planSuggest(@CurrentActor() a: Actor) { return this.svc.suggestVisitPlan(a); }
}
@Module({ imports: [SalesModule, AccountsModule], providers: [LogisticsService], controllers: [LogisticsController], exports: [LogisticsService] }) export class LogisticsModule {}
