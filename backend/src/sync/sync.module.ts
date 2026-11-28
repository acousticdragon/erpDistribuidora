import { Body, Controller, Get, HttpCode, Inject, Module, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsObject, IsOptional, IsString, Length, ValidateNested } from 'class-validator';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { branches, companies, customers, pointsOfSale, visits } from '../db/schema';
import { branchScope, NIL } from '../common/scope';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { ownPortfolio } from '../accounts/accounts.module';
import { SalesModule, SalesService } from '../sales/sales.module';
import { LogisticsModule, LogisticsService } from '../logistics/logistics.module';
import { priceListItems, products } from '../db/schema';
import { ForbiddenException, NotFoundException } from '@nestjs/common';

class VisitDto { customerId!: string; result!: string; note?: string; lat?: string; lng?: string; clientRequestId!: string }
class SyncItem { @IsString() @Length(8, 80) clientRequestId!: string; @IsIn(['SALE', 'VISIT', 'STOP', 'DECISION']) kind!: string; @IsObject() payload!: any }
class SyncBatch { @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SyncItem) items!: SyncItem[]; @IsOptional() @IsString() deviceId?: string }
const VISIT_RESULTS = ['PEDIDO', 'SIN_PEDIDO', 'CERRADO', 'AUSENTE'];

@Controller()
class SyncController {
  constructor(@Inject(DB) private readonly db: Db, private readonly sales: SalesService, private readonly hooks: LogisticsService) {}

  async visit(a: Actor, p: VisitDto) {
    if (!VISIT_RESULTS.includes(p.result)) throw new ForbiddenException('Resultado de visita inválido');
    if (p.clientRequestId) { const [d] = await this.db.select().from(visits).where(eq(visits.clientRequestId, p.clientRequestId)); if (d) return { ...d, duplicate: true }; }
    const [c] = await this.db.select().from(customers).where(and(eq(customers.id, p.customerId), eq(customers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cliente inexistente');
    if (ownPortfolio(a) && c.salespersonId !== a.id) throw new ForbiddenException('Ese cliente no es de tu cartera');
    const [v] = await this.db.insert(visits).values({ companyId: a.companyId, customerId: c.id, userId: a.id, result: p.result, note: p.note, lat: p.lat, lng: p.lng, clientRequestId: p.clientRequestId }).returning(); return v;
  }
  @Post('visits') @Requires('visitas.registrar') visitHttp(@CurrentActor() a: Actor, @Body() b: VisitDto) { return this.visit(a, b); }
  @Get('visits') @Requires('visitas.registrar')
  async listVisits(@CurrentActor() a: Actor, @Query('customerId') customerId?: string, @Query('days') days = '30') {
    const c = [eq(visits.companyId, a.companyId), gte(visits.at, new Date(Date.now() - Number(days) * 86400_000))]; if (customerId) c.push(eq(visits.customerId, customerId)); if (!can(a, 'ventas.ver')) c.push(eq(visits.userId, a.id));
    return this.db.select().from(visits).where(and(...c)).orderBy(desc(visits.at)).limit(500);
  }

  /** Cada ítem se procesa de forma independiente: uno que falla no frena a los demás. Idempotente por clientRequestId. */
  @Post('sync') @HttpCode(200)
  async batch(@CurrentActor() a: Actor, @Body() b: SyncBatch) {
    const results: any[] = [];
    for (const it of b.items) {
      try {
        let r: any;
        if (it.kind === 'SALE') { if (!can(a, 'ventas.crear')) throw new ForbiddenException('Sin permiso para vender'); r = await this.sales.create(a, { ...it.payload, clientRequestId: it.clientRequestId, deviceId: b.deviceId ?? it.payload.deviceId, origin: it.payload.origin ?? 'OFFLINE' }, { force: true }); }
        else if (it.kind === 'VISIT') { if (!can(a, 'visitas.registrar')) throw new ForbiddenException('Sin permiso'); r = await this.visit(a, { ...it.payload, clientRequestId: it.clientRequestId }); }
        else if (it.kind === 'STOP') { if (!can(a, 'logistica.repartir')) throw new ForbiddenException('Sin permiso'); r = await this.hooks.stop(a, { ...it.payload, clientRequestId: it.clientRequestId }); }
        else r = await this.hooks.decision(a, it.payload);
        results.push({ clientRequestId: it.clientRequestId, kind: it.kind, ok: true, id: r?.id, duplicate: !!r?.duplicate });
      } catch (e: any) { results.push({ clientRequestId: it.clientRequestId, kind: it.kind, ok: false, status: e?.status ?? 500, error: e?.response?.message ?? e?.message ?? 'Error' }); }
    }
    return { results, okCount: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length };
  }
  /** Catálogo para trabajar sin conexión: productos activos con precio efectivo para la cartera + clientes. */
  @Get('sync/bootstrap') @Requires('ventas.crear')
  async bootstrap(@CurrentActor() a: Actor) {
    const prods = await this.db.select({ id: products.id, code: products.code, name: products.name, barcode: products.barcode, price: products.price, vatRate: products.vatRate, soldByWeight: products.soldByWeight, scalePlu: products.scalePlu }).from(products).where(and(eq(products.companyId, a.companyId), eq(products.active, true)));
    const cs = await this.db.select({ id: customers.id, code: customers.code, name: customers.tradeName, kind: customers.kind, priceListId: customers.priceListId, address: customers.address, lat: customers.lat, lng: customers.lng, creditLimit: customers.creditLimit, creditBlocked: customers.creditBlocked }).from(customers)
      .where(and(eq(customers.companyId, a.companyId), eq(customers.active, true), ...(ownPortfolio(a) ? [eq(customers.salespersonId, a.id)] : [])));
    const lists = [...new Set(cs.map((c) => c.priceListId).filter(Boolean))] as string[]; const items = lists.length ? await this.db.select().from(priceListItems).where(inArray(priceListItems.priceListId, lists)) : [];
    const company = await this.db.select().from(companies).where(eq(companies.id, a.companyId));
    const sc = branchScope(a); const pos = await this.db.select({ id: pointsOfSale.id, name: pointsOfSale.name, branchId: pointsOfSale.branchId }).from(pointsOfSale).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(and(eq(branches.companyId, a.companyId), eq(pointsOfSale.active, true), ...(sc ? [inArray(pointsOfSale.branchId, sc.length ? sc : [NIL])] : [])));
    return { pointsOfSale: pos, generatedAt: new Date().toISOString(), validHours: company[0].offlinePriceHours, products: prods, customers: cs, priceListItems: items };
  }
}
@Module({ imports: [SalesModule, LogisticsModule], controllers: [SyncController] }) export class SyncModule {}
