// Bandeja de salida local (IndexedDB): lo que se hace sin conexión se guarda acá y se envía a /api/sync cuando vuelve la red.
// Cada ítem lleva un clientRequestId: si se envía dos veces, el servidor lo reconoce y no duplica nada.
import { api, ApiError, NetworkError } from './api';
import { bumpSync } from './syncbus';
export type OutboxKind = 'SALE' | 'VISIT' | 'STOP' | 'VSTOP' | 'DECISION' | 'HTTP';
export type OutboxItem = { id: string; kind: OutboxKind; payload: any; createdAt: number; label: string; error?: string; rejected?: boolean; userId?: string };
// Lo guardado en el equipo pertenece a quien lo hizo: si entra otra persona, no se envía con su nombre.
let currentUser: string | null = null; export const setOutboxUser = (id: string | null) => { currentUser = id; notify(); };
const DB = 'erp-offline', V = 1;
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => { const r = indexedDB.open(DB, V); r.onupgradeneeded = () => { r.result.createObjectStore('outbox', { keyPath: 'id' }); r.result.createObjectStore('kv'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
const tx = async <T,>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => { const db = await open(); return new Promise((res, rej) => { const r = f(db.transaction(store, mode).objectStore(store)); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); };
export const kvGet = async <T = any,>(k: string): Promise<T | undefined> => { try { return await tx<T>('kv', 'readonly', (s) => s.get(k)); } catch { return undefined; } };
export const kvSet = async (k: string, v: any) => { try { await tx('kv', 'readwrite', (s) => s.put(v, k)); } catch { /* sin almacenamiento */ } };
export const outboxList = async (): Promise<OutboxItem[]> => { try { return ((await tx<OutboxItem[]>('outbox', 'readonly', (s) => s.getAll())) ?? []).filter((i) => !i.userId || i.userId === currentUser).sort((a, b) => a.createdAt - b.createdAt); } catch { return []; } };
export const outboxAdd = async (it: Omit<OutboxItem, 'createdAt'>) => { await tx('outbox', 'readwrite', (s) => s.put({ ...it, createdAt: Date.now(), userId: currentUser ?? undefined })); notify(); };
export const outboxRemove = async (id: string) => { await tx('outbox', 'readwrite', (s) => s.delete(id)); notify(); };
const listeners = new Set<() => void>(); const notify = () => listeners.forEach((f) => f());
export const onOutboxChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

let flushing = false;
/** Envía todo lo pendiente. Los ítems se procesan de forma independiente: si uno falla por una regla de negocio queda marcado para revisión y los demás siguen. */
export async function flush(): Promise<{ sent: number; failed: number }> {
  if (flushing) return { sent: 0, failed: 0 }; flushing = true;
  try {
    const all = (await outboxList()).filter((i) => !i.rejected); if (!all.length) return { sent: 0, failed: 0 };
    const items = all.filter((i) => i.kind !== 'HTTP'), https = all.filter((i) => i.kind === 'HTTP'); let sent = 0, failed = 0;
    if (items.length) {
      let r: any;
      try { r = await api('POST', '/sync', { deviceId: await deviceId(), items: items.map((i) => ({ clientRequestId: i.id, kind: i.kind, payload: i.payload })) }, { noQueue: true }); }
      catch (e) { if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) return { sent: 0, failed: 0 }; throw e; }
      for (const x of r.results) {
        if (x.ok) { await outboxRemove(x.clientRequestId); sent++; }
        else if (x.status >= 500) { /* reintentar luego */ }
        else { const it = items.find((i) => i.id === x.clientRequestId); if (it) await tx('outbox', 'readwrite', (s) => s.put({ ...it, error: String(x.error), rejected: true })); failed++; }
      }
    }
    // Cambios sueltos (cobros, ediciones, etc.): se repiten en el mismo orden con su clave, así que un reintento nunca duplica.
    for (const it of https) {
      try { await api(it.payload.method, it.payload.path, it.payload.body, { key: it.id, noQueue: true }); await outboxRemove(it.id); sent++; }
      catch (e) { if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) break; await tx('outbox', 'readwrite', (s) => s.put({ ...it, error: (e as Error).message, rejected: true })); failed++; }
    }
    notify(); if (sent) bumpSync(); return { sent, failed };
  } finally { flushing = false; }
}
/** Cambio suelto guardado para enviarlo cuando haya red. */
export const queueHttp = (x: { id: string; method: string; path: string; body: any; label: string }) => outboxAdd({ id: x.id, kind: 'HTTP', payload: { method: x.method, path: x.path, body: x.body }, label: x.label });

// ---- Copia local de lo que se leyó: sin red, las pantallas muestran lo último que se vio.
const NOCACHE = [/^\/auth\//, /^\/tracking\/live/, /^\/sync\//, /^\/backups/, /^\/health/]; let cidx: string[] | null = null;
const kvDel = async (k: string) => { try { await tx('kv', 'readwrite', (s) => s.delete(k)); } catch { /* */ } };
export async function cacheSet(path: string, data: any) {
  if (NOCACHE.some((r) => r.test(path))) return;
  try { if (JSON.stringify(data).length > 1500000) return; cidx ??= (await kvGet<string[]>('c:index')) ?? []; await kvSet('c:' + path, { t: Date.now(), data });
    if (!cidx.includes(path)) { cidx.push(path); if (cidx.length > 120) await kvDel('c:' + cidx.shift()!); await kvSet('c:index', cidx); } } catch { /* sin espacio */ }
}
export const cacheGet = async (path: string): Promise<{ t: number; data: any } | undefined> => (NOCACHE.some((r) => r.test(path)) ? undefined : kvGet('c:' + path));
export async function clearCache() { cidx ??= (await kvGet<string[]>('c:index')) ?? []; for (const k of cidx) await kvDel('c:' + k); cidx = []; await kvSet('c:index', []); for (const k of ['run', 'prevRun', 'catalog']) await kvDel(k); }
/** Si entra otra persona en este equipo, se borra lo guardado de la anterior. */
export async function ensureCacheOwner(userId: string) { const o = await kvGet<string>('c:owner'); if (o && o !== userId) await clearCache(); await kvSet('c:owner', userId); }
export async function deviceId() { let d = await kvGet<string>('deviceId'); if (!d) { d = `web-${Math.random().toString(16).slice(2, 10)}`; await kvSet('deviceId', d); } return d; }
export const discardRejected = async (id: string) => outboxRemove(id);
