import { Controller, Get, Inject, Module } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { D, money, todayAR } from '../common/money';
import { AlertsModule, AlertsService } from '../alerts/alerts.module';
import { rowsOf, salesFilter } from '../bi/bi.module';

@Controller('dashboard')
class DashboardController {
  constructor(@Inject(DB) private readonly db: Db, private readonly alerts: AlertsService) {}
  @Get() @Requires('ventas.ver_propias')
  async get(@CurrentActor() a: Actor) {
    const today = todayAR(); const month = `${today.slice(0, 7)}-01`; const sum = async (from: string) => { const [r] = await rowsOf(this.db, sql`select count(distinct s.id)::int as n, coalesce(sum(s.total),0)::text as t from sales s join branches b on b.id = s.branch_id where ${salesFilter(a, from, today)}`); return { count: r.n, total: money(r.t) }; };
    const out: any = { today: await sum(today), month: await sum(month) };
    if (can(a, 'cuentacorriente.ver')) { const [r] = await rowsOf(this.db, sql`select coalesce(sum(b),0)::text as t from (select sum(l.amount) as b from customer_ledger l join customers c on c.id = l.customer_id where c.company_id = ${a.companyId} group by c.id having sum(l.amount) > 0) x`); out.receivables = money(r.t); }
    if (can(a, 'proveedores.cuenta_corriente')) { const [r] = await rowsOf(this.db, sql`select coalesce(sum(b),0)::text as t from (select sum(l.amount) as b from supplier_ledger l join suppliers s on s.id = l.supplier_id where s.company_id = ${a.companyId} group by s.id having sum(l.amount) > 0) x`); out.payables = money(r.t); }
    if (can(a, 'tesoreria.ver')) { const [r] = await rowsOf(this.db, sql`select (coalesce((select sum(opening_balance) from bank_accounts where company_id = ${a.companyId}),0) + coalesce((select sum(case when direction = 'IN' then amount else -amount end) from treasury_movements where company_id = ${a.companyId}),0))::text as t`); out.bankBalance = money(r.t); }
    if (can(a, 'facturacion.ver')) { const [r] = await rowsOf(this.db, sql`select count(*)::int as n from sales s join branches b on b.id = s.branch_id where b.company_id = ${a.companyId} and s.status not in ('ANULADA','BORRADOR') and s.fiscal_status <> 'FACTURADA_MANUAL' and s.fiscal_status <> 'FACTURADA_ARCA'`); out.pendingInvoicing = r.n; }
    if (can(a, 'alertas.ver')) { const l = await this.alerts.list(a); out.alerts = { count: l.length, critical: l.filter((x) => x.severity === 'CRITICA').length, top: l.slice(0, 5) }; }
    return out;
  }
}
@Module({ imports: [AlertsModule], controllers: [DashboardController] }) export class DashboardModule {}
