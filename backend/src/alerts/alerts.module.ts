import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, Param, Post, Query } from '@nestjs/common';
import { IsInt, Max, Min } from 'class-validator';
import { and, eq, gt, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { alertSnoozes } from '../db/schema';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { NIL, branchScope } from '../common/scope';
import { D, money, todayAR } from '../common/money';
import { rowsOf } from '../bi/bi.module';

export type Alert = { key: string; kind: string; severity: 'CRITICA' | 'ALTA' | 'MEDIA' | 'BAJA'; title: string; detail: string; entityType?: string; entityId?: string; amount?: string };
const RANK = { CRITICA: 0, ALTA: 1, MEDIA: 2, BAJA: 3 };
class SnoozeDto { @IsInt() @Min(1) @Max(24 * 30) hours!: number }

@Injectable()
export class AlertsService {
  constructor(@Inject(DB) private readonly db: Db) {}
  private bf(a: Actor, col: string) { const sc = branchScope(a); return sc ? sql`and ${sql.raw(col)} in (${sql.join((sc.length ? sc : [NIL]).map((i) => sql`${i}::uuid`), sql`, `)})` : sql``; }
  /** Las alertas se calculan en el momento a partir de los datos; lo único que se guarda son las pospuestas. */
  async compute(a: Actor): Promise<Alert[]> {
    const out: Alert[] = []; const today = todayAR(); const co = a.companyId;
    const qs = (await rowsOf(this.db, sql`select quality_settings as q from companies where id = ${co}`))[0]?.q ?? {}; const win = Math.max(10, ...((qs.expiryAlertDays as number[]) ?? [10])); const missingH = Number(qs.missingReadingHours ?? 12);
    if (can(a, 'calidad.ver')) {
      for (const r of await rowsOf(this.db, sql`select c.id::text as id, c.name, c.min_temp::float as mn, c.max_temp::float as mx, t.temperature::float as temp, t.measured_at, t.in_range from cold_chambers c left join lateral (select * from temperature_logs where chamber_id = c.id order by measured_at desc limit 1) t on true where c.company_id = ${co} and c.active`)) {
        if (r.temp != null && !r.in_range) out.push({ key: `CAMARA_FUERA:${r.id}`, kind: 'CAMARA_FUERA_DE_RANGO', severity: 'CRITICA', title: `Cámara fuera de rango: ${r.name}`, detail: `Última lectura ${r.temp} °C (permitido ${r.mn} a ${r.mx} °C).`, entityType: 'chamber', entityId: r.id });
        else if (r.temp == null || Date.now() - new Date(r.measured_at).getTime() > missingH * 3600_000) out.push({ key: `CAMARA_SIN_LECTURA:${r.id}`, kind: 'CAMARA_SIN_LECTURA', severity: 'MEDIA', title: `Sin lectura de temperatura: ${r.name}`, detail: `No hay registros en las últimas ${missingH} horas.`, entityType: 'chamber', entityId: r.id });
      }
      for (const r of await rowsOf(this.db, sql`select h.id::text as id, p.name, l.lot_code, h.kind, h.placed_at from quarantine_holds h join lots l on l.id = h.lot_id join products p on p.id = l.product_id where h.company_id = ${co} and h.status = 'ACTIVA'`)) {
        const d = Math.floor((Date.now() - new Date(r.placed_at).getTime()) / 86400000);
        out.push({ key: `CUARENTENA:${r.id}`, kind: 'CUARENTENA_ACTIVA', severity: d > 3 ? 'ALTA' : 'MEDIA', title: `En cuarentena: ${r.name} (${r.lot_code})`, detail: `Motivo ${r.kind}; hace ${d} día(s). Hay que liberarlo o descartarlo.`, entityType: 'lot', entityId: r.id });
      }
      for (const r of await rowsOf(this.db, sql`select x.id::text as id, x.description, x.due_date, i.number from corrective_actions x join quality_incidents i on i.id = x.incident_id where x.company_id = ${co} and x.status = 'PENDIENTE' and x.due_date is not null and x.due_date < ${today}`))
        out.push({ key: `ACCION_VENCIDA:${r.id}`, kind: 'ACCION_CORRECTIVA_VENCIDA', severity: 'ALTA', title: `Acción correctiva vencida (incidente #${r.number})`, detail: `${r.description}. Vencía el ${r.due_date}.`, entityType: 'incident', entityId: r.id });
      for (const r of await rowsOf(this.db, sql`select f.id::text as id, f.number, count(*) filter (where c.status = 'PENDIENTE')::int as pend from food_recalls f left join recall_customers c on c.recall_id = f.id where f.company_id = ${co} and f.status = 'ABIERTO' group by f.id`))
        out.push({ key: `RETIRO:${r.id}`, kind: 'RETIRO_ABIERTO', severity: 'CRITICA', title: `Retiro de producto #${r.number} abierto`, detail: r.pend ? `${r.pend} cliente(s) sin notificar.` : 'Falta la disposición final o el cierre.', entityType: 'recall', entityId: r.id });
    }
    if (can(a, 'inventario.ver')) {
      for (const r of await rowsOf(this.db, sql`select p.id::text as id, p.name, sum(sb.on_hand)::float as stock, p.min_stock::float as min from products p join stock_balances sb on sb.product_id = p.id join warehouses w on w.id = sb.warehouse_id where p.company_id = ${co} and p.active and p.min_stock > 0 ${this.bf(a, 'w.branch_id')} group by p.id having sum(sb.on_hand) <= p.min_stock order by 3`))
        out.push({ key: `STOCK_BAJO:${r.id}`, kind: 'STOCK_BAJO', severity: r.stock <= 0 ? 'CRITICA' : 'ALTA', title: r.stock <= 0 ? `Sin stock: ${r.name}` : `Stock bajo: ${r.name}`, detail: `Quedan ${r.stock} (mínimo ${r.min}).`, entityType: 'product', entityId: r.id });
      for (const r of await rowsOf(this.db, sql`select l.id::text as id, p.name, l.lot_code, l.expiry_date, sum(lb.on_hand)::float as qty from lot_balances lb join lots l on l.id = lb.lot_id join products p on p.id = l.product_id join warehouses w on w.id = lb.warehouse_id where p.company_id = ${co} and lb.on_hand > 0 and l.status = 'ACTIVO' and l.expiry_date <= ((${today}::date + ${win}::int)::text) ${this.bf(a, 'w.branch_id')} group by l.id, p.name order by l.expiry_date`)) {
        const days = Math.round((new Date(r.expiry_date).getTime() - new Date(today).getTime()) / 86400000);
        out.push({ key: `VENCIMIENTO:${r.id}`, kind: days < 0 ? 'LOTE_VENCIDO' : 'VENCIMIENTO_PROXIMO', severity: days < 0 ? 'CRITICA' : days <= 7 ? 'ALTA' : 'MEDIA', title: days < 0 ? `Lote vencido: ${r.name} (${r.lot_code})` : `Vence en ${days} día(s): ${r.name} (${r.lot_code})`, detail: `${r.qty} unidades en stock. Vencimiento ${r.expiry_date}.`, entityType: 'lot', entityId: r.id });
      }
    }
    if (can(a, 'cuentacorriente.ver')) {
      for (const r of await rowsOf(this.db, sql`select c.id::text as id, c.trade_name as name, sum(l.amount)::text as bal, c.credit_limit::text as lim from customers c join customer_ledger l on l.customer_id = c.id where c.company_id = ${co} and c.credit_limit is not null group by c.id having sum(l.amount) > c.credit_limit`))
        out.push({ key: `CREDITO_EXCEDIDO:${r.id}`, kind: 'CREDITO_EXCEDIDO', severity: 'ALTA', title: `Límite de crédito excedido: ${r.name}`, detail: `Debe ${money(r.bal)} y su límite es ${money(r.lim)}.`, entityType: 'customer', entityId: r.id, amount: money(r.bal) });
      for (const r of await rowsOf(this.db, sql`select c.id::text as id, c.trade_name as name, sum(l.amount)::text as bal, c.payment_term_days as terms, (select min(s.created_at) from sales s where s.customer_id = c.id and s.status <> 'ANULADA' and s.payment_term = 'CUENTA_CORRIENTE') as first from customers c join customer_ledger l on l.customer_id = c.id where c.company_id = ${co} group by c.id having sum(l.amount) > 0`)) {
        const age = r.first ? Math.floor((Date.now() - new Date(r.first).getTime()) / 86400000) - Number(r.terms) : 0; if (age > 30) out.push({ key: `DEUDA_VENCIDA:${r.id}`, kind: 'DEUDA_VENCIDA', severity: age > 60 ? 'ALTA' : 'MEDIA', title: `Deuda con más de ${age > 60 ? 60 : 30} días de vencida: ${r.name}`, detail: `Saldo ${money(r.bal)}.`, entityType: 'customer', entityId: r.id, amount: money(r.bal) });
      }
    }
    if (can(a, 'tesoreria.ver')) {
      for (const r of await rowsOf(this.db, sql`select id::text as id, kind, number, bank, amount::text as amount, due_date from cheques where company_id = ${co} and ((kind = 'RECIBIDO' and status = 'EN_CARTERA') or (kind = 'PROPIO' and status = 'EMITIDO')) and due_date <= ((${today}::date + 3)::text) order by due_date`))
        out.push({ key: `CHEQUE:${r.id}`, kind: r.kind === 'RECIBIDO' ? 'CHEQUE_POR_DEPOSITAR' : 'CHEQUE_PROPIO_POR_VENCER', severity: r.due_date < today ? 'ALTA' : 'MEDIA', title: r.kind === 'RECIBIDO' ? `Cheque para depositar (${r.due_date}): ${r.bank} ${r.number}` : `Se vence tu cheque (${r.due_date}): ${r.bank} ${r.number}`, detail: `Importe ${money(r.amount)}.`, entityType: 'cheque', entityId: r.id, amount: money(r.amount) });
      for (const r of await rowsOf(this.db, sql`select id::text as id, description, total::text as total, coalesce(due_date, date) as due from expenses where company_id = ${co} and status = 'A_PAGAR' and coalesce(due_date, date) <= ((${today}::date + 3)::text)`))
        out.push({ key: `GASTO:${r.id}`, kind: 'GASTO_A_PAGAR', severity: r.due < today ? 'ALTA' : 'MEDIA', title: `Gasto a pagar (${r.due}): ${r.description}`, detail: `Importe ${money(r.total)}.`, entityType: 'expense', entityId: r.id, amount: money(r.total) });
    }
    if (can(a, 'proveedores.cuenta_corriente')) {
      for (const r of await rowsOf(this.db, sql`select s.id::text as id, s.name, sum(l.amount)::text as bal, s.payment_term_days as terms, (select min(r.doc_date) from purchase_receipts r where r.supplier_id = s.id and r.status = 'VIGENTE') as first from suppliers s join supplier_ledger l on l.supplier_id = s.id where s.company_id = ${co} group by s.id having sum(l.amount) > 0`)) {
        if (!r.first) continue; const late = Math.floor((Date.now() - new Date(r.first).getTime()) / 86400000) - Number(r.terms); if (late >= -3) out.push({ key: `PAGO_PROV:${r.id}`, kind: 'PAGO_PROVEEDOR', severity: late > 0 ? 'ALTA' : 'MEDIA', title: late > 0 ? `Deuda vencida con ${r.name}` : `Vence pronto la deuda con ${r.name}`, detail: `Saldo ${money(r.bal)}.`, entityType: 'supplier', entityId: r.id, amount: money(r.bal) });
      }
    }
    if (can(a, 'cajas.supervisar')) for (const r of await rowsOf(this.db, sql`select cs.id::text as id, cr.name from cash_sessions cs join cash_registers cr on cr.id = cs.cash_register_id where cs.status = 'ABIERTA' and cs.created_at < now() - interval '16 hours'`))
      out.push({ key: `CAJA_ABIERTA:${r.id}`, kind: 'CAJA_ABIERTA', severity: 'MEDIA', title: `Caja abierta hace más de 16 horas: ${r.name}`, detail: 'Conviene cerrarla y hacer el arqueo.', entityType: 'cash_session', entityId: r.id });
    if (can(a, 'facturacion.ver')) {
      const [r] = await rowsOf(this.db, sql`select count(*)::int as n, coalesce(sum(s.total),0)::text as total, min(s.created_at) as oldest from sales s join branches b on b.id = s.branch_id where b.company_id = ${co} and s.status not in ('ANULADA','BORRADOR') and s.fiscal_status = 'SIN_FACTURAR' and s.created_at < now() - interval '7 days'`);
      if (r.n > 0) out.push({ key: 'SIN_FACTURAR', kind: 'VENTAS_SIN_FACTURAR', severity: 'MEDIA', title: `${r.n} venta(s) con más de 7 días sin comprobante`, detail: `Suman ${money(r.total)}. Cargá los comprobantes de ARCA.`, amount: money(r.total) });
    }
    if (can(a, 'ventas.ver')) { // clientes que dejaron de comprar a su ritmo habitual (necesitan al menos 3 compras)
      for (const r of await rowsOf(this.db, sql`select c.id::text as id, c.trade_name as name, count(s.id)::int as n, min(s.created_at) as first, max(s.created_at) as last from customers c join sales s on s.customer_id = c.id and s.status <> 'ANULADA' where c.company_id = ${co} and c.active and c.kind <> 'CONSUMIDOR_FINAL' group by c.id having count(s.id) >= 3`)) {
        const interval = (new Date(r.last).getTime() - new Date(r.first).getTime()) / 86400000 / (r.n - 1); const since = (Date.now() - new Date(r.last).getTime()) / 86400000;
        if (interval >= 1 && since > Math.max(interval * 2.5, 7)) out.push({ key: `CLIENTE_INACTIVO:${r.id}`, kind: 'CLIENTE_INACTIVO', severity: 'BAJA', title: `${r.name} dejó de comprar`, detail: `Compraba cada ${Math.round(interval)} días y hace ${Math.round(since)} que no compra.`, entityType: 'customer', entityId: r.id });
      }
    }
    return out;
  }
  async list(a: Actor) {
    const all = await this.compute(a); const sn = await this.db.select().from(alertSnoozes).where(and(eq(alertSnoozes.userId, a.id), gt(alertSnoozes.until, new Date()))); const muted = new Set(sn.map((s) => s.alertKey));
    return all.filter((x) => !muted.has(x.key)).sort((x, y) => RANK[x.severity] - RANK[y.severity]);
  }
}

@Controller('alerts')
class AlertsController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: AlertsService) {}
  @Get() @Requires('alertas.ver') async list(@CurrentActor() a: Actor, @Query('severity') severity?: string, @Query('kind') kind?: string) { let r = await this.svc.list(a); if (severity) r = r.filter((x) => x.severity === severity); if (kind) r = r.filter((x) => x.kind === kind); return { count: r.length, bySeverity: { CRITICA: r.filter((x) => x.severity === 'CRITICA').length, ALTA: r.filter((x) => x.severity === 'ALTA').length, MEDIA: r.filter((x) => x.severity === 'MEDIA').length, BAJA: r.filter((x) => x.severity === 'BAJA').length }, alerts: r }; }
  @Post('snooze/:key') @HttpCode(200) @Requires('alertas.ver')
  async snooze(@CurrentActor() a: Actor, @Param('key') key: string, @Body() b: SnoozeDto) { const until = new Date(Date.now() + b.hours * 3600_000); await this.db.insert(alertSnoozes).values({ companyId: a.companyId, userId: a.id, alertKey: key, until }).onConflictDoUpdate({ target: [alertSnoozes.userId, alertSnoozes.alertKey], set: { until } }); return { key, until }; }
  @Delete('snooze/:key') @Requires('alertas.ver') async unsnooze(@CurrentActor() a: Actor, @Param('key') key: string) { await this.db.delete(alertSnoozes).where(and(eq(alertSnoozes.userId, a.id), eq(alertSnoozes.alertKey, key))); return { key }; }
}

/** Reposición sugerida: demanda diaria = 0,6 × (ventas 14 d / 14) + 0,4 × (ventas 30 d / 30). */
@Controller('replenishment')
class ReplenishmentController {
  constructor(@Inject(DB) private readonly db: Db) {}
  @Get() @Requires('compras.sugerencias')
  async suggest(@CurrentActor() a: Actor, @Query('coverDays') coverDays = '14', @Query('supplierId') supplierId?: string) {
    const cover = Math.min(Math.max(Number(coverDays) || 14, 1), 120);
    const rows = await rowsOf(this.db, sql`select p.id::text as id, p.code, p.name, p.sold_by_weight, p.min_stock::float as min,
      coalesce((select sum(sb.on_hand) from stock_balances sb join warehouses w on w.id = sb.warehouse_id where sb.product_id = p.id ${this.bf(a)}),0)::float as stock,
      coalesce((select sum(coalesce(l.quantity_delivered, l.quantity_requested)) from sale_lines l join sales s on s.id = l.sale_id join branches b on b.id = s.branch_id where l.product_id = p.id and s.status <> 'ANULADA' and s.created_at >= now() - interval '14 days' ${this.bf(a, 's.branch_id')}),0)::float as q14,
      coalesce((select sum(coalesce(l.quantity_delivered, l.quantity_requested)) from sale_lines l join sales s on s.id = l.sale_id join branches b on b.id = s.branch_id where l.product_id = p.id and s.status <> 'ANULADA' and s.created_at >= now() - interval '30 days' ${this.bf(a, 's.branch_id')}),0)::float as q30,
      (select r.supplier_id::text from purchase_receipt_lines rl join purchase_receipts r on r.id = rl.receipt_id where rl.product_id = p.id and r.status = 'VIGENTE' order by r.doc_date desc, r.created_at desc limit 1) as supplier_id,
      (select su.name from purchase_receipt_lines rl join purchase_receipts r on r.id = rl.receipt_id join suppliers su on su.id = r.supplier_id where rl.product_id = p.id and r.status = 'VIGENTE' order by r.doc_date desc, r.created_at desc limit 1) as supplier
      from products p where p.company_id = ${a.companyId} and p.active`);
    const items = rows.map((r) => { const daily = 0.6 * (r.q14 / 14) + 0.4 * (r.q30 / 30); const daysLeft = daily > 0 ? r.stock / daily : null; const target = Math.max(daily * cover, r.min); const need = Math.max(0, target - r.stock); const qty = r.sold_by_weight ? Math.ceil(need * 10) / 10 : Math.ceil(need);
      return { productId: r.id, code: r.code, name: r.name, stock: r.stock, minStock: r.min, dailyDemand: Math.round(daily * 100) / 100, daysOfStock: daysLeft === null ? null : Math.round(daysLeft * 10) / 10, suggestedQuantity: qty, supplierId: r.supplier_id, supplier: r.supplier, urgency: qty > 0 && (daysLeft !== null && daysLeft < 3 || r.stock <= 0 && daily > 0) ? 'ALTA' : qty > 0 ? 'NORMAL' : 'NINGUNA' }; })
      .filter((i) => i.suggestedQuantity > 0 && (!supplierId || i.supplierId === supplierId)).sort((x, y) => (x.urgency === 'ALTA' ? 0 : 1) - (y.urgency === 'ALTA' ? 0 : 1) || (x.daysOfStock ?? 9999) - (y.daysOfStock ?? 9999));
    const bySupplier = new Map<string, { supplierId: string | null; supplier: string; items: any[] }>(); for (const i of items) { const k = i.supplierId ?? '-'; const g = bySupplier.get(k) ?? { supplierId: i.supplierId, supplier: i.supplier ?? 'Sin proveedor habitual', items: [] as any[] }; g.items.push(i); bySupplier.set(k, g); }
    return { coverDays: cover, count: items.length, items, bySupplier: [...bySupplier.values()] };
  }
  private bf(a: Actor, col = 'w.branch_id') { const sc = branchScope(a); return sc ? sql`and ${sql.raw(col)} in (${sql.join((sc.length ? sc : [NIL]).map((i) => sql`${i}::uuid`), sql`, `)})` : sql``; }
}
@Module({ providers: [AlertsService], controllers: [AlertsController, ReplenishmentController], exports: [AlertsService] }) export class AlertsModule {}
