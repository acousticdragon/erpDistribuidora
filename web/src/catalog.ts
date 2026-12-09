import { get } from './api';
import { kvGet, kvSet } from './offline';
export type Catalog = { generatedAt: string; validHours: number; pointsOfSale: any[]; products: any[]; customers: any[]; sellers?: { id: string; name: string }[]; priceListItems: { priceListId: string; productId: string; price: string }[] };
/** Descarga el catálogo (productos, precios, clientes) y lo guarda en el dispositivo; sin conexión usa la última copia. */
export async function loadCatalog(): Promise<{ cat: Catalog; offline: boolean; stale: boolean } | null> {
  try { const c = await get<Catalog>('/sync/bootstrap'); await kvSet('catalog', c); return { cat: c, offline: false, stale: false }; }
  catch (e: any) { const c = await kvGet<Catalog>('catalog'); if (!c) return null; const hrs = (Date.now() - new Date(c.generatedAt).getTime()) / 3600000; return { cat: c, offline: true, stale: hrs > c.validHours }; }
}
export const priceFor = (cat: Catalog, customer: any, p: any): number => { const it = customer?.priceListId ? cat.priceListItems.find((x) => x.priceListId === customer.priceListId && x.productId === p.id) : null; return Number(it?.price ?? p.price); };
