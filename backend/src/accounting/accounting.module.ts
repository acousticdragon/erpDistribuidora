import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsNumberString, IsOptional, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { bankAccounts, cashMovements, cashSessions, chartAccounts, cheques, companies, expenseCategories, expenses, fiscalVouchers, journalEntries, journalLines, payments, products, purchaseReceipts, saleLines, sales, supplierPayments, treasuryMovements, voucherSales } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires } from '../common/context';
import { D, Decimal, money, todayAR } from '../common/money';

type Node = { code: string; name: string; type: string; key?: string; imputable?: boolean };
export const CHART: Node[] = [
  { code: '1', name: 'ACTIVO', type: 'ACTIVO', imputable: false }, { code: '1.1', name: 'Caja y bancos', type: 'ACTIVO', imputable: false },
  { code: '1.1.01', name: 'Caja', type: 'ACTIVO', key: 'CAJA' }, { code: '1.1.02', name: 'Bancos', type: 'ACTIVO', key: 'BANCOS' }, { code: '1.1.03', name: 'Valores a depositar (cheques en cartera)', type: 'ACTIVO', key: 'VALORES' },
  { code: '1.2', name: 'Créditos', type: 'ACTIVO', imputable: false }, { code: '1.2.01', name: 'Deudores por ventas', type: 'ACTIVO', key: 'DEUDORES' }, { code: '1.2.02', name: 'IVA crédito fiscal', type: 'ACTIVO', key: 'IVA_CF' },
  { code: '1.3', name: 'Bienes de cambio', type: 'ACTIVO', imputable: false }, { code: '1.3.01', name: 'Mercaderías', type: 'ACTIVO', key: 'MERCADERIAS' },
  { code: '2', name: 'PASIVO', type: 'PASIVO', imputable: false }, { code: '2.1', name: 'Deudas comerciales', type: 'PASIVO', imputable: false },
  { code: '2.1.01', name: 'Proveedores', type: 'PASIVO', key: 'PROVEEDORES' }, { code: '2.1.02', name: 'Acreedores varios (gastos a pagar)', type: 'PASIVO', key: 'ACREEDORES' },
  { code: '2.1.03', name: 'Cheques de pago diferido', type: 'PASIVO', key: 'CHEQUES_DIFERIDOS' }, { code: '2.1.04', name: 'IVA débito fiscal', type: 'PASIVO', key: 'IVA_DF' },
  { code: '3', name: 'PATRIMONIO NETO', type: 'PATRIMONIO', imputable: false }, { code: '3.1.01', name: 'Capital y saldos iniciales', type: 'PATRIMONIO', key: 'CAPITAL' },
  { code: '4', name: 'INGRESOS', type: 'INGRESO', imputable: false }, { code: '4.1.01', name: 'Ventas', type: 'INGRESO', key: 'VENTAS' }, { code: '4.2.01', name: 'Otros ingresos', type: 'INGRESO', key: 'OTROS_INGRESOS' },
  { code: '5', name: 'EGRESOS', type: 'EGRESO', imputable: false }, { code: '5.1.01', name: 'Costo de mercadería vendida', type: 'EGRESO', key: 'CMV' },
  { code: '5.2.01', name: 'Gastos de administración', type: 'EGRESO', key: 'G_ADMINISTRACION' }, { code: '5.2.02', name: 'Gastos de comercialización', type: 'EGRESO', key: 'G_COMERCIALIZACION' },
  { code: '5.2.03', name: 'Gastos financieros', type: 'EGRESO', key: 'G_FINANCIERO' }, { code: '5.2.04', name: 'Impuestos y tasas', type: 'EGRESO', key: 'G_IMPUESTOS' }, { code: '5.3.01', name: 'Otros egresos (diferencias de caja, ajustes)', type: 'EGRESO', key: 'OTROS_EGRESOS' },
];
const PAY_ACCOUNT: Record<string, string> = { EFECTIVO: 'CAJA', TRANSFERENCIA: 'BANCOS', CHEQUE: 'VALORES', CHEQUE_PROPIO: 'CHEQUES_DIFERIDOS' };
const payAcc = (m: string) => PAY_ACCOUNT[m] ?? 'VALORES';
const TERM_ACCOUNT: Record<string, string> = { CONTADO: 'CAJA', TRANSFERENCIA: 'BANCOS', DEBITO: 'VALORES', CREDITO: 'VALORES' };
const GROUP_ACCOUNT: Record<string, string> = { administracion: 'G_ADMINISTRACION', comercializacion: 'G_COMERCIALIZACION', financiero: 'G_FINANCIERO', impuestos: 'G_IMPUESTOS' };
const arDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type Target = { type: string; id: string; date: string; desc: string; net: Map<string, Decimal> };
class EntryLineDto { @IsUUID() accountId!: string; @IsOptional() @IsNumberString() debit?: string; @IsOptional() @IsNumberString() credit?: string; @IsOptional() @IsString() note?: string }
class ManualEntryDto { @Matches(DATE, { message: 'Fecha inválida (AAAA-MM-DD)' }) date!: string; @IsString() @Length(3, 200) description!: string; @IsArray() @ArrayMinSize(2) @ValidateNested({ each: true }) @Type(() => EntryLineDto) lines!: EntryLineDto[] }
class AccountDto { @IsString() @Length(1, 20) code!: string; @IsString() @Length(2, 100) name!: string; @IsIn(['ACTIVO', 'PASIVO', 'PATRIMONIO', 'INGRESO', 'EGRESO']) type!: string; @IsOptional() @IsUUID() parentId?: string }
class ReasonDto { @IsString() @Length(5, 200) reason!: string }

@Injectable()
export class AccountingService {
  private locks = new Map<string, Promise<any>>();
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}

  async ensureChart(companyId: string) {
    const ex = await this.db.select().from(chartAccounts).where(eq(chartAccounts.companyId, companyId)); if (ex.length) return ex;
    const ids = new Map<string, string>();
    for (const n of CHART) { const parent = n.code.includes('.') ? ids.get(n.code.slice(0, n.code.lastIndexOf('.'))) : undefined; const [r] = await this.db.insert(chartAccounts).values({ companyId, code: n.code, name: n.name, type: n.type, parentId: parent, imputable: n.imputable ?? true, systemKey: n.key }).onConflictDoNothing().returning(); if (r) ids.set(n.code, r.id); }
    return this.db.select().from(chartAccounts).where(eq(chartAccounts.companyId, companyId));
  }

  /** Calcula, para cada documento de la operación, cómo deberían quedar contabilizados sus importes (por cuenta). */
  private async targets(companyId: string): Promise<Target[]> {
    const out: Target[] = []; const T = (type: string, id: string, date: string, desc: string, pairs: [string, any][]) => { const net = new Map<string, Decimal>(); for (const [k, v] of pairs) net.set(k, (net.get(k) ?? D(0)).plus(D(v).toDecimalPlaces(2))); out.push({ type, id, date, desc, net }); };
    const dr = (k: string, v: any): [string, any] => [k, v]; const cr = (k: string, v: any): [string, any] => [k, D(v).neg()];
    // ---- Ventas (+ costo)
    const sl = await this.db.select({ s: sales }).from(sales).innerJoin(sql`branches`, sql`branches.id = ${sales.branchId}`).where(sql`branches.company_id = ${companyId}`); const lines = await this.db.select({ l: saleLines, vat: products.vatRate }).from(saleLines).innerJoin(products, eq(products.id, saleLines.productId));
    const byLines = new Map<string, typeof lines>(); for (const l of lines) { const a = byLines.get(l.l.saleId) ?? []; a.push(l); byLines.set(l.l.saleId, a); }
    const vatShare = new Map<string, Decimal>();
    for (const { s } of sl) {
      const ls = byLines.get(s.id) ?? []; const tot = ls.reduce((t, x) => t.plus(x.l.total), D(0)); vatShare.set(s.id, tot.isZero() ? D(0) : ls.reduce((t, x) => t.plus(D(x.l.total).times(x.vat).div(D(100).plus(x.vat))), D(0)).div(tot));
      if (s.status === 'ANULADA' || s.status === 'BORRADOR') continue;
      const deferred = s.origin === 'PREVENTA' || s.origin === 'PORTAL' || s.paymentTerm === 'CUENTA_CORRIENTE'; const cost = ls.reduce((t, x) => t.plus(D(x.l.quantityDelivered ?? x.l.quantityRequested).times(x.l.unitCost)), D(0));
      T('VENTA', s.id, arDate(s.createdAt), `Venta #${s.number}`, [dr(deferred ? 'DEUDORES' : (TERM_ACCOUNT[s.paymentTerm] ?? 'CAJA'), s.total), cr('VENTAS', s.total), dr('CMV', cost), cr('MERCADERIAS', cost)]);
    }
    // ---- IVA débito: se reconoce al cargar el comprobante
    const vs = await this.db.select().from(fiscalVouchers).where(and(eq(fiscalVouchers.companyId, companyId), eq(fiscalVouchers.status, 'VIGENTE'))); const links = await this.db.select().from(voucherSales);
    for (const v of vs) { if (v.type.endsWith('_C')) continue; const sign = v.type.startsWith('NOTA_CREDITO') ? -1 : 1; const vat = links.filter((l) => l.voucherId === v.id).reduce((t, l) => t.plus(D(l.amount).times(vatShare.get(l.saleId) ?? 0)), D(0)).times(sign);
      T('IVA_DF', v.id, v.issueDate, `IVA débito ${v.type} ${v.pointOfSale}-${v.number}`, [dr('VENTAS', vat), cr('IVA_DF', vat)]); }
    // ---- Compras
    for (const r of await this.db.select().from(purchaseReceipts).where(and(eq(purchaseReceipts.companyId, companyId), eq(purchaseReceipts.status, 'VIGENTE')))) T('COMPRA', r.id, r.docDate, `Compra ${r.docType} ${r.docNumber}`, [dr('MERCADERIAS', D(r.total).minus(r.vatTotal)), dr('IVA_CF', r.vatTotal), cr('PROVEEDORES', r.total)]);
    // ---- Cobros y pagos
    for (const p of await this.db.select().from(payments).where(and(eq(payments.companyId, companyId), eq(payments.status, 'VIGENTE')))) T('COBRO', p.id, arDate(p.createdAt), 'Cobro a cliente', [dr(payAcc(p.method), p.amount), cr('DEUDORES', p.amount)]);
    for (const p of await this.db.select().from(supplierPayments).where(and(eq(supplierPayments.companyId, companyId), eq(supplierPayments.status, 'VIGENTE')))) T('PAGO_PROV', p.id, arDate(p.createdAt), 'Pago a proveedor', [dr('PROVEEDORES', p.amount), cr(payAcc(p.method), p.amount)]);
    // ---- Cheques
    for (const c of await this.db.select().from(cheques).where(eq(cheques.companyId, companyId))) {
      if (c.kind === 'RECIBIDO' && c.status === 'ACREDITADO') T('CHEQUE', c.id, c.statusDate ?? c.dueDate, `Acreditación cheque ${c.number}`, [dr('BANCOS', c.amount), cr('VALORES', c.amount)]);
      if (c.kind === 'RECIBIDO' && c.status === 'RECHAZADO') T('CHEQUE', c.id, c.statusDate ?? c.dueDate, `Cheque rechazado ${c.number}`, [dr('DEUDORES', c.amount), cr('VALORES', c.amount)]);
      if (c.kind === 'PROPIO' && c.status === 'DEBITADO') T('CHEQUE', c.id, c.statusDate ?? c.dueDate, `Débito cheque propio ${c.number}`, [dr('CHEQUES_DIFERIDOS', c.amount), cr('BANCOS', c.amount)]);
    }
    // ---- Gastos
    const cats = new Map((await this.db.select().from(expenseCategories).where(eq(expenseCategories.companyId, companyId))).map((c) => [c.id, c]));
    for (const e of await this.db.select().from(expenses).where(eq(expenses.companyId, companyId))) { if (e.status === 'ANULADO') continue; const k = GROUP_ACCOUNT[cats.get(e.categoryId)?.group ?? 'administracion'] ?? 'G_ADMINISTRACION';
      T('GASTO', e.id, e.date, e.description, [dr(k, e.net), dr('IVA_CF', e.vat), cr('ACREEDORES', e.total)]); if (e.status === 'PAGADO') T('GASTO_PAGO', e.id, e.paidAt ?? e.date, `Pago: ${e.description}`, [dr('ACREEDORES', e.total), cr(payAcc(e.payMethod ?? 'EFECTIVO'), e.total)]); }
    // ---- Caja: ingresos/egresos manuales y diferencias de arqueo
    for (const m of await this.db.select().from(cashMovements).where(inArray(cashMovements.kind, ['INGRESO', 'EGRESO']))) T('CAJA', m.id, arDate(m.at), m.note ?? m.kind, D(m.amount).gte(0) ? [dr('CAJA', m.amount), cr('OTROS_INGRESOS', m.amount)] : [dr('OTROS_EGRESOS', D(m.amount).neg()), cr('CAJA', D(m.amount).neg())]);
    for (const s of await this.db.select().from(cashSessions).where(isNotNull(cashSessions.difference))) if (!D(s.difference).isZero()) T('CAJA', `dif-${s.id}`, arDate(s.closedAt ?? s.openedAt), 'Diferencia de arqueo', D(s.difference).gt(0) ? [dr('CAJA', s.difference), cr('OTROS_INGRESOS', s.difference)] : [dr('OTROS_EGRESOS', D(s.difference).neg()), cr('CAJA', D(s.difference).neg())]);
    // ---- Bancos: movimientos manuales (sin documento de origen) y saldos iniciales
    const bm = await this.db.select().from(treasuryMovements).where(eq(treasuryMovements.companyId, companyId)); const bmById = new Map(bm.map((m) => [m.id, m]));
    const counter = (m: { kind: string; direction: string }) => (m.direction === 'IN' ? (m.kind === 'GASTO_BANCARIO' ? 'G_FINANCIERO' : 'OTROS_INGRESOS') : m.kind === 'GASTO_BANCARIO' ? 'G_FINANCIERO' : 'OTROS_EGRESOS');
    for (const m of bm) { if (m.referenceType) continue; const base = m.reversesId ? bmById.get(m.reversesId) : m; const k = base ? counter(base) : 'OTROS_EGRESOS';
      T('BANCO', m.id, m.date, m.concept, m.direction === 'IN' ? [dr('BANCOS', m.amount), cr(k, m.amount)] : [dr(k, m.amount), cr('BANCOS', m.amount)]); }
    for (const b of await this.db.select().from(bankAccounts).where(eq(bankAccounts.companyId, companyId))) if (!D(b.openingBalance).isZero()) T('BANCO', `apertura-${b.id}`, b.openingDate ?? todayAR(), `Saldo inicial ${b.name}`, [dr('BANCOS', b.openingBalance), cr('CAPITAL', b.openingBalance)]);
    return out;
  }

  /** Pone la contabilidad al día. Idempotente: compara lo que debería estar contabilizado con lo que ya está y asienta solo la diferencia ("Ajuste:"). */
  sync(a: { companyId: string; id: string }) {
    const prev = this.locks.get(a.companyId) ?? Promise.resolve(); const run = prev.catch(() => null).then(() => this.doSync(a)); this.locks.set(a.companyId, run); return run;
  }
  private async doSync(a: { companyId: string; id: string }) {
    const chart = await this.ensureChart(a.companyId); const byKey = new Map(chart.filter((c) => c.systemKey).map((c) => [c.systemKey!, c.id])); const keyOf = new Map(chart.filter((c) => c.systemKey).map((c) => [c.id, c.systemKey!]));
    const targets = await this.targets(a.companyId);
    const rows = await this.db.select({ t: journalEntries.sourceType, id: journalEntries.sourceId, acc: journalLines.accountId, net: sql<string>`sum(${journalLines.debit} - ${journalLines.credit})::text` }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).where(and(eq(journalEntries.companyId, a.companyId), isNotNull(journalEntries.sourceType))).groupBy(journalEntries.sourceType, journalEntries.sourceId, journalLines.accountId);
    const existing = new Map<string, Map<string, Decimal>>(); const counts = new Map<string, number>();
    for (const r of rows) { const base = `${r.t}|${r.id!.split('#')[0]}`; const m = existing.get(base) ?? new Map(); const k = keyOf.get(r.acc) ?? r.acc; m.set(k, (m.get(k) ?? D(0)).plus(r.net)); existing.set(base, m); }
    const ents = await this.db.select({ t: journalEntries.sourceType, id: journalEntries.sourceId }).from(journalEntries).where(and(eq(journalEntries.companyId, a.companyId), isNotNull(journalEntries.sourceType))); for (const e of ents) { const b = `${e.t}|${e.id!.split('#')[0]}`; counts.set(b, (counts.get(b) ?? 0) + 1); }
    const want = new Map(targets.map((t) => [`${t.type}|${t.id}`, t])); const keys = new Set([...want.keys(), ...existing.keys()]); let posted = 0, adjusted = 0;
    await this.db.transaction(async (tx) => {
      for (const k of keys) {
        const t = want.get(k); const have = existing.get(k) ?? new Map<string, Decimal>(); const diff = new Map<string, Decimal>();
        for (const [acc, v] of t?.net ?? []) diff.set(acc, v); for (const [acc, v] of have) diff.set(acc, (diff.get(acc) ?? D(0)).minus(v));
        const ls = [...diff.entries()].filter(([, v]) => !v.toDecimalPlaces(2).isZero()); if (!ls.length) continue;
        const sum = ls.reduce((s, [, v]) => s.plus(v), D(0)).toDecimalPlaces(2); if (!sum.isZero()) throw new ConflictException(`Asiento descuadrado para ${k}: ${sum}`);
        const [type, id] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)]; const n = counts.get(k) ?? 0; const isAdj = n > 0;
        const [c] = await tx.update(companies).set({ lastJournalNumber: sql`${companies.lastJournalNumber} + 1` }).where(eq(companies.id, a.companyId)).returning({ n: companies.lastJournalNumber });
        const [e] = await tx.insert(journalEntries).values({ companyId: a.companyId, number: c.n, date: isAdj ? todayAR() : t!.date, description: isAdj ? `Ajuste: ${t?.desc ?? 'documento anulado o modificado'}` : t!.desc, sourceType: type, sourceId: isAdj ? `${id}#${n}` : id, userId: a.id }).returning();
        await tx.insert(journalLines).values(ls.map(([key, v]) => { const accId = byKey.get(key) ?? key; return { entryId: e.id, accountId: accId, debit: v.gt(0) ? money(v) : '0', credit: v.lt(0) ? money(v.neg()) : '0' }; })); isAdj ? adjusted++ : posted++;
      }
    });
    return { posted, adjusted };
  }

  async balances(companyId: string, from?: string, to?: string) {
    const c = [eq(journalEntries.companyId, companyId)]; if (from) c.push(gte(journalEntries.date, from)); if (to) c.push(lte(journalEntries.date, to));
    const rows = await this.db.select({ id: journalLines.accountId, debit: sql<string>`sum(${journalLines.debit})::text`, credit: sql<string>`sum(${journalLines.credit})::text` }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).where(and(...c)).groupBy(journalLines.accountId);
    const chart = await this.ensureChart(companyId); return chart.map((a) => { const r = rows.find((x) => x.id === a.id); const debit = D(r?.debit), credit = D(r?.credit); return { ...a, debit, credit, net: debit.minus(credit) }; });
  }
  async statements(companyId: string, from: string, to: string) {
    const per = await this.balances(companyId, from, to); const get = (k: string) => per.find((x) => x.systemKey === k)?.net ?? D(0);
    const income = per.filter((x) => x.type === 'INGRESO' && x.imputable); const exp = per.filter((x) => x.type === 'EGRESO' && x.imputable);
    const sales = get('VENTAS').neg(); const cmv = get('CMV'); const gross = sales.minus(cmv); const opex = ['G_ADMINISTRACION', 'G_COMERCIALIZACION', 'G_FINANCIERO', 'G_IMPUESTOS'].reduce((t, k) => t.plus(get(k)), D(0)); const other = get('OTROS_INGRESOS').neg().minus(get('OTROS_EGRESOS'));
    return { from, to, sales: money(sales), cmv: money(cmv), grossProfit: money(gross), grossMarginPct: sales.isZero() ? '0.0' : gross.div(sales).times(100).toFixed(1), expenses: Object.fromEntries(['G_ADMINISTRACION', 'G_COMERCIALIZACION', 'G_FINANCIERO', 'G_IMPUESTOS'].map((k) => [k, money(get(k))])), otherNet: money(other), netResult: money(gross.minus(opex).plus(other)),
      incomeAccounts: income.filter((x) => !x.net.isZero()).map((x) => ({ code: x.code, name: x.name, amount: money(x.net.neg()) })), expenseAccounts: exp.filter((x) => !x.net.isZero()).map((x) => ({ code: x.code, name: x.name, amount: money(x.net) })) };
  }
}

@Controller('accounting')
class AccountingController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: AccountingService, private readonly audit: AuditService) {}
  @Post('sync') @HttpCode(200) @Requires('contabilidad.gestionar') sync(@CurrentActor() a: Actor) { return this.svc.sync(a); }
  @Get('accounts') @Requires('contabilidad.ver') async accounts(@CurrentActor() a: Actor) { return (await this.svc.ensureChart(a.companyId)).sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true })); }
  @Post('accounts') @Requires('contabilidad.gestionar')
  async createAccount(@CurrentActor() a: Actor, @Body() b: AccountDto) {
    await this.svc.ensureChart(a.companyId); if (b.parentId) { const [p] = await this.db.select().from(chartAccounts).where(and(eq(chartAccounts.id, b.parentId), eq(chartAccounts.companyId, a.companyId))); if (!p) throw new NotFoundException('Cuenta madre inexistente'); if (p.type !== b.type) throw new BadRequestException('La cuenta tiene que ser del mismo tipo que su cuenta madre'); }
    try { const [r] = await this.db.insert(chartAccounts).values({ companyId: a.companyId, code: b.code, name: b.name, type: b.type, parentId: b.parentId }).returning(); return r; } catch (e: any) { if (e?.code === '23505' || String(e?.message).includes('chart_unique')) throw new ConflictException('Ya existe una cuenta con ese código'); throw e; }
  }
  @Get('journal') @Requires('contabilidad.ver')
  async journal(@CurrentActor() a: Actor, @Query('from') from?: string, @Query('to') to?: string, @Query('sourceType') sourceType?: string, @Query('limit') limit = '100') {
    await this.svc.sync(a); const c = [eq(journalEntries.companyId, a.companyId)]; if (from) c.push(gte(journalEntries.date, from)); if (to) c.push(lte(journalEntries.date, to)); if (sourceType) c.push(eq(journalEntries.sourceType, sourceType));
    const es = await this.db.select().from(journalEntries).where(and(...c)).orderBy(desc(journalEntries.number)).limit(Math.min(Number(limit) || 100, 500)); if (!es.length) return [];
    const ls = await this.db.select({ l: journalLines, code: chartAccounts.code, name: chartAccounts.name }).from(journalLines).innerJoin(chartAccounts, eq(chartAccounts.id, journalLines.accountId)).where(inArray(journalLines.entryId, es.map((e) => e.id)));
    return es.map((e) => ({ ...e, lines: ls.filter((l) => l.l.entryId === e.id).map((l) => ({ accountId: l.l.accountId, code: l.code, name: l.name, debit: l.l.debit, credit: l.l.credit, note: l.l.note })) }));
  }
  @Post('entries') @Requires('contabilidad.gestionar')
  async manual(@CurrentActor() a: Actor, @Body() b: ManualEntryDto) {
    const chart = await this.svc.ensureChart(a.companyId); let dr = D(0), cr = D(0);
    for (const l of b.lines) { const acc = chart.find((x) => x.id === l.accountId); if (!acc) throw new NotFoundException('Cuenta inexistente'); if (!acc.imputable) throw new BadRequestException(`La cuenta ${acc.code} no es imputable`); const d = D(l.debit ?? 0), c = D(l.credit ?? 0); if (d.lt(0) || c.lt(0) || (d.gt(0) && c.gt(0)) || (d.isZero() && c.isZero())) throw new BadRequestException('Cada línea debe tener un importe en el debe o en el haber'); dr = dr.plus(d); cr = cr.plus(c); }
    if (!dr.eq(cr)) throw new BadRequestException(`El asiento no cuadra: debe ${money(dr)} y haber ${money(cr)}`);
    return this.db.transaction(async (tx) => { const [c] = await tx.update(companies).set({ lastJournalNumber: sql`${companies.lastJournalNumber} + 1` }).where(eq(companies.id, a.companyId)).returning({ n: companies.lastJournalNumber });
      const [e] = await tx.insert(journalEntries).values({ companyId: a.companyId, number: c.n, date: b.date, description: b.description, userId: a.id }).returning(); await tx.insert(journalLines).values(b.lines.map((l) => ({ entryId: e.id, accountId: l.accountId, debit: money(l.debit ?? 0), credit: money(l.credit ?? 0), note: l.note })));
      await this.audit.log(tx, a, { action: 'ASIENTO_MANUAL', entity: 'journal_entry', entityId: e.id, after: { number: c.n, total: money(dr) } }); return e; });
  }
  @Post('entries/:id/reverse') @HttpCode(200) @Requires('contabilidad.gestionar')
  async reverse(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: ReasonDto) {
    const [e] = await this.db.select().from(journalEntries).where(and(eq(journalEntries.id, id), eq(journalEntries.companyId, a.companyId))); if (!e) throw new NotFoundException('Asiento inexistente');
    if (e.sourceType) throw new BadRequestException('Los asientos automáticos se corrigen anulando el documento de origen'); const [ex] = await this.db.select().from(journalEntries).where(eq(journalEntries.reversesId, id)); if (ex || e.reversesId) throw new ConflictException('Ese asiento ya fue revertido o es una reversa');
    const ls = await this.db.select().from(journalLines).where(eq(journalLines.entryId, id));
    return this.db.transaction(async (tx) => { const [c] = await tx.update(companies).set({ lastJournalNumber: sql`${companies.lastJournalNumber} + 1` }).where(eq(companies.id, a.companyId)).returning({ n: companies.lastJournalNumber });
      const [r] = await tx.insert(journalEntries).values({ companyId: a.companyId, number: c.n, date: todayAR(), description: `Reversa del asiento ${e.number}: ${b.reason}`, reversesId: id, userId: a.id }).returning(); await tx.insert(journalLines).values(ls.map((l) => ({ entryId: r.id, accountId: l.accountId, debit: l.credit, credit: l.debit })));
      await this.audit.log(tx, a, { action: 'ASIENTO_REVERTIR', entity: 'journal_entry', entityId: id, reason: b.reason }); return r; });
  }
  @Get('ledger/:accountId') @Requires('contabilidad.ver')
  async ledger(@CurrentActor() a: Actor, @Param('accountId', ParseUUIDPipe) accountId: string, @Query('from') from?: string, @Query('to') to?: string) {
    await this.svc.sync(a); const [acc] = await this.db.select().from(chartAccounts).where(and(eq(chartAccounts.id, accountId), eq(chartAccounts.companyId, a.companyId))); if (!acc) throw new NotFoundException('Cuenta inexistente');
    const rows = await this.db.select({ date: journalEntries.date, number: journalEntries.number, description: journalEntries.description, debit: journalLines.debit, credit: journalLines.credit }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).where(and(eq(journalLines.accountId, accountId), eq(journalEntries.companyId, a.companyId), ...(to ? [lte(journalEntries.date, to)] : []))).orderBy(asc(journalEntries.date), asc(journalEntries.number));
    let bal = D(0), opening = D(0); const out: any[] = []; for (const r of rows) { bal = bal.plus(r.debit).minus(r.credit); if (from && r.date < from) { opening = bal; continue; } out.push({ ...r, balance: money(bal) }); }
    return { account: acc, opening: money(opening), rows: out, closing: money(bal) };
  }
  @Get('trial-balance') @Requires('contabilidad.ver')
  async trial(@CurrentActor() a: Actor, @Query('from') from?: string, @Query('to') to?: string) {
    await this.svc.sync(a); const rows = (await this.svc.balances(a.companyId, from, to)).filter((r) => r.imputable && (!r.debit.isZero() || !r.credit.isZero())).sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true }));
    const debit = rows.reduce((t, r) => t.plus(r.debit), D(0)), credit = rows.reduce((t, r) => t.plus(r.credit), D(0));
    return { rows: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, type: r.type, debit: money(r.debit), credit: money(r.credit), debtor: money(r.net.gt(0) ? r.net : 0), creditor: money(r.net.lt(0) ? r.net.neg() : 0) })), totalDebit: money(debit), totalCredit: money(credit), balanced: debit.eq(credit) };
  }
  @Get('income-statement') @Requires('contabilidad.ver') async income(@CurrentActor() a: Actor, @Query('from') from = `${todayAR().slice(0, 7)}-01`, @Query('to') to = todayAR()) { await this.svc.sync(a); return this.svc.statements(a.companyId, from, to); }
  @Get('balance-sheet') @Requires('contabilidad.ver')
  async balanceSheet(@CurrentActor() a: Actor, @Query('to') to = todayAR()) {
    await this.svc.sync(a); const bs = await this.svc.balances(a.companyId, undefined, to); const sum = (t: string, sign = 1) => bs.filter((x) => x.type === t && x.imputable).reduce((s, x) => s.plus(x.net.times(sign)), D(0));
    const assets = sum('ACTIVO'), liab = sum('PASIVO', -1), eq0 = sum('PATRIMONIO', -1), result = sum('INGRESO', -1).minus(sum('EGRESO'));
    const list = (t: string, sign = 1) => bs.filter((x) => x.type === t && x.imputable && !x.net.isZero()).sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true })).map((x) => ({ code: x.code, name: x.name, amount: money(x.net.times(sign)) }));
    return { to, assets: money(assets), liabilities: money(liab), equity: money(eq0), periodResult: money(result), totalLiabilitiesAndEquity: money(liab.plus(eq0).plus(result)), balanced: assets.eq(liab.plus(eq0).plus(result)), assetAccounts: list('ACTIVO'), liabilityAccounts: list('PASIVO', -1), equityAccounts: list('PATRIMONIO', -1) };
  }
  /** Libro IVA del mes: ventas según los comprobantes cargados; compras y gastos según su IVA crédito. */
  @Get('vat-book') @Requires('iva.ver')
  async vat(@CurrentActor() a: Actor, @Query('month') month = todayAR().slice(0, 7)) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('Mes inválido (AAAA-MM)'); await this.svc.sync(a); const from = `${month}-01`, to = `${month}-31`;
    const sales = await this.db.select({ v: fiscalVouchers }).from(fiscalVouchers).where(and(eq(fiscalVouchers.companyId, a.companyId), eq(fiscalVouchers.status, 'VIGENTE'), gte(fiscalVouchers.issueDate, from), lte(fiscalVouchers.issueDate, to))).orderBy(fiscalVouchers.issueDate);
    const df = await this.db.select({ id: journalEntries.sourceId, net: sql<string>`sum(${journalLines.credit} - ${journalLines.debit})::text` }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).innerJoin(chartAccounts, eq(chartAccounts.id, journalLines.accountId)).where(and(eq(journalEntries.companyId, a.companyId), eq(journalEntries.sourceType, 'IVA_DF'), eq(chartAccounts.systemKey, 'IVA_DF'))).groupBy(journalEntries.sourceId);
    const vatOf = (id: string) => df.filter((d) => d.id!.split('#')[0] === id).reduce((t, d) => t.plus(d.net), D(0));
    const ventas = sales.map(({ v }) => { const sign = v.type.startsWith('NOTA_CREDITO') ? -1 : 1; const vat = vatOf(v.id); const total = D(v.total).times(sign); return { date: v.issueDate, type: v.type, number: `${String(v.pointOfSale).padStart(4, '0')}-${String(v.number).padStart(8, '0')}`, cuit: v.cuit, net: money(total.minus(vat)), vat: money(vat), total: money(total) }; });
    const compras = (await this.db.select().from(purchaseReceipts).where(and(eq(purchaseReceipts.companyId, a.companyId), eq(purchaseReceipts.status, 'VIGENTE'), gte(purchaseReceipts.docDate, from), lte(purchaseReceipts.docDate, to)))).filter((r) => !D(r.vatTotal).isZero()).map((r) => ({ date: r.docDate, type: r.docType, number: r.docNumber, net: money(D(r.total).minus(r.vatTotal)), vat: money(r.vatTotal), total: money(r.total) }));
    const gastos = (await this.db.select().from(expenses).where(and(eq(expenses.companyId, a.companyId), sql`${expenses.status} <> 'ANULADO'`, gte(expenses.date, from), lte(expenses.date, to)))).filter((e) => !D(e.vat).isZero()).map((e) => ({ date: e.date, type: e.voucherType ?? 'GASTO', number: e.voucherNumber ?? '', net: money(e.net), vat: money(e.vat), total: money(e.total) }));
    const cf = [...compras, ...gastos]; const sum = (xs: { vat: string }[]) => xs.reduce((t, x) => t.plus(x.vat), D(0)); const debito = sum(ventas), credito = sum(cf);
    return { month, ventas, compras: cf, ivaDebito: money(debito), ivaCredito: money(credito), saldo: money(debito.minus(credito)), saldoTipo: debito.gte(credito) ? 'A_PAGAR' : 'A_FAVOR', nota: 'El IVA débito se calcula sobre los comprobantes cargados (no sobre las ventas sin facturar).' };
  }
}
@Module({ providers: [AccountingService], controllers: [AccountingController], exports: [AccountingService] }) export class AccountingModule {}
