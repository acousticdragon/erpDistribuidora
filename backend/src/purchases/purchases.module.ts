import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsNumberString, IsOptional, IsString, IsUUID, Length, ValidateNested } from 'class-validator';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { lotBalances, lots, products, purchaseReceiptLines, purchaseReceipts, supplierPayments, suppliers, stockMovements } from '../db/schema';
import { bankMove, reverseBankMoves } from '../treasury/bank-move';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires } from '../common/context';
import { assertBranch } from '../common/scope';
import { D, money, price4 } from '../common/money';
import { AccountsModule, AccountsService } from '../accounts/accounts.module';
import { CashModule, CashService } from '../cash/cash.module';
import { InventoryModule, InventoryService } from '../inventory/inventory.module';
import { QualityModule, QualityService } from '../quality/quality.module';

class LineDto { @IsUUID() productId!: string; @IsNumberString() quantity!: string; @IsNumberString() unitCost!: string; @IsOptional() @IsNumberString() packSize?: string; @IsOptional() @IsString() lotCode?: string; @IsOptional() @IsString() expiryDate?: string; @IsOptional() @IsNumberString() temperature?: string }
class ReceiptDto {
  @IsUUID() supplierId!: string; @IsUUID() warehouseId!: string; @IsOptional() @IsIn(['REMITO', 'FACTURA_A', 'FACTURA_B', 'FACTURA_C']) docType?: string; @IsString() @Length(1, 30) docNumber!: string; @IsString() docDate!: string;
  @IsOptional() @IsNumberString() vatTotal?: string; @IsOptional() @IsString() notes?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => LineDto) lines!: LineDto[];
}
class PayDto { @IsUUID() supplierId!: string; @IsNumberString() amount!: string; @IsIn(['EFECTIVO', 'TRANSFERENCIA', 'OTRO']) method!: string; @IsOptional() @IsUUID() sessionId?: string; @IsOptional() @IsUUID() bankAccountId?: string; @IsOptional() @IsString() note?: string }
class ReasonDto { @IsString() @Length(5, 200, { message: 'Indicá el motivo (mínimo 5 caracteres)' }) reason!: string }

@Controller()
class PurchasesController {
  constructor(@Inject(DB) private readonly db: Db, private readonly acc: AccountsService, private readonly inv: InventoryService, private readonly cash: CashService, private readonly audit: AuditService, private readonly quality: QualityService) {}
  private user(a: Actor) { return { companyId: a.companyId, userId: a.id }; }

  @Post('purchase-receipts') @Requires('compras.crear')
  async create(@CurrentActor() a: Actor, @Body() b: ReceiptDto) {
    const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, b.supplierId), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente'); if (!s.active) throw new BadRequestException('El proveedor está inactivo');
    await this.inv.warehouse(this.db, a, b.warehouseId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.docDate)) throw new BadRequestException('Fecha inválida (AAAA-MM-DD)');
    const docType = b.docType ?? 'REMITO'; const [dup] = await this.db.select({ id: purchaseReceipts.id }).from(purchaseReceipts).where(and(eq(purchaseReceipts.supplierId, s.id), eq(purchaseReceipts.docType, docType), eq(purchaseReceipts.docNumber, b.docNumber)));
    if (dup) throw new ConflictException('Ese comprobante ya fue cargado para este proveedor');
    const ps = await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), inArray(products.id, b.lines.map((l) => l.productId)))); const pm = new Map(ps.map((p) => [p.id, p]));
    let subtotal = D(0);
    const lines = b.lines.map((l) => { const p = pm.get(l.productId); if (!p) throw new BadRequestException('Hay un producto que no existe');
      if (!D(l.quantity).gt(0)) throw new BadRequestException(`La cantidad de "${p.name}" debe ser mayor a cero`); if (D(l.unitCost).lt(0)) throw new BadRequestException(`El costo de "${p.name}" no puede ser negativo`);
      const pack = D(l.packSize ?? 1); if (!pack.gt(0)) throw new BadRequestException('El tamaño de pack debe ser mayor a cero'); subtotal = subtotal.plus(D(l.quantity).times(l.unitCost));
      return { ...l, base: D(l.quantity).times(pack).toString(), baseCost: D(l.unitCost).div(pack).toString() }; });
    const total = subtotal.plus(b.vatTotal ?? 0);
    return this.db.transaction(async (tx) => {
      const [r] = await tx.insert(purchaseReceipts).values({ companyId: a.companyId, supplierId: s.id, warehouseId: b.warehouseId, docType, docNumber: b.docNumber, docDate: b.docDate, vatTotal: money(b.vatTotal ?? 0), total: money(total), notes: b.notes, userId: a.id }).returning();
      for (const l of lines) {
        await tx.insert(purchaseReceiptLines).values({ receiptId: r.id, productId: l.productId, quantity: l.quantity, unitCost: price4(l.unitCost), baseQuantity: l.base, lotCode: l.lotCode, expiryDate: l.expiryDate, temperature: l.temperature ? D(l.temperature).toFixed(1) : null });
        await this.inv.receive(tx, this.user(a), { warehouseId: b.warehouseId, productId: l.productId, quantity: l.base, lotCode: l.lotCode, expiryDate: l.expiryDate, supplierId: s.id, referenceType: 'purchase', referenceId: r.id, kind: 'COMPRA' });
        await tx.update(products).set({ cost: price4(l.baseCost) }).where(eq(products.id, l.productId)); // el costo vigente es el de la última compra
      }
      const cold = await this.quality.onReception(tx, a, lines, `${docType} ${b.docNumber}`);
      await this.acc.supplierLedgerAdd(tx, this.user(a), { supplierId: s.id, kind: 'COMPRA', amount: total.toString(), receiptId: r.id });
      await this.audit.log(tx, a, { action: 'COMPRA_CREAR', entity: 'purchase_receipt', entityId: r.id, after: { docNumber: b.docNumber, total: money(total) } }); return cold.length ? { ...r, coldChainAlerts: cold } : r;
    });
  }
  @Get('purchase-receipts') @Requires('compras.ver')
  async list(@CurrentActor() a: Actor, @Query('supplierId') supplierId?: string) {
    return this.db.select({ r: purchaseReceipts, supplier: suppliers.name }).from(purchaseReceipts).innerJoin(suppliers, eq(suppliers.id, purchaseReceipts.supplierId)).where(and(eq(purchaseReceipts.companyId, a.companyId), ...(supplierId ? [eq(purchaseReceipts.supplierId, supplierId)] : []))).orderBy(desc(purchaseReceipts.createdAt)).limit(200).then((x) => x.map((y) => ({ ...y.r, supplier: y.supplier })));
  }
  @Get('purchase-receipts/:id') @Requires('compras.ver')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [r] = await this.db.select().from(purchaseReceipts).where(and(eq(purchaseReceipts.id, id), eq(purchaseReceipts.companyId, a.companyId))); if (!r) throw new NotFoundException('Compra inexistente');
    return { ...r, lines: await this.db.select().from(purchaseReceiptLines).where(eq(purchaseReceiptLines.receiptId, id)) };
  }
  @Post('purchase-receipts/:id/annul') @Requires('compras.anular')
  async annul(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ReasonDto) {
    const [r] = await this.db.select().from(purchaseReceipts).where(and(eq(purchaseReceipts.id, id), eq(purchaseReceipts.companyId, a.companyId))); if (!r) throw new NotFoundException('Compra inexistente'); if (r.status !== 'VIGENTE') throw new ConflictException('La compra ya está anulada');
    await this.inv.warehouse(this.db, a, r.warehouseId); const ls = await this.db.select().from(purchaseReceiptLines).where(eq(purchaseReceiptLines.receiptId, id));
    await this.db.transaction(async (tx) => {
      for (const l of ls) { // se saca del stock lo que entró; si ya se vendió, no se puede anular
        if (l.lotCode) { const [lot] = await tx.select().from(lots).where(and(eq(lots.productId, l.productId), eq(lots.lotCode, l.lotCode)));
          const [bal] = await tx.select().from(lotBalances).where(and(eq(lotBalances.lotId, lot.id), eq(lotBalances.warehouseId, r.warehouseId))); if (!bal || D(bal.onHand).lt(l.baseQuantity)) throw new ConflictException('No se puede anular: parte de ese lote ya se vendió o salió');
          await tx.update(lotBalances).set({ onHand: D(bal.onHand).minus(l.baseQuantity).toString() }).where(and(eq(lotBalances.lotId, lot.id), eq(lotBalances.warehouseId, r.warehouseId))); }
        try { await this.inv.move(tx, { warehouseId: r.warehouseId, productId: l.productId, delta: D(l.baseQuantity).neg().toString(), kind: 'ANULACION_COMPRA', referenceType: 'purchase', referenceId: id, reason: b.reason, userId: a.id }); }
        catch { throw new ConflictException('No se puede anular: la mercadería ya se vendió o salió del depósito'); }
      }
      await tx.update(purchaseReceipts).set({ status: 'ANULADA' }).where(eq(purchaseReceipts.id, id));
      await this.acc.supplierLedgerAdd(tx, this.user(a), { supplierId: r.supplierId, kind: 'ANULACION_COMPRA', amount: D(r.total).neg().toString(), receiptId: id, reason: b.reason });
      await this.audit.log(tx, a, { action: 'COMPRA_ANULAR', entity: 'purchase_receipt', entityId: id, reason: b.reason });
    }); return { id, status: 'ANULADA' };
  }

  // ----- Pagos a proveedores
  async pay(a: Actor, b: PayDto) {
    const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, b.supplierId), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente');
    if (!D(b.amount).gt(0)) throw new BadRequestException('El importe debe ser mayor a cero');
    const debt = await this.acc.supplierBalance(this.db, s.id); if (D(b.amount).gt(debt)) throw new ConflictException(`El pago (${money(b.amount)}) supera la deuda con ${s.name} (${money(debt)})`);
    const session = b.method === 'EFECTIVO' ? await this.cash.openSessionFor(this.db, a, b.sessionId) : null; if (b.method === 'EFECTIVO' && !session) throw new BadRequestException('Abrí tu caja para pagar en efectivo');
    return this.db.transaction(async (tx) => {
      const [p] = await tx.insert(supplierPayments).values({ companyId: a.companyId, supplierId: s.id, amount: money(b.amount), method: b.method, sessionId: session?.id, bankAccountId: b.bankAccountId, note: b.note, userId: a.id }).returning();
      if (b.bankAccountId && b.method === 'TRANSFERENCIA') await bankMove(tx, this.user(a), { bankAccountId: b.bankAccountId, direction: 'OUT', amount: b.amount, kind: 'PAGO_PROVEEDOR', concept: `Pago a ${s.name}`, referenceType: 'supplier_payment', referenceId: p.id });
      await this.acc.supplierLedgerAdd(tx, this.user(a), { supplierId: s.id, kind: 'PAGO', amount: D(b.amount).neg().toString(), paymentId: p.id });
      if (session) await this.cash.record(tx, { sessionId: session.id, kind: 'PAGO_PROVEEDOR', amount: D(b.amount).neg().toString(), referenceType: 'supplier_payment', referenceId: p.id, userId: a.id });
      await this.audit.log(tx, a, { action: 'PAGO_PROVEEDOR', entity: 'supplier_payment', entityId: p.id, after: { supplierId: s.id, amount: b.amount, method: b.method } }); return p;
    });
  }
  @Post('supplier-payments') @Requires('pagos.registrar') payRoute(@CurrentActor() a: Actor, @Body() b: PayDto) { return this.pay(a, b); }
  @Get('supplier-payments') @Requires('proveedores.cuenta_corriente')
  list2(@CurrentActor() a: Actor, @Query('supplierId') supplierId?: string) { return this.db.select().from(supplierPayments).where(and(eq(supplierPayments.companyId, a.companyId), ...(supplierId ? [eq(supplierPayments.supplierId, supplierId)] : []))).orderBy(desc(supplierPayments.createdAt)).limit(200); }
  @Post('supplier-payments/:id/annul') @Requires('pagos.registrar')
  async annulPayment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ReasonDto) {
    const [p] = await this.db.select().from(supplierPayments).where(and(eq(supplierPayments.id, id), eq(supplierPayments.companyId, a.companyId))); if (!p) throw new NotFoundException('Pago inexistente'); if (p.status !== 'VIGENTE') throw new ConflictException('El pago ya está anulado');
    if (p.chequeId) throw new BadRequestException('Un pago con cheque se revierte anulando el cheque');
    const session = p.method === 'EFECTIVO' ? await this.cash.openSessionFor(this.db, a) : null; if (p.method === 'EFECTIVO' && !session) throw new BadRequestException('Abrí tu caja: el dinero vuelve a la caja al anular el pago');
    await this.db.transaction(async (tx) => {
      await tx.update(supplierPayments).set({ status: 'ANULADO' }).where(eq(supplierPayments.id, id)); await reverseBankMoves(tx, this.user(a), 'supplier_payment', id, b.reason); await this.acc.supplierLedgerAdd(tx, this.user(a), { supplierId: p.supplierId, kind: 'ANULACION_PAGO', amount: p.amount, paymentId: id, reason: b.reason });
      if (session) await this.cash.record(tx, { sessionId: session.id, kind: 'ANULACION', amount: p.amount, referenceType: 'supplier_payment', referenceId: id, note: b.reason, userId: a.id });
      await this.audit.log(tx, a, { action: 'PAGO_PROVEEDOR_ANULAR', entity: 'supplier_payment', entityId: id, reason: b.reason });
    }); return { id, status: 'ANULADO' };
  }
}
@Module({ imports: [AccountsModule, CashModule, InventoryModule, QualityModule], controllers: [PurchasesController] }) export class PurchasesModule {}
