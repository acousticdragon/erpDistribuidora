import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { IsNumberString, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { DB, Db, Executor } from '../db/db';
import { customers, deliveryRoutes, deliveryRuns, fieldEvents, locationPings, runStops, users } from '../db/schema';
import { Actor, CurrentActor, Requires, can } from '../common/context';

export type EventInput = { runId?: string | null; kind: string; customerId?: string | null; saleId?: string | null; paymentId?: string | null; stopId?: string | null; amount?: string | null; method?: string | null; result?: string | null; note?: string | null; lat?: string | null; lng?: string | null; accuracy?: number | null; clientRequestId?: string | null };
export type Geo = { lat?: string | number | null; lng?: string | number | null; accuracy?: number | string | null };
/** Coordenadas válidas (o null): descarta basura, ceros y fuera de rango. */
export const cleanGeo = (g?: Geo | null) => { const lat = Number(g?.lat), lng = Number(g?.lng); if (!g || g.lat == null || g.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return { lat: null, lng: null, accuracy: null }; return { lat: lat.toFixed(6), lng: lng.toFixed(6), accuracy: g.accuracy != null && Number.isFinite(Number(g.accuracy)) ? Math.round(Number(g.accuracy)) : null }; };

class PingDto { @IsNumberString() lat!: string; @IsNumberString() lng!: string; @IsOptional() @IsNumberString() accuracy?: string; @IsOptional() @IsUUID() runId?: string }
class NoteEventDto { @IsUUID() runId!: string; @IsString() @Length(1, 300) note!: string; @IsOptional() @IsNumberString() lat?: string; @IsOptional() @IsNumberString() lng?: string }

@Injectable()
export class TrackingService {
  constructor(@Inject(DB) private readonly db: Db) {}
  /** Registra un movimiento con su lugar físico. Idempotente por clientRequestId. */
  async record(ex: Executor, a: Actor, e: EventInput) {
    if (e.clientRequestId) { const [d] = await ex.select({ id: fieldEvents.id }).from(fieldEvents).where(eq(fieldEvents.clientRequestId, e.clientRequestId)); if (d) return d; }
    const g = cleanGeo({ lat: e.lat, lng: e.lng, accuracy: e.accuracy });
    const [r] = await ex.insert(fieldEvents).values({ companyId: a.companyId, userId: a.id, runId: e.runId ?? null, kind: e.kind, customerId: e.customerId ?? null, saleId: e.saleId ?? null, paymentId: e.paymentId ?? null, stopId: e.stopId ?? null, amount: e.amount ?? null, method: e.method ?? null, result: e.result ?? null, note: e.note ?? null, lat: g.lat, lng: g.lng, accuracy: g.accuracy, clientRequestId: e.clientRequestId ?? null }).returning({ id: fieldEvents.id }); return r;
  }
  async ping(a: Actor, b: PingDto) {
    if (!can(a, 'logistica.repartir') && !can(a, 'visitas.registrar')) throw new ForbiddenException('Tu usuario no comparte ubicación');
    const g = cleanGeo(b); if (g.lat == null) return { ok: false };
    await this.db.insert(locationPings).values({ companyId: a.companyId, userId: a.id, runId: b.runId ?? null, lat: g.lat!, lng: g.lng!, accuracy: g.accuracy });
    if (Math.random() < 0.01) await this.db.delete(locationPings).where(lt(locationPings.at, new Date(Date.now() - 30 * 86400_000))); // se conserva un mes
    return { ok: true };
  }
  /** Último punto de cada persona que compartió ubicación hace poco, con lo que está haciendo. */
  async live(a: Actor, minutes = 30) {
    const since = new Date(Date.now() - minutes * 60_000);
    const rows = ((await this.db.execute(sql`select distinct on (p.user_id) p.user_id, p.lat, p.lng, p.accuracy, p.run_id, p.created_at as at from location_pings p where p.company_id = ${a.companyId} and p.created_at >= ${since} order by p.user_id, p.created_at desc`)) as any).rows ?? [];
    if (!rows.length) return [];
    const us = await this.db.select({ id: users.id, name: users.fullName }).from(users).where(eq(users.companyId, a.companyId));
    const out = [];
    for (const r of rows as any[]) {
      let run: any = null;
      if (r.run_id) { const [x] = await this.db.select({ id: deliveryRuns.id, status: deliveryRuns.status, route: deliveryRoutes.name, kind: deliveryRoutes.kind }).from(deliveryRuns).innerJoin(deliveryRoutes, eq(deliveryRoutes.id, deliveryRuns.routeId)).where(eq(deliveryRuns.id, r.run_id));
        if (x) { const [c] = await this.db.select({ total: sql<number>`count(*)::int`, done: sql<number>`count(*) filter (where ${runStops.status} <> 'PENDIENTE')::int` }).from(runStops).where(eq(runStops.runId, x.id)); run = { ...x, stops: c.total, done: c.done }; } }
      const [last] = await this.db.select().from(fieldEvents).where(eq(fieldEvents.userId, r.user_id)).orderBy(desc(fieldEvents.at)).limit(1);
      out.push({ userId: r.user_id, name: us.find((u) => u.id === r.user_id)?.name ?? '—', lat: Number(r.lat), lng: Number(r.lng), accuracy: r.accuracy, at: r.at, run, lastEvent: last ? { kind: last.kind, at: last.at, customerId: last.customerId } : null });
    }
    return out;
  }
  async track(a: Actor, runId: string) {
    const [run] = await this.db.select().from(deliveryRuns).where(and(eq(deliveryRuns.id, runId), eq(deliveryRuns.companyId, a.companyId)));
    if (!run) return null;
    const pings = await this.db.select({ lat: locationPings.lat, lng: locationPings.lng, at: locationPings.at }).from(locationPings).where(and(eq(locationPings.companyId, a.companyId), eq(locationPings.runId, runId))).orderBy(asc(locationPings.at)).limit(3000);
    const events = await this.db.select({ e: fieldEvents, customer: customers.tradeName }).from(fieldEvents).leftJoin(customers, eq(customers.id, fieldEvents.customerId)).where(and(eq(fieldEvents.companyId, a.companyId), eq(fieldEvents.runId, runId))).orderBy(asc(fieldEvents.at));
    return { path: pings.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), at: p.at })), events: events.map((x) => ({ ...x.e, lat: x.e.lat ? Number(x.e.lat) : null, lng: x.e.lng ? Number(x.e.lng) : null, customer: x.customer })) };
  }
}

@Controller('tracking')
class TrackingController {
  constructor(private readonly svc: TrackingService) {}
  @Post('ping') @HttpCode(200) ping(@CurrentActor() a: Actor, @Body() b: PingDto) { return this.svc.ping(a, b); }
  @Get('live') @Requires('logistica.gestionar') live(@CurrentActor() a: Actor, @Query('minutes') minutes?: string) { return this.svc.live(a, Math.min(720, Math.max(1, Number(minutes) || 30))); }
  @Get('runs/:id') @Requires('logistica.gestionar') async track(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return (await this.svc.track(a, id)) ?? { path: [], events: [] }; }
}
@Module({ providers: [TrackingService], controllers: [TrackingController], exports: [TrackingService] }) export class TrackingModule {}
