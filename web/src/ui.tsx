import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { ApiError } from './api';

import { onSync } from './syncbus';
export function useAsync<T>(fn: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(true); const seq = useRef(0);
  const run = useCallback(async (silent?: unknown) => { const quiet = silent === true; const my = ++seq.current; if (!quiet) setLoading(true); try { const d = await fn(); if (my === seq.current) { setData(d); setError(null); } } catch (e: any) { if (my === seq.current && !quiet) setError(e?.message ?? 'Error'); } finally { if (my === seq.current && !quiet) setLoading(false); } }, deps); // eslint-disable-line
  useEffect(() => { run(); }, [run]);
  useEffect(() => onSync(() => { void run(true); }), [run]); // cuando otro dispositivo cambia algo, se vuelve a leer sin parpadeos
  return { data, error, loading, reload: run, setData };
}
const ToastCtx = createContext<(m: string, kind?: 'ok' | 'err') => void>(() => {});
export const useToast = () => useContext(ToastCtx);
/** Datos de una confirmación: qué se va a hacer, con las cifras importantes a la vista, antes de hacerlo. */
export type ConfirmOpts = { title: string; lines?: [string, string][]; big?: string; note?: string; confirm?: string; danger?: boolean };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => true);
export const useConfirm = () => useContext(ConfirmCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ m: string; kind: string } | null>(null); const [cf, setCf] = useState<(ConfirmOpts & { done: (v: boolean) => void }) | null>(null);
  const show = useCallback((m: string, kind: 'ok' | 'err' = 'ok') => { setT({ m, kind }); setTimeout(() => setT(null), kind === 'err' ? 6000 : 3000); }, []);
  const ask = useCallback((o: ConfirmOpts) => new Promise<boolean>((done) => setCf({ ...o, done })), []);
  const close = (v: boolean) => { cf?.done(v); setCf(null); };
  useEffect(() => { if (!cf) return; const f = (e: KeyboardEvent) => { if (e.key === 'Escape') { cf.done(false); setCf(null); } }; window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, [cf]);
  return <ToastCtx.Provider value={show}><ConfirmCtx.Provider value={ask}>{children}
    {t && <div className={`toast ${t.kind}`} role="status">{t.kind === 'ok' ? '✓ ' : '⚠ '}{t.m}</div>}
    {cf && <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && close(false)}><div className={`modal confirm ${cf.danger ? 'danger' : ''}`} role="alertdialog" aria-modal="true" aria-labelledby="cf-t">
      <h2 id="cf-t">{cf.title}</h2>{cf.big && <div className="cf-big">{cf.big}</div>}
      {cf.lines && <dl className="cf-lines">{cf.lines.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      {cf.note && <p className="muted cf-note">{cf.note}</p>}
      <div className="cf-btns"><button className="btn ghost" autoFocus onClick={() => close(false)}>Volver</button><button className={`btn ${cf.danger ? 'danger' : 'primary'}`} onClick={() => close(true)}>{cf.confirm ?? 'Confirmar'}</button></div></div></div>}
  </ConfirmCtx.Provider></ToastCtx.Provider>;
}
/** Ejecuta una acción mostrando el error del servidor como aviso. */
export function useAction() { const toast = useToast(); const ask = useConfirm(); const [busy, setBusy] = useState(false);
  /** Si se pasa `confirm`, primero se muestra la confirmación y solo se hace si la persona acepta. */
  const run = async <T,>(f: () => Promise<T>, okMsg?: string, confirm?: ConfirmOpts): Promise<T | undefined> => { if (confirm && !(await ask(confirm))) return undefined; setBusy(true); try { const r = await f(); if (okMsg) toast(okMsg); return r; } catch (e: any) { toast(e instanceof ApiError || e instanceof Error ? e.message : 'Error', 'err'); return undefined; } finally { setBusy(false); } };
  return { run, busy };
}
export const Page = ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => <section className="page"><header className="page-h"><h1>{title}</h1><span className="grow" /><div className="row">{actions}</div></header>{children}</section>;
export const Card = ({ title, children, right }: { title?: string; children: ReactNode; right?: ReactNode }) => <div className="card">{(title || right) && <div className="card-h"><h2>{title}</h2>{right}</div>}{children}</div>;
export const Btn = ({ kind = 'primary', ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'ghost' | 'danger' }) => <button {...p} className={`btn ${kind} ${p.className ?? ''}`} />;
export const Field = ({ label, children, hint, error }: { label: string; children: ReactNode; hint?: string; error?: string }) => <label className={`field ${error ? 'bad' : ''}`}><span>{label}</span>{children}{error ? <small className="err">{error}</small> : hint && <small>{hint}</small>}</label>;
export const Loading = ({ error, loading }: { error?: string | null; loading?: boolean }) => error ? <div className="alert err">{error}</div> : loading ? <div className="muted pad">Cargando…</div> : null;
export const Empty = ({ children, hint }: { children: ReactNode; hint?: string }) => <div className="empty"><i aria-hidden><Icon n="vacio" size={26} /></i><b>{children}</b>{hint && <span>{hint}</span>}</div>;
export const Badge = ({ children, tone = 'gray' }: { children: ReactNode; tone?: 'gray' | 'green' | 'red' | 'amber' | 'blue' }) => <span className={`badge ${tone}`}>{children}</span>;
export function Table<T>({ rows, cols, empty = 'No hay resultados', onRow }: { rows: T[]; cols: { h: string; r: (x: T) => ReactNode; right?: boolean }[]; empty?: string; onRow?: (x: T) => void }) {
  const ref = useRef<HTMLTableElement>(null);
  // Exporta lo que se ve en pantalla (con los filtros aplicados) a un CSV que Excel abre directo (separador ; y acentos).
  const exportCsv = () => {
    const t = ref.current; if (!t) return; const cell = (s: string) => `"${s.replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"`;
    const lines = [...t.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => cell((c as HTMLElement).innerText ?? c.textContent ?? '')).join(';'));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `${(location.hash.slice(2).split('/')[0] || 'datos')}-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  if (!rows.length) return <Empty hint={empty === 'No hay resultados' ? 'Probá cambiar los filtros o la búsqueda.' : undefined}>{empty}</Empty>;
  return <div className="tbl-wrap">{rows.length > 4 && <button type="button" className="tbl-exp" onClick={exportCsv} title="Descargar esta tabla para abrirla en Excel"><Icon n="exportar" size={14} /> Exportar a Excel</button>}<table className="tbl" ref={ref}><thead><tr>{cols.map((c, i) => <th key={i} className={c.right ? 'r' : ''}>{c.h}</th>)}</tr></thead><tbody>{rows.map((x, i) => <tr key={i} onClick={onRow ? () => onRow(x) : undefined} className={onRow ? 'click' : ''}>{cols.map((c, j) => <td key={j} className={c.right ? 'r' : ''}>{c.r(x)}</td>)}</tr>)}</tbody></table></div>;
}
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, [onClose]);
  return <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="modal" role="dialog" aria-modal="true"><div className="card-h"><h2>{title}</h2><button className="x" onClick={onClose} aria-label="Cerrar"><Icon n="cerrar" size={18} /></button></div>{children}</div></div>;
}
export const Tabs = ({ tabs, value, onChange }: { tabs: [string, string][]; value: string; onChange: (v: string) => void }) => <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={k === value ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>;
export const Stat = ({ label, value, tone }: { label: string; value: ReactNode; tone?: string }) => <div className={`stat ${tone ?? ''}`}><small>{label}</small><b>{value}</b></div>;
