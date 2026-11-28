const ars = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 });
export const money = (v: any) => ars.format(Number(v ?? 0));
export const num = (v: any, d = 3) => Number(v ?? 0).toLocaleString('es-AR', { maximumFractionDigits: d });
export const date = (v?: string | Date | null) => { if (!v) return '—'; const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00`) : new Date(v); return d.toLocaleDateString('es-AR'); };
export const dateTime = (v?: string | Date | null) => (v ? new Date(v).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
export const addDays = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
export const monthStart = () => `${today().slice(0, 7)}-01`;
