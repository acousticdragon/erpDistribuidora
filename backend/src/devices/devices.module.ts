import { BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, UnauthorizedException, UseGuards, createParamDecorator } from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumberString, IsObject, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { createHash, randomBytes } from 'crypto';
import { and, asc, desc, eq, isNotNull, lt } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { coldChambers, barcodeFormats, deviceEvents, devices, labelTemplates, products, scaleReadings } from '../db/schema';
import { Actor, CurrentActor, Public, Requires } from '../common/context';
import { AuditService } from '../audit/audit.service';
import { D, money, todayAR } from '../common/money';
import { logTemperature } from '../quality/temperature';
import { ean13Check } from '../scale/scale.module';
import { resolvePrices } from '../accounts/accounts.module';
import { customers } from '../db/schema';

// ------------------------------------------------------------------ catálogo de modelos (sin protocolos inventados)
/** Estado honesto de cada integración. Un adaptador real se agrega con el manual/protocolo del fabricante y la licencia correspondiente. */
export const MODEL_CATALOG = [
  { manufacturer: 'KRETZ', model: 'Report', adapter: 'PENDIENTE', note: 'Falta confirmar modelo/firmware y protocolo con el manual del fabricante.' },
  { manufacturer: 'KRETZ', model: 'Report Pro', adapter: 'PENDIENTE', note: 'Ídem.' },
  { manufacturer: 'KRETZ', model: 'AILA', adapter: 'PENDIENTE', note: 'Ídem.' },
  { manufacturer: 'KRETZ', model: 'Aura', adapter: 'PENDIENTE', note: 'Ídem.' },
  { manufacturer: 'Systel', model: 'CuoraMax', adapter: 'PENDIENTE', note: 'Precios vía Qendra: falta el formato de intercambio.' },
  { manufacturer: 'Genérico', model: 'Simulador', adapter: 'DISPONIBLE', note: 'Para probar el circuito completo sin balanza física.' },
  { manufacturer: 'Genérico', model: 'Carga manual', adapter: 'DISPONIBLE', note: 'El operador tipea el peso (sin lectura automática).' },
];
const KINDS = ['BALANZA', 'IMPRESORA', 'LECTOR', 'SENSOR', 'OTRO'];
const PROTOCOLS = ['MANUAL', 'SIMULADOR', 'ADAPTADOR_FABRICANTE'];
const CONN = ['RS232', 'USB', 'ETHERNET', 'WIFI', 'BLUETOOTH', 'OTRA'];
const DEFAULT_MAX_AGE = 3; // segundos: una lectura más vieja no se acepta como actual
const ONLINE_WINDOW = 30; // segundos sin señal para considerar la balanza desconectada

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const newKey = () => `dk_${randomBytes(24).toString('base64url')}`;

// ------------------------------------------------------------------ códigos de peso variable (configurables)
export interface BarcodeFmt { id?: string; name: string; prefix: string; idDigits: number; valueKind: string; valueDigits: number; decimals: number; checkDigit: string }
export const fmtLength = (f: BarcodeFmt) => f.prefix.length + f.idDigits + f.valueDigits + (f.checkDigit === 'EAN13' ? 1 : 0);
export function buildCode(f: BarcodeFmt, plu: number, value: string) {
  const v = D(value).times(D(10).pow(f.decimals)).toDecimalPlaces(0).toFixed(0);
  if (String(plu).length > f.idDigits) throw new BadRequestException(`El PLU ${plu} no entra en ${f.idDigits} dígitos`);
  if (v.length > f.valueDigits) throw new BadRequestException(`El valor ${value} no entra en ${f.valueDigits} dígitos`);
  const body = f.prefix + String(plu).padStart(f.idDigits, '0') + v.padStart(f.valueDigits, '0');
  return f.checkDigit === 'EAN13' ? body + ean13Check(body) : body;
}
export function parseWithFormat(f: BarcodeFmt, code: string) {
  if (!/^\d+$/.test(code) || code.length !== fmtLength(f) || !code.startsWith(f.prefix)) return null;
  const body = f.checkDigit === 'EAN13' ? code.slice(0, -1) : code;
  if (f.checkDigit === 'EAN13' && (body.length !== 12 || ean13Check(body) !== Number(code.slice(-1)))) return null;
  const i0 = f.prefix.length; const plu = Number(code.slice(i0, i0 + f.idDigits)); const raw = code.slice(i0 + f.idDigits, i0 + f.idDigits + f.valueDigits);
  return { plu, value: D(raw).div(D(10).pow(f.decimals)).toFixed(f.decimals) };
}
export const DEFAULT_FORMAT: BarcodeFmt = { name: 'EAN-13 peso (supuesto, sin verificar)', prefix: '2', idDigits: 6, valueKind: 'WEIGHT', valueDigits: 5, decimals: 3, checkDigit: 'EAN13' };

// ------------------------------------------------------------------ DTOs
class DeviceDto { @IsIn(KINDS) kind!: string; @IsString() @Length(1, 20) code!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @IsString() manufacturer?: string; @IsOptional() @IsString() model?: string; @IsOptional() @IsIn(PROTOCOLS) protocol?: string; @IsOptional() @IsObject() connection?: Record<string, any>; @IsOptional() @IsObject() config?: Record<string, any>; @IsOptional() @IsUUID() branchId?: string; @IsOptional() @IsUUID() warehouseId?: string; @IsOptional() @IsUUID() cashRegisterId?: string; @IsOptional() @IsString() notes?: string }
class UpdateDeviceDto { @IsOptional() @IsString() @Length(2, 80) name?: string; @IsOptional() @IsString() manufacturer?: string; @IsOptional() @IsString() model?: string; @IsOptional() @IsIn(PROTOCOLS) protocol?: string; @IsOptional() @IsObject() connection?: Record<string, any>; @IsOptional() @IsObject() config?: Record<string, any>; @IsOptional() @IsUUID() branchId?: string; @IsOptional() @IsUUID() warehouseId?: string; @IsOptional() @IsUUID() cashRegisterId?: string; @IsOptional() @IsString() notes?: string; @IsOptional() @IsBoolean() active?: boolean }
class ReadingDto { @IsIn(['OK', 'DESCONECTADA', 'ERROR']) status!: string; @IsOptional() @IsNumberString() weight?: string; @IsOptional() @IsNumberString() tare?: string; @IsOptional() @IsIn(['kg', 'g']) unit?: string; @IsOptional() @IsBoolean() stable?: boolean; @IsOptional() @IsInt() plu?: number; @IsOptional() @IsString() errorCode?: string; @IsOptional() @IsString() measuredAt?: string }
class AckDto { @IsBoolean() ok!: boolean; @IsOptional() @IsInt() items?: number; @IsOptional() @IsString() error?: string }
class FormatDto { @IsString() @Length(2, 80) name!: string; @IsOptional() @IsString() manufacturer?: string; @IsOptional() @IsString() model?: string; @IsString() @Length(1, 6) prefix!: string; @IsInt() @Min(1) @Max(10) idDigits!: number; @IsIn(['WEIGHT', 'AMOUNT']) valueKind!: string; @IsInt() @Min(1) @Max(10) valueDigits!: number; @IsInt() @Min(0) @Max(4) decimals!: number; @IsIn(['EAN13', 'NONE']) checkDigit!: string; @IsOptional() @IsBoolean() verified?: boolean }
class UpdateFormatDto { @IsOptional() @IsBoolean() active?: boolean; @IsOptional() @IsBoolean() verified?: boolean; @IsOptional() @IsString() name?: string }
class SensorDto { @IsNumberString() temperature!: string; @IsOptional() @IsString() measuredAt?: string }
class ParseDto { @IsString() @Length(4, 60) code!: string }
class LabelDto { @IsUUID() productId!: string; @IsOptional() @IsNumberString() weightKg?: string; @IsOptional() @IsString() lotCode?: string; @IsOptional() @IsUUID() formatId?: string; @IsOptional() @IsUUID() templateId?: string; @IsOptional() @IsString() packedDate?: string }
class TemplateDto { @IsString() @Length(2, 80) name!: string; @IsInt() @Min(20) @Max(200) widthMm!: number; @IsInt() @Min(15) @Max(200) heightMm!: number; @IsArray() @IsString({ each: true }) fields!: string[]; @IsOptional() @IsUUID() formatId?: string }
const LABEL_FIELDS = ['producto', 'codigo', 'plu', 'peso', 'precio_kg', 'importe', 'envasado', 'vencimiento', 'lote', 'codigo_barras', 'balanza'];

/** Autenticación del servicio conector: cada dispositivo tiene su propia clave (se guarda solo su hash). */
const DeviceReq = createParamDecorator((_d, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().device as typeof devices.$inferSelect);
@Injectable()
export class DeviceKeyGuard implements CanActivate {
  constructor(@Inject(DB) private readonly db: Db) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest(); const k = req.headers['x-device-key']; if (typeof k !== 'string' || k.length < 20) throw new UnauthorizedException('Falta la clave del dispositivo');
    const [d] = await this.db.select().from(devices).where(eq(devices.keyHash, sha(k))); if (!d || !d.active) throw new UnauthorizedException('Clave de dispositivo inválida o dispositivo inactivo');
    req.device = d; return true;
  }
}

@Injectable()
export class DevicesService {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}
  status(d: typeof devices.$inferSelect) {
    if (!d.active) return 'INACTIVO'; if (!d.lastSeenAt) return 'SIN_SEÑAL_NUNCA'; if (d.protocol === 'MANUAL') return 'MANUAL';
    if (Date.now() - d.lastSeenAt.getTime() > ONLINE_WINDOW * 1000) return 'DESCONECTADO'; return d.lastStatus === 'OK' ? 'EN_LINEA' : d.lastStatus === 'DESCONECTADA' ? 'DESCONECTADO' : 'CON_ERROR';
  }
  view(d: typeof devices.$inferSelect) { const { keyHash, ...rest } = d; return { ...rest, hasKey: !!keyHash, status: this.status(d) }; }
  async event(ex: Pick<Db, 'insert'>, deviceId: string, kind: string, ok: boolean, detail?: string) { await ex.insert(deviceEvents).values({ deviceId, kind, ok, detail }); }
  async get(a: Actor, id: string) { const [d] = await this.db.select().from(devices).where(and(eq(devices.id, id), eq(devices.companyId, a.companyId))); if (!d) throw new NotFoundException('Dispositivo inexistente'); return d; }

  /** Lectura segura (Parte 44.3): comunicación vigente, estable, peso neto positivo y reciente. */
  async safeReading(a: Actor, id: string, opts: { productId?: string; customerId?: string }) {
    const d = await this.get(a, id); if (d.kind !== 'BALANZA') throw new BadRequestException('El dispositivo no es una balanza');
    const refuse = (code: string, msg: string) => { throw new ConflictException({ statusCode: 409, code, message: msg }); };
    if (!d.active) refuse('INACTIVA', 'La balanza está desactivada');
    const [r] = await this.db.select().from(scaleReadings).where(eq(scaleReadings.deviceId, id)).orderBy(desc(scaleReadings.createdAt)).limit(1);
    if (!r) refuse('SIN_LECTURA', 'La balanza todavía no envió ninguna lectura');
    const maxAge = Number((d.config as any)?.maxAgeSeconds ?? DEFAULT_MAX_AGE);
    if (Date.now() - r.createdAt.getTime() > maxAge * 1000) refuse('LECTURA_VIEJA', `La última lectura tiene más de ${maxAge} segundos: no se usa como lectura actual`);
    if (r.status === 'DESCONECTADA') refuse('DESCONECTADA', 'La balanza está desconectada');
    if (r.status === 'ERROR') refuse('ERROR', `La balanza informó un error${r.errorCode ? ` (${r.errorCode})` : ''}`);
    if (!r.stable) refuse('INESTABLE', 'El peso todavía no es estable: esperá que se detenga');
    const w = D(r.weight); if (w.lte(0)) refuse('PESO_NO_POSITIVO', 'El peso debe ser mayor a cero');
    const kg = r.unit === 'g' ? w.div(1000) : w; const tare = r.unit === 'g' ? D(r.tare).div(1000) : D(r.tare);
    let product: any = null; let total: string | null = null; let unitPrice: string | null = null;
    const pid = opts.productId ?? r.productId ?? undefined;
    if (pid) {
      const [p] = await this.db.select().from(products).where(and(eq(products.id, pid), eq(products.companyId, a.companyId))); if (!p) throw new NotFoundException('Producto inexistente');
      if (!p.soldByWeight) throw new BadRequestException('El producto no se vende por peso');
      let price = D(p.price); if (opts.customerId) { const [c] = await this.db.select().from(customers).where(and(eq(customers.id, opts.customerId), eq(customers.companyId, a.companyId))); if (c) price = D((await resolvePrices(this.db, c, [{ id: p.id, price: p.price }])).get(p.id) ?? p.price); }
      unitPrice = money(price); total = money(price.times(kg)); product = { id: p.id, name: p.name, plu: p.scalePlu };
    }
    return { ok: true, deviceId: id, readingId: r.id, ageSeconds: Math.round((Date.now() - r.createdAt.getTime()) / 100) / 10, weightKg: kg.toFixed(3), tareKg: tare.toFixed(3), unit: 'kg', stable: true, plu: r.plu, product, unitPrice, total };
  }

  async formats(companyId: string, onlyActive = true) {
    let rows = await this.db.select().from(barcodeFormats).where(eq(barcodeFormats.companyId, companyId)).orderBy(asc(barcodeFormats.createdAt));
    if (!rows.length) { const [r] = await this.db.insert(barcodeFormats).values({ ...DEFAULT_FORMAT, companyId }).returning(); rows = [r]; }
    return onlyActive ? rows.filter((r) => r.active) : rows;
  }
  async parse(a: Actor, code: string) {
    const c = code.trim(); const fs = await this.formats(a.companyId);
    let miss: string | null = null;
    for (const f of [...fs].sort((x, y) => y.prefix.length - x.prefix.length)) { // el prefijo más específico se prueba primero
      const r = parseWithFormat(f, c); if (!r) continue;
      const [p] = await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), eq(products.scalePlu, r.plu), eq(products.active, true)));
      if (!p) { miss = `El código coincide con el formato "${f.name}" pero no hay un producto con PLU ${r.plu}`; continue; }
      const price = D(p.price); let weightKg: string; let total: string;
      if (f.valueKind === 'WEIGHT') { weightKg = r.value; total = money(price.times(r.value)); } else { total = money(r.value); weightKg = price.gt(0) ? D(r.value).div(price).toFixed(3) : '0.000'; }
      return { kind: 'PESO_VARIABLE', format: f.name, verified: f.verified, productId: p.id, name: p.name, plu: r.plu, valueKind: f.valueKind, weightKg, unitPrice: money(price), total };
    }
    const [p] = await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), eq(products.barcode, c)));
    if (p) return { kind: 'PRODUCTO', productId: p.id, name: p.name, unitPrice: money(p.price) };
    if (miss) throw new NotFoundException(miss);
    throw new NotFoundException('El código no coincide con ningún formato configurado ni con un producto');
  }
  async label(a: Actor, b: LabelDto) {
    const [p] = await this.db.select().from(products).where(and(eq(products.id, b.productId), eq(products.companyId, a.companyId))); if (!p) throw new NotFoundException('Producto inexistente');
    const fs = await this.formats(a.companyId); let tpl: typeof labelTemplates.$inferSelect | undefined;
    if (b.templateId) { [tpl] = await this.db.select().from(labelTemplates).where(and(eq(labelTemplates.id, b.templateId), eq(labelTemplates.companyId, a.companyId))); if (!tpl) throw new NotFoundException('Plantilla inexistente'); }
    const fmt = fs.find((f) => f.id === (b.formatId ?? tpl?.formatId)) ?? fs[0]; const price = D(p.price); const packed = b.packedDate ?? todayAR();
    let barcode: { value: string; symbology: 'EAN13' | 'CODE128' } | null = null; let kg: any = null; let total: string | null = null;
    if (p.soldByWeight) {
      if (!b.weightKg || !D(b.weightKg).gt(0)) throw new BadRequestException('Indicá el peso (mayor a cero) para etiquetar un producto pesable');
      if (p.scalePlu == null) throw new BadRequestException('El producto no tiene PLU de balanza: asignalo en la ficha del producto');
      kg = D(b.weightKg).toFixed(3); total = money(price.times(kg));
      const value = fmt.valueKind === 'WEIGHT' ? kg : total;
      const code = buildCode(fmt, p.scalePlu, value); barcode = { value: code, symbology: code.length === 13 && fmt.checkDigit === 'EAN13' ? 'EAN13' : 'CODE128' };
    } else if (p.barcode) barcode = { value: p.barcode, symbology: /^\d{13}$/.test(p.barcode) ? 'EAN13' : 'CODE128' };
    let expiry: string | null = null; if (p.shelfLifeDays) expiry = new Date(new Date(`${packed}T12:00:00Z`).getTime() + p.shelfLifeDays * 86400000).toISOString().slice(0, 10);
    const fields = (tpl?.fields as string[] | undefined) ?? ['producto', 'plu', 'peso', 'precio_kg', 'importe', 'envasado', 'vencimiento', 'lote', 'codigo_barras'];
    return { template: tpl ? { id: tpl.id, name: tpl.name, widthMm: tpl.widthMm, heightMm: tpl.heightMm } : { name: 'Estándar', widthMm: 60, heightMm: 40 }, fields, format: fmt.name, formatVerified: fmt.verified,
      data: { producto: p.name, codigo: p.code, plu: p.scalePlu, peso: kg, precio_kg: money(price), importe: total, envasado: packed, vencimiento: expiry, lote: b.lotCode ?? null, codigo_barras: barcode?.value ?? null }, barcode };
  }
}

// ------------------------------------------------------------------ controladores
@Controller('devices')
class DevicesController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: DevicesService, private readonly audit: AuditService) {}
  @Get('catalog') @Requires('dispositivos.ver') catalog() { return { models: MODEL_CATALOG, kinds: KINDS, protocols: PROTOCOLS, connections: CONN, labelFields: LABEL_FIELDS }; }
  /** Balanzas utilizables en el mostrador (para quien opera, sin datos de configuración). */
  @Get('scales') @Requires('dispositivos.usar') async scales(@CurrentActor() a: Actor) { return (await this.db.select().from(devices).where(and(eq(devices.companyId, a.companyId), eq(devices.kind, 'BALANZA'), eq(devices.active, true))).orderBy(asc(devices.code))).filter((d) => d.protocol !== 'MANUAL').map((d) => ({ id: d.id, code: d.code, name: d.name, status: this.svc.status(d) })); }
  @Get() @Requires('dispositivos.ver') async list(@CurrentActor() a: Actor, @Query('kind') kind?: string) { return (await this.db.select().from(devices).where(and(eq(devices.companyId, a.companyId), kind ? eq(devices.kind, kind) : undefined)).orderBy(asc(devices.code))).map((d) => this.svc.view(d)); }
  @Post() @Requires('dispositivos.gestionar') async create(@CurrentActor() a: Actor, @Body() b: DeviceDto) {
    const [dup] = await this.db.select({ id: devices.id }).from(devices).where(and(eq(devices.companyId, a.companyId), eq(devices.code, b.code))); if (dup) throw new ConflictException('Ya existe un dispositivo con ese código');
    if (b.connection?.type && !CONN.includes(b.connection.type)) throw new BadRequestException('Tipo de conexión inválido');
    const key = (b.kind === 'BALANZA' || b.kind === 'SENSOR') && b.protocol !== 'MANUAL' ? newKey() : null;
    const d = await this.db.transaction(async (tx) => {
      const [x] = await tx.insert(devices).values({ ...b, companyId: a.companyId, protocol: b.protocol ?? 'MANUAL', connection: b.connection ?? {}, config: b.config ?? {}, keyHash: key ? sha(key) : null }).returning();
      await this.svc.event(tx, x.id, 'CONFIG', true, 'Alta del dispositivo'); await this.audit.log(tx, a, { action: 'DISPOSITIVO_CREAR', entity: 'device', entityId: x.id, after: { code: b.code, kind: b.kind, model: b.model } }); return x;
    });
    return { ...this.svc.view(d), apiKey: key, apiKeyNote: key ? 'Copiá la clave ahora: no se vuelve a mostrar. La usa el servicio conector de esa PC.' : undefined };
  }
  @Get(':id') @Requires('dispositivos.ver') async one(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.view(await this.svc.get(a, id)); }
  @Patch(':id') @Requires('dispositivos.gestionar') async update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateDeviceDto) {
    await this.svc.get(a, id); if (!Object.keys(b).length) throw new BadRequestException('No hay cambios');
    await this.db.transaction(async (tx) => { await tx.update(devices).set(b).where(eq(devices.id, id)); await this.svc.event(tx, id, 'CONFIG', true, `Cambios: ${Object.keys(b).join(', ')}`); await this.audit.log(tx, a, { action: 'DISPOSITIVO_EDITAR', entity: 'device', entityId: id, after: b as any }); });
    return this.svc.view(await this.svc.get(a, id));
  }
  @Post(':id/rotate-key') @HttpCode(200) @Requires('dispositivos.gestionar') async rotate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.svc.get(a, id); const key = newKey();
    await this.db.transaction(async (tx) => { await tx.update(devices).set({ keyHash: sha(key) }).where(eq(devices.id, id)); await this.svc.event(tx, id, 'CLAVE', true, 'Clave renovada'); await this.audit.log(tx, a, { action: 'DISPOSITIVO_CLAVE', entity: 'device', entityId: id }); });
    return { apiKey: key, apiKeyNote: 'La clave anterior dejó de funcionar. Actualizá el servicio conector.' };
  }
  @Post(':id/test') @HttpCode(200) @Requires('dispositivos.gestionar') async test(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const d = await this.svc.get(a, id); let ok = false; let detail = '';
    if (d.protocol === 'MANUAL') detail = 'Carga manual: no hay comunicación automática que probar';
    else { try { const r = await this.svc.safeReading(a, id, {}); ok = true; detail = `Lectura válida: ${r.weightKg} kg`; } catch (e: any) { detail = e?.response?.code ? `${e.response.code}: ${e.response.message}` : String(e?.message ?? e); ok = e?.response?.code === 'PESO_NO_POSITIVO' || e?.response?.code === 'INESTABLE'; if (ok) detail = `Comunicación correcta (${e.response.code}: ${e.response.message})`; } }
    await this.svc.event(this.db, id, 'PRUEBA', ok, detail); return { ok, detail, status: this.svc.status(d) };
  }
  @Get(':id/events') @Requires('dispositivos.ver') async events(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Query('errors') errors?: string) { await this.svc.get(a, id); return this.db.select().from(deviceEvents).where(and(eq(deviceEvents.deviceId, id), errors === '1' ? eq(deviceEvents.ok, false) : undefined)).orderBy(desc(deviceEvents.createdAt)).limit(100); }
  @Get(':id/reading') @Requires('dispositivos.usar') reading(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Query('productId') productId?: string, @Query('customerId') customerId?: string) { return this.svc.safeReading(a, id, { productId, customerId }); }
  @Get(':id/plu-export') @Requires('dispositivos.gestionar') async pluExport(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { await this.svc.get(a, id); return this.pluItems(a.companyId); }
  private async pluItems(companyId: string) {
    const rows = await this.db.select().from(products).where(and(eq(products.companyId, companyId), eq(products.active, true), eq(products.soldByWeight, true), isNotNull(products.scalePlu))).orderBy(asc(products.scalePlu));
    return { generatedAt: new Date().toISOString(), items: rows.map((p) => ({ plu: p.scalePlu, productId: p.id, code: p.code, description: p.name.slice(0, 24), pricePerKg: money(p.price), shelfLifeDays: p.shelfLifeDays })) };
  }

  // --- formatos de código de peso variable y etiquetas
  @Get('barcode/formats') @Requires('dispositivos.ver') formats(@CurrentActor() a: Actor) { return this.svc.formats(a.companyId, false); }
  @Post('barcode/formats') @Requires('dispositivos.gestionar') async addFormat(@CurrentActor() a: Actor, @Body() b: FormatDto) {
    if (b.checkDigit === 'EAN13' && b.prefix.length + b.idDigits + b.valueDigits !== 12) throw new BadRequestException('Con dígito verificador EAN-13 el prefijo + producto + valor deben sumar 12 dígitos'); if (!/^\d+$/.test(b.prefix)) throw new BadRequestException('El prefijo debe ser numérico');
    const existing = await this.svc.formats(a.companyId); const len = b.prefix.length + b.idDigits + b.valueDigits + (b.checkDigit === 'EAN13' ? 1 : 0);
    const overlap = existing.filter((f) => fmtLength(f) === len && (f.prefix.startsWith(b.prefix) || b.prefix.startsWith(f.prefix))).map((f) => f.name);
    const [r] = await this.db.insert(barcodeFormats).values({ ...b, companyId: a.companyId, verified: b.verified ?? false }).returning(); await this.audit.log(this.db, a, { action: 'FORMATO_CODIGO_CREAR', entity: 'barcode_format', entityId: r.id, after: b as any });
    return { ...r, warning: overlap.length ? `Este formato se superpone con: ${overlap.join(', ')}. Se prueba primero el de prefijo más largo; si los códigos pueden confundirse, desactivá el que no uses.` : undefined };
  }
  @Patch('barcode/formats/:id') @Requires('dispositivos.gestionar') async updFormat(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateFormatDto) { const [r] = await this.db.update(barcodeFormats).set(b).where(and(eq(barcodeFormats.id, id), eq(barcodeFormats.companyId, a.companyId))).returning(); if (!r) throw new NotFoundException('Formato inexistente'); return r; }
  @Post('barcode/parse') @HttpCode(200) @Requires('productos.ver') parse(@CurrentActor() a: Actor, @Body() b: ParseDto) { return this.svc.parse(a, b.code); }
  @Get('labels/templates') @Requires('dispositivos.ver') templates(@CurrentActor() a: Actor) { return this.db.select().from(labelTemplates).where(and(eq(labelTemplates.companyId, a.companyId), eq(labelTemplates.active, true))).orderBy(asc(labelTemplates.name)); }
  @Post('labels/templates') @Requires('dispositivos.gestionar') async addTemplate(@CurrentActor() a: Actor, @Body() b: TemplateDto) { const bad = b.fields.filter((f) => !LABEL_FIELDS.includes(f)); if (bad.length) throw new BadRequestException(`Campos inválidos: ${bad.join(', ')}`); const [r] = await this.db.insert(labelTemplates).values({ ...b, companyId: a.companyId }).returning(); return r; }
  @Post('labels/render') @HttpCode(200) @Requires('dispositivos.usar') label(@CurrentActor() a: Actor, @Body() b: LabelDto) { return this.svc.label(a, b); }
}

/** Endpoints del servicio local SCALE CONNECTOR (autenticados con la clave del dispositivo, no con usuario). */
@Public() @UseGuards(DeviceKeyGuard) @Controller('connector')
class ConnectorController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: DevicesService) {}
  @Post('readings') @HttpCode(200) async push(@DeviceReq() d: typeof devices.$inferSelect, @Body() b: ReadingDto) {
    const stable = b.status === 'OK' && b.stable === true;
    await this.db.transaction(async (tx) => {
      await tx.insert(scaleReadings).values({ deviceId: d.id, branchId: d.branchId, status: b.status, weight: b.weight ?? '0', tare: b.tare ?? '0', unit: b.unit ?? 'kg', stable, plu: b.plu, errorCode: b.errorCode, measuredAt: b.measuredAt ? new Date(b.measuredAt) : null });
      await tx.update(devices).set({ lastSeenAt: new Date(), lastStatus: b.status, lastErrorCode: b.errorCode ?? null }).where(eq(devices.id, d.id));
      if (b.status !== 'OK' && d.lastStatus !== b.status) await this.svc.event(tx, d.id, 'LECTURA', false, `${b.status}${b.errorCode ? ` (${b.errorCode})` : ''}`);
      await tx.delete(scaleReadings).where(and(eq(scaleReadings.deviceId, d.id), lt(scaleReadings.createdAt, new Date(Date.now() - 24 * 3600_000))));
    });
    return { ok: true };
  }
  /** Sensor de temperatura: el conector envía la lectura y se asocia a la cámara configurada en `config.chamberId`. */
  @Post('temperature') @HttpCode(200) async temperature(@DeviceReq() d: typeof devices.$inferSelect, @Body() b: SensorDto) {
    if (d.kind !== 'SENSOR') throw new BadRequestException('El dispositivo no es un sensor');
    const chamberId = (d.config as any)?.chamberId; const [c] = chamberId ? await this.db.select().from(coldChambers).where(and(eq(coldChambers.id, chamberId), eq(coldChambers.companyId, d.companyId))) : [];
    if (!c) throw new BadRequestException('El sensor no tiene una cámara asociada (config.chamberId)');
    const r = await this.db.transaction(async (tx) => {
      await tx.update(devices).set({ lastSeenAt: new Date(), lastStatus: 'OK' }).where(eq(devices.id, d.id));
      return logTemperature(tx, { companyId: d.companyId }, { chamberId: c.id, phase: 'CAMARA', temperature: b.temperature, min: c.minTemp, max: c.maxTemp, source: 'SENSOR', deviceId: d.id, measuredAt: b.measuredAt ? new Date(b.measuredAt) : undefined });
    });
    return { ok: true, inRange: r.inRange };
  }
  @Get('plu') async plu(@DeviceReq() d: typeof devices.$inferSelect) {
    const rows = await this.db.select().from(products).where(and(eq(products.companyId, d.companyId), eq(products.active, true), eq(products.soldByWeight, true), isNotNull(products.scalePlu))).orderBy(asc(products.scalePlu));
    return { deviceId: d.id, generatedAt: new Date().toISOString(), items: rows.map((p) => ({ plu: p.scalePlu, description: p.name.slice(0, 24), pricePerKg: money(p.price), shelfLifeDays: p.shelfLifeDays })) };
  }
  @Post('ack') @HttpCode(200) async ack(@DeviceReq() d: typeof devices.$inferSelect, @Body() b: AckDto) {
    await this.db.transaction(async (tx) => { if (b.ok) await tx.update(devices).set({ lastTransmissionAt: new Date(), lastSeenAt: new Date() }).where(eq(devices.id, d.id)); await this.svc.event(tx, d.id, 'ENVIO', b.ok, b.ok ? `${b.items ?? 0} productos enviados a la balanza` : b.error ?? 'Falló el envío'); }); return { ok: true };
  }
}

@Module({ providers: [DevicesService, DeviceKeyGuard], controllers: [DevicesController, ConnectorController], exports: [DevicesService] })
export class DevicesModule {}
