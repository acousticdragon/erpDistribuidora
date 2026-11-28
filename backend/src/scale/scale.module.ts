import { BadRequestException, Controller, Get, Header, Inject, Module, Query } from '@nestjs/common';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { products } from '../db/schema';
import { Actor, CurrentActor, Requires } from '../common/context';
import { D, money } from '../common/money';

/**
 * Balanza (Systel CuoraMax / KRETZ). El formato exacto de la etiqueta se confirma con el manual del equipo; hasta entonces se
 * asume el estándar EAN-13 de peso embebido: 2 + PLU (6 dígitos) + peso en gramos (5 dígitos) + dígito verificador.
 */
export function ean13Check(d12: string) { let s = 0; for (let i = 0; i < 12; i++) s += Number(d12[i]) * (i % 2 === 0 ? 1 : 3); return (10 - (s % 10)) % 10; }
export function parseScaleBarcode(code: string): { plu: number; weightKg: string } | null {
  if (!/^2\d{12}$/.test(code) || ean13Check(code.slice(0, 12)) !== Number(code[12])) return null;
  return { plu: Number(code.slice(1, 7)), weightKg: D(code.slice(7, 12)).div(1000).toFixed(3) };
}

@Controller('scale')
class ScaleController {
  constructor(@Inject(DB) private readonly db: Db) {}
  /** Archivo de PLU para cargar en la balanza (por Qendra o por pendrive): plu;nombre;precio;vencimiento(días) */
  @Get('export') @Requires('balanza.gestionar') @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportPlu(@CurrentActor() a: Actor) {
    const rows = await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), eq(products.active, true), eq(products.soldByWeight, true), isNotNull(products.scalePlu))).orderBy(asc(products.scalePlu));
    return ['plu;nombre;precio_por_kg;dias_vencimiento', ...rows.map((p) => `${p.scalePlu};${p.name.replace(/;/g, ',').slice(0, 24)};${money(p.price)};${p.shelfLifeDays ?? ''}`)].join('\n');
  }
  @Get('parse') @Requires('productos.ver')
  async parse(@CurrentActor() a: Actor, @Query('code') code: string) {
    const r = code ? parseScaleBarcode(code) : null; if (!r) throw new BadRequestException('El código no es una etiqueta de balanza válida');
    const [p] = await this.db.select().from(products).where(and(eq(products.companyId, a.companyId), eq(products.scalePlu, r.plu)));
    if (!p) throw new BadRequestException(`No hay un producto con PLU ${r.plu}`);
    return { productId: p.id, name: p.name, plu: r.plu, weightKg: r.weightKg, price: money(p.price), total: money(D(p.price).times(r.weightKg)) };
  }
}
@Module({ controllers: [ScaleController] }) export class ScaleModule {}
