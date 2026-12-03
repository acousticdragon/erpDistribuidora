import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { and, eq, lt, sql } from 'drizzle-orm';
import { Observable, from, of } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { DB, Db } from '../db/db';
import { companyRevisions, idempotencyKeys } from '../db/schema';
import type { Actor } from '../common/context';

const SKIP = [/^\/api\/tracking\/ping/, /^\/api\/auth\//]; // no cuentan como "cambio" para los demás dispositivos
/**
 * 1) Idempotencia: si el pedido trae `Idempotency-Key` y ya se hizo, se devuelve la misma respuesta sin repetir nada.
 *    Así un dispositivo puede reintentar sin miedo cuando no sabe si el envío anterior llegó.
 * 2) Cada modificación exitosa sube el contador de cambios de la empresa (para sincronizar los dispositivos).
 */
@Injectable()
export class MutationInterceptor implements NestInterceptor {
  constructor(@Inject(DB) private readonly db: Db) {}
  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<any>> {
    const req = ctx.switchToHttp().getRequest(); const res = ctx.switchToHttp().getResponse(); const actor: Actor | undefined = req.actor;
    if (!actor || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next.handle();
    const key = String(req.headers['idempotency-key'] ?? '').slice(0, 100); const useKey = key.length >= 8;
    if (useKey) { const [hit] = await this.db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId, actor.id), eq(idempotencyKeys.key, key))); if (hit) { res.status(hit.status); res.setHeader('Idempotent-Replay', 'true'); return of(hit.body); } }
    const code = Reflect.getMetadata('__httpCode__', ctx.getHandler()) ?? (req.method === 'POST' ? 201 : 200);
    return next.handle().pipe(mergeMap((body) => from((async () => {
      try {
        if (useKey) { const json = JSON.stringify(body ?? null); if (json.length < 262144) await this.db.insert(idempotencyKeys).values({ userId: actor.id, key, method: req.method, path: String(req.originalUrl ?? req.url).slice(0, 300), status: code, body: body ?? null }).onConflictDoNothing(); if (Math.random() < 0.01) await this.db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, sql`now() - interval '14 days'`)); }
        if (!SKIP.some((r) => r.test(String(req.originalUrl ?? req.url)))) await this.db.insert(companyRevisions).values({ companyId: actor.companyId, rev: 1 }).onConflictDoUpdate({ target: companyRevisions.companyId, set: { rev: sql`${companyRevisions.rev} + 1`, updatedAt: sql`now()` } });
      } catch { /* la operación ya se hizo: guardar la clave o el contador nunca debe hacerla fallar */ }
      return body;
    })())));
  }
}
