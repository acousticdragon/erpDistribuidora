/** Optimizador de recorridos: vecino más cercano + mejora 2-opt sobre un camino abierto que parte de un origen. Sin dependencias externas (distancia en línea recta ×1.3). */
export type Pt = { lat: number; lng: number };
export const AVG_KMH = 28; // velocidad media urbana de reparto (ajustable)
const R = 6371;
export function haversineKm(a: Pt, b: Pt) {
  const r = (x: number) => (x * Math.PI) / 180; const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h));
}
export const roadKm = (a: Pt, b: Pt) => haversineKm(a, b) * 1.3;
export function pathKm(start: Pt, pts: Pt[], order: number[]) { let t = 0, cur = start; for (const i of order) { t += roadKm(cur, pts[i]); cur = pts[i]; } return t; }
/** Devuelve el orden (índices de `pts`) que minimiza la distancia recorrida partiendo de `start`. */
export function optimize(start: Pt, pts: Pt[]): number[] {
  const n = pts.length; if (n <= 1) return pts.map((_, i) => i);
  const left = new Set(pts.map((_, i) => i)); let cur = start; let order: number[] = [];
  while (left.size) { let best = -1, bd = Infinity; for (const i of left) { const d = roadKm(cur, pts[i]); if (d < bd) { bd = d; best = i; } } order.push(best); left.delete(best); cur = pts[best]; }
  let improved = true, guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) {
      const cand = [...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)];
      if (pathKm(start, pts, cand) + 1e-9 < pathKm(start, pts, order)) { order = cand; improved = true; }
    }
  }
  return order;
}
/** ETA en segundos desde el inicio, sumando traslado + tiempo de servicio en cada parada. */
export function etas(start: Pt, pts: Pt[], order: number[], serviceMin: number[], startSec = 0) {
  let t = startSec, cur = start; const out = new Map<number, number>();
  for (const i of order) { t += Math.round((roadKm(cur, pts[i]) / AVG_KMH) * 3600); out.set(i, t); t += Math.round((serviceMin[i] ?? 10) * 60); cur = pts[i]; }
  return out;
}
