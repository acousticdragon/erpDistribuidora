import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumberString, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { isNotNull, and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { routeCustomerIds } from '../common/portfolio';
import { createHash } from 'crypto';
import { DB, Db } from '../db/db';
import { companies, customers, deliveryRoutes, deliveryRuns, fieldEvents, payments, routeCustomers, routeSuggestions, runSettlements, runStops, sales, users, visits } from '../db/schema';
import { Geo, TrackingModule, TrackingService } from '../tracking/tracking.module';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { todayAR } from '../common/money';
import { NIL } from '../common/scope';
import { AccountsModule, AccountsService } from '../accounts/accounts.module';
import { SalesModule, SalesService } from '../sales/sales.module';
import Decimal from 'decimal.js';
import { Pt, etas, optimize, pathKm } from './vrp';

class RouteDto { @IsString() @Length(1, 20) code!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @Matches(/^\d{2}:\d{2}$/) startTime?: string; @IsOptional() @IsIn(['REPARTO', 'PREVENTA']) kind?: string; @IsOptional() @IsInt() @Min(1) @Max(7) weekday?: number; @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(1, { each: true }) @Max(7, { each: true }) weekdays?: number[]; @IsOptional() @IsUUID() defaultUserId?: string; @IsOptional() @IsArray() @ArrayMaxSize(30) @IsUUID(undefined, { each: true }) userIds?: string[] }
class RouteEditDto { @IsOptional() @IsString() @Length(2, 80) name?: string; @IsOptional() @Matches(/^\d{2}:\d{2}$/) startTime?: string; @IsOptional() @IsBoolean() active?: boolean; @IsOptional() @IsIn(['REPARTO', 'PREVENTA']) kind?: string; @IsOptional() weekday?: number | null; @IsOptional() weekdays?: number[] | null; @IsOptional() defaultUserId?: string | null; @IsOptional() @IsArray() @ArrayMaxSize(30) @IsUUID(undefined, { each: true }) userIds?: string[] }
class CustomerIdsDto { @IsArray() @ArrayMaxSize(500) @IsUUID(undefined, { each: true }) customerIds!: string[] }
class DayDto { @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string }
class GeoDto { @IsOptional() @IsNumberString() lat?: string; @IsOptional() @IsNumberString() lng?: string; @IsOptional() @IsNumberString() accuracy?: string }
class ExtraStopDto { @IsUUID() customerId!: string; @IsOptional() @IsBoolean() addToRoute?: boolean }
class SettleDto { @IsNumberString() countedCash!: string; @IsOptional() @IsNumberString() countedOther?: string; @IsOptional() @IsString() @Length(0, 300) note?: string }
export class VisitStopDto { @IsUUID() stopId!: string; @IsIn(['PEDIDO', 'SIN_PEDIDO', 'CERRADO', 'AUSENTE']) result!: string; @IsOptional() @IsString() @Length(0, 300) note?: string; @IsOptional() @IsNumberString() lat?: string; @IsOptional() @IsNumberString() lng?: string; @IsOptional() @IsNumberString() accuracy?: string; @IsOptional() @IsString() clientRequestId?: string }
class RunDto { @IsUUID() routeId!: string; @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string; @IsOptional() @IsUUID() driverId?: string }
class AddStopDto { @IsUUID() saleId!: string }
class AssignRouteDto { @IsUUID() routeId!: string; @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string; @IsOptional() @IsBoolean() addToRoute?: boolean }
class StopLineDto { @IsUUID() lineId!: string; @IsNumberString() delivered!: string }
export class StopUpdateDto { @IsUUID() stopId!: string; @IsIn(['ENTREGADA', 'PARCIAL', 'NO_ENTREGADA']) status!: string; @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => StopLineDto) lines?: StopLineDto[]; @IsOptional() @IsNumberString() collect?: string; @IsOptional() @IsIn(['EFECTIVO', 'TRANSFERENCIA', 'OTRO']) collectMethod?: string; @IsOptional() @IsString() @Length(0, 300) note?: string; @IsOptional() @IsString() clientRequestId?: string; @IsOptional() @IsNumberString() lat?: string; @IsOptional() @IsNumberString() lng?: string; @IsOptional() @IsNumberString() accuracy?: string }
class OrderDto { @IsArray() @ArrayMaxSize(500) @IsUUID(undefined, { each: true }) stopIds!: string[] }
class DecideDto { @IsBoolean() accept!: boolean }
const sig = (ids: string[]) => createHash('sha1').update(ids.join('|')).digest('hex').slice(0, 20);
const dias = (r: { weekdays?: number[] | null; weekday?: number | null }) => (r.weekdays?.length ? r.weekdays : r.weekday ? [r.weekday] : []);
const cleanDays = (d: unknown): number[] => [...new Set((Array.isArray(d) ? d : []).map(Number).filter((x) => Number.isInteger(x) && x >= 1 && x <= 7))].sort((a, b) => a - b);
const nextDay = (d: string) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
const pt = (c: { lat: string | null; lng: string | null }): Pt | null => (c.lat && c.lng ? { lat: Number(c.lat), lng: Number(c.lng) } : null);

@Injectable()
export class LogisticsService {
  constructor(@Inject(DB) private readonly db: Db, private readonly sales: SalesService, private readonly acc: AccountsService, private readonly audit: AuditService, private readonly track: TrackingService) {}

  async depot(a: Actor): Promise<Pt | null> { const [c] = await this.db.select().from(companies).where(eq(companies.id, a.companyId)); return pt({ lat: c.depotLat, lng: c.depotLng }); }
  async run(a: Actor, id: string) { const [r] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.id, id), eq(deliveryRuns.companyId, a.companyId))); if (!r) throw new NotFoundException('Reparto inexistente'); return r; }
  /** Puede operar la jornada: quien administra, el chofer/preventista asignado, y (en repartos) cualquiera de los choferes de la ruta. */
  async assertDriverOrManager(a: Actor, run: { driverId: string | null; routeId?: string }) {
    if (can(a, 'logistica.gestionar') || run.driverId === a.id) return;
    if (run.routeId) { const [r] = await this.db.select({ k: deliveryRoutes.kind, u: deliveryRoutes.userIds }).from(deliveryRoutes).where(eq(deliveryRoutes.id, run.routeId)); if (r?.k === 'REPARTO' && (r.u ?? []).includes(a.id)) return; }
    throw new ForbiddenException('Ese reparto no está asignado a vos');
  }

  async stops(runId: string) {
    const rows = await this.db.select({ s: runStops, customer: customers.tradeName, address: customers.address, lat: customers.lat, lng: customers.lng, phone: customers.phone, saleNumber: sales.number, saleTotal: sales.total, saleStatus: sales.status, paymentTerm: sales.paymentTerm, saleDeliveryDate: sales.deliveryDate, orderLat: sales.geoLat, orderLng: sales.geoLng })
      .from(runStops).innerJoin(customers, eq(customers.id, runStops.customerId)).leftJoin(sales, eq(sales.id, runStops.saleId)).where(eq(runStops.runId, runId)).orderBy(runStops.seq);
    const [run] = await this.db.select({ r: deliveryRuns, kind: deliveryRoutes.kind }).from(deliveryRuns).innerJoin(deliveryRoutes, eq(deliveryRoutes.id, deliveryRuns.routeId)).where(eq(deliveryRuns.id, runId));
    // Preventa: "con pedido" = el preventista cargó un pedido a ese cliente en el día de la jornada.
    let taken = new Map<string, { n: number; total: string }>();
    if (run?.kind === 'PREVENTA' && run.r.driverId && rows.length) taken = await this.ordersTaken(run.r.driverId, run.r.date, rows.map((x) => x.s.customerId));
    return rows.map((r) => { const t = taken.get(r.s.customerId); const hasOrder = run?.kind === 'PREVENTA' ? !!t : !!r.s.saleId;
      return { ...r.s, customer: r.customer, address: r.address, lat: r.lat, lng: r.lng, orderLat: r.orderLat, orderLng: r.orderLng, phone: r.phone, saleNumber: r.saleNumber, saleTotal: r.saleTotal, saleStatus: r.saleStatus, paymentTerm: r.paymentTerm, saleDeliveryDate: r.saleDeliveryDate, required: run?.kind === 'PREVENTA' ? true : !!r.s.saleId && !!r.saleDeliveryDate && r.saleDeliveryDate <= (run?.r.date ?? ''), hasOrder, orderCount: run?.kind === 'PREVENTA' ? (t?.n ?? 0) : r.s.saleId ? 1 : 0, orderTotal: run?.kind === 'PREVENTA' ? (t?.total ?? '0') : (r.saleTotal ?? '0') }; });
  }
  /** Pedidos que cargó un preventista a esos clientes en una fecha (hora argentina). */
  async ordersTaken(userId: string, date: string, customerIds: string[]) {
    const out = new Map<string, { n: number; total: string }>(); if (!customerIds.length) return out;
    const ids = sql.join(customerIds.map((i) => sql`${i}::uuid`), sql`, `);
    const rows = ((await this.db.execute(sql`select customer_id, count(*)::int as n, sum(total)::text as total from sales where created_by_id = ${userId}::uuid and status <> 'ANULADA' and to_char(created_at at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') = ${date} and customer_id in (${ids}) group by customer_id`)) as any).rows ?? [];
    for (const r of rows as any[]) out.set(r.customer_id, { n: r.n, total: r.total }); return out;
  }
  /** Usuarios de la ruta (varios); si no hay lista, el habitual de antes. */
  routeUsers(r: { userIds: string[] | null; defaultUserId: string | null }) { return r.userIds?.length ? r.userIds : r.defaultUserId ? [r.defaultUserId] : []; }
  async checkUsers(a: Actor, ids: string[]) { if (!ids.length) return; const f = await this.db.select({ id: users.id }).from(users).where(and(eq(users.companyId, a.companyId), inArray(users.id, ids))); if (f.length !== new Set(ids).size) throw new NotFoundException('Alguno de los usuarios elegidos no existe'); }
  async route(a: Actor, id: string) { const [r] = await this.db.select().from(deliveryRoutes).where(and(eq(deliveryRoutes.id, id), eq(deliveryRoutes.companyId, a.companyId))); if (!r) throw new NotFoundException('Ruta inexistente'); return r; }
  /** Clientes fijos de la ruta: los cargados en la ruta semanal más los que tenían la ruta en su ficha (modo anterior). */
  async members(companyId: string, routeId: string) {
    const rows = ((await this.db.execute(sql`select c.id, c.code, c.trade_name as name, c.address, c.phone, c.lat, c.lng, c.active, coalesce(rc.position, 9999) as pos from customers c left join route_customers rc on rc.customer_id = c.id and rc.route_id = ${routeId}::uuid where c.company_id = ${companyId}::uuid and c.active and (rc.route_id is not null or c.delivery_route_id = ${routeId}::uuid) order by pos, c.trade_name`)) as any).rows ?? [];
    return rows as { id: string; code: string; name: string; address: string | null; phone: string | null; lat: string | null; lng: string | null; pos: number }[];
  }
  /** Ventas pendientes de entrega (con fecha de entrega vencida o de hoy) de esos clientes que todavía no están en ningún reparto vigente. */
  private async pendingSales(customerIds: string[], date: string) {
    if (!customerIds.length) return new Map<string, string[]>();
    const taken = await this.db.select({ id: runStops.saleId }).from(runStops).where(inArray(runStops.status, ['PENDIENTE', 'ENTREGADA', 'PARCIAL']));
    const takenIds = new Set(taken.map((t) => t.id).filter(Boolean) as string[]);
    const rows = await this.db.select({ id: sales.id, customerId: sales.customerId, d: sales.deliveryDate }).from(sales).where(and(inArray(sales.customerId, customerIds), inArray(sales.status, ['CONFIRMADA', 'PREPARADA', 'DESPACHADA']))).orderBy(sales.createdAt);
    // los que el repartidor no pudo entregar hoy (o después) no se vuelven a enganchar solos en esa misma jornada: quedan pendientes para la próxima
    const failed = ((await this.db.execute(sql`select distinct rs.sale_id from run_stops rs join delivery_runs dr on dr.id = rs.run_id where rs.status = 'NO_ENTREGADA' and rs.sale_id is not null and dr.date >= ${date}`)) as any).rows ?? [];
    const failedIds = new Set((failed as any[]).map((f) => f.sale_id as string)); const horizon = nextDay(date); // un pedido para mañana también aparece, por si se lo quiere llevar antes
    const m = new Map<string, string[]>(); for (const r of rows) { if (!r.d || r.d > horizon || takenIds.has(r.id) || failedIds.has(r.id)) continue; m.set(r.customerId, [...(m.get(r.customerId) ?? []), r.id]); } return m;
  }
  /** Arma la jornada de una ruta para una fecha a partir de sus clientes fijos (con o sin pedido). */
  private async buildRun(a: Actor, route: typeof deliveryRoutes.$inferSelect, date: string, driverId?: string | null) {
    const mem = await this.members(a.companyId, route.id); const pend = route.kind === 'REPARTO' ? await this.pendingSales(mem.map((m) => m.id), date) : new Map<string, string[]>();
    return this.db.transaction(async (tx) => {
      const [r] = await tx.insert(deliveryRuns).values({ companyId: a.companyId, routeId: route.id, date, driverId: driverId ?? this.routeUsers(route)[0] ?? null }).returning();
      let seq = 1; for (const m of mem) { const ss = pend.get(m.id) ?? []; if (!ss.length) await tx.insert(runStops).values({ runId: r.id, customerId: m.id, saleId: null, seq: seq++ }); else for (const sid of ss) await tx.insert(runStops).values({ runId: r.id, customerId: m.id, saleId: sid, seq: seq++ }); }
      await this.audit.log(tx, a, { action: 'REPARTO_CREAR', entity: 'delivery_run', entityId: r.id, after: { date, stops: seq - 1, kind: route.kind } });
      return { ...r, stops: seq - 1 };
    });
  }
  async createRun(a: Actor, b: RunDto) {
    const route = await this.route(a, b.routeId);
    if (b.driverId) { const [d] = await this.db.select().from(users).where(and(eq(users.id, b.driverId), eq(users.companyId, a.companyId))); if (!d) throw new NotFoundException('Usuario inexistente'); }
    const dups = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.routeId, b.routeId), eq(deliveryRuns.date, b.date))); if (route.kind === 'REPARTO' ? dups.length : dups.some((d) => (d.driverId ?? '') === (b.driverId ?? ''))) throw new ConflictException('Ya existe una jornada para esa ruta y fecha');
    return this.buildRun(a, route, b.date, b.driverId);
  }
  /** Pone al día una jornada que todavía no terminó: suma clientes nuevos de la ruta, saca los que ya no están (si no tienen nada pendiente) y engancha los pedidos que entraron después. */
  async refreshRun(a: Actor, runId: string) {
    const run = await this.run(a, runId); if (run.status === 'CERRADA') return { added: 0, removed: 0, attached: 0 };
    const route = await this.route(a, run.routeId); const mem = await this.members(a.companyId, route.id); const memIds = new Set(mem.map((m) => m.id));
    const stops = await this.db.select().from(runStops).where(eq(runStops.runId, runId)).orderBy(runStops.seq);
    const pend = route.kind === 'REPARTO' ? await this.pendingSales(mem.map((m) => m.id), run.date) : new Map<string, string[]>();
    let added = 0, removed = 0, attached = 0;
    await this.db.transaction(async (tx) => {
      for (const st of stops) if (!memIds.has(st.customerId) && st.status === 'PENDIENTE' && !st.saleId && !st.note?.startsWith('Extra')) { await tx.delete(runStops).where(eq(runStops.id, st.id)); removed++; }
      const live = stops.filter((x) => !(!memIds.has(x.customerId) && x.status === 'PENDIENTE' && !x.saleId && !x.note?.startsWith('Extra'))); let seq = Math.max(0, ...stops.map((x) => x.seq));
      for (const m of mem) {
        const mine = live.filter((x) => x.customerId === m.id); const sIds = pend.get(m.id) ?? [];
        if (!mine.length) { added++; if (!sIds.length) await tx.insert(runStops).values({ runId, customerId: m.id, saleId: null, seq: ++seq }); else for (const sid of sIds) await tx.insert(runStops).values({ runId, customerId: m.id, saleId: sid, seq: ++seq }); continue; }
        const empty = mine.filter((x) => !x.saleId && x.status === 'PENDIENTE');
        for (const sid of sIds) { const slot = empty.shift(); if (slot) { await tx.update(runStops).set({ saleId: sid }).where(eq(runStops.id, slot.id)); attached++; } else { await tx.insert(runStops).values({ runId, customerId: m.id, saleId: sid, seq: ++seq }); attached++; } }
      }
    });
    return { added, removed, attached };
  }
  /** Genera (o pone al día) las jornadas de todas las rutas que tocan ese día de la semana. Se puede llamar las veces que haga falta. */
  async ensureDay(a: Actor, date: string) {
    const wd = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
    const routes = (await this.db.select().from(deliveryRoutes).where(and(eq(deliveryRoutes.companyId, a.companyId), eq(deliveryRoutes.active, true)))).filter((r) => dias(r).includes(wd));
    let created = 0, refreshed = 0;
    for (const r of routes) {
      const exs = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.routeId, r.id), eq(deliveryRuns.date, date)));
      const us = this.routeUsers(r);
      // Preventa: una jornada por cada preventista de la ruta. Reparto: una sola jornada que pueden operar todos los choferes de la ruta.
      const wanted: (string | null)[] = r.kind === 'PREVENTA' ? (us.length ? us : [null]) : [us[0] ?? null];
      for (const u of wanted) {
        const ex = r.kind === 'PREVENTA' ? exs.find((x) => (x.driverId ?? null) === u) : exs[0];
        if (!ex) { try { await this.buildRun(a, r, date, u); created++; } catch (e: any) { if (!(e?.code === '23505' || String(e?.message).includes('runs_route_date'))) throw e; } }
        else if (ex.status !== 'CERRADA') { await this.refreshRun(a, ex.id); refreshed++; }
      }
    }
    return { date, routes: routes.length, created, refreshed };
  }
  /** Tras cambiar los clientes de una ruta, las jornadas de hoy en adelante que no terminaron se ajustan solas. */
  private async touchUpcoming(a: Actor, routeId: string) {
    const rs = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.routeId, routeId), sql`${deliveryRuns.date} >= ${todayAR()}`, inArray(deliveryRuns.status, ['PLANIFICADA', 'EN_CURSO'])));
    for (const r of rs) await this.refreshRun(a, r.id);
  }
  async addMembers(a: Actor, routeId: string, ids: string[]) {
    const route = await this.route(a, routeId); const cs = await this.db.select({ id: customers.id }).from(customers).where(and(eq(customers.companyId, a.companyId), inArray(customers.id, ids.length ? ids : [NIL])));
    if (cs.length !== new Set(ids).size) throw new NotFoundException('Algún cliente no existe');
    const [m] = await this.db.select({ n: sql<number>`coalesce(max(${routeCustomers.position}),0)::int` }).from(routeCustomers).where(eq(routeCustomers.routeId, routeId)); let pos = m.n;
    for (const c of cs) await this.db.insert(routeCustomers).values({ routeId, customerId: c.id, position: ++pos }).onConflictDoNothing();
    await this.audit.log(this.db, a, { action: 'RUTA_CLIENTES_SUMAR', entity: 'delivery_route', entityId: routeId, after: { customerIds: ids } }); await this.touchUpcoming(a, route.id); return { ok: true };
  }
  async removeMember(a: Actor, routeId: string, customerId: string) {
    await this.route(a, routeId);
    await this.db.delete(routeCustomers).where(and(eq(routeCustomers.routeId, routeId), eq(routeCustomers.customerId, customerId)));
    await this.db.update(customers).set({ deliveryRouteId: null }).where(and(eq(customers.id, customerId), eq(customers.deliveryRouteId, routeId))); // modo anterior
    await this.audit.log(this.db, a, { action: 'RUTA_CLIENTES_SACAR', entity: 'delivery_route', entityId: routeId, after: { customerId } }); await this.touchUpcoming(a, routeId); return { ok: true };
  }
  async reorderMembers(a: Actor, routeId: string, ids: string[]) {
    await this.route(a, routeId); let pos = 1;
    for (const id of ids) { await this.db.insert(routeCustomers).values({ routeId, customerId: id, position: pos }).onConflictDoUpdate({ target: [routeCustomers.routeId, routeCustomers.customerId], set: { position: pos } }); pos++; }
    await this.touchUpcoming(a, routeId); return { ok: true };
  }
  /** Clientes de la ruta con su estado de pedido para una fecha (para ver de un vistazo quién tiene pedido y quién no). */
  async routeCustomers(a: Actor, routeId: string, date: string) {
    const route = await this.route(a, routeId); const mem = await this.members(a.companyId, routeId); let pend = new Map<string, string[]>(); let taken = new Map<string, { n: number; total: string }>();
    if (route.kind === 'REPARTO') {
      pend = await this.pendingSales(mem.map((m) => m.id), date); // los pedidos que ya están enganchados en la jornada de ese día también cuentan
      const [run] = await this.db.select({ id: deliveryRuns.id }).from(deliveryRuns).where(and(eq(deliveryRuns.routeId, routeId), eq(deliveryRuns.date, date)));
      if (run) for (const st of await this.db.select().from(runStops).where(and(eq(runStops.runId, run.id), isNotNull(runStops.saleId)))) pend.set(st.customerId, [...(pend.get(st.customerId) ?? []), st.saleId!]);
    } else { for (const u of this.routeUsers(route)) for (const [k, v] of await this.ordersTaken(u, date, mem.map((m) => m.id))) { const o = taken.get(k); taken.set(k, o ? { n: o.n + v.n, total: String(Number(o.total) + Number(v.total)) } : v); } }
    return mem.map((m) => ({ ...m, hasOrder: route.kind === 'REPARTO' ? (pend.get(m.id)?.length ?? 0) > 0 : !!taken.get(m.id), orders: route.kind === 'REPARTO' ? (pend.get(m.id)?.length ?? 0) : (taken.get(m.id)?.n ?? 0) }));
  }
  /** Pedidos confirmados que todavía no están en ninguna parada vigente (incluye los que no se pudieron entregar), para sumarlos a un reparto aunque no sean de la zona. */
  /** Pedidos levantados que todavía no están en ningún reparto. El administrador ve todos; el chofer ve los de los preventistas que lo tienen asignado, los propios y los de clientes de sus rutas. */
  async pendingDeliveries(a: Actor) {
    let scope = sql``;
    if (!can(a, 'logistica.gestionar')) {
      const ids = await routeCustomerIds(this.db, a);
      scope = sql`and (s.created_by_id = ${a.id}::uuid or s.created_by_id in (select id from users where ${a.id}::uuid = any(driver_ids))${ids.length ? sql` or s.customer_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})` : sql``})`;
    }
    const rows = ((await this.db.execute(sql`select s.id, s.number, s.total::text as total, s.delivery_date as "deliveryDate", s.status, s.origin, s.geo_lat::float as lat, s.geo_lng::float as lng, c.id as "customerId", c.trade_name as customer, c.address, u.full_name as seller,
      exists (select 1 from run_stops x where x.sale_id = s.id and x.status = 'NO_ENTREGADA') as retry
      from sales s join customers c on c.id = s.customer_id left join users u on u.id = s.created_by_id
      where c.company_id = ${a.companyId}::uuid and s.status in ('CONFIRMADA','PREPARADA','DESPACHADA')
      and not exists (select 1 from run_stops y where y.sale_id = s.id and y.status in ('PENDIENTE','ENTREGADA','PARCIAL'))
      ${scope}
      order by retry desc, s.delivery_date nulls last, s.created_at limit 200`)) as any).rows ?? [];
    return rows;
  }
  /** Próxima fecha (desde `from`) en que la ruta sale según sus días fijos; si no tiene días, la misma fecha. */
  nextRouteDate(r: { weekdays?: number[] | null; weekday?: number | null }, from: string) {
    const ds = dias(r); if (!ds.length) return from;
    for (let i = 0; i < 8; i++) { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i); if (ds.includes(d.getUTCDay() || 7)) return d.toISOString().slice(0, 10); }
    return from;
  }
  /** Suma un pedido pendiente a una RUTA (no a una jornada): usa la jornada de esa ruta en la próxima fecha en que sale, y la crea si todavía no existe. */
  async assignToRoute(a: Actor, saleId: string, b: { routeId: string; date?: string; addToRoute?: boolean }) {
    const route = await this.route(a, b.routeId); if (route.kind !== 'REPARTO') throw new ConflictException('Elegí una ruta de reparto');
    const [s] = await this.db.select().from(sales).where(eq(sales.id, saleId)); if (!s) throw new NotFoundException('Venta inexistente');
    const [c] = await this.db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, s.customerId), eq(customers.companyId, a.companyId))); if (!c) throw new NotFoundException('Venta inexistente');
    const hoy = todayAR(); const desde = s.deliveryDate && s.deliveryDate > hoy ? s.deliveryDate : hoy; const date = b.date ?? this.nextRouteDate(route, desde);
    if (date < hoy) throw new ConflictException('La fecha ya pasó');
    if (b.addToRoute) { const [p] = await this.db.select({ n: sql<number>`coalesce(max(${routeCustomers.position}),0)::int` }).from(routeCustomers).where(eq(routeCustomers.routeId, route.id)); await this.db.insert(routeCustomers).values({ routeId: route.id, customerId: c.id, position: p.n + 1 }).onConflictDoNothing(); }
    let [run] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.routeId, route.id), eq(deliveryRuns.date, date)));
    if (!run) { try { await this.buildRun(a, route, date); } catch (e: any) { if (!(e?.code === '23505' || String(e?.message).includes('runs_route_date'))) throw e; } [run] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.routeId, route.id), eq(deliveryRuns.date, date))); }
    if (!run) throw new ConflictException('No se pudo armar la jornada');
    if (run.status === 'CERRADA') throw new ConflictException('La jornada de esa fecha ya está cerrada: elegí otra fecha');
    const [ex] = await this.db.select().from(runStops).where(and(eq(runStops.saleId, saleId), eq(runStops.runId, run.id), inArray(runStops.status, ['PENDIENTE', 'PARCIAL', 'ENTREGADA'])));
    if (!ex) await this.addStop(a, run.id, saleId);
    await this.audit.log(this.db, a, { action: 'PEDIDO_A_RUTA', entity: 'sale', entityId: saleId, after: { routeId: route.id, date, runId: run.id } });
    return { runId: run.id, date, route: route.name };
  }
  async addStop(a: Actor, runId: string, saleId: string) {
    const run = await this.run(a, runId); await this.assertDriverOrManager(a, run); if (run.status === 'CERRADA') throw new ConflictException('El reparto está cerrado');
    const [s] = await this.db.select().from(sales).where(eq(sales.id, saleId)); if (!s) throw new NotFoundException('Venta inexistente');
    if (!['CONFIRMADA', 'PREPARADA', 'DESPACHADA'].includes(s.status)) throw new ConflictException('La venta no está pendiente de entrega');
    const [ex] = await this.db.select().from(runStops).where(and(eq(runStops.saleId, saleId), inArray(runStops.status, ['PENDIENTE', 'PARCIAL', 'ENTREGADA']))); if (ex) throw new ConflictException('La venta ya está en un reparto');
    const [m] = await this.db.select({ n: sql<number>`coalesce(max(${runStops.seq}),0)::int` }).from(runStops).where(eq(runStops.runId, runId));
    const [st] = await this.db.insert(runStops).values({ runId, customerId: s.customerId, saleId, seq: m.n + 1, note: 'Pedido pendiente sumado al reparto' }).returning();
    if (run.status === 'EN_CURSO') await this.db.update(sales).set({ status: 'DESPACHADA' }).where(and(eq(sales.id, saleId), inArray(sales.status, ['CONFIRMADA', 'PREPARADA'])));
    return st;
  }
  /** La persona que hace la jornada (o quien gestiona) elige el orden de las paradas que le faltan. Las ya hechas conservan su lugar. */
  async setOrder(a: Actor, runId: string, ids: string[]) {
    const run = await this.run(a, runId); await this.assertDriverOrManager(a, run); if (run.status === 'CERRADA') throw new ConflictException('La jornada está cerrada');
    const all = await this.db.select().from(runStops).where(eq(runStops.runId, runId)).orderBy(runStops.seq); const pend = all.filter((s) => s.status === 'PENDIENTE'); const pendIds = new Set(pend.map((s) => s.id));
    const chosen = [...new Set(ids)].filter((i) => pendIds.has(i)); const rest = pend.map((s) => s.id).filter((i) => !chosen.includes(i));
    await this.applyOrder(runId, [...chosen, ...rest]); await this.audit.log(this.db, a, { action: 'JORNADA_ORDEN', entity: 'delivery_run', entityId: runId, after: { stops: chosen.length } });
    return { ok: true, order: [...chosen, ...rest] };
  }
  /** Orden "de costumbre": cómo se recorrió esta ruta en las últimas jornadas cerradas. Es solo una sugerencia; los que no tienen historia mantienen su lugar. */
  async habitOrder(a: Actor, runId: string) {
    const run = await this.run(a, runId); await this.assertDriverOrManager(a, run);
    const past = await this.db.select({ id: deliveryRuns.id }).from(deliveryRuns).where(and(eq(deliveryRuns.routeId, run.routeId), eq(deliveryRuns.status, 'CERRADA'))).orderBy(desc(deliveryRuns.date)).limit(5);
    const cur = (await this.db.select().from(runStops).where(eq(runStops.runId, runId)).orderBy(runStops.seq)).filter((s) => s.status === 'PENDIENTE');
    if (past.length < 2 || cur.length < 2) return { changed: false, order: cur.map((s) => s.id), basedOn: past.length };
    const rank = new Map<string, number[]>();
    for (const r of past) { const done = (await this.db.select().from(runStops).where(and(eq(runStops.runId, r.id), isNotNull(runStops.doneAt)))).sort((x, y) => +new Date(x.doneAt!) - +new Date(y.doneAt!)); done.forEach((s, i) => rank.set(s.customerId, [...(rank.get(s.customerId) ?? []), done.length > 1 ? i / (done.length - 1) : 0])); }
    const avg = (c: string, fallback: number) => { const v = rank.get(c); return v?.length ? v.reduce((t, x) => t + x, 0) / v.length : fallback; };
    const keyed = cur.map((s, i) => ({ id: s.id, k: avg(s.customerId, i / (cur.length - 1)), i })); keyed.sort((x, y) => x.k - y.k || x.i - y.i);
    const order = keyed.map((x) => x.id); return { changed: order.some((id, i) => id !== cur[i].id), order, basedOn: past.length };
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
    const run = await this.run(a, runId); await this.assertDriverOrManager(a, run); if (run.status !== 'EN_CURSO') throw new ConflictException('El reparto no está en curso');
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

  /** Parada resuelta por el chofer (en línea o desde la bandeja sin conexión). Idempotente. Guarda el movimiento con el lugar donde ocurrió. */
  async stop(a: Actor, b: StopUpdateDto) {
    if (b.clientRequestId) { const [d] = await this.db.select().from(runStops).where(eq(runStops.clientRequestId, b.clientRequestId)); if (d) return { ...d, duplicate: true }; }
    const [st] = await this.db.select().from(runStops).where(eq(runStops.id, b.stopId)); if (!st) throw new NotFoundException('Parada inexistente');
    const run = await this.run(a, st.runId); await this.assertDriverOrManager(a, run); if (run.status === 'CERRADA') throw new ConflictException('El reparto está cerrado');
    if (st.status !== 'PENDIENTE') throw new ConflictException('Esa parada ya fue resuelta');
    let paymentId: string | null = null; const collect = b.collect && Number(b.collect) > 0 ? b.collect : null; const method = b.collectMethod ?? 'EFECTIVO';
    if (st.saleId && b.status !== 'NO_ENTREGADA') {
      const sl = await this.sales.get(a, st.saleId);
      const lines = b.status === 'ENTREGADA' && !b.lines ? sl.lines.map((l: any) => ({ lineId: l.id, delivered: l.quantityRequested })) : b.lines;
      if (!lines) throw new BadRequestException('Indicá lo entregado en cada producto');
      await this.sales.deliver(a, st.saleId, { lines });
    }
    if (collect) { const p = await this.acc.collect(a, { customerId: st.customerId, amount: collect, method, clientRequestId: b.clientRequestId ? `${b.clientRequestId}-cobro` : undefined, note: st.saleId ? 'Cobro en entrega' : 'Cobro en visita de reparto', noSession: true }); paymentId = p.id; }
    const [u] = await this.db.update(runStops).set({ status: b.status, doneAt: new Date(), arrivedAt: st.arrivedAt ?? new Date(), note: b.note, clientRequestId: b.clientRequestId }).where(eq(runStops.id, st.id)).returning();
    const geo: Geo = { lat: b.lat, lng: b.lng, accuracy: b.accuracy ? Number(b.accuracy) : null }; const rid = b.clientRequestId;
    await this.track.record(this.db, a, { runId: run.id, kind: b.status === 'ENTREGADA' ? 'ENTREGA' : b.status === 'PARCIAL' ? 'ENTREGA_PARCIAL' : 'NO_ENTREGA', customerId: st.customerId, saleId: st.saleId, stopId: st.id, note: b.note, ...geo as any, clientRequestId: rid ? `${rid}-ev` : null });
    if (st.saleId && b.status === 'NO_ENTREGADA') await this.db.update(sales).set({ status: 'CONFIRMADA' }).where(and(eq(sales.id, st.saleId), eq(sales.status, 'DESPACHADA')));
    if (paymentId) await this.track.record(this.db, a, { runId: run.id, kind: 'COBRO', customerId: st.customerId, saleId: st.saleId, stopId: st.id, paymentId, amount: collect, method, ...geo as any, clientRequestId: rid ? `${rid}-evc` : null });
    return { ...u, paymentId };
  }
  /** Visita de preventa resuelta (hizo pedido, no pidió, cerrado, ausente). Queda en el historial de visitas y en el mapa. */
  async visitStop(a: Actor, b: VisitStopDto) {
    if (b.clientRequestId) { const [d] = await this.db.select().from(runStops).where(eq(runStops.clientRequestId, b.clientRequestId)); if (d) return { ...d, duplicate: true }; }
    const [st] = await this.db.select().from(runStops).where(eq(runStops.id, b.stopId)); if (!st) throw new NotFoundException('Parada inexistente');
    const run = await this.run(a, st.runId); await this.assertDriverOrManager(a, run); if (run.status === 'CERRADA') throw new ConflictException('La jornada está cerrada');
    if (st.status !== 'PENDIENTE') throw new ConflictException('Ese cliente ya fue visitado en esta jornada');
    const g: Geo = { lat: b.lat, lng: b.lng, accuracy: b.accuracy ? Number(b.accuracy) : null }; const rid = b.clientRequestId;
    const [u] = await this.db.transaction(async (tx) => {
      await tx.insert(visits).values({ companyId: a.companyId, customerId: st.customerId, userId: a.id, result: b.result, note: b.note, lat: b.lat ?? null, lng: b.lng ?? null, clientRequestId: rid ? `${rid}-v` : undefined });
      return tx.update(runStops).set({ status: b.result, doneAt: new Date(), arrivedAt: st.arrivedAt ?? new Date(), note: b.note, clientRequestId: rid }).where(eq(runStops.id, st.id)).returning();
    });
    await this.track.record(this.db, a, { runId: run.id, kind: 'VISITA', customerId: st.customerId, stopId: st.id, result: b.result, note: b.note, ...g as any, clientRequestId: rid ? `${rid}-ev` : null });
    return u;
  }
  /** Cliente que no es fijo de la ruta (nuevo, o pedido puntual): se suma a la jornada de hoy y, si se quiere, queda fijo para los próximos días. */
  async extraStop(a: Actor, runId: string, b: ExtraStopDto) {
    const run = await this.run(a, runId); await this.assertDriverOrManager(a, run); if (run.status === 'CERRADA') throw new ConflictException('La jornada está cerrada');
    const [c] = await this.db.select().from(customers).where(and(eq(customers.id, b.customerId), eq(customers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cliente inexistente');
    const [ex] = await this.db.select().from(runStops).where(and(eq(runStops.runId, runId), eq(runStops.customerId, c.id))); if (ex) throw new ConflictException('Ese cliente ya está en la jornada');
    const [m] = await this.db.select({ n: sql<number>`coalesce(max(${runStops.seq}),0)::int` }).from(runStops).where(eq(runStops.runId, runId));
    const [st] = await this.db.insert(runStops).values({ runId, customerId: c.id, seq: m.n + 1, note: 'Extra: agregado en el día' }).returning();
    if (b.addToRoute) { const [p] = await this.db.select({ n: sql<number>`coalesce(max(${routeCustomers.position}),0)::int` }).from(routeCustomers).where(eq(routeCustomers.routeId, run.routeId)); await this.db.insert(routeCustomers).values({ routeId: run.routeId, customerId: c.id, position: p.n + 1 }).onConflictDoNothing(); }
    await this.audit.log(this.db, a, { action: 'RUTA_CLIENTE_EXTRA', entity: 'delivery_run', entityId: runId, after: { customerId: c.id, addToRoute: !!b.addToRoute } }); return st;
  }
  /** Jornada en curso de esta persona hoy (para asociarle los movimientos sueltos). */
  async activeRunId(a: Actor) { const [r] = await this.db.select({ id: deliveryRuns.id }).from(deliveryRuns).where(and(eq(deliveryRuns.companyId, a.companyId), eq(deliveryRuns.status, 'EN_CURSO'), sql`(${deliveryRuns.driverId} = ${a.id}::uuid or ${deliveryRuns.routeId} in (select id from delivery_routes where kind = 'REPARTO' and ${a.id}::uuid = any(user_ids)))`)).orderBy(desc(deliveryRuns.date)).limit(1); return r?.id ?? null; }
  private async canWorkRun(a: Actor, run: { driverId: string | null; routeId?: string }) {
    if (can(a, 'logistica.gestionar')) return true; if (!(can(a, 'logistica.repartir') || can(a, 'visitas.registrar'))) return false;
    try { await this.assertDriverOrManager(a, run); return true; } catch { return false; }
  }
  async startRun(a: Actor, id: string, g: Geo) {
    const r = await this.run(a, id); if (!(await this.canWorkRun(a, r))) throw new ForbiddenException('Esa jornada no está asignada a vos'); if (r.status !== 'PLANIFICADA') throw new ConflictException('La jornada ya fue iniciada');
    const route = await this.route(a, r.routeId); const stops = await this.stops(id); await this.db.update(deliveryRuns).set({ status: 'EN_CURSO', startedAt: new Date() }).where(eq(deliveryRuns.id, id));
    const sIds = stops.map((s) => s.saleId).filter(Boolean) as string[]; if (route.kind === 'REPARTO' && sIds.length) await this.db.update(sales).set({ status: 'DESPACHADA' }).where(and(inArray(sales.id, sIds), inArray(sales.status, ['CONFIRMADA', 'PREPARADA'])));
    await this.track.record(this.db, a, { runId: id, kind: 'INICIO', ...g as any }); return { id, status: 'EN_CURSO' };
  }
  async closeRun(a: Actor, id: string, g: Geo) {
    const r = await this.run(a, id); if (!(await this.canWorkRun(a, r))) throw new ForbiddenException('Esa jornada no está asignada a vos'); if (r.status === 'CERRADA') throw new ConflictException('La jornada ya está cerrada');
    const all = (await this.stops(id)).filter((s) => s.status === 'PENDIENTE'); const pend = all.filter((s) => s.required); if (pend.length) throw new ConflictException(`Quedan ${pend.length} paradas sin resolver`);
    // lo que no era obligatorio (clientes sin pedido, pedidos para mañana) queda omitido y los pedidos vuelven a estar disponibles
    for (const o of all) await this.db.update(runStops).set({ status: 'OMITIDA' }).where(eq(runStops.id, o.id));
    const sIds = all.map((o) => o.saleId).filter(Boolean) as string[]; if (sIds.length) await this.db.update(sales).set({ status: 'CONFIRMADA' }).where(and(inArray(sales.id, sIds), eq(sales.status, 'DESPACHADA')));
    await this.db.update(deliveryRuns).set({ status: 'CERRADA', closedAt: new Date() }).where(eq(deliveryRuns.id, id)); await this.track.record(this.db, a, { runId: id, kind: 'CIERRE', ...g as any }); return { id, status: 'CERRADA' };
  }
  /** Lo que el sistema dice que el repartidor tiene que entregar: cobros vigentes registrados en la jornada, por medio de pago. */
  async settlement(a: Actor, runId: string) {
    const run = await this.run(a, runId);
    const rows = await this.db.select({ e: fieldEvents, customer: customers.tradeName, pStatus: payments.status }).from(fieldEvents).leftJoin(customers, eq(customers.id, fieldEvents.customerId)).leftJoin(payments, eq(payments.id, fieldEvents.paymentId)).where(and(eq(fieldEvents.runId, runId), eq(fieldEvents.kind, 'COBRO'))).orderBy(fieldEvents.at);
    const live = rows.filter((x) => x.pStatus === 'VIGENTE'); const sum = (m: string) => live.filter((x) => (x.e.method ?? 'EFECTIVO') === m).reduce((t, x) => t.plus(x.e.amount ?? 0), new Decimal(0));
    const expected = { cash: sum('EFECTIVO').toFixed(2), transfer: sum('TRANSFERENCIA').toFixed(2), other: sum('OTRO').toFixed(2) };
    const stops = await this.stops(runId); const [rec] = await this.db.select().from(runSettlements).where(eq(runSettlements.runId, runId));
    const driver = run.driverId ? (await this.db.select({ n: users.fullName }).from(users).where(eq(users.id, run.driverId)))[0]?.n ?? null : null;
    return { run: { id: run.id, date: run.date, status: run.status, driver }, expected, collections: rows.map((x) => ({ at: x.e.at, customer: x.customer, amount: x.e.amount, method: x.e.method, lat: x.e.lat, lng: x.e.lng, cancelled: x.pStatus !== 'VIGENTE' })),
      stops: { total: stops.length, delivered: stops.filter((s) => s.status === 'ENTREGADA').length, partial: stops.filter((s) => s.status === 'PARCIAL').length, notDelivered: stops.filter((s) => s.status === 'NO_ENTREGADA').length, pending: stops.filter((s) => s.status === 'PENDIENTE').length }, settlement: rec ?? null };
  }
  async settle(a: Actor, runId: string, b: SettleDto) {
    const run = await this.run(a, runId); if (run.status === 'PLANIFICADA') throw new ConflictException('La jornada todavía no empezó');
    const info = await this.settlement(a, runId); const counted = new Decimal(b.countedCash), other = new Decimal(b.countedOther ?? 0); if (counted.lt(0) || other.lt(0)) throw new BadRequestException('Los importes no pueden ser negativos');
    const diff = counted.plus(other).minus(info.expected.cash).minus(info.expected.other);
    const vals = { expectedCash: info.expected.cash, expectedTransfer: info.expected.transfer, expectedOther: info.expected.other, countedCash: counted.toFixed(2), countedOther: other.toFixed(2), difference: diff.toFixed(2), note: b.note ?? null, settledById: a.id, settledAt: new Date() };
    await this.db.transaction(async (tx) => { await tx.insert(runSettlements).values({ runId, ...vals }).onConflictDoUpdate({ target: runSettlements.runId, set: vals }); await this.audit.log(tx, a, { action: 'RENDICION', entity: 'delivery_run', entityId: runId, after: { ...vals, settledAt: undefined } }); });
    return this.settlement(a, runId);
  }
  decision(a: Actor, p: { suggestionId: string; accept: boolean }) { return this.decide(a, p.suggestionId, !!p.accept); }
}

@Controller()
class LogisticsController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: LogisticsService, private readonly audit: AuditService) {}
  @Get('delivery-routes') @Requires('logistica.ver')
  async list(@CurrentActor() a: Actor) {
    const rows = await this.db.select({ r: deliveryRoutes, user: users.fullName, n: sql<number>`(select count(*)::int from route_customers rc where rc.route_id = ${deliveryRoutes.id})` }).from(deliveryRoutes).leftJoin(users, eq(users.id, deliveryRoutes.defaultUserId)).where(eq(deliveryRoutes.companyId, a.companyId)).orderBy(deliveryRoutes.weekday, deliveryRoutes.code);
    return rows.map((x) => ({ ...x.r, weekdays: dias(x.r), userIds: this.svc.routeUsers(x.r), defaultUser: x.user, customers: x.n }));
  }
  @Post('delivery-routes') @Requires('logistica.gestionar')
  async createRoute(@CurrentActor() a: Actor, @Body() b: RouteDto) {
    const uids = [...new Set(b.userIds ?? (b.defaultUserId ? [b.defaultUserId] : []))]; await this.svc.checkUsers(a, uids);
    try { const [r] = await this.db.insert(deliveryRoutes).values({ companyId: a.companyId, code: b.code.toUpperCase(), name: b.name, startTime: b.startTime ?? '07:00', kind: b.kind ?? 'REPARTO', ...(() => { const d = cleanDays(b.weekdays ?? (b.weekday ? [b.weekday] : [])); return { weekdays: d, weekday: d[0] ?? null }; })(), defaultUserId: uids[0] ?? null, userIds: uids.length ? uids : null }).returning(); await this.audit.log(this.db, a, { action: 'RUTA_CREAR', entity: 'delivery_route', entityId: r.id, after: b }); return r; }
    catch (e: any) { if (e?.code === '23505' || String(e?.message).includes('routes_company_code')) throw new ConflictException('Ya existe una ruta con ese código'); throw e; }
  }
  @Patch('delivery-routes/:id') @Requires('logistica.gestionar') async updateRoute(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: RouteEditDto) {
    await this.svc.route(a, id); const set: Partial<typeof deliveryRoutes.$inferInsert> = {};
    if (b.name) set.name = b.name; if (b.startTime) set.startTime = b.startTime; if (typeof b.active === 'boolean') set.active = b.active; if (b.kind) set.kind = b.kind;
    if (b.weekdays !== undefined || b.weekday !== undefined) { const raw = b.weekdays ?? (b.weekday ? [b.weekday] : []); if (Array.isArray(raw) && raw.some((x) => !(Number.isInteger(x) && x >= 1 && x <= 7))) throw new BadRequestException('Día de la semana inválido'); const d = cleanDays(raw); set.weekdays = d; set.weekday = d[0] ?? null; }
    if (b.userIds !== undefined || b.defaultUserId !== undefined) { const uids = [...new Set(b.userIds ?? (b.defaultUserId ? [b.defaultUserId] : []))]; await this.svc.checkUsers(a, uids); set.userIds = uids.length ? uids : null; set.defaultUserId = uids[0] ?? null; }
    if (!Object.keys(set).length) throw new BadRequestException('No hay nada para cambiar');
    const [r] = await this.db.update(deliveryRoutes).set(set).where(eq(deliveryRoutes.id, id)).returning(); await this.audit.log(this.db, a, { action: 'RUTA_EDITAR', entity: 'delivery_route', entityId: id, after: b }); return r;
  }
  @Get('delivery-routes/:id/customers') @Requires('logistica.ver') routeCustomers(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Query('date') date?: string) { return this.svc.routeCustomers(a, id, date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayAR()); }
  @Post('delivery-routes/:id/customers') @HttpCode(200) @Requires('logistica.gestionar') addCustomers(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: CustomerIdsDto) { return this.svc.addMembers(a, id, b.customerIds); }
  @Put('delivery-routes/:id/customers/order') @Requires('logistica.gestionar') reorder(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: CustomerIdsDto) { return this.svc.reorderMembers(a, id, b.customerIds); }
  @Delete('delivery-routes/:id/customers/:customerId') @Requires('logistica.gestionar') removeCustomer(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('customerId', ParseUUIDPipe) customerId: string) { return this.svc.removeMember(a, id, customerId); }
  @Post('runs') @Requires('logistica.gestionar') createRun(@CurrentActor() a: Actor, @Body() b: RunDto) { return this.svc.createRun(a, b); }
  @Post('runs/generate') @HttpCode(200) @Requires('logistica.gestionar') generate(@CurrentActor() a: Actor, @Body() b: DayDto) { return this.svc.ensureDay(a, b.date); }
  @Post('runs/:id/refresh') @HttpCode(200) @Requires('logistica.gestionar') refresh(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.refreshRun(a, id); }
  @Get('runs') @Requires('logistica.ver')
  async runs(@CurrentActor() a: Actor, @Query('date') date?: string, @Query('mine') mine?: string) {
    // Quien abre su jornada de hoy la encuentra armada aunque nadie la haya generado todavía.
    if (date === todayAR() && (mine === '1' || !can(a, 'logistica.gestionar'))) await this.svc.ensureDay(a, date);
    const c = [eq(deliveryRuns.companyId, a.companyId)]; if (date) c.push(eq(deliveryRuns.date, date)); if (mine === '1' || !can(a, 'logistica.gestionar')) c.push(sql`(${deliveryRuns.driverId} = ${a.id}::uuid or ${deliveryRuns.routeId} in (select id from delivery_routes where kind = 'REPARTO' and ${a.id}::uuid = any(user_ids)))`);
    const rows = await this.db.select({ r: deliveryRuns, route: deliveryRoutes.name, kind: deliveryRoutes.kind, driver: users.fullName, total: sql<number>`(select count(*)::int from run_stops where run_id = ${deliveryRuns.id})`, done: sql<number>`(select count(*)::int from run_stops where run_id = ${deliveryRuns.id} and status <> 'PENDIENTE')`, withSale: sql<number>`(select count(*)::int from run_stops where run_id = ${deliveryRuns.id} and sale_id is not null)`, settled: sql<boolean>`exists (select 1 from run_settlements where run_id = ${deliveryRuns.id})` })
      .from(deliveryRuns).innerJoin(deliveryRoutes, eq(deliveryRoutes.id, deliveryRuns.routeId)).leftJoin(users, eq(users.id, deliveryRuns.driverId)).where(and(...c)).orderBy(desc(deliveryRuns.date), deliveryRoutes.name).limit(100);
    return rows.map((x) => ({ ...x.r, route: x.route, kind: x.kind, driver: x.driver, stops: x.total, done: x.done, withSale: x.withSale, settled: x.settled }));
  }
  @Get('runs/:id') @Requires('logistica.ver') async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { const r = await this.svc.run(a, id); await this.svc.assertDriverOrManager(a, r); const [route] = await this.db.select().from(deliveryRoutes).where(eq(deliveryRoutes.id, r.routeId)); return { ...r, route: route.name, kind: route.kind, stops: await this.svc.stops(id), collected: (await this.svc.settlement(a, id)).expected }; }
  @Get('pending-deliveries') @Requires('logistica.ver') pendingDel(@CurrentActor() a: Actor) { return this.svc.pendingDeliveries(a); }
  @Post('pending-deliveries/:id/assign') @HttpCode(200) @Requires('logistica.gestionar') assignRoute(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: AssignRouteDto) { return this.svc.assignToRoute(a, id, b); }
  @Post('runs/:id/stops') @Requires('logistica.ver') addStop(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: AddStopDto) { return this.svc.addStop(a, id, b.saleId); }
  @Put('runs/:id/order') @Requires('logistica.ver') setOrder(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: OrderDto) { return this.svc.setOrder(a, id, b.stopIds); }
  @Get('runs/:id/habit-order') @Requires('logistica.ver') habit(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.habitOrder(a, id); }
  @Post('runs/:id/extra-stop') @HttpCode(200) @Requires('logistica.ver') extra(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ExtraStopDto) { return this.svc.extraStop(a, id, b); }
  @Post('runs/:id/plan') @HttpCode(200) @Requires('logistica.gestionar') plan(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.plan(a, id); }
  @Get('runs/:id/solve') @Requires('logistica.gestionar') async solve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { const r = await this.svc.solve(a, id); return { currentKm: r.currentKm, optimizedKm: r.optimizedKm, savedKm: r.savedKm, unlocated: r.unlocated, order: r.ordered.map((s) => s.id) }; }
  @Get('runs/:id/settlement') @Requires('logistica.gestionar') settlement(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.settlement(a, id); }
  @Post('runs/:id/settlement') @HttpCode(200) @Requires('logistica.gestionar') settle(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: SettleDto) { return this.svc.settle(a, id, b); }
  @Put('runs/:id/driver') @Requires('logistica.gestionar') async driver(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: { driverId?: string | null }) {
    const run = await this.svc.run(a, id); if (run.status === 'CERRADA') throw new ConflictException('La jornada ya está cerrada');
    if (b.driverId) { const [u] = await this.db.select({ id: users.id }).from(users).where(and(eq(users.id, b.driverId), eq(users.companyId, a.companyId))); if (!u) throw new NotFoundException('Usuario inexistente'); }
    let r: typeof deliveryRuns.$inferSelect; try { [r] = await this.db.update(deliveryRuns).set({ driverId: b.driverId || null }).where(eq(deliveryRuns.id, id)).returning(); } catch (e: any) { if (e?.code === '23505' || String(e?.message).includes('runs_route_date')) throw new ConflictException('Esa persona ya tiene una jornada de esta ruta para ese día'); throw e; } await this.audit.log(this.db, a, { action: 'JORNADA_ASIGNAR', entity: 'delivery_run', entityId: id, after: { driverId: b.driverId || null } }); return r;
  }
  @Post('runs/:id/start') @HttpCode(200) @Requires('logistica.ver') start(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() g: GeoDto) { return this.svc.startRun(a, id, g); }
  @Post('runs/:id/close') @HttpCode(200) @Requires('logistica.ver') close(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() g: GeoDto) { return this.svc.closeRun(a, id, g); }
  @Post('runs/stops/update') @HttpCode(200) @Requires('logistica.repartir') stop(@CurrentActor() a: Actor, @Body() b: StopUpdateDto) { return this.svc.stop(a, b); }
  @Post('runs/stops/visit') @HttpCode(200) @Requires('visitas.registrar') visitStop(@CurrentActor() a: Actor, @Body() b: VisitStopDto) { return this.svc.visitStop(a, b); }
  @Post('runs/:id/suggest-reorder') @HttpCode(200) @Requires('logistica.repartir') suggest(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.suggestReorder(a, id); }
  @Get('suggestions') @Requires('logistica.ver') mine(@CurrentActor() a: Actor, @Query('status') status = 'PENDIENTE') { return this.db.select().from(routeSuggestions).where(and(eq(routeSuggestions.userId, a.id), eq(routeSuggestions.status, status))).orderBy(desc(routeSuggestions.createdAt)).limit(50); }
  @Post('suggestions/:id/decide') @HttpCode(200) @Requires('logistica.ver') decide(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DecideDto) { return this.svc.decide(a, id, b.accept); }
  @Get('visit-plan') @Requires('visitas.registrar') plan2(@CurrentActor() a: Actor) { return this.svc.visitPlan(a); }
  @Post('visit-plan/suggest') @HttpCode(200) @Requires('visitas.registrar') planSuggest(@CurrentActor() a: Actor) { return this.svc.suggestVisitPlan(a); }
}
@Module({ imports: [SalesModule, AccountsModule, TrackingModule], providers: [LogisticsService], controllers: [LogisticsController], exports: [LogisticsService] }) export class LogisticsModule {}
