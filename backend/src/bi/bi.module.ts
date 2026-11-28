import { BadRequestException, Controller, Get, Inject, Injectable, Module, Param, Query } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { NIL, branchScope } from '../common/scope';
import { D, money, todayAR } from '../common/money';

export const rowsOf = async <T = any>(db: Db, q: SQL): Promise<T[]> => { const r: any = await db.execute(q); return (r.rows ?? r) as T[]; };
const ymd = (s: string) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new BadRequestException('Fecha inválida (AAAA-MM-DD)'); return s; };
export function salesFilter(a: Actor, from: string, to: string): SQL {
  const sc = branchScope(a); const parts: SQL[] = [sql`b.company_id = ${a.companyId}`, sql`s.status not in ('ANULADA','BORRADOR')`, sql`s.created_at >= ${`${from}T00:00:00-03:00`}::timestamptz`, sql`s.created_at <= ${`${to}T23:59:59.999-03:00`}::timestamptz`];
  if (sc) parts.push(sql`s.branch_id in (${sql.join((sc.length ? sc : [NIL]).map((i) => sql`${i}::uuid`), sql`, `)})`); return sql.join(parts, sql` and `);
}
const FROM_SALES = sql`from sale_lines l join sales s on s.id = l.sale_id join branches b on b.id = s.branch_id join products p on p.id = l.product_id`;
const QTY = sql`coalesce(l.quantity_delivered, l.quantity_requested)`; const NET = sql`(l.total / (1 + p.vat_rate / 100))`; const COST = sql`(${QTY} * l.unit_cost)`;
const monthStart = () => `${todayAR().slice(0, 7)}-01`;

@Injectable()
export class BiService {
  constructor(@Inject(DB) private readonly db: Db) {}
  period(from?: string, to?: string) { const f = ymd(from ?? monthStart()), t = ymd(to ?? todayAR()); if (f > t) throw new BadRequestException('"Desde" no puede ser posterior a "hasta"'); return { f, t }; }
  async summary(a: Actor, from: string, to: string) {
    const w = salesFilter(a, from, to); const margins = can(a, 'reportes.margenes');
    const [t] = await rowsOf(this.db, sql`select count(distinct s.id)::int as n, coalesce(sum(l.total),0)::text as revenue, coalesce(sum(${NET}),0)::text as net, coalesce(sum(${COST}),0)::text as cost ${FROM_SALES} where ${w}`);
    const daily = await rowsOf(this.db, sql`select (s.created_at at time zone 'America/Argentina/Buenos_Aires')::date::text as day, count(distinct s.id)::int as n, coalesce(sum(l.total),0)::text as revenue ${FROM_SALES} where ${w} group by 1 order by 1`);
    const n = Number(t.n); const rev = D(t.revenue); const net = D(t.net); const cost = D(t.cost);
    return { from, to, salesCount: n, revenue: money(rev), netRevenue: money(net), averageTicket: n ? money(rev.div(n)) : '0.00', ...(margins ? { cost: money(cost), margin: money(net.minus(cost)), marginPct: net.isZero() ? '0.0' : net.minus(cost).div(net).times(100).toFixed(1) } : {}), daily };
  }
  async by(a: Actor, dim: 'product' | 'customer' | 'category' | 'branch' | 'salesperson' | 'payment', from: string, to: string, limit: number) {
    const w = salesFilter(a, from, to); const margins = can(a, 'reportes.margenes');
    const cfg = { product: { sel: sql`p.id::text as id, p.code as code, p.name as name`, grp: sql`p.id, p.code, p.name`, join: sql`` }, customer: { sel: sql`c.id::text as id, c.code as code, c.trade_name as name`, grp: sql`c.id, c.code, c.trade_name`, join: sql`join customers c on c.id = s.customer_id` },
      category: { sel: sql`coalesce(pc.id::text,'-') as id, coalesce(pc.name,'Sin categoría') as name`, grp: sql`pc.id, pc.name`, join: sql`left join product_categories pc on pc.id = p.category_id` }, branch: { sel: sql`b.id::text as id, b.name as name`, grp: sql`b.id, b.name`, join: sql`` },
      salesperson: { sel: sql`u.id::text as id, u.full_name as name`, grp: sql`u.id, u.full_name`, join: sql`join users u on u.id = s.created_by_id` }, payment: { sel: sql`s.payment_term as id, s.payment_term as name`, grp: sql`s.payment_term`, join: sql`` } }[dim];
    const rows = await rowsOf(this.db, sql`select ${cfg.sel}, coalesce(sum(${QTY}),0)::text as quantity, coalesce(sum(l.total),0)::text as revenue, coalesce(sum(${NET}),0)::text as net, coalesce(sum(${COST}),0)::text as cost, count(distinct s.id)::int as sales ${FROM_SALES} ${cfg.join} where ${w} group by ${cfg.grp} order by sum(l.total) desc limit ${limit}`);
    const total = rows.reduce((t, r) => t.plus(r.revenue), D(0));
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, quantity: r.quantity, revenue: money(r.revenue), share: total.isZero() ? '0.0' : D(r.revenue).div(total).times(100).toFixed(1), sales: r.sales, ...(margins ? { margin: money(D(r.net).minus(r.cost)), marginPct: D(r.net).isZero() ? '0.0' : D(r.net).minus(r.cost).div(r.net).times(100).toFixed(1) } : {}) }));
  }
  /** Clasificación ABC (Pareto): A = primeros productos que suman el 80 % de las ventas, B hasta el 95 %, C el resto. */
  async abc(a: Actor, from: string, to: string) {
    const rows = await this.by(a, 'product', from, to, 5000); const total = rows.reduce((t, r) => t.plus(r.revenue), D(0)); let acc = D(0);
    const items = rows.map((r) => { const before = total.isZero() ? D(0) : acc.div(total).times(100); acc = acc.plus(r.revenue); return { id: r.id, code: r.code, name: r.name, revenue: r.revenue, cumulativePct: total.isZero() ? '0.0' : acc.div(total).times(100).toFixed(1), class: before.lt(80) ? 'A' : before.lt(95) ? 'B' : 'C' }; });
    const count = (k: string) => items.filter((i) => i.class === k).length; return { from, to, summary: { A: count('A'), B: count('B'), C: count('C') }, items };
  }
  /** Antigüedad de la deuda: el saldo de cada cliente se asigna a sus ventas a cuenta corriente más recientes. */
  async aging(a: Actor) {
    const sc = branchScope(a); const bf = sc ? sql`and s.branch_id in (${sql.join((sc.length ? sc : [NIL]).map((i) => sql`${i}::uuid`), sql`, `)})` : sql``;
    const debtors = await rowsOf(this.db, sql`select c.id::text as id, c.trade_name as name, c.payment_term_days as terms, sum(l.amount)::text as bal from customer_ledger l join customers c on c.id = l.customer_id where c.company_id = ${a.companyId} group by c.id having sum(l.amount) > 0 order by sum(l.amount) desc`);
    const buckets = { current: D(0), d1_30: D(0), d31_60: D(0), d61_90: D(0), d90plus: D(0) }; const out: any[] = []; const now = Date.now();
    for (const d of debtors) {
      let left = D(d.bal); const ss = await rowsOf(this.db, sql`select s.total::text as total, s.created_at as at from sales s where s.customer_id = ${d.id}::uuid and s.status <> 'ANULADA' and s.payment_term = 'CUENTA_CORRIENTE' ${bf} order by s.created_at desc`);
      const own = { current: D(0), d1_30: D(0), d31_60: D(0), d61_90: D(0), d90plus: D(0) }; const put = (amt: any, at: Date | null) => { const overdue = at ? Math.floor((now - at.getTime()) / 86400000) - Number(d.terms) : 999; const k = overdue <= 0 ? 'current' : overdue <= 30 ? 'd1_30' : overdue <= 60 ? 'd31_60' : overdue <= 90 ? 'd61_90' : 'd90plus'; own[k] = own[k].plus(amt); buckets[k] = buckets[k].plus(amt); };
      for (const s of ss) { if (left.lte(0)) break; const part = D(s.total).lt(left) ? D(s.total) : left; put(part, new Date(s.at)); left = left.minus(part); } if (left.gt(0)) put(left, null);
      out.push({ customerId: d.id, name: d.name, balance: money(d.bal), ...Object.fromEntries(Object.entries(own).map(([k, v]) => [k, money(v)])) });
    }
    return { total: money(debtors.reduce((t, d) => t.plus(d.bal), D(0))), buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, money(v)])), customers: out };
  }
  async stockValuation(a: Actor) {
    const sc = branchScope(a); const bf = sc ? sql`and w.branch_id in (${sql.join((sc.length ? sc : [NIL]).map((i) => sql`${i}::uuid`), sql`, `)})` : sql``; const costs = can(a, 'productos.ver_costos');
    const rows = await rowsOf(this.db, sql`select w.name as warehouse, coalesce(pc.name,'Sin categoría') as category, sum(sb.on_hand * p.cost)::text as cost_value, sum(sb.on_hand * p.price)::text as sale_value, count(*)::int as products from stock_balances sb join warehouses w on w.id = sb.warehouse_id join branches b on b.id = w.branch_id join products p on p.id = sb.product_id left join product_categories pc on pc.id = p.category_id where b.company_id = ${a.companyId} and sb.on_hand > 0 ${bf} group by w.name, pc.name order by 3 desc`);
    const tot = rows.reduce((t, r) => ({ cost: t.cost.plus(r.cost_value), sale: t.sale.plus(r.sale_value) }), { cost: D(0), sale: D(0) });
    return { ...(costs ? { totalCost: money(tot.cost) } : {}), totalSale: money(tot.sale), rows: rows.map((r) => ({ warehouse: r.warehouse, category: r.category, products: r.products, saleValue: money(r.sale_value), ...(costs ? { costValue: money(r.cost_value) } : {}) })) };
  }
}

@Controller('bi')
class BiController {
  constructor(private readonly svc: BiService) {}
  @Get('summary') @Requires('reportes.ver') summary(@CurrentActor() a: Actor, @Query('from') from?: string, @Query('to') to?: string) { const p = this.svc.period(from, to); return this.svc.summary(a, p.f, p.t); }
  @Get('sales-by/:dim') @Requires('reportes.ver')
  by(@CurrentActor() a: Actor, @Param('dim') dim: string, @Query('from') from?: string, @Query('to') to?: string, @Query('limit') limit = '50') {
    if (!['product', 'customer', 'category', 'branch', 'salesperson', 'payment'].includes(dim)) throw new BadRequestException('Dimensión inválida');
    const p = this.svc.period(from, to); return this.svc.by(a, dim as any, p.f, p.t, Math.min(Number(limit) || 50, 500));
  }
  @Get('abc') @Requires('reportes.ver') abc(@CurrentActor() a: Actor, @Query('from') from?: string, @Query('to') to?: string) { const p = this.svc.period(from, to); return this.svc.abc(a, p.f, p.t); }
  @Get('receivables-aging') @Requires('reportes.ver') aging(@CurrentActor() a: Actor) { return this.svc.aging(a); }
  @Get('stock-valuation') @Requires('reportes.ver') stock(@CurrentActor() a: Actor) { return this.svc.stockValuation(a); }
}
@Module({ providers: [BiService], controllers: [BiController], exports: [BiService] }) export class BiModule {}
