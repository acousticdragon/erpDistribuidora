import { useState } from 'react';
import { get, patch, post, put, qs } from '../api';
import { useSession } from '../session';
import { Badge, Btn, Card, Empty, Field, Loading, Modal, Page, Stat, Table, Tabs, useAction, useAsync } from '../ui';
import { date, dateTime, money, today, addDays } from '../format';

const CLAIM_TONE: Record<string, any> = { ABIERTO: 'red', EN_REVISION: 'amber', RESUELTO: 'green', RECHAZADO: 'gray' };
const FIELD_LABEL: Record<string, string> = { tradeName: 'Nombre comercial', legalName: 'Razón social', cuit: 'CUIT', taxStatus: 'Condición fiscal', address: 'Domicilio' };

export default function PortalAdmin() {
  const { can } = useSession(); const [tab, setTab] = useState(can('portal.gestionar') ? 'users' : 'claims');
  const sum = useAsync(() => (can('portal.gestionar') ? get('/portal/admin/summary') : Promise.resolve(null)), []);
  const tabs: [string, string][] = [...(can('portal.gestionar') ? [['users', 'Usuarios'], ['changes', 'Cambios de datos'], ['promos', 'Promociones'], ['config', 'Configuración']] as [string, string][] : []), ...(can('reclamos.gestionar') ? [['claims', 'Reclamos']] as [string, string][] : [])];
  return <Page title="Portal de clientes">
    {sum.data && <div className="grid g3" style={{ marginBottom: 14 }}><Stat label="Altas por validar" value={sum.data.pendingUsers} tone={sum.data.pendingUsers ? 'red' : ''} /><Stat label="Cambios de datos pendientes" value={sum.data.pendingChanges} tone={sum.data.pendingChanges ? 'red' : ''} /><Stat label="Reclamos abiertos" value={sum.data.openClaims} tone={sum.data.openClaims ? 'red' : ''} /></div>}
    <Tabs tabs={tabs} value={tab} onChange={setTab} />
    {tab === 'users' && <Users onChange={sum.reload} />}{tab === 'changes' && <Changes onChange={sum.reload} />}{tab === 'promos' && <Promos />}{tab === 'config' && <Config />}{tab === 'claims' && <Claims onChange={sum.reload} />}
  </Page>;
}

function Users({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState(''); const { run, busy } = useAction(); const l = useAsync(() => get(`/portal/admin/users${qs({ status })}`), [status]); const [shown, setShown] = useState<{ title: string; code: string; note: string } | null>(null);
  const [inv, setInv] = useState(false); const [cid, setCid] = useState(''); const [q, setQ] = useState(''); const cs = useAsync(() => (inv && q.length > 1 ? get(`/customers${qs({ q })}`) : Promise.resolve([])), [inv, q]);
  const act = (f: () => Promise<any>, m: string) => run(async () => { await f(); l.reload(); onChange(); }, m);
  return <>
    <div className="row" style={{ marginBottom: 10 }}><select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 200 }}><option value="">Todos</option><option value="PENDIENTE">Pendientes de validar</option><option value="ACTIVO">Activos</option><option value="RECHAZADO">Rechazados</option></select><div className="grow" /><Btn onClick={() => setInv(true)}>Generar código de invitación</Btn></div>
    <Card><Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} empty="Sin usuarios" cols={[
      { h: 'Usuario', r: (u: any) => <><b>{u.username}</b><div className="muted">{u.fullName}</div></> }, { h: 'Comercio', r: (u: any) => <>{u.customer}<div className="muted">{u.cuit}</div></> }, { h: 'Rol', r: (u: any) => u.role },
      { h: 'Estado', r: (u: any) => <Badge tone={u.status === 'ACTIVO' && u.active ? 'green' : u.status === 'PENDIENTE' ? 'amber' : 'red'}>{u.status === 'ACTIVO' && !u.active ? 'DESACTIVADO' : u.status}</Badge> }, { h: 'Último ingreso', r: (u: any) => dateTime(u.lastLoginAt) },
      { h: '', r: (u: any) => <div className="row">{u.status === 'PENDIENTE' && <><Btn className="sm" disabled={busy} onClick={() => act(() => post(`/portal/admin/users/${u.id}/approve`), 'Alta aprobada')}>Aprobar</Btn><Btn kind="danger" className="sm" disabled={busy} onClick={() => act(() => post(`/portal/admin/users/${u.id}/reject`, {}), 'Alta rechazada')}>Rechazar</Btn></>}
        {u.status === 'ACTIVO' && <><Btn kind="ghost" className="sm" disabled={busy} onClick={async () => { const r = await run(() => post(`/portal/admin/users/${u.id}/reset-code`)); if (r) setShown({ title: `Código de recupero de ${u.username}`, code: r.code, note: r.note }); }}>Código de recupero</Btn><Btn kind="ghost" className="sm" disabled={busy} onClick={() => act(() => post(`/portal/admin/users/${u.id}/active`, { active: !u.active }), u.active ? 'Usuario desactivado' : 'Usuario activado')}>{u.active ? 'Desactivar' : 'Activar'}</Btn></>}</div> }]} />}</Card>
    <p className="muted">Los códigos se entregan al cliente por un canal seguro (WhatsApp, teléfono). El envío automático por email llega con la fase de comunicaciones.</p>
    {inv && <Modal title="Código de invitación" onClose={() => { setInv(false); setCid(''); }}><Field label="Buscar cliente"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre, código o CUIT" /></Field>
      {(cs.data ?? []).slice(0, 8).map((c: any) => <div key={c.id} className="prod-btn" onClick={() => setCid(c.id)} style={cid === c.id ? { borderColor: 'var(--brand2)' } : undefined}><span>{c.tradeName} <span className="muted">{c.code}</span></span><span className="muted">{c.cuit ?? 'sin CUIT'}</span></div>)}
      <Btn disabled={busy || !cid} onClick={async () => { const r = await run(() => post('/portal/admin/invites', { customerId: cid })); if (r) { setInv(false); setShown({ title: `Invitación para ${r.customer}`, code: r.code, note: `El cliente se registra con el CUIT ${r.cuit} y este código (válido ${r.expiresInDays} días). ${r.note}` }); } }}>Generar</Btn></Modal>}
    {shown && <Modal title={shown.title} onClose={() => setShown(null)}><div className="total" style={{ textAlign: 'center', letterSpacing: 4 }}>{shown.code}</div><p className="muted">{shown.note}</p></Modal>}
  </>;
}

function Changes({ onChange }: { onChange: () => void }) {
  const l = useAsync(() => get('/portal/admin/change-requests'), []); const { run, busy } = useAction();
  const decide = (id: string, ok: boolean) => run(async () => { let note: string | undefined; if (!ok) note = prompt('Motivo del rechazo (se le informa al cliente)') ?? undefined; await post(`/portal/admin/change-requests/${id}/${ok ? 'approve' : 'reject'}`, { note }); l.reload(); onChange(); }, ok ? 'Cambio aplicado' : 'Cambio rechazado');
  return <Card><Loading loading={l.loading} error={l.error} />{l.data && !l.data.length && <Empty>No hay cambios pendientes</Empty>}{(l.data ?? []).map((x: any) => <div key={x.r.id} style={{ borderBottom: '1px solid var(--line)', padding: '10px 0' }}><b>{x.customer}</b> <span className="muted">· {dateTime(x.r.createdAt)}</span>
    <table className="tbl"><tbody>{Object.entries(x.r.changes).map(([k, v]) => <tr key={k}><td>{FIELD_LABEL[k] ?? k}</td><td className="muted">{String(x.current[k] ?? '—')}</td><td>→ <b>{String(v)}</b></td></tr>)}</tbody></table>
    <div className="row"><Btn className="sm" disabled={busy} onClick={() => decide(x.r.id, true)}>Aprobar y aplicar</Btn><Btn kind="danger" className="sm" disabled={busy} onClick={() => decide(x.r.id, false)}>Rechazar</Btn></div></div>)}</Card>;
}

function Promos() {
  const l = useAsync(() => get('/portal/admin/promotions'), []); const prods = useAsync(() => get('/products'), []); const [f, setF] = useState<any>(null); const { run, busy } = useAction(); const set = (k: string, v: any) => setF({ ...f, [k]: v });
  return <><div className="row" style={{ marginBottom: 10 }}><div className="grow" /><Btn onClick={() => setF({ discountPct: '10', minQuantity: '0', validFrom: today(), validTo: addDays(14) })}>Nueva promoción</Btn></div>
    <Card><Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} empty="Sin promociones" cols={[{ h: 'Promoción', r: (p: any) => <>{p.name}<div className="muted">{(prods.data ?? []).find((x: any) => x.id === p.productId)?.name ?? 'Todos los productos'}</div></> }, { h: 'Descuento', r: (p: any) => `${p.discountPct}%${Number(p.minQuantity) > 0 ? ` desde ${Number(p.minQuantity)}` : ''}` }, { h: 'Vigencia', r: (p: any) => `${date(p.validFrom)} – ${date(p.validTo)}` }, { h: 'Estado', r: (p: any) => <Badge tone={p.active && p.validTo >= today() ? 'green' : 'gray'}>{p.active ? (p.validTo >= today() ? 'Vigente' : 'Vencida') : 'Pausada'}</Badge> },
      { h: '', r: (p: any) => <div className="row"><Btn kind="ghost" className="sm" disabled={busy} onClick={() => run(async () => { await patch(`/portal/admin/promotions/${p.id}`, { active: !p.active }); l.reload(); })}>{p.active ? 'Pausar' : 'Activar'}</Btn><Btn kind="ghost" className="sm" disabled={busy} onClick={() => run(async () => { const r = await post(`/portal/admin/promotions/${p.id}/notify`); return r; }, 'Aviso enviado a los clientes del portal')}>Avisar a clientes</Btn></div> }]} />}</Card>
    {f && <Modal title="Nueva promoción" onClose={() => setF(null)}><Field label="Nombre"><input value={f.name ?? ''} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label="Producto" hint="Vacío = aplica a todo el catálogo"><select value={f.productId ?? ''} onChange={(e) => set('productId', e.target.value || undefined)}><option value="">Todos</option>{(prods.data ?? []).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <div className="inline"><Field label="Descuento %"><input inputMode="decimal" value={f.discountPct} onChange={(e) => set('discountPct', e.target.value)} /></Field><Field label="Cantidad mínima"><input inputMode="decimal" value={f.minQuantity} onChange={(e) => set('minQuantity', e.target.value)} /></Field></div>
      <div className="inline"><Field label="Desde"><input type="date" value={f.validFrom} onChange={(e) => set('validFrom', e.target.value)} /></Field><Field label="Hasta"><input type="date" value={f.validTo} onChange={(e) => set('validTo', e.target.value)} /></Field></div>
      <Btn disabled={busy || !f.name} onClick={() => run(async () => { await post('/portal/admin/promotions', f); setF(null); l.reload(); }, 'Promoción creada')}>Guardar</Btn></Modal>}</>;
}

function Config() {
  const s = useAsync(() => get('/portal/admin/settings'), []); const pos = useAsync(() => get('/org/points-of-sale'), []); const [f, setF] = useState<any>(null); const { run, busy } = useAction(); const cur = f ?? s.data;
  return <Card title="Configuración del portal"><Loading loading={s.loading} error={s.error} />{cur && <>
    <label><input type="checkbox" checked={!!cur.portalEnabled} onChange={(e) => setF({ ...cur, portalEnabled: e.target.checked })} /> El portal está habilitado (altas y pedidos)</label>
    <div className="inline" style={{ marginTop: 10 }}><Field label="Pedido mínimo ($)" hint="Importe mínimo del carrito para confirmar un pedido"><input inputMode="decimal" value={cur.portalMinOrder} onChange={(e) => setF({ ...cur, portalMinOrder: e.target.value })} /></Field>
      <Field label="Punto de venta de los pedidos" hint="Define de qué depósito se descuenta el stock"><select value={cur.portalPointOfSaleId ?? ''} onChange={(e) => setF({ ...cur, portalPointOfSaleId: e.target.value || null })}><option value="">Automático (primero activo)</option>{(pos.data ?? []).map((p: any) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}</select></Field></div>
    <Btn disabled={busy || !f} onClick={() => run(async () => { await put('/portal/admin/settings', { portalEnabled: f.portalEnabled, portalMinOrder: f.portalMinOrder, portalPointOfSaleId: f.portalPointOfSaleId ?? undefined }); setF(null); s.reload(); }, 'Configuración guardada')}>Guardar</Btn>
    <p className="muted">Los clientes entran en <b>{location.origin}/portal/</b>. Los pedidos del portal usan los precios de la lista de cada cliente y se controlan contra su límite de crédito.</p></>}</Card>;
}

function Claims({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState('ABIERTO'); const l = useAsync(() => get(`/portal/admin/claims${qs({ status })}`), [status]); const [sel, setSel] = useState<any>(null); const { run, busy } = useAction(); const [res, setRes] = useState('');
  const open = async (c: any) => { setSel(await get(`/portal/admin/claims/${c.id}`).then((d) => ({ ...c, ...d }))); setRes(c.resolution ?? ''); };
  const upd = (st: string) => run(async () => { await patch(`/portal/admin/claims/${sel.id}`, { status: st, resolution: res || undefined }); setSel(null); l.reload(); onChange(); }, 'Reclamo actualizado');
  return <><div className="row" style={{ marginBottom: 10 }}><select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 200 }}><option value="">Todos</option>{['ABIERTO', 'EN_REVISION', 'RESUELTO', 'RECHAZADO'].map((s) => <option key={s}>{s}</option>)}</select></div>
    <Card><Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} onRow={open} empty="Sin reclamos" cols={[{ h: '#', r: (c: any) => c.number }, { h: 'Fecha', r: (c: any) => date(c.createdAt) }, { h: 'Cliente', r: (c: any) => c.customer }, { h: 'Tipo', r: (c: any) => c.kindLabel }, { h: 'Pedido', r: (c: any) => c.saleNumber ? `#${c.saleNumber}` : '—' }, { h: 'Estado', r: (c: any) => <Badge tone={CLAIM_TONE[c.status]}>{c.status}</Badge> }, { h: 'Responsable', r: (c: any) => c.assignee ?? '—' }]} />}</Card>
    {sel && <Modal title={`Reclamo #${sel.number} — ${sel.kindLabel}`} onClose={() => setSel(null)}><p><b>{sel.customer}</b> · {dateTime(sel.createdAt)}{sel.saleNumber ? ` · Pedido #${sel.saleNumber}` : ''}</p><p style={{ whiteSpace: 'pre-wrap' }}>{sel.description}</p>
      <div className="row">{(sel.photos ?? []).map((p: string, i: number) => <a key={i} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" style={{ width: 110, height: 110, objectFit: 'cover', borderRadius: 8 }} /></a>)}</div>
      <Field label="Resolución / respuesta al cliente"><textarea rows={3} value={res} onChange={(e) => setRes(e.target.value)} /></Field>
      <div className="row"><Btn kind="ghost" disabled={busy} onClick={() => upd('EN_REVISION')}>Tomar / en revisión</Btn><Btn disabled={busy || !res} onClick={() => upd('RESUELTO')}>Resolver</Btn><Btn kind="danger" disabled={busy || !res} onClick={() => upd('RECHAZADO')}>Rechazar</Btn></div></Modal>}</>;
}
