import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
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
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ m: string; kind: string } | null>(null);
  const show = useCallback((m: string, kind: 'ok' | 'err' = 'ok') => { setT({ m, kind }); setTimeout(() => setT(null), kind === 'err' ? 6000 : 3000); }, []);
  return <ToastCtx.Provider value={show}>{children}{t && <div className={`toast ${t.kind}`} role="status">{t.m}</div>}</ToastCtx.Provider>;
}
/** Ejecuta una acción mostrando el error del servidor como aviso. */
export function useAction() { const toast = useToast(); const [busy, setBusy] = useState(false);
  const run = async <T,>(f: () => Promise<T>, okMsg?: string): Promise<T | undefined> => { setBusy(true); try { const r = await f(); if (okMsg) toast(okMsg); return r; } catch (e: any) { toast(e instanceof ApiError || e instanceof Error ? e.message : 'Error', 'err'); return undefined; } finally { setBusy(false); } };
  return { run, busy };
}
export const Page = ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => <section className="page"><header className="page-h"><h1>{title}</h1><div className="row">{actions}</div></header>{children}</section>;
export const Card = ({ title, children, right }: { title?: string; children: ReactNode; right?: ReactNode }) => <div className="card">{(title || right) && <div className="card-h"><h2>{title}</h2>{right}</div>}{children}</div>;
export const Btn = ({ kind = 'primary', ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'ghost' | 'danger' }) => <button {...p} className={`btn ${kind} ${p.className ?? ''}`} />;
export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
export const Loading = ({ error, loading }: { error?: string | null; loading?: boolean }) => error ? <div className="alert err">{error}</div> : loading ? <div className="muted pad">Cargando…</div> : null;
export const Empty = ({ children }: { children: ReactNode }) => <div className="muted pad center">{children}</div>;
export const Badge = ({ children, tone = 'gray' }: { children: ReactNode; tone?: 'gray' | 'green' | 'red' | 'amber' | 'blue' }) => <span className={`badge ${tone}`}>{children}</span>;
export function Table<T>({ rows, cols, empty = 'Sin datos', onRow }: { rows: T[]; cols: { h: string; r: (x: T) => ReactNode; right?: boolean }[]; empty?: string; onRow?: (x: T) => void }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return <div className="tbl-wrap"><table className="tbl"><thead><tr>{cols.map((c, i) => <th key={i} className={c.right ? 'r' : ''}>{c.h}</th>)}</tr></thead><tbody>{rows.map((x, i) => <tr key={i} onClick={onRow ? () => onRow(x) : undefined} className={onRow ? 'click' : ''}>{cols.map((c, j) => <td key={j} className={c.right ? 'r' : ''}>{c.r(x)}</td>)}</tr>)}</tbody></table></div>;
}
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, [onClose]);
  return <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="modal" role="dialog" aria-modal="true"><div className="card-h"><h2>{title}</h2><button className="x" onClick={onClose} aria-label="Cerrar">×</button></div>{children}</div></div>;
}
export const Tabs = ({ tabs, value, onChange }: { tabs: [string, string][]; value: string; onChange: (v: string) => void }) => <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={k === value ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>;
export const Stat = ({ label, value, tone }: { label: string; value: ReactNode; tone?: string }) => <div className={`stat ${tone ?? ''}`}><small>{label}</small><b>{value}</b></div>;
