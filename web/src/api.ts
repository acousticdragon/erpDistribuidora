export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
export class NetworkError extends Error { constructor() { super('Sin conexión con el servidor'); } }
const TOKEN = 'erp.token';
export const getToken = () => { try { return localStorage.getItem(TOKEN); } catch { return null; } };
export const setToken = (t: string | null) => { try { t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN); } catch { /* modo privado */ } };
let onUnauthorized: () => void = () => {}; export const setUnauthorizedHandler = (f: () => void) => { onUnauthorized = f; };

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try { res = await fetch(`/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new NetworkError(); }
  if (res.status === 204) return undefined as T;
  const text = await res.text(); let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { /* no json */ }
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') onUnauthorized();
    const m = data?.message; throw new ApiError(res.status, Array.isArray(m) ? m.join('. ') : m ?? `Error ${res.status}`);
  }
  return data as T;
}
export const del = <T = any>(p: string) => api<T>('DELETE', p);
export const get = <T = any>(p: string) => api<T>('GET', p); export const post = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b ?? {}); export const patch = <T = any>(p: string, b: unknown) => api<T>('PATCH', p, b);
export const put = <T = any>(p: string, b: unknown) => api<T>('PUT', p, b);
export const qs = (o: Record<string, any>) => { const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&'); return p ? `?${p}` : ''; };
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`);
