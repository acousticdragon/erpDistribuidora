import { GlobalSearch } from './GlobalSearch';
import { PasswordInput } from './PasswordInput';
import { LocalRecovery } from './LocalRecovery';
import { useEffect, useState } from 'react';
import { get, getToken, post, setToken, setUnauthorizedHandler } from './api';
import { clearCache, ensureCacheOwner, flush, onOutboxChange, outboxList, setOutboxUser } from './offline';
import { bumpSync } from './syncbus';
import { Me, SessionCtx } from './session';
import { Btn, Field, Modal, ToastProvider, useAction, useConfirm, useToast } from './ui';
import Dashboard from './pages/Dashboard';
import Sell from './pages/Sell';
import Preventa from './pages/Preventa';
import Reparto from './pages/Reparto';
import Sales from './pages/Sales';
import Customers from './pages/Customers';
import Products from './pages/Products';
import Stock from './pages/Stock';
import Purchases from './pages/Purchases';
import Invoicing from './pages/Invoicing';
import CashPage from './pages/CashPage';
import Treasury from './pages/Treasury';
import Accounting from './pages/Accounting';
import Reports from './pages/Reports';
import Goals from './pages/Goals';
import Alerts from './pages/Alerts';
import Logistics from './pages/Logistics';
import Admin from './pages/Admin';
import PortalAdmin from './pages/PortalAdmin';
import Devices from './pages/Devices';
import Calidad from './pages/Calidad';
import Comms from './pages/Comms';
import Outbox from './pages/Outbox';
import { Icon } from './icons';

const ROUTES: { icon: string; path: string; label: string; perm: string[]; el: () => JSX.Element; group: string }[] = [
  { icon: 'inicio', path: 'inicio', label: 'Inicio', perm: ['ventas.ver_propias'], el: Dashboard, group: 'Operar' },
  { icon: 'vender', path: 'vender', label: 'Vender (mostrador)', perm: ['ventas.mostrador'], el: Sell, group: 'Operar' },
  { icon: 'preventa', path: 'preventa', label: 'Preventa', perm: ['pedidos.tomar'], el: Preventa, group: 'Operar' },
  { icon: 'reparto', path: 'reparto', label: 'Mi reparto', perm: ['logistica.repartir'], el: Reparto, group: 'Operar' },
  { icon: 'caja', path: 'caja', label: 'Caja', perm: ['cajas.operar'], el: CashPage, group: 'Operar' },
  { icon: 'ventas', path: 'ventas', label: 'Ventas', perm: ['ventas.ver_propias'], el: Sales, group: 'Gestión' },
  { icon: 'clientes', path: 'clientes', label: 'Clientes', perm: ['clientes.ver'], el: Customers, group: 'Gestión' },
  { icon: 'productos', path: 'productos', label: 'Productos', perm: ['productos.ver'], el: Products, group: 'Gestión' },
  { icon: 'stock', path: 'stock', label: 'Stock y lotes', perm: ['inventario.ver'], el: Stock, group: 'Gestión' },
  { icon: 'compras', path: 'compras', label: 'Compras', perm: ['compras.ver', 'proveedores.ver'], el: Purchases, group: 'Gestión' },
  { icon: 'logistica', path: 'logistica', label: 'Logística', perm: ['logistica.gestionar'], el: Logistics, group: 'Gestión' },
  { icon: 'facturacion', path: 'facturacion', label: 'Facturación', perm: ['facturacion.ver'], el: Invoicing, group: 'Finanzas' },
  { icon: 'tesoreria', path: 'tesoreria', label: 'Tesorería', perm: ['tesoreria.ver'], el: Treasury, group: 'Finanzas' },
  { icon: 'contabilidad', path: 'contabilidad', label: 'Contabilidad', perm: ['contabilidad.ver'], el: Accounting, group: 'Finanzas' },
  { icon: 'metas', path: 'metas', label: 'Metas y comisiones', perm: ['reportes.ver'], el: Goals, group: 'Análisis' },
  { icon: 'reportes', path: 'reportes', label: 'Reportes', perm: ['reportes.ver'], el: Reports, group: 'Análisis' },
  { icon: 'alertas', path: 'alertas', label: 'Alertas y reposición', perm: ['alertas.ver'], el: Alerts, group: 'Análisis' },
  { icon: 'calidad', path: 'calidad', label: 'Calidad y frío', perm: ['calidad.ver'], el: Calidad, group: 'Gestión' },
  { icon: 'comunicaciones', path: 'comunicaciones', label: 'Comunicaciones', perm: ['comunicaciones.ver'], el: Comms, group: 'Gestión' },
  { icon: 'dispositivos', path: 'dispositivos', label: 'Dispositivos', perm: ['dispositivos.ver'], el: Devices, group: 'Gestión' },
  { icon: 'portal', path: 'portal', label: 'Portal de clientes', perm: ['portal.gestionar', 'reclamos.gestionar'], el: PortalAdmin, group: 'Gestión' },
  { icon: 'admin', path: 'admin', label: 'Configuración', perm: ['organizacion.gestionar', 'usuarios.ver'], el: Admin, group: 'Sistema' },
];
const useHash = () => { const [h, setH] = useState(() => location.hash.slice(2) || ''); useEffect(() => { const f = () => setH(location.hash.slice(2) || ''); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []); return h; };

function Login({ onLogin }: { onLogin: (m: Me) => void }) {
  const [u, setU] = useState(''); const [p, setP] = useState(''); const { run, busy } = useAction(); const [rec, setRec] = useState<any>(null); const [local, setLocal] = useState(false); const [isLocal, setIsLocal] = useState(false);
  useEffect(() => { get('/auth/local/status').then((r: any) => setIsLocal(!!r?.available)).catch(() => {}); }, []);
  const submit = async (e: React.FormEvent) => { e.preventDefault(); const r = await run(() => post('/auth/login', { username: u, password: p })); if (r) { setToken(r.token); const m = await get('/auth/me'); setOutboxUser(m.id); await ensureCacheOwner(m.id); onLogin(m); } };
  return <div className="login"><form className="card login-card" onSubmit={submit}><svg viewBox="0 0 24 24" width="40" height="40" aria-hidden style={{ marginBottom: 10 }}><rect x="1" y="1" width="22" height="22" rx="7" fill="#12766b" /><path d="M12 5.5 6 8.8v6.4l6 3.3 6-3.3V8.8zM6 8.8l6 3.3 6-3.3M12 12.1v6.4" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" /></svg><h1>ERP Distribuidora</h1><p className="muted">Ingresá con tu usuario</p>
    <Field label="Usuario"><input value={u} onChange={(e) => setU(e.target.value)} autoFocus autoCapitalize="none" autoComplete="username" /></Field>
    <Field label="Contraseña"><PasswordInput value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" /></Field><Btn disabled={busy || !u || !p}>{busy ? 'Ingresando…' : 'Ingresar'}</Btn><p className="muted" style={{ marginTop: 10 }}><a href="#" onClick={(e) => { e.preventDefault(); if (isLocal) setLocal(true); else setRec({ username: u, step: 1 }); }}>{isLocal ? 'Restablecer contraseña o usuario' : 'Olvidé mi contraseña'}</a></p></form>
    {local && <LocalRecovery initialUser={u} onClose={() => setLocal(false)} onDone={(name, pass) => { setU(name); if (pass) setP(pass); setLocal(false); }} />}
    {rec && <Modal title="Recuperar contraseña" onClose={() => setRec(null)}>{rec.step === 1 ? <><p className="muted">Te enviamos un código al email cargado en tu usuario.</p><Field label="Usuario"><input value={rec.username} onChange={(e) => setRec({ ...rec, username: e.target.value })} /></Field><Btn disabled={busy || !rec.username} onClick={() => run(async () => { await post('/auth/forgot', { username: rec.username }); setRec({ ...rec, step: 2 }); }, 'Si el usuario tiene email, el código va en camino')}>Enviar código</Btn></>
      : <><Field label="Código recibido"><input value={rec.code ?? ''} onChange={(e) => setRec({ ...rec, code: e.target.value })} /></Field><Field label="Contraseña nueva (mínimo 10 caracteres)"><PasswordInput value={rec.password ?? ''} onChange={(e) => setRec({ ...rec, password: e.target.value })} /></Field><Btn disabled={busy || !rec.code || (rec.password ?? '').length < 10} onClick={() => run(async () => { await post('/auth/reset', { username: rec.username, code: rec.code, password: rec.password }); setRec(null); }, 'Contraseña cambiada: ya podés ingresar')}>Cambiar contraseña</Btn></>}</Modal>}</div>;
}

function Shell({ me, logout }: { me: Me; logout: () => void }) {
  const h = useHash(); const can = (...p: string[]) => p.every((x) => me.permissions.includes(x)); const [open, setOpen] = useState(false);
  const allowed = ROUTES.filter((r) => r.perm.some((p) => me.permissions.includes(p))); const cur = allowed.find((r) => r.path === h.split('/')[0]) ?? allowed[0]; const [pending, setPending] = useState(0); const [online, setOnline] = useState(navigator.onLine); const [syncAt, setSyncAt] = useState<Date | null>(null); const toast = useToast(); const ask = useConfirm(); const leave = async () => { if (pending > 0 && !(await ask({ title: 'Salir con pendientes', danger: true, big: `${pending} sin enviar`, note: 'Lo que cargaste sin conexión queda guardado en este equipo y se envía cuando vuelva a entrar la misma persona con señal. Si salís ahora no se pierde, pero no llega al sistema hasta entonces.', confirm: 'Salir igual' }))) return; logout(); };
  useEffect(() => { const upd = async () => setPending((await outboxList()).length); upd(); return onOutboxChange(upd); }, []);
  useEffect(() => { const on = () => { setOnline(true); flush().catch(() => {}); }; const off = () => setOnline(false); window.addEventListener('online', on); window.addEventListener('offline', off); const t = setInterval(() => navigator.onLine && flush().catch(() => {}), 30000); flush().catch(() => {}); return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); clearInterval(t); }; }, []);
  // Sincronización entre dispositivos: se consulta un contador muy liviano; si cambió (alguien hizo algo en otro equipo) se vuelven a leer las pantallas abiertas.
  useEffect(() => {
    let last: number | null = null, busy = false;
    const poll = async () => { if (busy || document.hidden || !navigator.onLine) return; busy = true; try { const r = await get('/sync/rev'); if (last !== null && r.rev !== last) bumpSync(); last = r.rev; setSyncAt(new Date()); } catch { /* sin red: se reintenta */ } finally { busy = false; } };
    const t = setInterval(poll, 45000), vis = () => { if (!document.hidden) { flush().catch(() => {}); poll(); } };
    document.addEventListener('visibilitychange', vis); window.addEventListener('online', poll); poll();
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); window.removeEventListener('online', poll); };
  }, []);
  useEffect(() => { const q = () => toast('Sin conexión: quedó guardado en este equipo y se envía solo cuando vuelva la red'); window.addEventListener('erp:queued', q); return () => window.removeEventListener('erp:queued', q); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cur) return <div className="pad">Tu usuario no tiene pantallas habilitadas. Pedile acceso al administrador. <Btn kind="ghost" onClick={logout}>Salir</Btn></div>;
  const groups = [...new Set(allowed.map((r) => r.group))]; const Page = h.startsWith('pendientes') ? Outbox : cur.el;
  return <SessionCtx.Provider value={{ me, can, logout }}><div className="shell">
    <header className="top"><button className="menu" onClick={() => setOpen(!open)} aria-label="Menú"><Icon n="menu" size={22} /></button><span className="brand"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><rect x="2" y="2" width="20" height="20" rx="6" fill="#fff" fillOpacity=".14" /><path d="M12 6 6.5 9v6L12 18l5.5-3V9zM6.5 9 12 12l5.5-3M12 12v6" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" /></svg><b>ERP</b></span>
      <span className={`pill ${online ? 'on' : 'off'}`} title={syncAt ? `Sincronizado a las ${syncAt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}` : 'Sincronizando…'}>{online ? 'En línea' : 'Sin conexión'}</span>
      {pending > 0 && <a className="pill warn" href="#/pendientes">{pending} pendiente{pending > 1 ? 's' : ''} de enviar</a>}<span className="grow" /><GlobalSearch routes={allowed} perms={me.permissions} /><span className="who">{me.fullName}</span><Btn kind="ghost" className="sm out" onClick={leave}><Icon n="salir" size={16} /> Salir</Btn></header>
    <nav className={`side ${open ? 'open' : ''}`} onClick={() => setOpen(false)}>{groups.map((g) => <div key={g}><small>{g}</small>{allowed.filter((r) => r.group === g).map((r) => <a key={r.path} href={`#/${r.path}`} className={r.path === cur.path && !h.startsWith('pendientes') ? 'on' : ''}><i aria-hidden><Icon n={r.icon} /></i>{r.label}</a>)}</div>)}</nav>
    <main><Page /></main></div></SessionCtx.Provider>;
}

export default function App() {
  const [me, setMe] = useState<Me | null>(null); const [ready, setReady] = useState(false);
  const logout = () => { setToken(null); setMe(null); setOutboxUser(null); void clearCache(); };
  useEffect(() => { setUnauthorizedHandler(logout); if (!getToken()) { setReady(true); return; } get('/auth/me').then(async (m) => { setOutboxUser(m.id); await ensureCacheOwner(m.id); setMe(m); }).catch(() => {}).finally(() => setReady(true)); }, []);
  if (!ready) return <div className="pad muted">Cargando…</div>;
  return <ToastProvider>{me ? <Shell me={me} logout={logout} /> : <Login onLogin={setMe} />}</ToastProvider>;
}
