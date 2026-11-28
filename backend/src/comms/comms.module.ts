import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Logger, Module, NotFoundException, OnModuleDestroy, OnModuleInit, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { and, desc, eq } from 'drizzle-orm';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import * as nodemailer from 'nodemailer';
import { DB, Db, Executor } from '../db/db';
import { companies, customers, messages, suppliers } from '../db/schema';
import { Actor, CurrentActor, Requires } from '../common/context';
import { AuditService } from '../audit/audit.service';

/** Cuando COMMS_TRANSPORT=memory (pruebas) los mails no salen: quedan acá. */
export const sentMail: { to: string; subject: string; text: string }[] = [];
const key = () => createHash('sha256').update(process.env.JWT_SECRET || 'solo-para-desarrollo-no-usar-en-produccion-0000').digest();
export const seal = (t: string) => { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key(), iv); const e = Buffer.concat([c.update(t, 'utf8'), c.final()]); return [iv, c.getAuthTag(), e].map((b) => b.toString('base64')).join('.'); };
export const unseal = (t: string) => { const [iv, tag, e] = t.split('.').map((x) => Buffer.from(x, 'base64')); const d = createDecipheriv('aes-256-gcm', key(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(e), d.final()]).toString('utf8'); };
/** Teléfono → solo dígitos con código de país (Argentina 54 + 9 para celulares). Es una normalización simple, no valida la línea. */
export const waNumber = (raw: string) => {
  let d = raw.replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('54')) return d.startsWith('549') ? d : '549' + d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 12) for (const i of [2, 3, 4]) if (d.slice(i, i + 2) === '15') { d = d.slice(0, i) + d.slice(i + 2); break; }
  return '549' + d;
};
export const waLink = (to: string, text: string) => `https://wa.me/${waNumber(to)}?text=${encodeURIComponent(text)}`;
export const TEMPLATES: Record<string, { subject: string; body: string }> = {
  LIBRE: { subject: 'Mensaje de {{empresa}}', body: '{{texto}}' },
  RECORDATORIO_PAGO: { subject: 'Recordatorio de pago - {{empresa}}', body: 'Hola {{cliente}}, te escribimos de {{empresa}} para recordarte que tenés pagos pendientes en tu cuenta. Cualquier duda, respondé este mensaje. ¡Gracias!' },
  AVISO_ENTREGA: { subject: 'Tu pedido en camino - {{empresa}}', body: 'Hola {{cliente}}, tu pedido de {{empresa}} está en camino. {{texto}}' },
  PROMOCION: { subject: 'Novedades de {{empresa}}', body: 'Hola {{cliente}}, tenemos novedades para vos: {{texto}}' },
};
const fill = (t: string, v: Record<string, string>) => t.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k] ?? '');

class SettingsDto { @IsBoolean() enabled!: boolean; @IsOptional() @IsString() host?: string; @IsOptional() @IsInt() @Min(1) @Max(65535) port?: number; @IsOptional() @IsBoolean() secure?: boolean; @IsOptional() @IsString() user?: string; @IsOptional() @IsString() pass?: string; @IsOptional() @IsString() from?: string }
class TestDto { @IsEmail() to!: string }
class SendDto { @IsIn(['EMAIL', 'WHATSAPP']) channel!: string; @IsOptional() @IsUUID() customerId?: string; @IsOptional() @IsUUID() supplierId?: string; @IsOptional() @IsIn(Object.keys(TEMPLATES)) template?: string; @IsOptional() @IsString() @Length(1, 2000) text?: string; @IsOptional() @IsString() @Length(1, 150) subject?: string }

export interface QueueInput { companyId: string; channel: 'EMAIL' | 'WHATSAPP'; to?: string | null; toName?: string | null; subject?: string; body: string; kind?: string; customerId?: string; supplierId?: string; userId?: string; refType?: string; refId?: string; createdById?: string }

@Injectable()
export class CommsService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Comms'); private timer?: NodeJS.Timeout; private busy = false;
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}
  onModuleInit() { if (process.env.COMMS_AUTOSEND !== '0' && process.env.NODE_ENV !== 'test') this.timer = setInterval(() => this.process().catch((e) => this.log.error(e.message)), 30_000); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async settings(companyId: string) { const [c] = await this.db.select({ s: companies.commSettings, name: companies.name }).from(companies).where(eq(companies.id, companyId)); return { s: (c?.s ?? {}) as any, company: c?.name ?? '' }; }
  /** Encola un mensaje. WhatsApp no se envía solo (no hay cuenta de WhatsApp Business conectada): queda MANUAL con enlace para abrirlo y confirmar. */
  async queue(ex: Executor, m: QueueInput) {
    const to = (m.to ?? '').trim(); let status = m.channel === 'WHATSAPP' ? 'MANUAL' : 'PENDIENTE'; let error: string | null = null;
    if (!to) { status = 'ERROR'; error = m.channel === 'EMAIL' ? 'El destinatario no tiene email cargado' : 'El destinatario no tiene teléfono/WhatsApp cargado'; }
    const [r] = await ex.insert(messages).values({ companyId: m.companyId, channel: m.channel, toAddress: to || null, toName: m.toName, subject: m.subject, body: m.body, kind: m.kind ?? 'LIBRE', status, error, customerId: m.customerId, supplierId: m.supplierId, userId: m.userId, refType: m.refType, refId: m.refId, createdById: m.createdById }).returning(); return r;
  }
  private transport(s: any) {
    if (process.env.COMMS_TRANSPORT === 'memory') return { sendMail: async (o: any) => { sentMail.push({ to: o.to, subject: o.subject, text: o.text }); return {}; } } as any;
    return nodemailer.createTransport({ host: s.host, port: s.port ?? 587, secure: !!s.secure, auth: s.user ? { user: s.user, pass: s.pass ? unseal(s.pass) : '' } : undefined, connectionTimeout: 10_000, socketTimeout: 15_000 });
  }
  private ready(s: any) { return !!s.enabled && !!s.from && (process.env.COMMS_TRANSPORT === 'memory' || !!s.host); }
  /** Envía los mails pendientes (hasta 5 intentos). Devuelve cuántos salieron y cuántos fallaron. */
  async process(companyId?: string) {
    if (this.busy) return { sent: 0, failed: 0 }; this.busy = true; let sent = 0, failed = 0;
    try {
      const pend = await this.db.select().from(messages).where(and(eq(messages.status, 'PENDIENTE'), eq(messages.channel, 'EMAIL'), companyId ? eq(messages.companyId, companyId) : undefined)).limit(50); const cache = new Map<string, any>();
      for (const m of pend) {
        const cfg = cache.get(m.companyId) ?? (await this.settings(m.companyId)); cache.set(m.companyId, cfg);
        if (!this.ready(cfg.s)) { if (m.error !== 'Envío de mails sin configurar') await this.db.update(messages).set({ error: 'Envío de mails sin configurar' }).where(eq(messages.id, m.id)); continue; }
        try { await this.transport(cfg.s).sendMail({ from: cfg.s.from, to: m.toAddress, subject: m.subject ?? `Mensaje de ${cfg.company}`, text: m.body }); await this.db.update(messages).set({ status: 'ENVIADO', sentAt: new Date(), error: null, attempts: m.attempts + 1 }).where(eq(messages.id, m.id)); sent++; }
        catch (e: any) { const attempts = m.attempts + 1; await this.db.update(messages).set({ attempts, error: String(e.message).slice(0, 300), status: attempts >= 5 ? 'ERROR' : 'PENDIENTE' }).where(eq(messages.id, m.id)); failed++; }
      }
    } finally { this.busy = false; } return { sent, failed };
  }
  view(m: typeof messages.$inferSelect) { return { ...m, waLink: m.channel === 'WHATSAPP' && m.toAddress ? waLink(m.toAddress, m.body) : null }; }
}

@Controller('comms')
class CommsController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: CommsService, private readonly audit: AuditService) {}
  @Get('settings') @Requires('comunicaciones.ver') async settings(@CurrentActor() a: Actor) { const { s } = await this.svc.settings(a.companyId); const { pass, ...rest } = s; return { ...rest, hasPass: !!pass, ready: this.svc['ready'](s) }; }
  @Put('settings') @Requires('comunicaciones.gestionar') async setSettings(@CurrentActor() a: Actor, @Body() b: SettingsDto) {
    const { s: cur } = await this.svc.settings(a.companyId); const next: any = { enabled: b.enabled, host: b.host, port: b.port ?? 587, secure: !!b.secure, user: b.user, from: b.from, pass: b.pass ? seal(b.pass) : cur.pass };
    if (b.enabled && (!b.host || !b.from)) throw new BadRequestException('Para activar el envío indicá el servidor (host) y la dirección de origen');
    await this.db.update(companies).set({ commSettings: next }).where(eq(companies.id, a.companyId)); await this.audit.log(this.db, a, { action: 'COMUNICACIONES_CONFIG', entity: 'company', entityId: a.companyId, after: { enabled: b.enabled, host: b.host, from: b.from } }); return { ok: true };
  }
  @Post('test') @HttpCode(200) @Requires('comunicaciones.gestionar') async test(@CurrentActor() a: Actor, @Body() b: TestDto) {
    const { s, company } = await this.svc.settings(a.companyId); if (!this.svc['ready'](s)) throw new ConflictException('Primero configurá y activá el envío de mails');
    try { await this.svc['transport'](s).sendMail({ from: s.from, to: b.to, subject: `Prueba de ${company}`, text: 'Si recibís este mensaje, el envío de mails está funcionando.' }); } catch (e: any) { throw new BadRequestException(`No se pudo enviar: ${String(e.message).slice(0, 200)}`); }
    return { ok: true };
  }
  @Get('templates') @Requires('comunicaciones.ver') templates() { return TEMPLATES; }
  @Get('messages') @Requires('comunicaciones.ver') list(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('channel') channel?: string) {
    return this.db.select().from(messages).where(and(eq(messages.companyId, a.companyId), status ? eq(messages.status, status) : undefined, channel ? eq(messages.channel, channel) : undefined)).orderBy(desc(messages.createdAt)).limit(200).then((r) => r.map((m) => this.svc.view(m)));
  }
  @Post('send') @Requires('comunicaciones.enviar') async send(@CurrentActor() a: Actor, @Body() b: SendDto) {
    if (!b.customerId === !b.supplierId) throw new BadRequestException('Indicá un cliente o un proveedor');
    let name = '', mail: string | null = null, phone: string | null = null;
    if (b.customerId) { const [c] = await this.db.select().from(customers).where(and(eq(customers.id, b.customerId), eq(customers.companyId, a.companyId))); if (!c) throw new NotFoundException('Cliente inexistente'); name = c.tradeName; mail = c.email; phone = c.whatsapp ?? c.phone; }
    else { const [s] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, b.supplierId!), eq(suppliers.companyId, a.companyId))); if (!s) throw new NotFoundException('Proveedor inexistente'); name = s.name; mail = s.email; phone = s.phone; }
    const tpl = TEMPLATES[b.template ?? 'LIBRE']; if (!b.text && (b.template ?? 'LIBRE') === 'LIBRE') throw new BadRequestException('Escribí el mensaje');
    const { company } = await this.svc.settings(a.companyId); const v = { empresa: company, cliente: name, texto: b.text ?? '' };
    const r = await this.db.transaction(async (tx) => { const m = await this.svc.queue(tx, { companyId: a.companyId, channel: b.channel as any, to: b.channel === 'EMAIL' ? mail : phone, toName: name, subject: b.subject ?? fill(tpl.subject, v), body: fill(tpl.body, v), kind: b.template ?? 'LIBRE', customerId: b.customerId, supplierId: b.supplierId, createdById: a.id }); await this.audit.log(tx, a, { action: 'MENSAJE_ENVIAR', entity: 'message', entityId: m.id, after: { channel: b.channel, to: name } }); return m; });
    if (b.channel === 'EMAIL') await this.svc.process(a.companyId); const [fresh] = await this.db.select().from(messages).where(eq(messages.id, r.id)); return this.svc.view(fresh);
  }
  @Post('process') @HttpCode(200) @Requires('comunicaciones.enviar') process(@CurrentActor() a: Actor) { return this.svc.process(a.companyId); }
  @Post('messages/:id/resend') @HttpCode(200) @Requires('comunicaciones.enviar') async resend(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [m] = await this.db.select().from(messages).where(and(eq(messages.id, id), eq(messages.companyId, a.companyId))); if (!m) throw new NotFoundException('Mensaje inexistente'); if (m.channel !== 'EMAIL' || m.status !== 'ERROR') throw new ConflictException('Solo se reenvían mails con error');
    if (!m.toAddress) throw new ConflictException('El mensaje no tiene destinatario'); await this.db.update(messages).set({ status: 'PENDIENTE', attempts: 0, error: null }).where(eq(messages.id, id)); return this.svc.process(a.companyId);
  }
  @Post('messages/:id/confirm') @HttpCode(200) @Requires('comunicaciones.enviar') async confirm(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const [m] = await this.db.update(messages).set({ status: 'CONFIRMADO', sentAt: new Date() }).where(and(eq(messages.id, id), eq(messages.companyId, a.companyId), eq(messages.status, 'MANUAL'))).returning(); if (!m) throw new NotFoundException('Mensaje inexistente o no pendiente de confirmar'); return { ok: true };
  }
}

@Module({ providers: [CommsService], controllers: [CommsController], exports: [CommsService] })
export class CommsModule {}
