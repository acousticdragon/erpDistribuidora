import { useEffect, useMemo, useState } from 'react';
import { api, del, get, patch, post, put } from '../api';
import { Badge, Btn, Card, Empty, Field, Loading, Modal, Page, Stat, Table, Tabs, useAction, useAsync } from '../ui';
import { dateTime, money, today } from '../format';
import { EVENT_COLOR, EVENT_LABEL, MapLine, MapMarker, MapView, STATUS_COLOR } from '../MapView';

const TONE: any = { PLANIFICADA: 'blue', EN_CURSO: 'amber', CERRADA: 'green', PENDIENTE: 'gray', ENTREGADA: 'green', PARCIAL: 'amber', NO_ENTREGADA: 'red', PEDIDO: 'green', SIN_PEDIDO: 'amber', CERRADO: 'red', AUSENTE: 'red' };
const dayChips = (sel: number[], onChange: (d: number[]) => void) => <span className="row" style={{ flexWrap: 'wrap', gap: 4 }}>{DAYS.slice(1).map((n, i) => { const d = i + 1, on = sel.includes(d); return <button key={d} type="button" className={`btn sm ${on ? 'primary' : 'ghost'}`} onClick={() => onChange(on ? sel.filter((x) => x !== d) : [...sel, d].sort())}>{n.slice(0, 3)}</button>; })}</span>;
const DAYS = ['', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const KIND = (k: string) => (k === 'PREVENTA' ? 'Preventa' : 'Reparto');
const hhmm = (s: string) => new Date(s).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
const OrderBadge = ({ s }: { s: any }) => s.hasOrder ? <Badge tone="green">Con pedido{s.orderTotal && Number(s.orderTotal) > 0 ? ` · ${money(s.orderTotal)}` : ''}</Badge> : <Badge tone="gray">Sin pedido</Badge>;

/** Rendición: lo que el sistema dice que el repartidor debe tener contra lo que realmente entrega. */
function Settlement({ runId, onChange }: { runId: string; onChange: () => void }) {
  const s = useAsync(() => get(`/runs/${runId}/settlement`), [runId]); const { run, busy } = useAction(); const [cash, setCash] = useState(''); const [other, setOther] = useState(''); const [note, setNote] = useState('');
  if (!s.data) return <Loading loading={s.loading} error={s.error} />;
  const d = s.data; const rec = d.settlement; const exp = Number(d.expected.cash) + Number(d.expected.other); const diff = cash === '' ? null : Number(cash || 0) + Number(other || 0) - exp;
  return <Card title="Rendición del repartidor"><p className="muted">Cobros que el celular registró en esta jornada ({d.collections.length}). Contá lo que te entrega y cargalo: el sistema calcula la diferencia.</p>
    <div className="grid g3" style={{ marginBottom: 10 }}><Stat label="Debe entregar en efectivo" value={money(d.expected.cash)} /><Stat label="Transferencias (no se cuentan)" value={money(d.expected.transfer)} />{Number(d.expected.other) > 0 && <Stat label="Otros (cheques, etc.)" value={money(d.expected.other)} />}</div>
    {d.collections.length > 0 && <Table rows={d.collections} cols={[{ h: 'Hora', r: (x: any) => hhmm(x.at) }, { h: 'Cliente', r: (x: any) => x.customer }, { h: 'Medio', r: (x: any) => x.method }, { h: 'Importe', right: true, r: (x: any) => x.cancelled ? <s>{money(x.amount)}</s> : money(x.amount) }]} />}
    {rec && <div className={`alert ${Number(rec.difference) === 0 ? 'ok' : 'warn'}`}>Rendida el {dateTime(rec.settledAt)}: entregó {money(rec.countedCash)}{Number(rec.countedOther) > 0 ? ` + ${money(rec.countedOther)} en otros` : ''}. {Number(rec.difference) === 0 ? 'Cierra justo.' : Number(rec.difference) < 0 ? `Faltan ${money(Math.abs(Number(rec.difference)))}.` : `Sobran ${money(rec.difference)}.`}{rec.note ? ` Nota: ${rec.note}` : ''}</div>}
    <div className="inline" style={{ marginTop: 10 }}><Field label="Efectivo recibido"><input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value.replace(',', '.'))} placeholder={d.expected.cash} /></Field>{Number(d.expected.other) > 0 && <Field label="Otros recibidos"><input inputMode="decimal" value={other} onChange={(e) => setOther(e.target.value.replace(',', '.'))} /></Field>}<Field label="Nota"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
    {diff !== null && <div className={`alert ${diff === 0 ? 'ok' : diff < 0 ? 'err' : 'warn'}`}>{diff === 0 ? 'Cierra justo.' : diff < 0 ? `Faltan ${money(Math.abs(diff))} respecto de lo que debería tener.` : `Sobran ${money(diff)} respecto de lo que debería tener.`}</div>}
    <Btn disabled={busy || cash === '' || !/^\d+(\.\d{1,2})?$/.test(cash) || d.run.status === 'PLANIFICADA'} onClick={() => run(async () => { await post(`/runs/${runId}/settlement`, { countedCash: cash, countedOther: other || undefined, note: note || undefined }); setCash(''); setOther(''); setNote(''); s.reload(); onChange(); }, 'Rendición guardada')}>{rec ? 'Volver a rendir' : 'Guardar rendición'}</Btn></Card>;
}

function RunMap({ run }: { run: any }) {
  const tr = useAsync(() => get(`/tracking/runs/${run.id}`), [run.id, run.status]);
  const ords = useAsync(() => get(`/sales/map?date=${run.date ?? ''}`).catch(() => []), [run.id, run.status]);
  const markers: MapMarker[] = useMemo(() => {
    const m: MapMarker[] = []; (run.stops ?? []).forEach((s: any, i: number) => { if (s.lat && s.lng) m.push({ lat: Number(s.lat), lng: Number(s.lng), label: String(i + 1), color: STATUS_COLOR[s.status] ?? '#6b7280', title: s.customer, popup: `${i + 1}. ${s.customer}\n${s.hasOrder ? 'Con pedido' : 'Sin pedido'} · ${s.status.replace('_', ' ')}` }); });
    for (const e of tr.data?.events ?? []) if (e.lat != null && e.lng != null) m.push({ lat: e.lat, lng: e.lng, label: e.kind === 'COBRO' ? '$' : '✓', color: EVENT_COLOR[e.kind] ?? '#2563eb', shape: 'dot', title: EVENT_LABEL[e.kind] ?? e.kind, popup: `${EVENT_LABEL[e.kind] ?? e.kind}${e.customer ? ' · ' + e.customer : ''}\n${hhmm(e.at)}${e.amount ? ' · ' + money(e.amount) : ''}\nLugar donde se registró` });
    for (const o of ords.data ?? []) m.push({ lat: o.lat, lng: o.lng, label: 'P', color: '#0ea5e9', shape: 'dot', title: `Pedido #${o.number}`, popup: `Pedido #${o.number} · ${o.customer}\nLevantó ${o.seller} · ${hhmm(o.at)}\n${money(o.total)}` });
    return m;
  }, [run, tr.data, ords.data]);
  const lines: MapLine[] = useMemo(() => [{ points: (tr.data?.path ?? []).map((p: any) => [p.lat, p.lng] as [number, number]), color: '#2563eb' }], [tr.data]);
  return <MapView markers={markers} lines={lines} height={320} fitKey={run.id} />;
}

function RunDetail({ id, onClose, onChange, users }: { id: string; onClose: () => void; onChange: () => void; users: any[] }) {
  const [sel, setSel] = useState<any>(null); const { run, busy } = useAction(); const [plan, setPlan] = useState<any>(null);
  const load = async () => setSel(await get(`/runs/${id}`)); useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!sel) return <Modal title="Jornada" onClose={onClose}><Loading loading /></Modal>;
  const prevent = sel.kind === 'PREVENTA'; const withOrder = sel.stops.filter((s: any) => s.hasOrder).length;
  return <Modal title={`${KIND(sel.kind)} · ${sel.route} · ${sel.date}`} onClose={onClose}>
    <div className="row" style={{ marginBottom: 10 }}><Badge tone={TONE[sel.status]}>{sel.status.replace('_', ' ')}</Badge><Badge tone="blue">{withOrder} con pedido de {sel.stops.length}</Badge>
      {!prevent && <><Btn kind="ghost" className="sm" disabled={busy || sel.status === 'CERRADA'} onClick={() => run(async () => setPlan(await get(`/runs/${id}/solve`)))}>Calcular mejor orden</Btn><Btn className="sm" disabled={busy || sel.status === 'CERRADA'} onClick={() => run(async () => { await post(`/runs/${id}/plan`); await load(); }, 'Recorrido ordenado')}>Ordenar recorrido</Btn></>}
      <Btn kind="ghost" className="sm" disabled={busy || sel.status === 'CERRADA'} onClick={() => run(async () => { const r = await post(`/runs/${id}/refresh`); await load(); onChange(); return r; }, 'Jornada actualizada con los clientes y pedidos de hoy')}>Actualizar</Btn></div>
    <Field label={prevent ? 'Preventista' : 'Chofer'} hint="Al asignarlo, la jornada le aparece en su celular y empieza a registrar sus movimientos."><select value={sel.driverId ?? ''} disabled={sel.status === 'CERRADA'} onChange={(e) => run(async () => { await api('PUT', `/runs/${id}/driver`, { driverId: e.target.value || null }); await load(); onChange(); }, 'Asignado')}><option value="">Sin asignar</option>{users.map((u: any) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</select></Field>
    {plan && <div className="alert ok">Orden actual: {plan.currentKm} km · optimizado: {plan.optimizedKm} km (ahorra {plan.savedKm} km){plan.unlocated ? ` · ${plan.unlocated} cliente(s) sin ubicación` : ''}</div>}
    <RunMap run={sel} />
    <Table rows={sel.stops} cols={[{ h: '#', r: (s: any) => s.seq }, { h: 'Cliente', r: (s: any) => <>{s.customer}{s.note?.startsWith('Extra') && <> <Badge tone="blue">Nuevo</Badge></>}</> }, { h: 'Pedido', r: (s: any) => <OrderBadge s={s} /> }, { h: 'Estado', r: (s: any) => <Badge tone={TONE[s.status]}>{s.status.replace('_', ' ')}</Badge> }]} />
    {!prevent && sel.status !== 'PLANIFICADA' && <Settlement runId={id} onChange={onChange} />}
  </Modal>;
}

const autoCode = (name: string, rs: any[]) => { const base = (name.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').map((w) => w.slice(0, 3)).join('-') || 'R').slice(0, 14); const used = new Set(rs.map((r) => r.code)); let c = base, n = 2; while (used.has(c)) c = `${base.slice(0, 16)}-${n++}`; return c; };
/** Tilda de varias personas; muestra primero a las que corresponden al tipo de ruta (choferes para reparto, preventistas para preventa). */
function PeoplePick({ kind, staff, value, onChange }: { kind: string; staff: any[]; value: string[]; onChange: (v: string[]) => void }) {
  const re = kind === 'PREVENTA' ? /prevent|admin/i : /chofer|repart|admin/i; const act = staff.filter((u) => u.active !== false);
  const fit = act.filter((u) => (u.roles ?? []).some((r: any) => re.test(r.name ?? r))); const rest = act.filter((u) => !fit.includes(u));
  const row = (u: any) => <label key={u.id} style={{ display: 'block', padding: '4px 0' }}><input type="checkbox" checked={value.includes(u.id)} onChange={(e) => onChange(e.target.checked ? [...value, u.id] : value.filter((x) => x !== u.id))} /> {u.fullName} <span className="muted">{(u.roles ?? []).map((r: any) => r.name ?? r).join(', ')}</span></label>;
  return <div>{fit.map(row)}{!fit.length && <p className="muted">No hay usuarios con ese rol: se muestran todos.</p>}{(!fit.length ? act : rest).length > 0 && fit.length > 0 && <details><summary className="muted">Otros usuarios</summary>{rest.map(row)}</details>}{!fit.length && act.map(row)}</div>;
}
function RoutePeople({ route, staff, onClose, onSave, busy }: { route: any; staff: any[]; onClose: () => void; onSave: (ids: string[]) => void; busy: boolean }) {
  const [v, setV] = useState<string[]>(route.userIds ?? []);
  return <Modal title={`${route.kind === 'PREVENTA' ? 'Preventistas' : 'Choferes'} · ${route.name}`} onClose={onClose}>
    <p className="muted">{route.kind === 'PREVENTA' ? 'Cada preventista tildado recibe su propia jornada con los mismos clientes.' : 'Todos los choferes tildados ven y pueden operar el mismo reparto (por ejemplo, para turnos o reemplazos).'}</p>
    <PeoplePick kind={route.kind} staff={staff} value={v} onChange={setV} /><Btn disabled={busy} onClick={() => onSave(v)}>Guardar</Btn></Modal>;
}

function RouteCustomers({ route, onClose, onChange }: { route: any; onClose: () => void; onChange: () => void }) {
  const [date, setDate] = useState(today()); const list = useAsync(() => get(`/delivery-routes/${route.id}/customers?date=${date}`), [route.id, date]); const all = useAsync(() => get('/customers').catch(() => []), []);
  const { run, busy } = useAction(); const [q, setQ] = useState(''); const rows: any[] = list.data ?? [];
  const members = new Set(rows.map((r) => r.id)); const [sel, setSel] = useState<string[]>([]); const found = (all.data ?? []).filter((c: any) => c.active !== false && !members.has(c.id) && `${c.tradeName} ${c.code ?? ''} ${c.address ?? ''}`.toLowerCase().includes(q.toLowerCase())).slice(0, 60);
  const reorder = (i: number, d: number) => { const ids = rows.map((r) => r.id); const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; run(async () => { await put(`/delivery-routes/${route.id}/customers/order`, { customerIds: ids }); list.reload(); }); };
  const withOrder = rows.filter((r) => r.hasOrder).length;
  return <Modal title={`Clientes fijos · ${route.name}`} onClose={onClose}>
    <p className="muted">Son los negocios que se visitan {(route.weekdays?.length ? route.weekdays : route.weekday ? [route.weekday] : []).length ? `todos los ${(route.weekdays?.length ? route.weekdays : [route.weekday]).map((d: number) => DAYS[d].toLowerCase()).join(' y ')}` : 'en esta ruta'}. Si sumás o sacás uno, la próxima jornada ya sale con el cambio.</p>
    <div className="row" style={{ marginBottom: 8 }}><Field label="Ver pedidos de la fecha"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field><Badge tone="blue">{withOrder} con pedido · {rows.length - withOrder} sin pedido</Badge></div>
    <Loading loading={list.loading} error={list.error} />
    <Table rows={rows} empty="Todavía no hay clientes en esta ruta." cols={[{ h: '#', r: (_: any, ) => '' }, { h: 'Cliente', r: (r: any) => <>{r.name}<div className="muted">{r.address ?? 'Sin dirección'}{!r.lat ? ' · sin ubicación en el mapa' : ''}</div></> }, { h: 'Pedido', r: (r: any) => r.hasOrder ? <Badge tone="green">Con pedido{r.orders > 1 ? ` (${r.orders})` : ''}</Badge> : <Badge tone="gray">Sin pedido</Badge> },
      { h: '', r: (r: any) => { const i = rows.indexOf(r); return <span className="row"><Btn kind="ghost" className="sm" disabled={busy || i === 0} onClick={() => reorder(i, -1)}>↑</Btn><Btn kind="ghost" className="sm" disabled={busy || i === rows.length - 1} onClick={() => reorder(i, 1)}>↓</Btn><Btn kind="danger" className="sm" disabled={busy} onClick={() => run(async () => { await del(`/delivery-routes/${route.id}/customers/${r.id}`); list.reload(); onChange(); }, 'Sacado de la ruta')}>Sacar</Btn></span>; } }]} />
    <h4 style={{ margin: '14px 0 6px' }}>Sumar clientes a la ruta</h4>
    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre, código o dirección (vacío = todos)…" />
    <div className="row" style={{ margin: '8px 0' }}><Btn kind="ghost" className="sm" onClick={() => setSel(sel.length === found.length ? [] : found.map((c: any) => c.id))}>{sel.length === found.length && found.length ? 'Quitar la selección' : `Tildar los ${found.length} que se ven`}</Btn><Btn disabled={busy || !sel.length} onClick={() => run(async () => { await post(`/delivery-routes/${route.id}/customers`, { customerIds: sel }); setSel([]); setQ(''); list.reload(); onChange(); }, `${sel.length} cliente(s) sumados a la ruta`)}>{sel.length ? `Sumar ${sel.length} a la ruta` : 'Sumar a la ruta'}</Btn></div>
    <div style={{ maxHeight: 300, overflow: 'auto' }}>{found.map((c: any) => <label key={c.id} style={{ display: 'flex', gap: 8, padding: '5px 0', alignItems: 'center' }}><input type="checkbox" checked={sel.includes(c.id)} onChange={(e) => setSel(e.target.checked ? [...sel, c.id] : sel.filter((x) => x !== c.id))} /><span className="grow">{c.tradeName} <span className="muted">{c.address ?? 'Sin dirección'}{c.lat ? '' : ' · sin ubicación en el mapa'}</span></span></label>)}</div>
    {!found.length && <p className="muted">No hay clientes para sumar con ese filtro (o ya están todos en la ruta). Los clientes nuevos se cargan en Clientes.</p>}
  </Modal>;
}

function LiveMap({ users }: { users: any[] }) {
  const live = useAsync(() => get('/tracking/live?minutes=60'), []); const todayRuns = useAsync(() => get(`/runs?date=${today()}`), []); const [pick, setPick] = useState<string>(''); const [run, setRun] = useState<any>(null);
  useEffect(() => { const t = setInterval(() => { live.reload(); todayRuns.reload(); }, 15000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const rows: any[] = live.data ?? []; const ago = (s: string) => { const m = Math.round((Date.now() - new Date(s).getTime()) / 60000); return m < 1 ? 'recién' : `hace ${m} min`; };
  const markers: MapMarker[] = useMemo(() => rows.map((r) => ({ lat: r.lat, lng: r.lng, label: (r.name ?? '?').slice(0, 1).toUpperCase(), shape: 'person' as const, color: r.run?.kind === 'PREVENTA' ? '#7c3aed' : '#2563eb', title: r.name, popup: `${r.name}\n${r.run ? `${KIND(r.run.kind)} · ${r.run.route} · ${r.run.done}/${r.run.stops}` : 'Sin jornada'}\nÚltima ubicación ${ago(r.at)}` })), [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = async (r: any) => { setPick(r.userId); if (r.run) setRun(await get(`/runs/${r.run.id}`)); else setRun(null); };
  return <><div className="grid g2"><Card title="En la calle ahora" right={<Btn kind="ghost" className="sm" onClick={() => live.reload()}>Actualizar</Btn>}>
    <Loading loading={live.loading && !live.data} error={live.error} />
    {!rows.length && !live.loading && <Empty>Nadie está compartiendo ubicación. Aparecen acá cuando inician su jornada en el celular (se actualiza solo).</Empty>}
    {rows.map((r) => <button key={r.userId} className={`prod-btn ${pick === r.userId ? 'on' : ''}`} onClick={() => open(r)} style={{ width: '100%', textAlign: 'left' }}><span><b>{r.name}</b> <Badge tone={r.run?.kind === 'PREVENTA' ? 'blue' : 'green'}>{r.run ? KIND(r.run.kind) : 'Sin jornada'}</Badge><div className="muted">{r.run ? `${r.run.route} · ${r.run.done} de ${r.run.stops} paradas` : '—'}{r.lastEvent ? ` · último: ${EVENT_LABEL[r.lastEvent.kind] ?? r.lastEvent.kind} ${ago(r.lastEvent.at)}` : ''}</div></span><small className="muted">{ago(r.at)}</small></button>)}</Card>
    <Card title="Mapa"><MapView markers={markers} height={420} fitKey={rows.map((r) => r.userId).join(',')} /></Card></div>
    <Card title="Todas las rutas de hoy" right={<small className="muted">se actualiza solo cada 15 s</small>}>
      <Table rows={(todayRuns.data ?? []) as any[]} onRow={async (r: any) => { setPick(''); setRun(await get(`/runs/${r.id}`)); }} empty="No hay rutas para hoy." cols={[{ h: 'Ruta', r: (r: any) => <>{r.route} <Badge tone={r.kind === 'PREVENTA' ? 'blue' : 'gray'}>{KIND(r.kind)}</Badge></> }, { h: 'Asignado a', r: (r: any) => r.driver ?? <Badge tone="red">Sin asignar</Badge> }, { h: 'Estado', r: (r: any) => <Badge tone={TONE[r.status]}>{String(r.status).replace('_', ' ')}</Badge> }, { h: 'Avance', right: true, r: (r: any) => `${r.done} / ${r.stops}` }]} />
    </Card>
    {run && <Card title={`Recorrido: ${run.route ?? rows.find((r) => r.userId === pick)?.name ?? ''}`}><RunMap run={run} /></Card>}</>;
}

export default function Logistics() {
  const [date, setDate] = useState(today()); const [tab, setTab] = useState('pend'); const runs = useAsync(async () => { await post('/runs/generate', { date }).catch(() => {}); return get(`/runs?date=${date}`); }, [date]);
  const routes = useAsync(() => get('/delivery-routes'), []); const users = useAsync(() => get('/users').catch(() => []), []); const [openRun, setOpenRun] = useState<string | null>(null); const [form, setForm] = useState<any>(null); const [mem, setMem] = useState<any>(null); const [ppl, setPpl] = useState<any>(null); const { run, busy } = useAction();
  useEffect(() => { if (tab !== 'runs') return; const t = setInterval(() => runs.reload(), 15000); return () => clearInterval(t); }, [tab, date]); // eslint-disable-line react-hooks/exhaustive-deps
  const pend = useAsync(() => get('/pending-deliveries').catch(() => []), []); const [assign, setAssign] = useState<Record<string, string>>({}); const openRuns = (runs.data ?? []).filter((r: any) => r.kind === 'REPARTO' && r.status !== 'CERRADA');
  const staff: any[] = users.data ?? []; const byDay = useMemo(() => { const g: Record<number, any[]> = {}; for (const r of routes.data ?? []) { const ds: number[] = r.weekdays?.length ? r.weekdays : r.weekday ? [r.weekday] : [0]; for (const d of ds) (g[d] ??= []).push(r); } return g; }, [routes.data]);
  const upd = (id: string, body: any) => run(async () => { await patch(`/delivery-routes/${id}`, body); routes.reload(); }, 'Guardado');
  return <Page title="Logística" actions={<Btn onClick={() => setForm({ t: 'route', code: '', name: '', kind: 'REPARTO', weekdays: [1], userIds: [] })}>Nueva ruta semanal</Btn>}>
    <Tabs value={tab} onChange={setTab} tabs={[['pend', `Pedidos por asignar${(pend.data ?? []).length ? ` (${(pend.data ?? []).length})` : ''}`], ['runs', 'Jornadas del día'], ['routes', 'Rutas semanales'], ['live', 'Mapa en vivo']]} />
    {tab === 'pend' && <Card title="Pedidos levantados sin reparto" right={<Btn kind="ghost" className="sm" onClick={() => { pend.reload(); runs.reload(); }}>Actualizar</Btn>}><Loading error={pend.error} loading={pend.loading} /><p className="muted">Todo pedido levantado queda acá hasta que lo sumes a un reparto, tenga o no ruta el cliente. Los repartos que ves para elegir son los de la fecha de "Jornadas del día" ({date}).</p>
      {(pend.data ?? []).some((p: any) => p.lat != null) && <MapView markers={(pend.data ?? []).filter((p: any) => p.lat != null).map((p: any) => ({ lat: p.lat, lng: p.lng, label: 'P', color: '#0ea5e9', shape: 'dot' as const, title: `Pedido #${p.number}`, popup: `Pedido #${p.number} · ${p.customer}\nLevantó ${p.seller ?? '—'}\n${money(p.total)}` }))} lines={[]} height={280} fitKey="pend" />}
      <Table rows={pend.data ?? []} empty="No hay pedidos pendientes de asignar." cols={[{ h: 'Pedido', r: (p: any) => `#${p.number}` }, { h: 'Cliente', r: (p: any) => <>{p.customer}{p.retry && <> <Badge tone="red">Reintento</Badge></>}</> }, { h: 'Levantó', r: (p: any) => p.seller ?? '—' }, { h: 'Entrega', r: (p: any) => p.deliveryDate ?? '—' }, { h: 'Total', right: true, r: (p: any) => money(p.total) },
        { h: 'Sumar a reparto', r: (p: any) => <span className="row"><select value={assign[p.id] ?? ''} onChange={(e) => setAssign({ ...assign, [p.id]: e.target.value })}><option value="">Elegir reparto…</option>{openRuns.map((r: any) => <option key={r.id} value={r.id}>{r.route}{r.driver ? ` · ${r.driver}` : ''}</option>)}</select><Btn className="sm" disabled={busy || !assign[p.id]} onClick={() => run(async () => { await post(`/runs/${assign[p.id]}/stops`, { saleId: p.id }); pend.reload(); runs.reload(); }, 'Pedido sumado al reparto')}>Sumar</Btn></span> }]} /></Card>}
    {tab === 'runs' && <><Card><div className="row"><Field label="Fecha"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field><Btn kind="ghost" disabled={busy} onClick={() => run(async () => { const r = await post('/runs/generate', { date }); runs.reload(); return r; }, 'Jornadas del día actualizadas')}>Actualizar jornadas</Btn></div><p className="muted">Las jornadas se arman solas a partir de las rutas fijas de ese día de la semana. Asignales chofer o preventista y listo.</p></Card>
      <Card><Loading error={runs.error} loading={runs.loading} /><Table rows={runs.data ?? []} onRow={(r: any) => setOpenRun(r.id)} empty="No hay jornadas para esta fecha. Creá rutas semanales con día fijo." cols={[{ h: 'Ruta', r: (r: any) => <>{r.route} <Badge tone={r.kind === 'PREVENTA' ? 'blue' : 'gray'}>{KIND(r.kind)}</Badge></> }, { h: 'Asignado a', r: (r: any) => r.driver ?? <Badge tone="red">Sin asignar</Badge> }, { h: 'Estado', r: (r: any) => <Badge tone={TONE[r.status]}>{r.status.replace('_', ' ')}</Badge> }, { h: 'Paradas', right: true, r: (r: any) => `${r.done} / ${r.stops}` }, { h: 'Con pedido', right: true, r: (r: any) => r.kind === 'PREVENTA' ? '—' : `${r.withSale} / ${r.stops}` }, { h: 'Rendición', r: (r: any) => r.kind === 'PREVENTA' ? '—' : r.settled ? <Badge tone="green">Rendida</Badge> : r.status === 'PLANIFICADA' ? '—' : <Badge tone="amber">Pendiente</Badge> }]} /></Card></>}
    {tab === 'routes' && <>{[1, 2, 3, 4, 5, 6, 7, 0].filter((d) => byDay[d]?.length).map((d) => <Card key={d} title={d ? DAYS[d] : 'Sin día fijo'}><Table rows={byDay[d]} cols={[{ h: 'Ruta', r: (r: any) => <>{r.name} <span className="muted">({r.code})</span></> }, { h: 'Tipo', r: (r: any) => <Badge tone={r.kind === 'PREVENTA' ? 'blue' : 'gray'}>{KIND(r.kind)}</Badge> },
      { h: 'Días', r: (r: any) => dayChips(r.weekdays?.length ? r.weekdays : r.weekday ? [r.weekday] : [], (d) => upd(r.id, { weekdays: d })) },
      { h: 'Personas', r: (r: any) => <span className="row">{(r.userIds ?? []).length ? (r.userIds ?? []).map((id: string) => <Badge key={id} tone={r.kind === 'PREVENTA' ? 'blue' : 'gray'}>{staff.find((u: any) => u.id === id)?.fullName ?? '?'}</Badge>) : <Badge tone="red">Sin asignar</Badge>}<Btn kind="ghost" className="sm" onClick={() => setPpl(r)}>Elegir</Btn></span> },
      { h: 'Clientes', right: true, r: (r: any) => r.customers }, { h: '', r: (r: any) => <span className="row"><Btn className="sm" onClick={() => setMem(r)}>Clientes</Btn><Btn kind="ghost" className="sm" onClick={() => upd(r.id, { active: !r.active })}>{r.active ? 'Desactivar' : 'Activar'}</Btn></span> }]} /></Card>)}
      {!(routes.data ?? []).length && <Card><Empty>Todavía no hay rutas. Creá una (por ejemplo "Reparto lunes") y cargale sus clientes fijos.</Empty></Card>}</>}
    {tab === 'live' && <LiveMap users={staff} />}
    {openRun && <RunDetail id={openRun} users={staff} onClose={() => setOpenRun(null)} onChange={() => runs.reload()} />}
    {ppl && <RoutePeople route={ppl} staff={staff} onClose={() => setPpl(null)} onSave={(ids) => run(async () => { await patch(`/delivery-routes/${ppl.id}`, { userIds: ids }); routes.reload(); setPpl(null); }, 'Personas guardadas')} busy={busy} />}
    {mem && <RouteCustomers route={mem} onClose={() => setMem(null)} onChange={() => routes.reload()} />}
    {form && <Modal title="Nueva ruta semanal" onClose={() => setForm(null)}><div className="inline"><Field label="Nombre de la ruta"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Reparto lunes zona norte" autoFocus /></Field></div>
      <div className="inline"><Field label="Tipo"><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="REPARTO">Reparto (entrega pedidos y cobra)</option><option value="PREVENTA">Preventa (toma pedidos)</option></select></Field><Field label="Días de la semana (podés elegir varios)">{dayChips(form.weekdays ?? [], (d) => setForm({ ...form, weekdays: d }))}</Field></div>
      <Field label={form.kind === 'PREVENTA' ? 'Preventistas de esta ruta' : 'Choferes de esta ruta'} hint="Podés tildar varios. Es opcional: se puede cambiar cuando quieras."><PeoplePick kind={form.kind} staff={staff} value={form.userIds ?? []} onChange={(v) => setForm({ ...form, userIds: v })} /></Field>
      <Btn disabled={busy || !form.name || !(form.weekdays ?? []).length} onClick={() => run(async () => { const r = await post('/delivery-routes', { code: form.code || autoCode(form.name, routes.data ?? []), name: form.name, kind: form.kind, weekdays: form.weekdays ?? [], userIds: form.userIds ?? [] }); setForm(null); routes.reload(); setMem(r); }, 'Ruta creada: ahora cargale los clientes')}>Crear y cargar clientes</Btn></Modal>}</Page>;
}
