import { PasswordInput } from '../PasswordInput';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Badge, Btn, Card, Empty, Field, Loading, Modal, Stat, Table, ToastProvider, useAction, useAsync, useToast } from '../ui';
import { date, dateTime, money, num, today } from '../format';
import { newId } from '../api';
import { shrinkImage } from '../image';
import { imgUrl, onPortalUnauthorized, pdel, pdownload, pget, ppatch, ppost, pput, ptoken, setPtoken } from './papi';

interface Me { id: string; username: string; fullName: string; role: string; perms: string[]; prefs: Record<string, boolean>; customer: string }
const MeCtx = createContext<{ me: Me; can: (p: string) => boolean; reloadMe: () => void; cart: Cart }>(null as any);
const useMe = () => useContext(MeCtx);
type Cart = { items: Record<string, number>; set: (id: string, q: number) => void; clear: () => void; count: number };

const STATUS: Record<string, [string, any]> = { RECIBIDO: ['Recibido', 'blue'], CONFIRMADO: ['Confirmado', 'blue'], PENDIENTE_PREPARACION: ['Pendiente de preparación', 'amber'], EN_PREPARACION: ['En preparación', 'amber'], PREPARADO: ['Preparado', 'amber'], FACTURADO: ['Facturado', 'amber'], DESPACHADO: ['Despachado', 'blue'], EN_REPARTO: ['En reparto', 'blue'], ENTREGADO: ['Entregado', 'green'], ENTREGADO_PARCIALMENTE: ['Entregado parcialmente', 'amber'], CANCELADO: ['Cancelado', 'red'] };
const STEP_LABEL: Record<string, string> = { RECIBIDO: 'Recibido', CONFIRMADO: 'Confirmado', PREPARADO: 'Preparado', DESPACHADO: 'Despachado', EN_REPARTO: 'En reparto', ENTREGADO: 'Entregado' };
const CLAIM_KINDS: [string, string][] = [['FALTANTE', 'Faltantes'], ['PRODUCTO_EQUIVOCADO', 'Productos equivocados'], ['CALIDAD', 'Calidad'], ['DIFERENCIA_PESO', 'Diferencias de peso'], ['FACTURACION', 'Facturación'], ['COBRANZA', 'Cobranzas'], ['DEMORA', 'Demoras'], ['DEVOLUCION', 'Devoluciones']];
const ROLES: [string, string][] = [['DUENO', 'Dueño'], ['ENCARGADO', 'Encargado'], ['COMPRADOR', 'Comprador'], ['ADMINISTRACION', 'Administración'], ['PERSONAL', 'Personal']];
const PERM_LABEL: Record<string, string> = { 'cuenta.ver': 'Ver cuenta corriente', 'pedidos.crear': 'Hacer pedidos', 'pedidos.ver': 'Ver catálogo y pedidos', 'reclamos.crear': 'Hacer reclamos', 'datos.editar': 'Editar datos del comercio', 'usuarios.gestionar': 'Administrar usuarios' };
const CAT_LABEL: Record<string, string> = { pedidos: 'Pedidos', facturas: 'Facturas', pagos: 'Pagos', promociones: 'Promociones', horarios: 'Horarios de visita y entrega' };
const useHash = () => { const [h, setH] = useState(() => location.hash.slice(2) || ''); useEffect(() => { const f = () => setH(location.hash.slice(2) || ''); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []); return h; };
const StatusBadge = ({ s }: { s: string }) => <Badge tone={STATUS[s]?.[1] ?? 'gray'}>{STATUS[s]?.[0] ?? s}</Badge>;

export default function PortalApp() {
  return <ToastProvider><Root /></ToastProvider>;
}

function Root() {
  const [me, setMe] = useState<Me | null>(null); const [ready, setReady] = useState(!ptoken());
  const logout = useCallback(() => { setPtoken(null); setMe(null); }, []);
  const load = useCallback(async () => { try { setMe(await pget('/me')); } catch { setPtoken(null); } setReady(true); }, []);
  useEffect(() => { onPortalUnauthorized(logout); if (ptoken()) load(); }, [load, logout]);
  if (!ready) return <div className="pad muted">Cargando…</div>;
  if (!me) return <Auth onLogin={load} />;
  return <Shell me={me} logout={logout} reloadMe={load} />;
}

function Auth({ onLogin }: { onLogin: () => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login'); const [f, setF] = useState<any>({}); const { run, busy } = useAction(); const [msg, setMsg] = useState(''); const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg('');
    if (mode === 'login') { const r = await run(() => ppost('/auth/login', { username: f.username, password: f.password })); if (r) { setPtoken(r.token); onLogin(); } }
    else if (mode === 'register') { const r = await run(() => ppost('/auth/register', { cuit: f.cuit, username: f.username, fullName: f.fullName, password: f.password, inviteCode: f.inviteCode || undefined, phone: f.phone || undefined })); if (r) { setMsg(r.message); if (r.active) setMode('login'); } }
    else if (f.code) { const r = await run(() => ppost('/auth/reset', { username: f.username, code: f.code, password: f.password })); if (r) { setMsg('Contraseña actualizada. Ya podés ingresar.'); setMode('login'); } }
    else { const r = await run(() => ppost('/auth/forgot', { username: f.username })); if (r) setMsg(r.message); }
  };
  return <div className="login"><form className="card login-card" onSubmit={submit} style={{ width: 'min(420px,100%)' }}><h1>Portal de clientes</h1><p className="muted">{mode === 'login' ? 'Ingresá para hacer pedidos y ver tu cuenta' : mode === 'register' ? 'Registrá tu comercio' : 'Recuperar contraseña'}</p>
    {msg && <div className="alert ok">{msg}</div>}
    {mode === 'register' && <><Field label="CUIT del comercio"><input inputMode="numeric" value={f.cuit ?? ''} onChange={(e) => set('cuit', e.target.value)} /></Field><Field label="Tu nombre y apellido"><input value={f.fullName ?? ''} onChange={(e) => set('fullName', e.target.value)} /></Field></>}
    <Field label="Usuario"><input value={f.username ?? ''} onChange={(e) => set('username', e.target.value)} autoCapitalize="none" autoComplete="username" /></Field>
    {mode === 'forgot' && <Field label="Código que te dio la distribuidora" hint="Si todavía no lo tenés, enviá la solicitud y comunicate con ellos."><input value={f.code ?? ''} onChange={(e) => set('code', e.target.value.toUpperCase())} /></Field>}
    {mode !== 'forgot' || f.code ? <Field label={mode === 'forgot' ? 'Nueva contraseña' : 'Contraseña'} hint={mode !== 'login' ? 'Mínimo 10 caracteres' : undefined}><PasswordInput value={f.password ?? ''} onChange={(e) => set('password', e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></Field> : null}
    {mode === 'register' && <><Field label="Teléfono (opcional)"><input value={f.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></Field><Field label="Código de invitación (opcional)" hint="Con código el alta es inmediata; sin código la distribuidora la valida."><input value={f.inviteCode ?? ''} onChange={(e) => set('inviteCode', e.target.value.toUpperCase())} /></Field></>}
    <Btn disabled={busy || !f.username}>{busy ? 'Enviando…' : mode === 'login' ? 'Ingresar' : mode === 'register' ? 'Enviar registro' : f.code ? 'Cambiar contraseña' : 'Solicitar recupero'}</Btn>
    <div className="row" style={{ marginTop: 12 }}>{mode !== 'login' && <a href="#" onClick={(e) => { e.preventDefault(); setMode('login'); setMsg(''); }}>Ya tengo cuenta</a>}{mode !== 'register' && <a href="#" onClick={(e) => { e.preventDefault(); setMode('register'); setMsg(''); }}>Registrar mi comercio</a>}{mode !== 'forgot' && <a href="#" onClick={(e) => { e.preventDefault(); setMode('forgot'); setMsg(''); }}>Olvidé mi contraseña</a>}</div></form></div>;
}

function useCart(userId: string): Cart {
  const key = `portal.cart.${userId}`; const read = () => { try { return JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { return {}; } };
  const [items, setItems] = useState<Record<string, number>>(read); const save = (x: Record<string, number>) => { setItems(x); try { localStorage.setItem(key, JSON.stringify(x)); } catch { /* sin almacenamiento */ } };
  return { items, set: (id, q) => { const n = { ...items }; if (q > 0) n[id] = q; else delete n[id]; save(n); }, clear: () => save({}), count: Object.keys(items).length };
}

function Shell({ me, logout, reloadMe }: { me: Me; logout: () => void; reloadMe: () => void }) {
  const h = useHash(); const cart = useCart(me.id); const can = (p: string) => me.perms.includes(p); const notes = useAsync(() => pget('/notifications'), [h]);
  const nav: [string, string, boolean][] = [['', 'Inicio', true], ['catalogo', 'Catálogo', can('pedidos.ver')], ['pedidos', 'Pedidos', can('pedidos.ver')], ['cuenta', 'Cuenta', can('cuenta.ver')], ['reclamos', 'Reclamos', can('pedidos.ver') || can('reclamos.crear')], ['comercio', 'Mi comercio', true], ['avisos', 'Avisos', true]];
  const cur = h.split('/')[0]; const ctx = useMemo(() => ({ me, can, reloadMe, cart }), [me, cart.items]); // eslint-disable-line react-hooks/exhaustive-deps
  const P = cur === 'catalogo' ? Catalog : cur === 'pedidos' ? Orders : cur === 'cuenta' ? Account : cur === 'reclamos' ? Claims : cur === 'comercio' ? Business : cur === 'avisos' ? Notifications : Home;
  return <MeCtx.Provider value={ctx}><div className="p-shell"><header className="p-top"><b>{me.customer}</b><div className="grow" /><span className="muted" style={{ color: '#fffa', fontSize: '.85rem' }}>{me.fullName}</span><Btn kind="ghost" className="sm" onClick={logout}>Salir</Btn></header>
    <nav className="p-nav">{nav.filter((n) => n[2]).map(([p, l]) => <a key={p} href={`#/${p}`} className={cur === p ? 'on' : ''}>{l}{p === 'avisos' && notes.data?.unread > 0 && <span className="dot">{notes.data.unread}</span>}{p === 'catalogo' && cart.count > 0 && <span className="dot">{cart.count}</span>}</a>)}</nav>
    <main className="p-main"><P /></main></div></MeCtx.Provider>;
}

function Home() {
  const { me, can } = useMe(); const h = useAsync(() => pget('/home'), []);
  if (h.loading || h.error || !h.data) return <Loading loading={h.loading} error={h.error} />;
  const d = h.data; const a = d.account; const SP = d.salesperson;
  return <>
    <h1 style={{ marginBottom: 12 }}>Hola, {me.fullName.split(' ')[0]}</h1>
    {a && <div className="grid g4" style={{ marginBottom: 14 }}><Stat label="Saldo actual" value={money(a.balance)} tone={Number(a.balance) > 0 ? '' : 'green'} /><Stat label="Vencido" value={money(a.overdue)} tone={Number(a.overdue) > 0 ? 'red' : ''} /><Stat label="A vencer" value={money(a.upcoming)} />{a.available !== null && <Stat label="Crédito disponible" value={money(a.available)} />}</div>}
    <div className="grid g2">
      <Card title="Pedidos en curso" right={can('pedidos.crear') ? <a href="#/catalogo" className="btn primary sm" style={{ textDecoration: 'none' }}>Hacer pedido</a> : undefined}>{d.pendingOrders.length ? d.pendingOrders.map((o: any) => <div key={o.id} className="row" style={{ justifyContent: 'space-between', padding: '6px 0' }}><span>#{o.number} · {date(o.createdAt)}</span><span><StatusBadge s={o.status} /> {money(o.total)}</span></div>) : <Empty>No tenés pedidos pendientes</Empty>}{d.nextDelivery && <p className="muted">Próxima entrega: {date(d.nextDelivery.deliveryDate)} (pedido #{d.nextDelivery.number})</p>}</Card>
      <Card title="Tu preventista">{SP ? <><b>{SP.name}</b>{SP.phone && <div>Tel: <a href={`tel:${SP.phone}`}>{SP.phone}</a></div>}{SP.whatsapp && <div><a href={`https://wa.me/${SP.whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">WhatsApp</a></div>}
        <p className="muted">{SP.nextVisit ? `Próxima visita: ${SP.nextVisit.dayName} ${date(SP.nextVisit.date)}${SP.nextVisit.window ? ` (${SP.nextVisit.window})` : ''}` : 'Sin días de visita definidos'}{SP.visitDays.length ? ` · Visita: ${SP.visitDays.join(', ')}` : ''}</p></> : <Empty>Todavía no tenés preventista asignado</Empty>}</Card>
      {d.promotions.length > 0 && <Card title="Promociones vigentes">{d.promotions.map((p: any) => <div key={p.id} style={{ padding: '4px 0' }}><b>{p.name}</b> <Badge tone="green">{num(p.discountPct, 0)}% off</Badge><div className="muted">{p.description} · hasta {date(p.validTo)}</div></div>)}<a href="#/catalogo">Ver en el catálogo</a></Card>}
      {a && <Card title="Últimas facturas">{d.invoices.length ? d.invoices.map((i: any) => <div key={i.id} className="row" style={{ justifyContent: 'space-between' }}><span>{i.type.replace(/_/g, ' ')} {String(i.pos).padStart(4, '0')}-{String(i.number).padStart(8, '0')}</span><span>{date(i.date)} · {money(i.total)}</span></div>) : <Empty>Sin facturas registradas</Empty>}</Card>}
    </div>
    {d.recentOrders.length > 0 && <Card title="Últimos pedidos"><Table rows={d.recentOrders} cols={[{ h: 'N°', r: (o: any) => o.number }, { h: 'Fecha', r: (o: any) => date(o.createdAt) }, { h: 'Estado', r: (o: any) => <StatusBadge s={o.status} /> }, { h: 'Total', r: (o: any) => money(o.total), right: true }]} onRow={() => { location.hash = '#/pedidos'; }} /></Card>}
  </>;
}

function Catalog() {
  const { cart, can } = useMe(); const [q, setQ] = useState(''); const [cat, setCat] = useState(''); const [mode, setMode] = useState(''); const cats = useAsync(() => pget('/categories'), []);
  const list = useAsync(() => pget(`/catalog?${new URLSearchParams({ ...(q ? { q } : {}), ...(cat ? { categoryId: cat } : {}), ...(mode === 'fav' ? { favorites: '1' } : {}), ...(mode === 'promo' ? { promo: '1' } : {}) })}`), [q, cat, mode]);
  const [open, setOpen] = useState(false); const all = useAsync(() => (cart.count ? pget('/catalog') : Promise.resolve([])), [cart.count]); const toast = useToast();
  const fav = async (id: string) => { await ppost(`/favorites/${id}`); list.reload(); };
  return <>
    <div className="row" style={{ marginBottom: 10 }}><input placeholder="Buscar producto, marca o código" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 200 }} /><select value={cat} onChange={(e) => setCat(e.target.value)} style={{ width: 190 }}><option value="">Todas las categorías</option>{(cats.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
    <div className="chips">{[['', 'Todos'], ['fav', '♥ Favoritos'], ['promo', 'Ofertas']].map(([k, l]) => <button key={k} className={`chip ${mode === k ? 'on' : ''}`} onClick={() => setMode(k)}>{l}</button>)}</div>
    <Loading loading={list.loading} error={list.error} />
    {list.data && !list.data.length && <Empty>No encontramos productos con ese filtro</Empty>}
    <div className="prods">{(list.data ?? []).map((p: any) => <div key={p.id} className={`prod ${p.available === 'NO' ? 'out' : ''}`}>
      <div className="ph">{p.hasImage ? <img src={imgUrl(p.id)} alt={p.name} loading="lazy" /> : <span aria-hidden>▢</span>}<button className="fav" onClick={() => fav(p.id)} aria-label="Favorito">{p.favorite ? '♥' : '♡'}</button></div>
      <div className="body"><b>{p.name}</b><span className="muted">{[p.brand, p.presentation].filter(Boolean).join(' · ') || p.category || ' '}</span>
        <div className="price">{p.promo ? <><span className="old">{money(p.price)}</span> {money(p.promo.promoPrice)}</> : money(p.price)} <small className="muted">/ {p.unit}</small></div>
        {p.promo && <Badge tone="green">{p.promo.name}{Number(p.promo.minQuantity) > 0 ? ` (desde ${num(p.promo.minQuantity, 0)})` : ''}</Badge>}
        {p.available === 'NO' ? <Badge tone="red">Sin stock</Badge> : p.available === 'POCO' ? <Badge tone="amber">Pocas unidades</Badge> : null}{p.weightNote && <small className="muted">{p.weightNote}</small>}
        <div style={{ flex: 1 }} />{can('pedidos.crear') && (p.available === 'NO' ? <Btn kind="ghost" disabled>No disponible</Btn> : <Qty p={p} cart={cart} />)}</div></div>)}</div>
    {cart.count > 0 && can('pedidos.crear') && <div className="cartbar"><span>{cart.count} producto{cart.count > 1 ? 's' : ''} en el carrito</span><Btn kind="ghost" onClick={() => setOpen(true)} style={{ color: '#fff', borderColor: '#fff8', background: 'transparent' }}>Ver carrito y confirmar</Btn></div>}
    {open && <CartModal onClose={() => setOpen(false)} catalog={all.data ?? []} onDone={() => { setOpen(false); toast('Pedido enviado'); location.hash = '#/pedidos'; }} />}
  </>;
}
function Qty({ p, cart }: { p: any; cart: Cart }) {
  const inCart = cart.items[p.id]; const step = p.soldByWeight ? 0.5 : 1; const [v, setV] = useState('');
  if (inCart) return <div className="qty"><Btn kind="ghost" className="sm" onClick={() => cart.set(p.id, Math.max(0, +(inCart - step).toFixed(3)))}>−</Btn><input inputMode="decimal" value={inCart} onChange={(e) => { const n = Number(e.target.value.replace(',', '.')); if (!isNaN(n) && (p.soldByWeight || Number.isInteger(n))) cart.set(p.id, n); }} aria-label="Cantidad" /><Btn kind="ghost" className="sm" onClick={() => cart.set(p.id, +(inCart + step).toFixed(3))}>＋</Btn></div>;
  return <div className="qty"><input inputMode="decimal" placeholder={p.soldByWeight ? 'kg' : 'unid.'} value={v} onChange={(e) => setV(e.target.value)} aria-label="Cantidad" /><Btn className="sm" disabled={!(Number(v.replace(',', '.')) > 0) || (!p.soldByWeight && !Number.isInteger(Number(v)))} onClick={() => { cart.set(p.id, Number(v.replace(',', '.'))); setV(''); }}>Agregar</Btn></div>;
}
function CartModal({ onClose, catalog, onDone }: { onClose: () => void; catalog: any[]; onDone: () => void }) {
  const { cart } = useMe(); const { run, busy } = useAction(); const [notes, setNotes] = useState(''); const [dd, setDd] = useState(''); const [reqId] = useState(newId);
  const lines = Object.entries(cart.items).map(([productId, quantity]) => ({ productId, quantity: String(quantity) }));
  const quote = useAsync(() => (lines.length ? ppost('/quote', { lines }) : Promise.resolve(null)), [JSON.stringify(lines)]);
  const nameOf = (id: string) => catalog.find((c) => c.id === id)?.name ?? 'Producto'; const unitOf = (id: string) => catalog.find((c) => c.id === id)?.unit ?? '';
  return <Modal title="Tu carrito" onClose={onClose}>
    {quote.error && <div className="alert err">{quote.error}</div>}
    {quote.data && <><Table rows={quote.data.lines} cols={[{ h: 'Producto', r: (l: any) => <>{nameOf(l.productId)}{Number(l.discountPct) > 0 && <Badge tone="green">-{num(l.discountPct, 0)}%</Badge>}</> }, { h: 'Cantidad', r: (l: any) => <div className="row"><Btn kind="ghost" className="sm" onClick={() => cart.set(l.productId, Number(l.quantity) - (unitOf(l.productId) === 'kg' ? 0.5 : 1))}>−</Btn>{num(l.quantity)} {unitOf(l.productId)}<Btn kind="ghost" className="sm" onClick={() => cart.set(l.productId, Number(l.quantity) + (unitOf(l.productId) === 'kg' ? 0.5 : 1))}>＋</Btn></div> }, { h: 'Importe', r: (l: any) => money(l.total), right: true }]} />
      <div className="total">{money(quote.data.total)}</div>
      {!quote.data.meetsMinimum && <div className="alert warn">El pedido mínimo es de {money(quote.data.minOrder)}.</div>}
      <p className="muted">Los productos pesables se facturan por el peso efectivamente despachado: el importe final puede variar.</p></>}
    <Field label="Fecha de entrega deseada (opcional)"><input type="date" min={today()} value={dd} onChange={(e) => setDd(e.target.value)} /></Field>
    <Field label="Comentarios (opcional)"><textarea rows={2} maxLength={250} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
    <div className="row"><Btn kind="ghost" onClick={() => { cart.clear(); onClose(); }}>Vaciar</Btn><div className="grow" /><Btn disabled={busy || !quote.data || !quote.data.meetsMinimum} onClick={async () => { const r = await run(() => ppost('/orders', { lines, notes: notes || undefined, deliveryDate: dd || undefined, clientRequestId: reqId })); if (r) { cart.clear(); onDone(); } }}>{busy ? 'Enviando…' : 'Confirmar pedido'}</Btn></div></Modal>;
}

function Orders() {
  const { can, cart } = useMe(); const [f, setF] = useState(''); const l = useAsync(() => pget(`/orders${f ? `?status=${f}` : ''}`), [f]); const [sel, setSel] = useState<string | null>(null);
  return <><div className="chips">{[['', 'Todos'], ['PENDIENTES', 'En curso'], ['ENTREGADO', 'Entregados'], ['CANCELADO', 'Cancelados']].map(([k, t]) => <button key={k} className={`chip ${f === k ? 'on' : ''}`} onClick={() => setF(k)}>{t}</button>)}</div>
    <Card><Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} empty="Todavía no hiciste pedidos" onRow={(o: any) => setSel(o.id)} cols={[{ h: 'N°', r: (o: any) => o.number }, { h: 'Fecha', r: (o: any) => date(o.createdAt) }, { h: 'Estado', r: (o: any) => <>{<StatusBadge s={o.status} />}{o.invoiced && <> <Badge>Facturado</Badge></>}</> }, { h: 'Entrega', r: (o: any) => date(o.deliveryDate) }, { h: 'Total', r: (o: any) => money(o.total), right: true }]} />}</Card>
    {sel && <OrderDetail id={sel} onClose={() => { setSel(null); l.reload(); }} canOrder={can('pedidos.crear')} cart={cart} />}</>;
}
function OrderDetail({ id, onClose, canOrder, cart }: { id: string; onClose: () => void; canOrder: boolean; cart: Cart }) {
  const d = useAsync(() => pget(`/orders/${id}`), [id]); const { run, busy } = useAction(); const [claim, setClaim] = useState(false);
  const o = d.data; const sp = o?.salesperson;
  return <Modal title={o ? `Pedido #${o.number}` : 'Pedido'} onClose={onClose}><Loading loading={d.loading} error={d.error} />{o && <>
    <div className="row"><StatusBadge s={o.status} />{o.invoiced && <Badge>Facturado</Badge>}<span className="muted">{dateTime(o.createdAt)}{o.deliveryDate ? ` · entrega ${date(o.deliveryDate)}` : ''}</span></div>
    {o.steps.length > 0 && <div className="steps">{o.steps.map((s: any) => <div key={s.key} className={s.done ? 'done' : ''}><i />{STEP_LABEL[s.key]}</div>)}</div>}
    {o.driver && <p>Reparte <b>{o.driver.firstName}</b>{o.driver.etaMinutes ? ` · llegada estimada en ${o.driver.etaMinutes} min` : ''}</p>}
    <Table rows={o.lines} cols={[{ h: 'Producto', r: (l: any) => l.description }, { h: 'Pedido', r: (l: any) => num(l.requested), right: true }, { h: 'Entregado', r: (l: any) => (l.delivered === null ? '—' : num(l.delivered)), right: true }, { h: 'Importe', r: (l: any) => money(l.total), right: true }]} />
    <div className="total">{money(o.total)}</div><p className="muted">{o.weightNote}</p>
    {o.status === 'CANCELADO' && o.cancelReason && <div className="alert warn">{o.cancelReason}</div>}
    {o.vouchers.length > 0 && <p className="muted">Comprobantes: {o.vouchers.map((v: any) => `${v.type.replace(/_/g, ' ')} ${String(v.pos).padStart(4, '0')}-${String(v.number).padStart(8, '0')}`).join(', ')}</p>}
    {sp && <p className="muted">Preventista: {sp.name}{sp.phone ? ` · ${sp.phone}` : ''}</p>}
    <div className="row">{canOrder && <Btn kind="ghost" disabled={busy} onClick={async () => { const r = await run(() => pget(`/orders/${id}/repeat`)); if (r) { for (const i of r.items) cart.set(i.productId, Number(i.quantity)); if (r.skipped.length) alert(`Sin stock, no se agregaron: ${r.skipped.join(', ')}`); location.hash = '#/catalogo'; onClose(); } }}>Repetir pedido</Btn>}
      {o.canCancel && <Btn kind="danger" disabled={busy} onClick={async () => { const reason = prompt('¿Por qué cancelás el pedido?'); if (reason && reason.trim().length >= 5) { await run(() => ppost(`/orders/${id}/cancel`, { reason: reason.trim() }), 'Pedido cancelado'); d.reload(); } }}>Cancelar pedido</Btn>}
      <Btn kind="ghost" onClick={() => setClaim(true)}>Hacer un reclamo</Btn></div>
    {claim && <ClaimForm saleId={id} onClose={() => setClaim(false)} onDone={() => { setClaim(false); location.hash = '#/reclamos'; onClose(); }} />}</>}</Modal>;
}

function Account() {
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const a = useAsync(() => pget(`/account?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}`), [from, to]); const { run, busy } = useAction(); const [rev, setRev] = useState<any>(null); const { can } = useMe(); const [txt, setTxt] = useState('');
  const r = a.data?.receivables;
  return <>{r && <div className="grid g4" style={{ marginBottom: 14 }}><Stat label="Saldo" value={money(r.balance)} /><Stat label="Vencido" value={money(r.overdue)} tone={Number(r.overdue) > 0 ? 'red' : ''} /><Stat label="A vencer" value={money(r.upcoming)} />{r.available !== null && <Stat label="Crédito disponible" value={money(r.available)} />}</div>}
    {r?.items.length > 0 && <Card title="Deuda abierta"><Table rows={r.items} cols={[{ h: 'Pedido', r: (i: any) => (i.number ? `#${i.number}` : 'Otros conceptos') }, { h: 'Vencimiento', r: (i: any) => date(i.dueDate) }, { h: 'Estado', r: (i: any) => <Badge tone={i.overdue ? 'red' : 'green'}>{i.overdue ? 'Vencida' : 'A vencer'}</Badge> }, { h: 'Importe', r: (i: any) => money(i.amount), right: true }]} /></Card>}
    <Card title="Movimientos" right={<Btn kind="ghost" className="sm" disabled={busy} onClick={() => run(() => pdownload(`/account/pdf?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}`, 'estado-de-cuenta.pdf'))}>Descargar PDF</Btn>}>
      <div className="inline"><Field label="Desde"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Hasta"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>
      <Loading loading={a.loading} error={a.error} />{a.data && <Table rows={a.data.rows} empty="Sin movimientos" cols={[{ h: 'Fecha', r: (x: any) => date(x.date) }, { h: 'Concepto', r: (x: any) => <>{x.label}<div className="muted">{x.detail}</div></> }, { h: 'Importe', r: (x: any) => <span style={{ color: Number(x.amount) < 0 ? 'var(--green)' : undefined }}>{money(x.amount)}</span>, right: true }, { h: 'Saldo', r: (x: any) => money(x.runningBalance), right: true }, ...(can('reclamos.crear') ? [{ h: '', r: (x: any) => <Btn kind="ghost" className="sm" onClick={() => setRev(x)}>Pedir revisión</Btn> }] : [])]} />}
      <p className="muted">Los saldos solo los modifica la distribuidora. Si algo no coincide, pedí la revisión del movimiento.</p></Card>
    {rev && <Modal title="Pedir revisión de un movimiento" onClose={() => setRev(null)}><p>{date(rev.date)} · {rev.label} {rev.detail} · {money(rev.amount)}</p><Field label="¿Qué no coincide?"><textarea rows={3} value={txt} onChange={(e) => setTxt(e.target.value)} /></Field><Btn disabled={busy || txt.trim().length < 5} onClick={async () => { const x = await run(() => ppost('/account/review', { ledgerId: rev.id, description: txt }), 'Reclamo enviado'); if (x) { setRev(null); setTxt(''); } }}>Enviar</Btn></Modal>}</>;
}

function ClaimForm({ saleId, onClose, onDone }: { saleId?: string; onClose: () => void; onDone: () => void }) {
  const orders = useAsync(() => (saleId ? Promise.resolve([]) : pget('/orders')), []); const [f, setF] = useState<any>({ kind: 'FALTANTE', saleId, photos: [] }); const { run, busy } = useAction(); const set = (k: string, v: any) => setF({ ...f, [k]: v });
  return <Modal title="Nuevo reclamo" onClose={onClose}><Field label="Tipo de reclamo"><select value={f.kind} onChange={(e) => set('kind', e.target.value)}>{CLAIM_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
    {!saleId && <Field label="Pedido relacionado (opcional)"><select value={f.saleId ?? ''} onChange={(e) => set('saleId', e.target.value || undefined)}><option value="">Ninguno</option>{(orders.data ?? []).map((o: any) => <option key={o.id} value={o.id}>#{o.number} · {date(o.createdAt)} · {money(o.total)}</option>)}</select></Field>}
    <Field label="Descripción"><textarea rows={4} value={f.description ?? ''} onChange={(e) => set('description', e.target.value)} placeholder="Contanos qué pasó, con productos y cantidades" /></Field>
    <Field label="Fotos (hasta 3)"><input type="file" accept="image/*" multiple onChange={async (e) => { const fs = [...(e.target.files ?? [])].slice(0, 3); set('photos', await Promise.all(fs.map((x) => shrinkImage(x, 900, 0.75)))); }} /></Field>
    <div className="row">{f.photos.map((p: string, i: number) => <img key={i} src={p} alt="" style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8 }} />)}</div>
    <Btn disabled={busy || (f.description ?? '').trim().length < 5} onClick={async () => { const r = await run(() => ppost('/claims', { kind: f.kind, description: f.description, saleId: f.saleId, photos: f.photos }), 'Reclamo enviado'); if (r) onDone(); }}>Enviar reclamo</Btn></Modal>;
}
function Claims() {
  const { can } = useMe(); const l = useAsync(() => pget('/claims'), []); const [nw, setNw] = useState(false); const [sel, setSel] = useState<any>(null);
  const tone: any = { ABIERTO: 'red', EN_REVISION: 'amber', RESUELTO: 'green', RECHAZADO: 'gray' };
  return <><div className="row" style={{ marginBottom: 10 }}><div className="grow" />{can('reclamos.crear') && <Btn onClick={() => setNw(true)}>Nuevo reclamo</Btn>}</div>
    <Card><Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} empty="No hiciste reclamos" onRow={async (c: any) => setSel(await pget(`/claims/${c.id}`))} cols={[{ h: 'N°', r: (c: any) => c.number }, { h: 'Fecha', r: (c: any) => date(c.createdAt) }, { h: 'Tipo', r: (c: any) => c.kindLabel }, { h: 'Estado', r: (c: any) => <Badge tone={tone[c.status]}>{c.status.replace('_', ' ')}</Badge> }]} />}</Card>
    {nw && <ClaimForm onClose={() => setNw(false)} onDone={() => { setNw(false); l.reload(); }} />}
    {sel && <Modal title={`Reclamo #${sel.number} — ${sel.kindLabel}`} onClose={() => setSel(null)}><p className="muted">{dateTime(sel.createdAt)} · <Badge tone={tone[sel.status]}>{sel.status.replace('_', ' ')}</Badge></p><p style={{ whiteSpace: 'pre-wrap' }}>{sel.description}</p><div className="row">{(sel.photos ?? []).map((p: string, i: number) => <img key={i} src={p} alt="" style={{ width: 90, height: 90, objectFit: 'cover', borderRadius: 8 }} />)}</div>{sel.resolution && <div className="alert ok"><b>Respuesta:</b> {sel.resolution}</div>}</Modal>}</>;
}

function Notifications() {
  const n = useAsync(() => pget('/notifications'), []); const { run } = useAction();
  return <Card title="Avisos" right={n.data?.unread > 0 ? <Btn kind="ghost" className="sm" onClick={() => run(async () => { await ppost('/notifications/read', { all: true }); n.reload(); })}>Marcar todo como leído</Btn> : undefined}><Loading loading={n.loading} error={n.error} />{n.data && !n.data.items.length && <Empty>Sin avisos</Empty>}
    {(n.data?.items ?? []).map((x: any) => <div key={x.id} className={`notif ${x.read ? '' : 'unread'}`}><b>{x.title}</b>{x.body && <div className="muted">{x.body}</div>}<small className="muted">{dateTime(x.createdAt)}</small></div>)}</Card>;
}

function Business() {
  const { me, can, reloadMe } = useMe(); const b = useAsync(() => pget('/business'), []); const contacts = useAsync(() => pget('/contacts'), []); const users = useAsync(() => (can('usuarios.gestionar') ? pget('/users') : Promise.resolve([])), []); const { run, busy } = useAction();
  const [edit, setEdit] = useState<any>(null); const [fisc, setFisc] = useState<any>(null); const [ct, setCt] = useState<any>(null); const [su, setSu] = useState<any>(null); const [pw, setPw] = useState<any>(null);
  if (b.loading || !b.data) return <Loading loading={b.loading} error={b.error} />; const d = b.data; const set = (o: any, f: any, k: string, v: any) => f({ ...o, [k]: v });
  const prefs = (k: string, v: boolean) => run(async () => { await pput('/me/prefs', { prefs: { [k]: v } }); reloadMe(); }, 'Preferencia guardada');
  return <>
    <Card title="Datos del comercio" right={can('datos.editar') ? <div className="row"><Btn kind="ghost" className="sm" onClick={() => setEdit({ phone: d.phone ?? '', whatsapp: d.whatsapp ?? '', email: d.email ?? '', contactName: d.contactName ?? '' })}>Editar contacto</Btn><Btn kind="ghost" className="sm" onClick={() => setFisc({ tradeName: d.tradeName, legalName: d.legalName ?? '', cuit: d.cuit ?? '', taxStatus: d.taxStatus ?? '', address: d.address ?? '' })}>Pedir cambio fiscal</Btn></div> : undefined}>
      <div className="grid g2"><div><b>{d.tradeName}</b> <span className="muted">#{d.code}</span><div>{d.legalName ?? '—'}</div><div className="muted">CUIT {d.cuit ?? '—'} · {d.taxStatus ?? ''}</div><div>{d.address ?? 'Sin domicilio'}</div></div><div><div>Tel: {d.phone ?? '—'}</div><div>WhatsApp: {d.whatsapp ?? '—'}</div><div>Email: {d.email ?? '—'}</div><div>Contacto: {d.contactName ?? '—'}</div></div></div>
      {d.changeRequests.filter((c: any) => c.status === 'PENDIENTE').map((c: any) => <div key={c.id} className="alert warn">Cambio pendiente de validación: {Object.entries(c.changes).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>)}</Card>
    <Card title="Contactos del comercio" right={can('datos.editar') ? <Btn kind="ghost" className="sm" onClick={() => setCt({})}>Agregar</Btn> : undefined}><Table rows={contacts.data ?? []} empty="Sin contactos cargados" cols={[{ h: 'Nombre', r: (c: any) => c.name }, { h: 'Cargo', r: (c: any) => c.position ?? '—' }, { h: 'Teléfono', r: (c: any) => c.phone ?? '—' }, { h: 'Email', r: (c: any) => c.email ?? '—' }, ...(can('datos.editar') ? [{ h: '', r: (c: any) => <Btn kind="ghost" className="sm" onClick={() => run(async () => { await pdel(`/contacts/${c.id}`); contacts.reload(); })}>Quitar</Btn> }] : [])]} /></Card>
    {can('usuarios.gestionar') && <Card title="Usuarios del comercio" right={<Btn kind="ghost" className="sm" onClick={() => setSu({ role: 'COMPRADOR' })}>Agregar usuario</Btn>}><Table rows={users.data ?? []} cols={[{ h: 'Usuario', r: (u: any) => <>{u.username}<div className="muted">{u.fullName}</div></> }, { h: 'Rol', r: (u: any) => ROLES.find((r) => r[0] === u.role)?.[1] }, { h: 'Permisos', r: (u: any) => <small>{(u.perms as string[]).map((p) => PERM_LABEL[p]).join(', ')}</small> }, { h: '', r: (u: any) => u.id === me.id ? <Badge>Vos</Badge> : <div className="row"><Btn kind="ghost" className="sm" onClick={() => setSu({ ...u, edit: true })}>Permisos</Btn><Btn kind="ghost" className="sm" onClick={() => run(async () => { await ppatch(`/users/${u.id}`, { active: !u.active }); users.reload(); })}>{u.active ? 'Desactivar' : 'Activar'}</Btn></div> }]} /></Card>}
    <Card title="Avisos que querés recibir">{Object.entries(CAT_LABEL).map(([k, l]) => <label key={k} style={{ display: 'block', padding: '4px 0' }}><input type="checkbox" checked={me.prefs[k] !== false} onChange={(e) => prefs(k, e.target.checked)} /> {l}</label>)}<small className="muted">Los avisos de servicio (reclamos, validaciones) siempre se muestran.</small></Card>
    <Card title="Seguridad"><Btn kind="ghost" onClick={() => setPw({})}>Cambiar mi contraseña</Btn></Card>
    {edit && <Modal title="Datos de contacto" onClose={() => setEdit(null)}>{[['phone', 'Teléfono'], ['whatsapp', 'WhatsApp'], ['email', 'Email'], ['contactName', 'Persona de contacto']].map(([k, l]) => <Field key={k} label={l}><input value={edit[k]} onChange={(e) => set(edit, setEdit, k, e.target.value)} /></Field>)}<Btn disabled={busy} onClick={async () => { const r = await run(() => ppost('/business/changes', { changes: edit }), 'Datos actualizados'); if (r) { setEdit(null); b.reload(); } }}>Guardar</Btn></Modal>}
    {fisc && <Modal title="Cambio de datos fiscales o de entrega" onClose={() => setFisc(null)}><p className="muted">Estos datos los valida la distribuidora antes de aplicarlos.</p>{[['tradeName', 'Nombre comercial'], ['legalName', 'Razón social'], ['cuit', 'CUIT'], ['taxStatus', 'Condición fiscal'], ['address', 'Domicilio de entrega']].map(([k, l]) => <Field key={k} label={l}><input value={fisc[k]} onChange={(e) => set(fisc, setFisc, k, e.target.value)} /></Field>)}<Btn disabled={busy} onClick={async () => { const ch: any = {}; for (const k of Object.keys(fisc)) if (fisc[k] && fisc[k] !== ((d as any)[k] ?? '')) ch[k] = fisc[k]; if (!Object.keys(ch).length) return setFisc(null); const r = await run(() => ppost('/business/changes', { changes: ch })); if (r) { alert(r.message); setFisc(null); b.reload(); } }}>Enviar solicitud</Btn></Modal>}
    {ct && <Modal title="Nuevo contacto" onClose={() => setCt(null)}>{[['name', 'Nombre'], ['position', 'Cargo'], ['phone', 'Teléfono'], ['email', 'Email']].map(([k, l]) => <Field key={k} label={l}><input value={ct[k] ?? ''} onChange={(e) => set(ct, setCt, k, e.target.value)} /></Field>)}<Btn disabled={busy || !ct.name || ct.name.length < 2} onClick={async () => { const body: any = {}; for (const k of Object.keys(ct)) if (ct[k]) body[k] = ct[k]; const r = await run(() => ppost('/contacts', body), 'Contacto agregado'); if (r) { setCt(null); contacts.reload(); } }}>Guardar</Btn></Modal>}
    {su && <Modal title={su.edit ? `Permisos de ${su.username}` : 'Nuevo usuario'} onClose={() => setSu(null)}>{!su.edit && <><Field label="Usuario"><input value={su.username ?? ''} autoCapitalize="none" onChange={(e) => set(su, setSu, 'username', e.target.value)} /></Field><Field label="Nombre y apellido"><input value={su.fullName ?? ''} onChange={(e) => set(su, setSu, 'fullName', e.target.value)} /></Field><Field label="Contraseña inicial" hint="Mínimo 10 caracteres. Compartila por un canal seguro."><PasswordInput value={su.password ?? ''} onChange={(e) => set(su, setSu, 'password', e.target.value)} /></Field></>}
      <Field label="Rol"><select value={su.role} onChange={(e) => setSu({ ...su, role: e.target.value, perms: undefined })}>{ROLES.filter((r) => r[0] !== 'DUENO' || me.role === 'DUENO').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <div className="muted" style={{ marginBottom: 6 }}>Permisos (podés ajustarlos):</div>{Object.entries(PERM_LABEL).map(([p, l]) => { const base: string[] = su.perms ?? defaultPerms(su.role); return <label key={p} style={{ display: 'block' }}><input type="checkbox" checked={base.includes(p)} onChange={(e) => setSu({ ...su, perms: e.target.checked ? [...base, p] : base.filter((x) => x !== p) })} /> {l}</label>; })}
      <Btn disabled={busy || (!su.edit && (!su.username || !su.fullName || (su.password ?? '').length < 10))} onClick={async () => { const perms = su.perms ?? defaultPerms(su.role); const r = await run(() => su.edit ? ppatch(`/users/${su.id}`, { role: su.role, perms }) : ppost('/users', { username: su.username, fullName: su.fullName, role: su.role, password: su.password, perms }), 'Usuario guardado'); if (r) { setSu(null); users.reload(); } }}>Guardar</Btn></Modal>}
    {pw && <Modal title="Cambiar contraseña" onClose={() => setPw(null)}><Field label="Contraseña actual"><PasswordInput value={pw.current ?? ''} onChange={(e) => set(pw, setPw, 'current', e.target.value)} /></Field><Field label="Contraseña nueva" hint="Mínimo 10 caracteres"><PasswordInput value={pw.next ?? ''} onChange={(e) => set(pw, setPw, 'next', e.target.value)} /></Field><Btn disabled={busy || !pw.current || (pw.next ?? '').length < 10} onClick={async () => { const r = await run(() => ppost('/me/password', pw), 'Contraseña actualizada'); if (r) setPw(null); }}>Guardar</Btn></Modal>}
  </>;
}
const defaultPerms = (role: string): string[] => ({ DUENO: Object.keys(PERM_LABEL), ENCARGADO: ['cuenta.ver', 'pedidos.crear', 'pedidos.ver', 'reclamos.crear', 'datos.editar'], COMPRADOR: ['pedidos.crear', 'pedidos.ver', 'reclamos.crear'], ADMINISTRACION: ['cuenta.ver', 'pedidos.ver', 'reclamos.crear'], PERSONAL: ['pedidos.ver'] } as Record<string, string[]>)[role] ?? [];
