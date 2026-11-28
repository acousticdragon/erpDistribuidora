import { ApiError, NetworkError } from '../api';
const KEY = 'portal.token';
export const ptoken = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const setPtoken = (t: string | null) => { try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch { /* modo privado */ } };
let onOut: () => void = () => {}; export const onPortalUnauthorized = (f: () => void) => { onOut = f; };
async function raw(method: string, path: string, body?: unknown) {
  let res: Response; const t = ptoken();
  try { res = await fetch(`/api/portal${path}`, { method, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); } catch { throw new NetworkError(); }
  if (!res.ok) { let m: any; try { m = (await res.json())?.message; } catch { /* no json */ } if (res.status === 401 && !path.startsWith('/auth/')) onOut(); throw new ApiError(res.status, Array.isArray(m) ? m.join('. ') : m ?? `Error ${res.status}`); }
  return res;
}
export const pget = async <T = any>(p: string): Promise<T> => (await raw('GET', p)).json();
export const ppost = async <T = any>(p: string, b: unknown = {}): Promise<T> => (await raw('POST', p, b)).json();
export const pput = async <T = any>(p: string, b: unknown): Promise<T> => (await raw('PUT', p, b)).json();
export const ppatch = async <T = any>(p: string, b: unknown): Promise<T> => (await raw('PATCH', p, b)).json();
export const pdel = async <T = any>(p: string): Promise<T> => (await raw('DELETE', p)).json();
export async function pdownload(p: string, name: string) { const blob = await (await raw('GET', p)).blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
export const imgUrl = (id: string) => `/api/portal/images/${id}`;
