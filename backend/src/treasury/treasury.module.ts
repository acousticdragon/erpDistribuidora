import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsNumberString, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { SQL, and, asc, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { bankAccounts, cashSessions, cheques, customerLedger, customers, expenseCategories, expenses, payments, purchaseReceipts, sales, supplierLedger, supplierPayments, suppliers, treasuryMovements } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires } from '../common/context';
import { D, money, todayAR } from '../common/money';
import { AccountsModule, AccountsService } from '../accounts/accounts.module';
import { CashModule, CashService } from '../cash/cash.module';
import { bankMove, reverseBankMoves } from './bank-move';

const DATE = /^\d{4}-\d{2}-\d{2}$/; const dmsg = { message: 'Fecha inválida (AAAA-MM-DD)' };
class AccountDto { @IsString() @Length(2, 80) name!: string; @IsOptional() @IsIn(['BANCO', 'BILLETERA', 'CAJA_FUERTE']) kind?: string; @IsOptional() @IsString() bank?: string; @IsOptional() @IsString() cbu?: string; @IsOptional() @IsString() alias?: string; @IsOptional() @IsNumberString() openingBalance?: string; @IsOptional() @Matches(DATE, dmsg) openingDate?: string }
class MovementDto { @IsUUID() accountId!: string; @IsIn(['IN', 'OUT']) direction!: string; @IsNumberString() amount!: string; @IsIn(['INGRESO', 'EGRESO', 'GASTO_BANCARIO', 'INTERES']) kind!: string; @IsString() @Length(3, 200) concept!: string; @IsOptional() @Matches(DATE, dmsg) date?: string; @IsOptional() @IsString() reference?: string }
class TransferDto { @IsUUID() fromId!: string; @IsUUID() toId!: string; @IsNumberString() amount!: string; @IsOptional() @Matches(DATE, dmsg) date?: string; @IsOptional() @IsString() concept?: string }
class ReconcileDto { @IsArray() @ArrayMaxSize(500) @IsUUID(undefined, { each: true }) ids!: string[]; @IsBoolean() reconciled!: boolean }
class ReasonDto { @IsString() @Length(5, 200, { message: 'Indicá el motivo (mínimo 5 caracteres)' }) reason!: string }
class ChequeBase { @IsString() @Length(1, 30) number!: string; @IsString() @Length(2, 60) bank!: string; @IsNumberString() amount!: string; @Matches(DATE, dmsg) issueDate!: string; @Matches(DATE, dmsg) dueDate!: string }
class ReceivedChequeDto extends ChequeBase { @IsUUID() customerId!: string; @IsOptional() @IsString() issuerName?: string; @IsOptional() @IsString() issuerCuit?: string }
class OwnChequeDto extends ChequeBase { @IsUUID() supplierId!: string }
class DepositDto { @IsUUID() bankAccountId!: string }
class EndorseDto { @IsUUID() supplierId!: string }
class DebitDto { @IsUUID() bankAccountId!: string }
class CategoryDto { @IsString() @Length(2, 60) name!: string; @IsOptional() @IsIn(['administracion', 'comercializacion', 'financiero', 'impuestos']) group?: string }
class ExpenseDto { @IsUUID() categoryId!: string; @IsOptional() @IsUUID() supplierId?: string; @Matches(DATE, dmsg) date!: string; @IsString() @Length(3, 200) description!: string; @IsNumberString() net!: string; @IsOptional() @IsNumberString() vat?: string; @IsOptional() @IsString() voucherType?: string; @IsOptional() @IsString() voucherNumber?: string; @IsOptional() @Matches(DATE, dmsg) dueDate?: string;
  @IsOptional() @IsIn(['EFECTIVO', 'TRANSFERENCIA']) payMethod?: string; @IsOptional() @IsUUID() bankAccountId?: string; @IsOptional() @IsString() @Length(8, 80) clientRequestId?: string }
class PayExpenseDto { @IsIn(['EFECTIVO', 'TRANSFERENCIA']) method!: string; @IsOptional() @IsUUID() bankAccountId?: string; @IsOptional() @Matches(DATE, dmsg) date?: string }
const DEFAULT_CATS: [string, string][] = [['Alquiler', 'administracion'], ['Sueldos y cargas sociales', 'administracion'], ['Servicios (luz, gas, internet)', 'administracion'], ['Combustible y peajes', 'comercializacion'], ['Mantenimiento de vehículos', 'comercializacion'], ['Comisiones de venta', 'comercializacion'], ['Gastos bancarios', 'financiero'], ['Impuestos y tasas', 'impuestos'], ['Otros gastos', 'administracion']];

@Injectable()
export class TreasuryService {
  constructor(@Inject(DB) private readonly db: Db, private readonly acc: AccountsService, private readonly cash: CashService, private readonly audit: AuditService) {}
  private u(a: Actor) { return { companyId: a.companyId, userId: a.id }; }
  async account(a: Actor, id: string, ex: any = this.db) { const [r] = await ex.select().from(bankAccounts).where(and(eq(bankAccounts.id, id), eq(bankAccounts.companyId, a.companyId))); if (!r) throw new NotFoundException('Cuenta inexistente'); if (!r.active) throw new BadRequestException('La cuenta está inactiva'); return r; }
  async balances(a: Actor) {
    const accs = await this.db.select().from(bankAccounts).where(eq(bankAccounts.companyId, a.companyId)).orderBy(asc(bankAccounts.name));
    const mv = await this.db.select({ id: treasuryMovements.bankAccountId, b: sql<string>`coalesce(sum(case when direction='IN' then amount else -amount end),0)::text`, r: sql<string>`coalesce(sum(case when reconciled then (case when direction='IN' then amount else -amount end) else 0 end),0)::text` }).from(treasuryMovements).where(eq(treasuryMovements.companyId, a.companyId)).groupBy(treasuryMovements.bankAccountId);
    return accs.map((x) => { const m = mv.find((y) => y.id === x.id); return { ...x, balance: money(D(x.openingBalance).plus(m?.b ?? 0)), reconciledBalance: money(D(x.openingBalance).plus(m?.r ?? 0)) }; });
  }
  async ensureCategories(a: Actor) { const ex = await this.db.select().from(expenseCategories).where(eq(expenseCategories.companyId, a.companyId)); if (ex.length) return ex; await this.db.insert(expenseCategories).values(DEFAULT_CATS.map(([name, group]) => ({ companyId: a.companyId, name, group }))); return this.db.select().from(expenseCategories).where(eq(expenseCategories.companyId, a.companyId)); }

  async cheque(a: Actor, id: string) { const [c] = await this.db.select().from(cheques).where(and(eq(cheques.id, id), eq(cheques.companyId, a.companyId))); if (!c) throw new NotFoundException('Cheque inexistente'); return c; }
  private setStatus(tx: any, id: string, status: string, extra: any = {}) { return tx.update(cheques).set({ status, statusDate: todayAR(), ...extra }).where(eq(cheques.id, id)); }
  async receiveCheque(a: Actor, b: ReceivedChequeDto) {
    if (!D(b.amount).gt(0)) throw new BadRequestException('El importe debe ser mayor a cero'); if (b.dueDate < b.issueDate) throw new BadRequestException('El vencimiento no puede ser anterior a la emisión');
    const [ex] = await this.db.select().from(cheques).where(and(eq(cheques.companyId, a.companyId), eq(cheques.kind, 'RECIBIDO'), eq(cheques.bank, b.bank), eq(cheques.number, b.number))); if (ex) throw new ConflictException('Ese cheque ya está cargado');
    await this.acc.customer(this.db, a, b.customerId);
    const [c] = await this.db.insert(cheques).values({ companyId: a.companyId, kind: 'RECIBIDO', number: b.number, bank: b.bank, issuerName: b.issuerName, issuerCuit: b.issuerCuit, amount: money(b.amount), issueDate: b.issueDate, dueDate: b.dueDate, status: 'EN_CARTERA', customerId: b.customerId, statusDate: todayAR() }).returning();
    try { await this.acc.collect(a, { customerId: b.customerId, amount: b.amount, method: 'CHEQUE', chequeId: c.id, note: `Cheque ${b.bank} ${b.number}` }); } catch (e) { await this.db.delete(cheques).where(eq(cheques.id, c.id)); throw e; }
    await this.audit.log(this.db, a, { action: 'CHEQUE_RECIBIR', entity: 'cheque', entityId: c.id, after: { number: b.number, amount: b.amount } }); return c;
  }
  async deposit(a: Actor, id: string, bankAccountId: string) { const c = await this.cheque(a, id); if (c.kind !== 'RECIBIDO' || c.status !== 'EN_CARTERA') throw new ConflictException('Solo se depositan cheques recibidos en cartera'); await this.account(a, bankAccountId); await this.setStatus(this.db, id, 'DEPOSITADO', { bankAccountId }); return this.cheque(a, id); }
  async accredit(a: Actor, id: string) {
    const c = await this.cheque(a, id); if (c.status !== 'DEPOSITADO') throw new ConflictException('El cheque tiene que estar depositado');
    await this.db.transaction(async (tx) => { await this.setStatus(tx, id, 'ACREDITADO'); await bankMove(tx, this.u(a), { bankAccountId: c.bankAccountId!, direction: 'IN', amount: c.amount, kind: 'CHEQUE', concept: `Acreditación cheque ${c.bank} ${c.number}`, referenceType: 'cheque', referenceId: id }); await this.audit.log(tx, a, { action: 'CHEQUE_ACREDITAR', entity: 'cheque', entityId: id }); });
    return this.cheque(a, id);
  }
  /** Un cheque rechazado vuelve a cargarle la deuda al cliente. */
  async reject(a: Actor, id: string, reason: string) {
    const c = await this.cheque(a, id); if (c.kind !== 'RECIBIDO' || !['EN_CARTERA', 'DEPOSITADO'].includes(c.status)) throw new ConflictException('Ese cheque no se puede rechazar en su estado actual');
    await this.db.transaction(async (tx) => { await this.setStatus(tx, id, 'RECHAZADO', { rejectReason: reason }); await this.acc.ledger(tx, this.u(a), { customerId: c.customerId!, kind: 'AJUSTE', amount: c.amount, reason: `Cheque rechazado ${c.bank} ${c.number}: ${reason}` }); await this.audit.log(tx, a, { action: 'CHEQUE_RECHAZAR', entity: 'cheque', entityId: id, reason }); });
    return this.cheque(a, id);
  }
  async endorse(a: Actor, id: string, supplierId: string) {
    const c = await this.cheque(a, id); if (c.kind !== 'RECIBIDO' || c.status !== 'EN_CARTERA') throw new ConflictException('Solo se endosan cheques en cartera');
    const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, supplierId), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente');
    const debt = await this.acc.supplierBalance(this.db, s.id); if (D(c.amount).gt(debt)) throw new ConflictException(`El cheque (${c.amount}) supera la deuda con ${s.name} (${money(debt)})`);
    await this.db.transaction(async (tx) => {
      const [p] = await tx.insert(supplierPayments).values({ companyId: a.companyId, supplierId: s.id, amount: c.amount, method: 'CHEQUE', chequeId: id, note: `Endoso cheque ${c.bank} ${c.number}`, userId: a.id }).returning();
      await this.acc.supplierLedgerAdd(tx, this.u(a), { supplierId: s.id, kind: 'PAGO', amount: D(c.amount).neg().toString(), paymentId: p.id }); await this.setStatus(tx, id, 'ENDOSADO', { supplierId: s.id, supplierPaymentId: p.id }); await this.audit.log(tx, a, { action: 'CHEQUE_ENDOSAR', entity: 'cheque', entityId: id, after: { supplierId } });
    }); return this.cheque(a, id);
  }
  async issueOwn(a: Actor, b: OwnChequeDto) {
    if (!D(b.amount).gt(0)) throw new BadRequestException('El importe debe ser mayor a cero'); if (b.dueDate < b.issueDate) throw new BadRequestException('El vencimiento no puede ser anterior a la emisión');
    const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, b.supplierId), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente');
    const [ex] = await this.db.select().from(cheques).where(and(eq(cheques.companyId, a.companyId), eq(cheques.kind, 'PROPIO'), eq(cheques.bank, b.bank), eq(cheques.number, b.number))); if (ex) throw new ConflictException('Ese cheque ya está cargado');
    const debt = await this.acc.supplierBalance(this.db, s.id); if (D(b.amount).gt(debt)) throw new ConflictException(`El cheque (${money(b.amount)}) supera la deuda con ${s.name} (${money(debt)})`);
    return this.db.transaction(async (tx) => {
      const [c] = await tx.insert(cheques).values({ companyId: a.companyId, kind: 'PROPIO', number: b.number, bank: b.bank, amount: money(b.amount), issueDate: b.issueDate, dueDate: b.dueDate, status: 'EMITIDO', supplierId: s.id, statusDate: todayAR() }).returning();
      const [p] = await tx.insert(supplierPayments).values({ companyId: a.companyId, supplierId: s.id, amount: money(b.amount), method: 'CHEQUE_PROPIO', chequeId: c.id, note: `Cheque propio ${b.bank} ${b.number}`, userId: a.id }).returning();
      await this.acc.supplierLedgerAdd(tx, this.u(a), { supplierId: s.id, kind: 'PAGO', amount: D(b.amount).neg().toString(), paymentId: p.id }); await tx.update(cheques).set({ supplierPaymentId: p.id }).where(eq(cheques.id, c.id));
      await this.audit.log(tx, a, { action: 'CHEQUE_EMITIR', entity: 'cheque', entityId: c.id, after: { number: b.number, amount: b.amount } }); return { ...c, supplierPaymentId: p.id };
    });
  }
  async debit(a: Actor, id: string, bankAccountId: string) {
    const c = await this.cheque(a, id); if (c.kind !== 'PROPIO' || c.status !== 'EMITIDO') throw new ConflictException('Solo se debitan cheques propios emitidos'); await this.account(a, bankAccountId);
    await this.db.transaction(async (tx) => { await this.setStatus(tx, id, 'DEBITADO', { bankAccountId }); await bankMove(tx, this.u(a), { bankAccountId, direction: 'OUT', amount: c.amount, kind: 'CHEQUE', concept: `Débito cheque propio ${c.bank} ${c.number}`, referenceType: 'cheque', referenceId: id }); await this.audit.log(tx, a, { action: 'CHEQUE_DEBITAR', entity: 'cheque', entityId: id }); });
    return this.cheque(a, id);
  }
  /** Anula un cheque: revierte también el cobro o pago que lo originó. */
  async voidCheque(a: Actor, id: string, reason: string) {
    const c = await this.cheque(a, id); const okState = c.kind === 'RECIBIDO' ? c.status === 'EN_CARTERA' : c.status === 'EMITIDO'; if (!okState) throw new ConflictException('Ese cheque no se puede anular en su estado actual');
    await this.db.transaction(async (tx) => {
      await this.setStatus(tx, id, 'ANULADO', { rejectReason: reason });
      if (c.kind === 'RECIBIDO') { const [p] = await tx.select().from(payments).where(eq(payments.chequeId, id)); if (p && p.status === 'VIGENTE') { await tx.update(payments).set({ status: 'ANULADO' }).where(eq(payments.id, p.id)); await this.acc.ledger(tx, this.u(a), { customerId: p.customerId, kind: 'ANULACION_COBRO', amount: p.amount, paymentId: p.id, reason }); } }
      else if (c.supplierPaymentId) { await tx.update(supplierPayments).set({ status: 'ANULADO' }).where(eq(supplierPayments.id, c.supplierPaymentId)); await this.acc.supplierLedgerAdd(tx, this.u(a), { supplierId: c.supplierId!, kind: 'ANULACION_PAGO', amount: c.amount, paymentId: c.supplierPaymentId, reason }); }
      await this.audit.log(tx, a, { action: 'CHEQUE_ANULAR', entity: 'cheque', entityId: id, reason });
    }); return this.cheque(a, id);
  }

  async expensePay(a: Actor, id: string, b: PayExpenseDto) {
    const [e] = await this.db.select().from(expenses).where(and(eq(expenses.id, id), eq(expenses.companyId, a.companyId))); if (!e) throw new NotFoundException('Gasto inexistente'); if (e.status === 'PAGADO') throw new ConflictException('El gasto ya está pagado'); if (e.status === 'ANULADO') throw new ConflictException('El gasto está anulado');
    const session = b.method === 'EFECTIVO' ? await this.cash.openSessionFor(this.db, a) : null; if (b.method === 'EFECTIVO' && !session) throw new BadRequestException('Abrí tu caja para pagar en efectivo');
    if (b.method === 'TRANSFERENCIA') { if (!b.bankAccountId) throw new BadRequestException('Elegí la cuenta bancaria desde la que se paga'); await this.account(a, b.bankAccountId); }
    const date = b.date ?? todayAR();
    await this.db.transaction(async (tx) => {
      await tx.update(expenses).set({ status: 'PAGADO', payMethod: b.method, paidAt: date, cashSessionId: session?.id, bankAccountId: b.bankAccountId }).where(eq(expenses.id, id));
      if (session) await this.cash.record(tx, { sessionId: session.id, kind: 'GASTO', amount: D(e.total).neg().toString(), referenceType: 'expense', referenceId: id, note: e.description, userId: a.id });
      else await bankMove(tx, this.u(a), { bankAccountId: b.bankAccountId!, date, direction: 'OUT', amount: e.total, kind: 'GASTO', concept: e.description, referenceType: 'expense', referenceId: id });
      await this.audit.log(tx, a, { action: 'GASTO_PAGAR', entity: 'expense', entityId: id, after: { method: b.method } });
    }); return { id, status: 'PAGADO' };
  }
  async expenseCreate(a: Actor, b: ExpenseDto) {
    if (b.clientRequestId) { const [d] = await this.db.select().from(expenses).where(eq(expenses.clientRequestId, b.clientRequestId)); if (d) return { ...d, duplicate: true }; }
    const [cat] = await this.db.select().from(expenseCategories).where(and(eq(expenseCategories.id, b.categoryId), eq(expenseCategories.companyId, a.companyId))); if (!cat) throw new NotFoundException('Categoría inexistente');
    const net = D(b.net), vat = D(b.vat ?? 0); if (!net.gt(0)) throw new BadRequestException('El neto debe ser mayor a cero'); if (vat.lt(0)) throw new BadRequestException('El IVA no puede ser negativo');
    if (b.supplierId) { const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, b.supplierId), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente'); }
    const [e] = await this.db.insert(expenses).values({ companyId: a.companyId, categoryId: cat.id, supplierId: b.supplierId, date: b.date, description: b.description, net: money(net), vat: money(vat), total: money(net.plus(vat)), voucherType: b.voucherType, voucherNumber: b.voucherNumber, dueDate: b.dueDate, clientRequestId: b.clientRequestId, userId: a.id }).returning();
    await this.audit.log(this.db, a, { action: 'GASTO_REGISTRAR', entity: 'expense', entityId: e.id, after: { total: e.total } });
    if (b.payMethod) { await this.expensePay(a, e.id, { method: b.payMethod, bankAccountId: b.bankAccountId, date: b.date }); return { ...e, status: 'PAGADO' }; } return e;
  }
  async expenseAnnul(a: Actor, id: string, reason: string) {
    const [e] = await this.db.select().from(expenses).where(and(eq(expenses.id, id), eq(expenses.companyId, a.companyId))); if (!e) throw new NotFoundException('Gasto inexistente'); if (e.status === 'ANULADO') throw new ConflictException('El gasto ya está anulado');
    const session = e.status === 'PAGADO' && e.payMethod === 'EFECTIVO' ? await this.cash.openSessionFor(this.db, a) : null; if (e.status === 'PAGADO' && e.payMethod === 'EFECTIVO' && !session) throw new BadRequestException('Abrí tu caja: el dinero vuelve a la caja al anular el gasto');
    await this.db.transaction(async (tx) => { await tx.update(expenses).set({ status: 'ANULADO' }).where(eq(expenses.id, id)); if (session) await this.cash.record(tx, { sessionId: session.id, kind: 'ANULACION', amount: e.total, referenceType: 'expense', referenceId: id, note: reason, userId: a.id }); await reverseBankMoves(tx, this.u(a), 'expense', id, reason); await this.audit.log(tx, a, { action: 'GASTO_ANULAR', entity: 'expense', entityId: id, reason }); });
    return { id, status: 'ANULADO' };
  }

  /** Proyección de caja: lo que hay hoy en cuentas + cobros y pagos esperados, por semana. */
  async cashFlow(a: Actor, days: number) {
    const today = todayAR(); const add = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10); const end = add(today, days);
    const items: { date: string; amount: string; source: string; label: string; overdue?: boolean }[] = [];
    const push = (date: string, amt: any, source: string, label: string) => { const overdue = date < today; items.push({ date: overdue ? today : date, amount: money(amt), source, label, overdue }); };
    // Cuentas a cobrar: la deuda de cada cliente se asigna a sus ventas más recientes (lo más nuevo es lo que sigue abierto)
    const debtors = await this.db.execute(sql`select c.id, c.trade_name, c.payment_term_days as terms, sum(l.amount) as bal from customer_ledger l join customers c on c.id = l.customer_id where c.company_id = ${a.companyId} group by c.id having sum(l.amount) > 0`);
    for (const d of ((debtors as any).rows ?? debtors) as any[]) {
      let left = D(d.bal); const ss = await this.db.select().from(sales).where(and(eq(sales.customerId, d.id), ne(sales.status, 'ANULADA'), eq(sales.paymentTerm, 'CUENTA_CORRIENTE'))).orderBy(desc(sales.createdAt));
      for (const s of ss) { if (left.lte(0)) break; const part = D(s.total).lt(left) ? D(s.total) : left; push(add(s.createdAt.toISOString().slice(0, 10), Number(d.terms)), part, 'COBRO_CLIENTE', d.trade_name); left = left.minus(part); }
      if (left.gt(0)) push(today, left, 'COBRO_CLIENTE', d.trade_name);
    }
    for (const c of await this.db.select().from(cheques).where(and(eq(cheques.companyId, a.companyId), inArray(cheques.status, ['EN_CARTERA', 'DEPOSITADO'])))) push(c.dueDate, c.amount, 'CHEQUE_RECIBIDO', `Cheque ${c.bank} ${c.number}`);
    for (const c of await this.db.select().from(cheques).where(and(eq(cheques.companyId, a.companyId), eq(cheques.status, 'EMITIDO')))) push(c.dueDate, D(c.amount).neg(), 'CHEQUE_PROPIO', `Cheque propio ${c.bank} ${c.number}`);
    const creds = await this.db.execute(sql`select s.id, s.name, s.payment_term_days as terms, sum(l.amount) as bal from supplier_ledger l join suppliers s on s.id = l.supplier_id where s.company_id = ${a.companyId} group by s.id having sum(l.amount) > 0`);
    for (const d of ((creds as any).rows ?? creds) as any[]) {
      let left = D(d.bal); const rs = await this.db.select().from(purchaseReceipts).where(and(eq(purchaseReceipts.supplierId, d.id), eq(purchaseReceipts.status, 'VIGENTE'))).orderBy(desc(purchaseReceipts.docDate));
      for (const r of rs) { if (left.lte(0)) break; const part = D(r.total).lt(left) ? D(r.total) : left; push(add(r.docDate, Number(d.terms)), part.neg(), 'PAGO_PROVEEDOR', d.name); left = left.minus(part); }
      if (left.gt(0)) push(today, left.neg(), 'PAGO_PROVEEDOR', d.name);
    }
    for (const e of await this.db.select().from(expenses).where(and(eq(expenses.companyId, a.companyId), eq(expenses.status, 'A_PAGAR')))) push(e.dueDate ?? e.date, D(e.total).neg(), 'GASTO', e.description);
    const bal = (await this.balances(a)).reduce((t, x) => t.plus(x.balance), D(0));
    const inRange = items.filter((i) => i.date <= end).sort((x, y) => x.date.localeCompare(y.date)); const weeks: any[] = []; let run = bal;
    for (let w = 0; w * 7 < days; w++) { const from = add(today, w * 7), to = add(today, Math.min(days, (w + 1) * 7) - 1); const its = inRange.filter((i) => i.date >= from && i.date <= (w === Math.ceil(days / 7) - 1 ? end : to)); const inflow = its.filter((i) => D(i.amount).gt(0)).reduce((t, i) => t.plus(i.amount), D(0)); const outflow = its.filter((i) => D(i.amount).lt(0)).reduce((t, i) => t.plus(i.amount), D(0)); run = run.plus(inflow).plus(outflow); weeks.push({ from, to, inflow: money(inflow), outflow: money(outflow.neg()), closing: money(run) }); }
    return { today, days, openingBalance: money(bal), weeks, closingBalance: money(run), minBalance: money(weeks.reduce((m, w) => (D(w.closing).lt(m) ? D(w.closing) : m), bal)), items: inRange };
  }
}

@Controller()
class TreasuryController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: TreasuryService, private readonly audit: AuditService) {}
  @Get('treasury/accounts') @Requires('tesoreria.ver') accounts(@CurrentActor() a: Actor) { return this.svc.balances(a); }
  @Post('treasury/accounts') @Requires('tesoreria.operar')
  async createAcc(@CurrentActor() a: Actor, @Body() b: AccountDto) { const [r] = await this.db.insert(bankAccounts).values({ companyId: a.companyId, name: b.name, kind: b.kind ?? 'BANCO', bank: b.bank, cbu: b.cbu, alias: b.alias, openingBalance: money(b.openingBalance ?? 0), openingDate: b.openingDate ?? todayAR() }).returning(); await this.audit.log(this.db, a, { action: 'CUENTA_CREAR', entity: 'bank_account', entityId: r.id, after: b }); return r; }
  @Patch('treasury/accounts/:id') @Requires('tesoreria.operar')
  async patchAcc(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: { name?: string; active?: boolean; alias?: string }) { const [r] = await this.db.update(bankAccounts).set({ ...(b.name ? { name: b.name } : {}), ...(b.alias !== undefined ? { alias: b.alias } : {}), ...(typeof b.active === 'boolean' ? { active: b.active } : {}) }).where(and(eq(bankAccounts.id, id), eq(bankAccounts.companyId, a.companyId))).returning(); if (!r) throw new NotFoundException('Cuenta inexistente'); return r; }
  @Get('treasury/movements') @Requires('tesoreria.ver')
  async movements(@CurrentActor() a: Actor, @Query('accountId') accountId?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('reconciled') reconciled?: string) {
    const c: SQL[] = [eq(treasuryMovements.companyId, a.companyId)]; if (accountId) c.push(eq(treasuryMovements.bankAccountId, accountId)); if (from) c.push(gte(treasuryMovements.date, from)); if (to) c.push(lte(treasuryMovements.date, to)); if (reconciled) c.push(eq(treasuryMovements.reconciled, reconciled === '1'));
    return this.db.select().from(treasuryMovements).where(and(...c)).orderBy(desc(treasuryMovements.date), desc(treasuryMovements.createdAt)).limit(500);
  }
  @Post('treasury/movements') @Requires('tesoreria.operar')
  async manual(@CurrentActor() a: Actor, @Body() b: MovementDto) { if (!D(b.amount).gt(0)) throw new BadRequestException('El importe debe ser mayor a cero'); await this.svc.account(a, b.accountId); const m = await bankMove(this.db, { companyId: a.companyId, userId: a.id }, { bankAccountId: b.accountId, date: b.date, direction: b.direction as any, amount: b.amount, kind: b.kind, concept: b.concept, reference: b.reference }); await this.audit.log(this.db, a, { action: 'MOVIMIENTO_BANCO', entity: 'treasury_movement', entityId: m.id, after: b }); return m; }
  @Post('treasury/movements/:id/reverse') @HttpCode(200) @Requires('tesoreria.operar')
  async reverse(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ReasonDto) {
    const [m] = await this.db.select().from(treasuryMovements).where(and(eq(treasuryMovements.id, id), eq(treasuryMovements.companyId, a.companyId))); if (!m) throw new NotFoundException('Movimiento inexistente');
    if (m.referenceType) throw new BadRequestException('Ese movimiento viene de otro documento: anulá el documento de origen'); if (m.reversesId) throw new BadRequestException('Eso ya es una reversa');
    const [ex] = await this.db.select().from(treasuryMovements).where(eq(treasuryMovements.reversesId, id)); if (ex) throw new ConflictException('El movimiento ya fue revertido'); if (m.reconciled) throw new ConflictException('El movimiento está conciliado');
    const r = await bankMove(this.db, { companyId: a.companyId, userId: a.id }, { bankAccountId: m.bankAccountId, direction: m.direction === 'IN' ? 'OUT' : 'IN', amount: m.amount, kind: 'REVERSA', concept: `Reversa: ${m.concept}` }); await this.db.update(treasuryMovements).set({ reversesId: id }).where(eq(treasuryMovements.id, r.id)); await this.audit.log(this.db, a, { action: 'MOVIMIENTO_REVERTIR', entity: 'treasury_movement', entityId: id, reason: b.reason }); return r;
  }
  @Post('treasury/transfers') @Requires('tesoreria.operar')
  async transfer(@CurrentActor() a: Actor, @Body() b: TransferDto) {
    if (b.fromId === b.toId) throw new BadRequestException('Elegí dos cuentas distintas'); if (!D(b.amount).gt(0)) throw new BadRequestException('El importe debe ser mayor a cero'); await this.svc.account(a, b.fromId); await this.svc.account(a, b.toId);
    return this.db.transaction(async (tx) => { const u = { companyId: a.companyId, userId: a.id }; const id = crypto.randomUUID(); const base = { date: b.date, amount: b.amount, kind: 'TRANSFERENCIA', concept: b.concept ?? 'Transferencia entre cuentas', referenceType: 'transfer', referenceId: id };
      const o = await bankMove(tx, u, { ...base, bankAccountId: b.fromId, direction: 'OUT', counterAccountId: b.toId }); const i = await bankMove(tx, u, { ...base, bankAccountId: b.toId, direction: 'IN', counterAccountId: b.fromId }); await this.audit.log(tx, a, { action: 'TRANSFERENCIA', entity: 'treasury_movement', entityId: id, after: b }); return { id, out: o, in: i }; });
  }
  @Post('treasury/reconcile') @HttpCode(200) @Requires('tesoreria.operar') async reconcile(@CurrentActor() a: Actor, @Body() b: ReconcileDto) { const r = await this.db.update(treasuryMovements).set({ reconciled: b.reconciled }).where(and(eq(treasuryMovements.companyId, a.companyId), inArray(treasuryMovements.id, b.ids))).returning({ id: treasuryMovements.id }); return { updated: r.length }; }
  @Get('treasury/cash-flow') @Requires('tesoreria.ver') cashFlow(@CurrentActor() a: Actor, @Query('days') days = '30') { return this.svc.cashFlow(a, Math.min(Math.max(Number(days) || 30, 7), 180)); }

  @Get('cheques') @Requires('tesoreria.ver')
  async chequeList(@CurrentActor() a: Actor, @Query('kind') kind?: string, @Query('status') status?: string, @Query('dueTo') dueTo?: string) { const c: SQL[] = [eq(cheques.companyId, a.companyId)]; if (kind) c.push(eq(cheques.kind, kind)); if (status) c.push(eq(cheques.status, status)); if (dueTo) c.push(lte(cheques.dueDate, dueTo)); return this.db.select().from(cheques).where(and(...c)).orderBy(asc(cheques.dueDate)).limit(500); }
  @Post('cheques/received') @Requires('cheques.gestionar') received(@CurrentActor() a: Actor, @Body() b: ReceivedChequeDto) { return this.svc.receiveCheque(a, b); }
  @Post('cheques/own') @Requires('cheques.gestionar') own(@CurrentActor() a: Actor, @Body() b: OwnChequeDto) { return this.svc.issueOwn(a, b); }
  @Post('cheques/:id/deposit') @HttpCode(200) @Requires('cheques.gestionar') deposit(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DepositDto) { return this.svc.deposit(a, id, b.bankAccountId); }
  @Post('cheques/:id/accredit') @HttpCode(200) @Requires('cheques.gestionar') accredit(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.accredit(a, id); }
  @Post('cheques/:id/reject') @HttpCode(200) @Requires('cheques.gestionar') reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ReasonDto) { return this.svc.reject(a, id, b.reason); }
  @Post('cheques/:id/endorse') @HttpCode(200) @Requires('cheques.gestionar') endorse(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: EndorseDto) { return this.svc.endorse(a, id, b.supplierId); }
  @Post('cheques/:id/debit') @HttpCode(200) @Requires('cheques.gestionar') debit(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: DebitDto) { return this.svc.debit(a, id, b.bankAccountId); }
  @Post('cheques/:id/void') @HttpCode(200) @Requires('cheques.gestionar') voidIt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ReasonDto) { return this.svc.voidCheque(a, id, b.reason); }

  @Get('expense-categories') @Requires('gastos.ver') cats(@CurrentActor() a: Actor) { return this.svc.ensureCategories(a); }
  @Post('expense-categories') @Requires('gastos.registrar')
  async createCat(@CurrentActor() a: Actor, @Body() b: CategoryDto) { try { const [r] = await this.db.insert(expenseCategories).values({ companyId: a.companyId, name: b.name, group: b.group ?? 'administracion' }).returning(); return r; } catch (e: any) { if (e?.code === '23505' || String(e?.message).includes('exp_cat_unique')) throw new ConflictException('Ya existe esa categoría'); throw e; } }
  @Get('expenses') @Requires('gastos.ver')
  async expenseList(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('from') from?: string, @Query('to') to?: string) { const c: SQL[] = [eq(expenses.companyId, a.companyId)]; if (status) c.push(eq(expenses.status, status)); if (from) c.push(gte(expenses.date, from)); if (to) c.push(lte(expenses.date, to)); return this.db.select({ e: expenses, category: expenseCategories.name }).from(expenses).innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId)).where(and(...c)).orderBy(desc(expenses.date)).limit(500).then((r) => r.map((x) => ({ ...x.e, category: x.category }))); }
  @Post('expenses') @Requires('gastos.registrar') expense(@CurrentActor() a: Actor, @Body() b: ExpenseDto) { return this.svc.expenseCreate(a, b); }
  @Post('expenses/:id/pay') @HttpCode(200) @Requires('gastos.registrar') pay(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: PayExpenseDto) { return this.svc.expensePay(a, id, b); }
  @Post('expenses/:id/annul') @HttpCode(200) @Requires('gastos.anular') annul(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ReasonDto) { return this.svc.expenseAnnul(a, id, b.reason); }
}
@Module({ imports: [AccountsModule, CashModule], providers: [TreasuryService], controllers: [TreasuryController], exports: [TreasuryService] }) export class TreasuryModule {}
