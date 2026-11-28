import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsNumberString, IsOptional, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { notify } from '../portal/notify';
import { branches, customers, fiscalVouchers, sales, voucherSales } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires } from '../common/context';
import { D, money } from '../common/money';

const TYPES = ['FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'NOTA_CREDITO_A', 'NOTA_CREDITO_B', 'NOTA_DEBITO_A', 'NOTA_DEBITO_B'];
const isCredit = (t: string) => t.startsWith('NOTA_CREDITO');
class LinkDto { @IsUUID() saleId!: string; @IsNumberString() amount!: string }
class VoucherDto {
  @IsIn(TYPES) type!: string; @Matches(/^\d{1,5}$/, { message: 'Punto de venta inválido' }) pointOfSale!: string; @Matches(/^\d{1,8}$/, { message: 'Número inválido' }) number!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Fecha inválida (AAAA-MM-DD)' }) issueDate!: string; @IsOptional() @IsUUID() customerId?: string; @IsOptional() @IsString() cuit?: string; @IsNumberString() total!: string; @IsOptional() @IsString() @Length(0, 20) cae?: string;
  @IsArray() @ArrayMinSize(1, { message: 'Vinculá al menos una venta' }) @ValidateNested({ each: true }) @Type(() => LinkDto) links!: LinkDto[];
}
class VoidDto { @IsString() @Length(5, 200) reason!: string }

@Injectable()
export class InvoicingService {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}
  /** Recalcula el estado fiscal de ventas: facturado = Σ(facturas/ND) − Σ(NC) de comprobantes vigentes. */
  async recompute(ex: Db | any, saleIds: string[]) {
    for (const id of new Set(saleIds)) {
      const [s] = await ex.select().from(sales).where(eq(sales.id, id)); if (!s) continue;
      const rows = await ex.select({ type: fiscalVouchers.type, amount: voucherSales.amount }).from(voucherSales).innerJoin(fiscalVouchers, eq(fiscalVouchers.id, voucherSales.voucherId)).where(and(eq(voucherSales.saleId, id), eq(fiscalVouchers.status, 'VIGENTE')));
      const inv = rows.reduce((t: any, r: any) => isCredit(r.type) ? t.minus(r.amount) : t.plus(r.amount), D(0));
      const st = rows.length === 0 || inv.lte(0) ? 'SIN_FACTURAR' : inv.gte(s.total) ? 'FACTURADA_MANUAL' : 'FACTURADA_PARCIAL';
      await ex.update(sales).set({ fiscalStatus: st }).where(eq(sales.id, id));
    }
  }
  async create(a: Actor, b: VoucherDto) {
    const ids = b.links.map((l) => l.saleId); if (new Set(ids).size !== ids.length) throw new BadRequestException('Una venta está repetida en el comprobante');
    const rows = await this.db.select({ s: sales }).from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).where(and(inArray(sales.id, ids), eq(branches.companyId, a.companyId)));
    if (rows.length !== ids.length) throw new NotFoundException('Alguna venta no existe');
    if (rows.some((r) => r.s.status === 'ANULADA')) throw new ConflictException('No se puede vincular una venta anulada');
    const sum = b.links.reduce((t, l) => t.plus(l.amount), D(0)); if (!sum.eq(b.total)) throw new BadRequestException(`El total del comprobante (${money(b.total)}) no coincide con la suma de lo vinculado (${money(sum)})`);
    if (b.links.some((l) => !D(l.amount).gt(0))) throw new BadRequestException('Los importes vinculados deben ser mayores a cero');
    const credit = isCredit(b.type);
    if (!credit) for (const l of b.links) { // no facturar más que el total de la venta
      const s = rows.find((r) => r.s.id === l.saleId)!.s; const prev = await this.db.select({ type: fiscalVouchers.type, amount: voucherSales.amount }).from(voucherSales).innerJoin(fiscalVouchers, eq(fiscalVouchers.id, voucherSales.voucherId)).where(and(eq(voucherSales.saleId, s.id), eq(fiscalVouchers.status, 'VIGENTE')));
      const already = prev.reduce((t, r) => isCredit(r.type) ? t.minus(r.amount) : t.plus(r.amount), D(0));
      if (already.plus(l.amount).gt(D(s.total).plus('0.01'))) throw new ConflictException(`La venta #${s.number} ya tiene facturado ${money(already)} de ${money(s.total)}`);
    }
    if (b.customerId) { const [c] = await this.db.select().from(customers).where(and(eq(customers.id, b.customerId), eq(customers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cliente inexistente'); }
    try {
      return await this.db.transaction(async (tx) => {
        const [v] = await tx.insert(fiscalVouchers).values({ companyId: a.companyId, type: b.type, pointOfSale: Number(b.pointOfSale), number: Number(b.number), issueDate: b.issueDate, customerId: b.customerId, cuit: b.cuit, total: money(b.total), cae: b.cae, userId: a.id }).returning();
        await tx.insert(voucherSales).values(b.links.map((l) => ({ voucherId: v.id, saleId: l.saleId, amount: money(l.amount) })));
        await this.recompute(tx, ids);
        for (const cid of new Set(rows.map((r) => r.s.customerId))) await notify(tx, a.companyId, cid, 'facturas', `${b.type.replace(/_/g, ' ').toLowerCase()} ${String(b.pointOfSale).padStart(4, '0')}-${String(b.number).padStart(8, '0')}`, `Importe $${money(b.total)}`);
        await this.audit.log(tx, a, { action: 'COMPROBANTE_CARGAR', entity: 'fiscal_voucher', entityId: v.id, after: { type: b.type, number: `${b.pointOfSale}-${b.number}`, total: v.total } });
        return v;
      });
    } catch (e: any) { if (String(e?.message ?? '').includes('vouchers_unique') || e?.code === '23505') throw new ConflictException('Ese comprobante ya está cargado'); throw e; }
  }
  async void(a: Actor, id: string, reason: string) {
    const [v] = await this.db.select().from(fiscalVouchers).where(and(eq(fiscalVouchers.id, id), eq(fiscalVouchers.companyId, a.companyId))); if (!v) throw new NotFoundException('Comprobante inexistente');
    if (v.status === 'ANULADO') throw new ConflictException('El comprobante ya está anulado');
    const links = await this.db.select().from(voucherSales).where(eq(voucherSales.voucherId, id));
    await this.db.transaction(async (tx) => { await tx.update(fiscalVouchers).set({ status: 'ANULADO' }).where(eq(fiscalVouchers.id, id)); await this.recompute(tx, links.map((l) => l.saleId)); await this.audit.log(tx, a, { action: 'COMPROBANTE_ANULAR', entity: 'fiscal_voucher', entityId: id, reason }); });
    return { id, status: 'ANULADO' };
  }
}

@Controller()
class InvoicingController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: InvoicingService) {}
  @Post('fiscal-vouchers') @Requires('facturacion.cargar') create(@CurrentActor() a: Actor, @Body() b: VoucherDto) { return this.svc.create(a, b); }
  @Get('fiscal-vouchers') @Requires('facturacion.ver')
  async list(@CurrentActor() a: Actor, @Query('customerId') customerId?: string, @Query('limit') limit = '100') {
    const c = [eq(fiscalVouchers.companyId, a.companyId)]; if (customerId) c.push(eq(fiscalVouchers.customerId, customerId));
    return this.db.select().from(fiscalVouchers).where(and(...c)).orderBy(desc(fiscalVouchers.issueDate), desc(fiscalVouchers.createdAt)).limit(Math.min(Number(limit) || 100, 500));
  }
  @Get('fiscal-vouchers/:id') @Requires('facturacion.ver')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [v] = await this.db.select().from(fiscalVouchers).where(and(eq(fiscalVouchers.id, id), eq(fiscalVouchers.companyId, a.companyId))); if (!v) throw new NotFoundException('Comprobante inexistente');
    return { ...v, sales: await this.db.select({ saleId: voucherSales.saleId, amount: voucherSales.amount, number: sales.number, total: sales.total }).from(voucherSales).innerJoin(sales, eq(sales.id, voucherSales.saleId)).where(eq(voucherSales.voucherId, id)) };
  }
  @Post('fiscal-vouchers/:id/void') @HttpCode(200) @Requires('facturacion.cargar') void(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: VoidDto) { return this.svc.void(a, id, b.reason); }
  /** Ventas completas que el jefe todavía tiene que facturar en ARCA. */
  @Get('invoicing/pending') @Requires('facturacion.ver')
  async pending(@CurrentActor() a: Actor, @Query('customerId') customerId?: string) {
    const c = [eq(branches.companyId, a.companyId), ne(sales.status, 'ANULADA'), ne(sales.status, 'BORRADOR'), ne(sales.fiscalStatus, 'FACTURADA_MANUAL'), ne(sales.fiscalStatus, 'FACTURADA_ARCA')]; if (customerId) c.push(eq(sales.customerId, customerId));
    const rows = await this.db.select({ s: sales, customer: customers.tradeName, cuit: customers.cuit }).from(sales).innerJoin(branches, eq(branches.id, sales.branchId)).innerJoin(customers, eq(customers.id, sales.customerId)).where(and(...c)).orderBy(sales.createdAt).limit(500);
    return rows.map((r) => ({ id: r.s.id, number: r.s.number, createdAt: r.s.createdAt, customerId: r.s.customerId, customer: r.customer, cuit: r.cuit, total: r.s.total, fiscalStatus: r.s.fiscalStatus }));
  }
}
@Module({ providers: [InvoicingService], controllers: [InvoicingController], exports: [InvoicingService] }) export class InvoicingModule {}
