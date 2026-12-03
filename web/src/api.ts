export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
export class NetworkError extends Error { constructor() { super('Sin conexión con el servidor'); } }
const TOKEN = 'erp.token';
export const getToken = () => { try { return localStorage.getItem(TOKEN); } catch { return null; } };
export const setToken = (t: string | null) => { try { t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN); } catch { /* modo privado */ } };
let onUnauthorized: () => void = () => {}; export const setUnauthorizedHandler = (f: () => void) => { onUnauthorized = f; };

import { bumpSync } from './syncbus';
import { cacheGet, cacheSet, queueHttp } from './offline';
// Cambios que se pueden guardar en el equipo cuando no hay red y enviarse después (no necesitan una respuesta del servidor para seguir).
const QUEUE: [string, RegExp, string][] = [['POST', /^\/payments$/, 'Cobro'], ['POST', /^\/customers$/, 'Cliente nuevo'], ['POST', /^\/quality\/temperatures$/, 'Temperatura'], ['POST', /^\/quality\/runs\/[^/]+\/temperatures$/, 'Temperatura del vehículo'], ['POST', /^\/cash\/sessions\/[^/]+\/movements$/, 'Movimiento de caja'], ['POST', /^\/inventory\/(receipts|adjustments)$/, 'Movimiento de stock'], ['PATCH', /^\/customers\/[^/]+$/, 'Cambio de cliente'], ['PATCH', /^\/products\/[^/]+$/, 'Cambio de producto'], ['PATCH', /^\/delivery-routes\/[^/]+$/, 'Cambio de ruta'], ['PUT', /^\/delivery-routes\/[^/]+\/customers\/order$/, 'Orden de la ruta']];
export type ApiOpts = { key?: string; noQueue?: boolean };
export async function api<T = any>(method: string, path: string, body?: unknown, opts: ApiOpts = {}): Promise<T> {
  const mutating = method !== 'GET'; const key = mutating ? opts.key ?? newId() : undefined;
  let res: Response | null = null;
  try { res = await fetch(`/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); } catch { res = null; }
  if (!res || [502, 503, 504].includes(res.status)) { // sin red (o el servidor está despertando)
    const q = mutating && !opts.noQueue ? QUEUE.find(([m, r]) => m === method && r.test(path)) : undefined;
    if (q) { await queueHttp({ id: key!, method, path, body, label: q[2] }); window.dispatchEvent(new Event('erp:queued')); return { queued: true } as T; }
    if (!mutating) { const c = await cacheGet(path); if (c) return c.data as T; }
    throw new NetworkError();
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text(); let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { /* no json */ }
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') onUnauthorized();
    const m = data?.message; throw new ApiError(res.status, Array.isArray(m) ? m.join('. ') : m ?? `Error ${res.status}`);
  }
  if (!mutating) void cacheSet(path, data); else if (!opts.noQueue) bumpSync();
  return data as T;
}
export const del = <T = any>(p: string) => api<T>('DELETE', p);
export const get = <T = any>(p: string) => api<T>('GET', p); export const post = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b ?? {}); export const patch = <T = any>(p: string, b: unknown) => api<T>('PATCH', p, b);
export const put = <T = any>(p: string, b: unknown) => api<T>('PUT', p, b);
export const qs = (o: Record<string, any>) => { const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&'); return p ? `?${p}` : ''; };
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`);
