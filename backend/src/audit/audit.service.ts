import { Controller, Get, Global, Inject, Injectable, Module, Query } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DB, Db, Executor } from '../db/db';
import { auditLog } from '../db/schema';
import { Actor, CurrentActor, Requires } from '../common/context';

export interface AuditEntry { action: string; entity?: string; entityId?: string; reason?: string; before?: unknown; after?: unknown }
@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}
  async log(ex: Executor, actor: Pick<Actor, 'id' | 'ip' | 'device'> | null, e: AuditEntry) {
    await ex.insert(auditLog).values({ userId: actor?.id, ip: actor?.ip, device: actor?.device, action: e.action, entity: e.entity, entityId: e.entityId, reason: e.reason, before: e.before as any, after: e.after as any });
  }
}
@Controller('audit')
class AuditController {
  constructor(@Inject(DB) private readonly db: Db) {}
  @Get() @Requires('auditoria.ver')
  list(@CurrentActor() _a: Actor, @Query('entity') entity?: string, @Query('entityId') entityId?: string, @Query('action') action?: string, @Query('limit') limit = '100') {
    const c = []; if (entity) c.push(eq(auditLog.entity, entity)); if (entityId) c.push(eq(auditLog.entityId, entityId)); if (action) c.push(eq(auditLog.action, action));
    return this.db.select().from(auditLog).where(and(...c)).orderBy(desc(auditLog.at)).limit(Math.min(Number(limit) || 100, 500));
  }
}
@Global() @Module({ providers: [AuditService], controllers: [AuditController], exports: [AuditService] })
export class AuditModule {}
