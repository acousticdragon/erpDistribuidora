import { BadRequestException, Body, Controller, Get, Inject, Injectable, Module, Put, Query } from '@nestjs/common';
import { IsNumberString, IsOptional, IsUUID, Matches } from 'class-validator';
import { sql } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { sellerGoals } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires } from '../common/context';
import { NIL, branchScope } from '../common/scope';
import { D, todayAR } from '../common/money';
import { rowsOf } from '../bi/bi.module';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
class GoalDto { @IsUUID() userId!: string; @Matches(MONTH, { message: 'Mes inválido (AAAA-MM)' }) month!: string; @IsNumberString() targetAmount!: string; @IsOptional() @IsNumberString() commissionPct?: string }

@Injectable()
export class GoalsService {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}
  /** Vendido neto (sin ventas anuladas) y cobrado de cada vendedor en el mes, contra su meta y la comisión que le toca. */
  async month(a: Actor, month: string, onlyUser?: string) {
    if (!MONTH.test(month)) throw new BadRequestException('Mes inválido (AAAA-MM)');
    const sc = branchScope(a); const bf = sc ? sql`and s.branch_id in (${sql.join((sc.length ? sc : [NIL]).map((i) => sql`${i}::uuid`), sql`, `)})` : sql``; const uf = onlyUser ? sql`and u.id = ${onlyUser}::uuid` : sql``;
    const rows = await rowsOf<any>(this.db, sql`
      select u.id, u.full_name, coalesce(g.target_amount, 0)::text as target, coalesce(g.commission_pct, 0)::text as pct,
        coalesce(sum(s.total) filter (where s.status <> 'ANULADA'), 0)::text as sold, coalesce(sum(s.paid) filter (where s.status <> 'ANULADA'), 0)::text as paid,
        count(s.id) filter (where s.status <> 'ANULADA') as orders, count(distinct s.customer_id) filter (where s.status <> 'ANULADA') as customers
      from users u
      left join sales s on s.created_by_id = u.id and to_char(s.created_at at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM') = ${month} ${bf}
      left join seller_goals g on g.user_id = u.id and g.month = ${month}
      where u.company_id = ${a.companyId}::uuid and u.active = true ${uf}
      group by u.id, u.full_name, g.target_amount, g.commission_pct
      having count(s.id) > 0 or coalesce(g.target_amount, 0) > 0
      order by sold desc`);
    const [y, m] = month.split('-').map(Number); const days = new Date(y, m, 0).getDate(); const today = todayAR(); const cur = today.startsWith(month);
    const elapsed = cur ? Number(today.slice(8, 10)) : today > month ? days : 0;
    return rows.map((r) => {
      const sold = D(r.sold), target = D(r.target), pct = D(r.pct);
      return { userId: r.id, name: r.full_name, target: target.toFixed(2), sold: sold.toFixed(2), paid: D(r.paid).toFixed(2), orders: Number(r.orders), customers: Number(r.customers), commissionPct: pct.toFixed(2),
        progress: target.gt(0) ? Math.round(sold.div(target).times(1000).toNumber()) / 10 : null, commission: sold.times(pct).div(100).toFixed(2),
        projected: cur && elapsed > 0 ? sold.div(elapsed).times(days).toFixed(2) : sold.toFixed(2) };
    });
  }
  async set(a: Actor, b: GoalDto) {
    const [u] = await rowsOf<any>(this.db, sql`select id from users where id = ${b.userId}::uuid and company_id = ${a.companyId}::uuid`); if (!u) throw new BadRequestException('Usuario inexistente');
    if (D(b.targetAmount).lt(0) || D(b.commissionPct ?? 0).lt(0) || D(b.commissionPct ?? 0).gt(100)) throw new BadRequestException('La meta no puede ser negativa y la comisión va de 0 a 100 %');
    await this.db.transaction(async (tx) => {
      await tx.insert(sellerGoals).values({ companyId: a.companyId, userId: b.userId, month: b.month, targetAmount: D(b.targetAmount).toFixed(2), commissionPct: D(b.commissionPct ?? 0).toFixed(2) })
        .onConflictDoUpdate({ target: [sellerGoals.userId, sellerGoals.month], set: { targetAmount: D(b.targetAmount).toFixed(2), commissionPct: D(b.commissionPct ?? 0).toFixed(2), updatedAt: sql`now()` } });
      await this.audit.log(tx, a, { action: 'META_VENDEDOR', entity: 'user', entityId: b.userId, after: b });
    });
    return { ok: true };
  }
}

@Controller('goals')
export class GoalsController {
  constructor(private readonly svc: GoalsService) {}
  /** Todos los vendedores del mes: para el responsable comercial. */
  @Get() @Requires('reportes.ver') list(@CurrentActor() a: Actor, @Query('month') month?: string) { return this.svc.month(a, month ?? todayAR().slice(0, 7)); }
  /** Lo propio: cualquier vendedor ve su meta, su avance y su comisión estimada. */
  @Get('mine') @Requires('ventas.ver_propias') async mine(@CurrentActor() a: Actor, @Query('month') month?: string) { return (await this.svc.month(a, month ?? todayAR().slice(0, 7), a.id))[0] ?? null; }
  @Put() @Requires('usuarios.gestionar') set(@CurrentActor() a: Actor, @Body() b: GoalDto) { return this.svc.set(a, b); }
}
@Module({ providers: [GoalsService], controllers: [GoalsController] }) export class GoalsModule {}
