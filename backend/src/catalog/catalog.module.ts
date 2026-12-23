import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsNumber, IsNumberString, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { and, asc, eq, ilike, or, SQL } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { productCategories, products } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires, can } from '../common/context';
import { D, price4 } from '../common/money';
import { parseScaleBarcode } from '../scale/scale.module';

class ProductDto {
  @IsOptional() @IsString() brand?: string; @IsOptional() @IsString() presentation?: string; @IsOptional() @IsString() @MaxLength(700000) imageUrl?: string;
  @IsString() @Length(1, 30) code!: string; @IsString() @Length(2, 120) name!: string; @IsOptional() @IsUUID() categoryId?: string; @IsOptional() @IsString() @Length(6, 20) barcode?: string;
  @IsNumberString() price!: string; @IsOptional() @IsNumberString() cost?: string; @IsOptional() @IsIn(['0', '10.5', '21', '27']) vatRate?: string;
  @IsOptional() @IsBoolean() soldByWeight?: boolean; @IsOptional() @IsBoolean() tracksLots?: boolean; @IsOptional() @IsIn(['AMBIENTE', 'REFRIGERADO', 'CONGELADO']) storage?: string;
  @IsOptional() @IsNumberString() minStock?: string; @IsOptional() @IsNumberString() minTemp?: string; @IsOptional() @IsNumberString() maxTemp?: string; @IsOptional() @IsInt() @Min(1) @Max(99999) scalePlu?: number; @IsOptional() @IsInt() @Min(1) shelfLifeDays?: number;
}
class UpdateProductDto { @IsOptional() @IsString() brand?: string; @IsOptional() @IsString() presentation?: string; @IsOptional() @IsString() @MaxLength(700000, { message: 'La foto es demasiado grande' }) imageUrl?: string; @IsOptional() @IsString() @Length(2, 120) name?: string; @IsOptional() @IsUUID() categoryId?: string; @IsOptional() @IsString() barcode?: string; @IsOptional() @IsNumberString() price?: string; @IsOptional() @IsNumberString() cost?: string;
  @IsOptional() @IsIn(['0', '10.5', '21', '27']) vatRate?: string; @IsOptional() @IsIn(['AMBIENTE', 'REFRIGERADO', 'CONGELADO']) storage?: string; @IsOptional() @IsNumberString() minStock?: string; @IsOptional() @IsNumberString() minTemp?: string; @IsOptional() @IsNumberString() maxTemp?: string; @IsOptional() @IsInt() scalePlu?: number; @IsOptional() @IsInt() shelfLifeDays?: number; @IsOptional() @IsBoolean() active?: boolean; @IsOptional() @IsBoolean() tracksLots?: boolean }
class BulkPriceDto {
  @IsNumber() @Min(-90) @Max(500) percent!: number; @IsOptional() @IsUUID() categoryId?: string; @IsOptional() @IsBoolean() includeCost?: boolean;
  @IsOptional() @IsIn([0, 1, 10, 100]) round?: number; @IsOptional() @IsBoolean() preview?: boolean;
}
class CategoryDto { @IsString() @Length(2, 60) name!: string }

@Controller()
class CatalogController {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}
  private view(a: Actor, p: typeof products.$inferSelect) { const { cost, ...rest } = p; return can(a, 'productos.ver_costos') ? p : rest; }

  @Get('categories') @Requires('productos.ver') categories(@CurrentActor() a: Actor) { return this.db.select().from(productCategories).where(eq(productCategories.companyId, a.companyId)).orderBy(asc(productCategories.name)); }
  @Post('categories') @Requires('productos.gestionar')
  async createCategory(@CurrentActor() a: Actor, @Body() b: CategoryDto) {
    const [ex] = await this.db.select().from(productCategories).where(and(eq(productCategories.companyId, a.companyId), ilike(productCategories.name, b.name))); if (ex) throw new ConflictException('Ya existe ese rubro');
    const [r] = await this.db.insert(productCategories).values({ companyId: a.companyId, name: b.name.trim() }).returning(); return r;
  }
  @Get('products') @Requires('productos.ver')
  async list(@CurrentActor() a: Actor, @Query('q') q?: string, @Query('categoryId') categoryId?: string, @Query('all') all?: string) {
    const c: SQL[] = [eq(products.companyId, a.companyId)]; if (all !== '1') c.push(eq(products.active, true)); if (categoryId) c.push(eq(products.categoryId, categoryId));
    if (q) c.push(or(ilike(products.name, `%${q}%`), ilike(products.code, `%${q}%`), eq(products.barcode, q))!);
    return (await this.db.select().from(products).where(and(...c)).orderBy(asc(products.name)).limit(1000)).map((p) => this.view(a, p));
  }
  /** Busca por código de barras, código interno o etiqueta de balanza (EAN-13 con peso). */
  @Get('products/lookup') @Requires('productos.ver')
  async lookup(@CurrentActor() a: Actor, @Query('code') code: string) {
    if (!code) throw new BadRequestException('Indicá el código');
    const scale = parseScaleBarcode(code);
    const [p] = scale ? await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), eq(products.scalePlu, scale.plu), eq(products.active, true)))
      : await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), eq(products.active, true), or(eq(products.barcode, code), eq(products.code, code))));
    if (!p) throw new NotFoundException('No se encontró el producto'); return { product: this.view(a, p), weightKg: scale?.weightKg ?? null };
  }
  @Post('products') @Requires('productos.gestionar')
  async create(@CurrentActor() a: Actor, @Body() b: ProductDto) {
    if (!can(a, 'productos.cambiar_precios')) throw new ForbiddenException('No tenés permiso para cargar precios y costos');
    if (b.scalePlu && !b.soldByWeight) throw new BadRequestException('Solo los productos por peso pueden tener PLU de balanza');
    const [ex] = await this.db.select({ id: products.id }).from(products).where(and(eq(products.companyId, a.companyId), eq(products.code, b.code))); if (ex) throw new ConflictException('Ya existe un producto con ese código');
    await this.unique(a, b.barcode, b.scalePlu);
    if (D(b.price).lt(0) || D(b.cost ?? 0).lt(0)) throw new BadRequestException('Los importes no pueden ser negativos');
    const [r] = await this.db.insert(products).values({ ...b, companyId: a.companyId, price: price4(b.price), cost: price4(b.cost ?? 0), minStock: b.minStock ?? '0' }).returning();
    await this.audit.log(this.db, a, { action: 'PRODUCTO_CREAR', entity: 'product', entityId: r.id, after: b }); return this.view(a, r);
  }
  @Patch('products/:id') @Requires('productos.gestionar')
  async update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: UpdateProductDto) {
    const [p] = await this.db.select().from(products).where(and(eq(products.id, id), eq(products.companyId, a.companyId))); if (!p) throw new NotFoundException('Producto inexistente');
    await this.unique(a, b.barcode, b.scalePlu, id);
    const diff = (x: unknown, y: string) => x !== undefined && !D(String(x)).eq(D(y));
    if ((diff(b.price, String(p.price)) || diff(b.cost, String(p.cost))) && !can(a, 'productos.cambiar_precios')) throw new ForbiddenException('No tenés permiso para cambiar precios ni costos');
    const set: any = { ...b }; if (b.price !== undefined) set.price = price4(b.price); if (b.cost !== undefined) set.cost = price4(b.cost);
    const [r] = await this.db.update(products).set(set).where(eq(products.id, id)).returning();
    const changed = (k: keyof typeof p) => (b as any)[k] !== undefined && String((p as any)[k]) !== String((r as any)[k]);
    await this.audit.log(this.db, a, { action: changed('price') || changed('cost') ? 'PRODUCTO_PRECIO' : 'PRODUCTO_EDITAR', entity: 'product', entityId: id, before: { price: p.price, cost: p.cost, active: p.active }, after: { price: r.price, cost: r.cost, active: r.active } });
    return this.view(a, r);
  }
  /** Aumento (o baja) de precios por porcentaje, opcionalmente solo de un rubro. Con preview=true solo muestra cómo quedaría. */
  @Post('products/bulk-price') @Requires('productos.cambiar_precios')
  async bulkPrice(@CurrentActor() a: Actor, @Body() b: BulkPriceDto) {
    if (!b.percent) throw new BadRequestException('Indicá un porcentaje distinto de cero');
    const c: SQL[] = [eq(products.companyId, a.companyId), eq(products.active, true)]; if (b.categoryId) c.push(eq(products.categoryId, b.categoryId));
    const rows = await this.db.select().from(products).where(and(...c)).orderBy(asc(products.name));
    const step = b.round ?? 0; const k = D(1).plus(D(b.percent).div(100));
    const calc = (v: string) => { let r = D(v).times(k); if (step > 0) r = r.div(step).toDecimalPlaces(0).times(step); else r = r.toDecimalPlaces(2); return r.lt(0) ? D(0) : r; };
    const changes = rows.map((p) => ({ id: p.id, code: p.code, name: p.name, before: String(p.price), after: calc(String(p.price)).toFixed(2), costBefore: String(p.cost), costAfter: b.includeCost ? calc(String(p.cost)).toFixed(2) : String(p.cost) }));
    if (b.preview) return { applied: false, count: changes.length, changes };
    if (!changes.length) throw new BadRequestException('No hay productos para actualizar');
    await this.db.transaction(async (tx) => {
      for (const ch of changes) await tx.update(products).set(b.includeCost ? { price: price4(ch.after), cost: price4(ch.costAfter) } : { price: price4(ch.after) }).where(eq(products.id, ch.id));
      await this.audit.log(tx, a, { action: 'PRECIOS_MASIVOS', entity: 'product', after: { percent: b.percent, categoryId: b.categoryId ?? null, includeCost: !!b.includeCost, round: step, count: changes.length } });
    });
    return { applied: true, count: changes.length, changes };
  }
  private async unique(a: Actor, barcode?: string, plu?: number, except?: string) {
    if (barcode) { const [x] = await this.db.select({ id: products.id }).from(products).where(and(eq(products.companyId, a.companyId), eq(products.barcode, barcode))); if (x && x.id !== except) throw new ConflictException('Ese código de barras ya está en otro producto'); }
    if (plu) { const [x] = await this.db.select({ id: products.id }).from(products).where(and(eq(products.companyId, a.companyId), eq(products.scalePlu, plu))); if (x && x.id !== except) throw new ConflictException(`El PLU ${plu} ya está asignado a otro producto`); }
  }
}
@Module({ controllers: [CatalogController] }) export class CatalogModule {}
