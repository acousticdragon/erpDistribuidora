import { BadRequestException, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit, Post } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { spawn } from 'child_process';
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { DB, Db, dbInfo } from '../db/db';
import { Actor, CurrentActor, Public, Requires } from '../common/context';
import { AuditService } from '../audit/audit.service';
import { rowsOf } from '../bi/bi.module';

const VERSION = (() => { try { return require('../../package.json').version as string; } catch { return 'dev'; } })();
const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).replace(/[-: ]/g, '').replace(/^(\d{8})(\d{6})$/, '$1-$2');

@Injectable()
export class SystemService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Sistema'); private timer?: NodeJS.Timeout; private running = false;
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}
  dir() { const d = resolve(process.env.BACKUP_DIR ?? './backups'); mkdirSync(d, { recursive: true }); return d; }
  onModuleInit() {
    if (process.env.BACKUP_AUTO === '0' || process.env.NODE_ENV === 'test' || dbInfo.kind === 'memory') return;
    // Copia automática: una al arrancar si la última tiene más de 20 horas, y luego se revisa cada hora.
    const tick = async () => { const last = this.list()[0]; if (!last || Date.now() - last.at.getTime() > 20 * 3600_000) await this.backup().catch((e) => this.log.error(`Respaldo automático falló: ${e.message}`)); };
    setTimeout(tick, 15_000); this.timer = setInterval(tick, 3600_000);
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  list() { const d = this.dir(); return readdirSync(d).filter((f) => /^erp-\d{8}-\d{6}\.(tgz|dump)$/.test(f)).map((f) => { const s = statSync(join(d, f)); return { file: f, size: s.size, at: s.mtime }; }).sort((a, b) => b.at.getTime() - a.at.getTime()); }
  /** Respaldo completo. PGlite: copia comprimida de la carpeta de datos. PostgreSQL: pg_dump (tiene que estar instalado). */
  async backup() {
    if (this.running) throw new ConflictException('Ya hay un respaldo en curso'); this.running = true;
    try {
      if (dbInfo.kind === 'memory') throw new BadRequestException('La base está en memoria: no hay nada que respaldar');
      const name = `erp-${stamp()}.${dbInfo.kind === 'pglite' ? 'tgz' : 'dump'}`; const path = join(this.dir(), name);
      if (dbInfo.kind === 'pglite') { const blob = (await dbInfo.client!.dumpDataDir('gzip')) as Blob; writeFileSync(path, Buffer.from(await blob.arrayBuffer())); }
      else await new Promise<void>((ok, fail) => { const p = spawn('pg_dump', ['-Fc', '-f', path, dbInfo.url!]); let err = ''; p.stderr.on('data', (d) => (err += d)); p.on('error', () => fail(new BadRequestException('No se encontró pg_dump en el servidor'))); p.on('close', (c) => (c === 0 ? ok() : fail(new BadRequestException(`pg_dump falló: ${err.slice(0, 200)}`)))); });
      const keep = Number(process.env.BACKUP_KEEP ?? 14); for (const old of this.list().slice(keep)) { try { unlinkSync(join(this.dir(), old.file)); } catch { /* ignorar */ } }
      const st = statSync(path); return { file: name, size: st.size };
    } finally { this.running = false; }
  }
  /** Controles de consistencia: devuelven cuántos registros no cierran. Todos deberían dar 0. */
  async integrity() {
    const q = async (t: ReturnType<typeof sql>) => Number((await rowsOf(this.db, t))[0]?.n ?? 0);
    const checks = [
      { key: 'ASIENTOS_DESCUADRADOS', title: 'Asientos vigentes donde el debe no iguala al haber', n: await q(sql`select count(*)::int as n from (select e.id from journal_entries e join journal_lines l on l.entry_id = e.id where e.status = 'VIGENTE' group by e.id having round(sum(l.debit)::numeric, 2) <> round(sum(l.credit)::numeric, 2)) x`) },
      { key: 'STOCK_VS_LOTES', title: 'Productos con lote cuyo stock no coincide con la suma de sus lotes', n: await q(sql`select count(*)::int as n from (select sb.warehouse_id, sb.product_id from stock_balances sb join products p on p.id = sb.product_id and p.tracks_lots left join (select l.product_id, lb.warehouse_id, sum(lb.on_hand) as q from lot_balances lb join lots l on l.id = lb.lot_id group by 1, 2) x on x.product_id = sb.product_id and x.warehouse_id = sb.warehouse_id where round(sb.on_hand::numeric, 3) <> round(coalesce(x.q, 0)::numeric, 3)) y`) },
      { key: 'STOCK_VS_MOVIMIENTOS', title: 'Saldos de stock que no coinciden con la suma de sus movimientos', n: await q(sql`select count(*)::int as n from (select sb.warehouse_id, sb.product_id from stock_balances sb left join (select warehouse_id, product_id, sum(delta) as q from stock_movements group by 1, 2) m on m.warehouse_id = sb.warehouse_id and m.product_id = sb.product_id where round(sb.on_hand::numeric, 3) <> round(coalesce(m.q, 0)::numeric, 3)) y`) },
      { key: 'LOTES_NEGATIVOS', title: 'Saldos de lote negativos', n: await q(sql`select count(*)::int as n from lot_balances where on_hand < 0`) },
      { key: 'VENTAS_SIN_LINEAS', title: 'Ventas sin renglones', n: await q(sql`select count(*)::int as n from sales s where not exists (select 1 from sale_lines l where l.sale_id = s.id)`) },
    ];
    return { ok: checks.every((c) => c.n === 0), at: new Date(), checks };
  }
  async health() { await this.db.execute(sql`select 1`); return { ok: true, version: VERSION, database: dbInfo.kind, uptimeSeconds: Math.round(process.uptime()) }; }
}

@Controller()
class SystemController {
  constructor(private readonly svc: SystemService, private readonly audit: AuditService, @Inject(DB) private readonly db: Db) {}
  @Public() @Get('health') health() { return this.svc.health(); }
  @Get('system/integrity') @Requires('auditoria.ver') integrity() { return this.svc.integrity(); }
  @Get('system/backups') @Requires('usuarios.gestionar') backups() { return { kind: dbInfo.kind, dir: this.svc.dir(), auto: process.env.BACKUP_AUTO !== '0', files: this.svc.list() }; }
  @Post('system/backups') @HttpCode(200) @Requires('usuarios.gestionar') async make(@CurrentActor() a: Actor) { const r = await this.svc.backup(); await this.audit.log(this.db, a, { action: 'RESPALDO', entity: 'system', entityId: r.file }); return r; }
}

@Module({ providers: [SystemService], controllers: [SystemController], exports: [SystemService] })
export class SystemModule {}
