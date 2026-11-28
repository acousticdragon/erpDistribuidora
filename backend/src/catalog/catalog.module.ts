import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsNumberString, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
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
    const set: any = { ...b }; if (b.price !== undefined) set.price = price4(b.price); if (b.cost !== undefined) set.cost = price4(b.cost);
    const [r] = await this.db.update(products).set(set).where(eq(products.id, id)).returning();
    const changed = (k: keyof typeof p) => (b as any)[k] !== undefined && String((p as any)[k]) !== String((r as any)[k]);
    await this.audit.log(this.db, a, { action: changed('price') || changed('cost') ? 'PRODUCTO_PRECIO' : 'PRODUCTO_EDITAR', entity: 'product', entityId: id, before: { price: p.price, cost: p.cost, active: p.active }, after: { price: r.price, cost: r.cost, active: r.active } });
    return this.view(a, r);
  }
  private async unique(a: Actor, barcode?: string, plu?: number, except?: string) {
    if (barcode) { const [x] = await this.db.select({ id: products.id }).from(products).where(and(eq(products.companyId, a.companyId), eq(products.barcode, barcode))); if (x && x.id !== except) throw new ConflictException('Ese código de barras ya está en otro producto'); }
    if (plu) { const [x] = await this.db.select({ id: products.id }).from(products).where(and(eq(products.companyId, a.companyId), eq(products.scalePlu, plu))); if (x && x.id !== except) throw new ConflictException(`El PLU ${plu} ya está asignado a otro producto`); }
  }
}
@Module({ controllers: [CatalogController] }) export class CatalogModule {}
