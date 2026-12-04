import { useEffect, useState } from 'react';
import { get, NetworkError, newId, post } from '../api';
import { loadCatalog } from '../catalog';
import { getPosition, shareMessage, useShareLocation } from '../geo';
import { MapMarker, MapView, STATUS_COLOR } from '../MapView';
import { kvGet, kvSet, outboxAdd } from '../offline';
import { Badge, Btn, Card, Field, Modal, Page, Stat, Table, Tabs, useAction, useAsync, useToast } from '../ui';
import { money, today } from '../format';
import { SaleScreen } from './Sell';

const RESULT: Record<string, string> = { PEDIDO: 'Hizo pedido', SIN_PEDIDO: 'No pidió', CERRADO: 'Local cerrado', AUSENTE: 'Encargado ausente' };
const TONE: any = { PENDIENTE: 'gray', PEDIDO: 'green', SIN_PEDIDO: 'amber', CERRADO: 'red', AUSENTE: 'red' };

/** La ruta fija del día del preventista: sus clientes de hoy, quién ya hizo pedido y quién no, y todo lo que hace queda con su lugar en el mapa. */
function MiRuta({ goOrder }: { goOrder: (customerId: string, name?: string) => void }) {
  const toast = useToast(); const { run, busy } = useAction(); const [r, setR] = useState<any>(null); const [offline, setOffline] = useState(false); const [visit, setVisit] = useState<any>(null); const [note, setNote] = useState(''); const [result, setResult] = useState('SIN_PEDIDO'); const [showMap, setShowMap] = useState(false);
  const [add, setAdd] = useState<any>(null); const [customers, setCustomers] = useState<any[]>([]);
  const load = async () => { try { const runs = await get(`/runs?date=${today()}&mine=1`); const cur = runs.find((x: any) => x.kind === 'PREVENTA' && x.status !== 'CERRADA') ?? runs.find((x: any) => x.kind === 'PREVENTA'); if (cur) { const full = await get(`/runs/${cur.id}`); setR(full); await kvSet('prevRun', full); } else { setR(null); await kvSet('prevRun', null); } setOffline(false); } catch (e) { if (e instanceof NetworkError) { setR((await kvGet('prevRun')) ?? null); setOffline(true); } else toast((e as Error).message, 'err'); } };
  useEffect(() => { load(); loadCatalog().then((c) => c && setCustomers(c.cat.customers)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const share = useShareLocation(r?.status === 'EN_CURSO', r?.id);
  const patchStop = async (id: string, p: any) => { const nr = { ...r, stops: r.stops.map((x: any) => (x.id === id ? { ...x, ...p } : x)) }; setR(nr); await kvSet('prevRun', nr); };
  // Si recién tomó un pedido (aunque sea sin conexión), el cliente ya figura "con pedido" en la lista.
  useEffect(() => { (window as any).__pedidoTomado = (cid: string) => { if (!r) return; const nr = { ...r, stops: r.stops.map((x: any) => (x.customerId === cid ? { ...x, hasOrder: true, orderCount: (x.orderCount ?? 0) + 1 } : x)) }; setR(nr); kvSet('prevRun', nr); }; }, [r]);
  const saveVisit = async () => {
    const g = await getPosition(); const id = newId(); const payload = { stopId: visit.id, result, note: note || undefined, ...(g ? { lat: g.lat, lng: g.lng, accuracy: g.accuracy } : {}) };
    try { await post('/runs/stops/visit', { ...payload, clientRequestId: id }); toast('Visita registrada'); await load(); }
    catch (e) { if (e instanceof NetworkError) { await outboxAdd({ id, kind: 'VSTOP', payload, label: `${visit.customer} · ${RESULT[result]}` }); await patchStop(visit.id, { status: result }); toast('Sin conexión: guardado, se envía solo'); } else throw e; }
    setVisit(null); setNote('');
  };
  if (!r) return <Card><div className="muted pad center">No tenés una ruta de preventa para hoy. Pedile al administrador que te asigne una ruta fija para este día de la semana.</div></Card>;
  const done = r.stops.filter((s: any) => s.status !== 'PENDIENTE').length; const orders = r.stops.filter((s: any) => s.hasOrder).length;
  return <>
    <div className="row" style={{ marginBottom: 8 }}>{offline && <Badge tone="amber">Sin conexión</Badge>}<span className="grow" />
      {r.status === 'PLANIFICADA' && <Btn disabled={busy} onClick={() => run(async () => post(`/runs/${r.id}/start`, (await getPosition()) ?? {}), 'Jornada iniciada: tu ubicación se comparte mientras dure').then(load)}>Iniciar mi jornada</Btn>}
      {r.status === 'EN_CURSO' && <Btn disabled={busy || done < r.stops.length} onClick={() => run(async () => post(`/runs/${r.id}/close`, (await getPosition()) ?? {}), 'Jornada terminada', { title: 'Terminar la jornada', note: 'Después de cerrar no podés cargar más pedidos en esta ruta.', confirm: 'Terminar jornada' }).then(load)}>Terminar jornada</Btn>}</div>
    <div className="grid g3" style={{ marginBottom: 12 }}><Stat label="Visitados" value={`${done} / ${r.stops.length}`} /><Stat label="Con pedido" value={`${orders} / ${r.stops.length}`} /><Stat label="Ruta" value={r.route} /></div>
    {r.status === 'EN_CURSO' && <div className={`alert ${share.state === 'compartiendo' ? 'ok' : 'warn'}`}>{shareMessage(share.state) || 'Buscando tu ubicación…'}{share.state === 'compartiendo' ? '. Dejá la app abierta.' : ''}</div>}
    {r.status === 'PLANIFICADA' && <div className="alert warn">Tocá "Iniciar mi jornada" para que se registre tu recorrido y empiece a compartirse tu ubicación.</div>}
    <div className="row" style={{ marginBottom: 8 }}><Btn kind="ghost" className="sm" onClick={() => setShowMap(!showMap)}>{showMap ? 'Ocultar mapa' : 'Ver mapa de mi ruta'}</Btn>{r.status !== 'CERRADA' && <Btn kind="ghost" className="sm" onClick={() => setAdd({ customerId: '', fixed: true })}>+ Cliente nuevo o fuera de ruta</Btn>}</div>
    {showMap && <div style={{ marginBottom: 12 }}><MapView height={300} fitKey={r.id + (share.pos ? 'p' : '')} markers={[...r.stops.filter((x: any) => x.lat && x.lng).map((x: any, i: number): MapMarker => ({ lat: Number(x.lat), lng: Number(x.lng), label: String(i + 1), color: x.hasOrder ? '#16a34a' : STATUS_COLOR[x.status] ?? '#6b7280', title: x.customer, popup: `${i + 1}. ${x.customer}\n${x.hasOrder ? 'Con pedido' : 'Sin pedido'}` })), ...(share.pos ? [{ lat: Number(share.pos.lat), lng: Number(share.pos.lng), label: 'Yo', shape: 'person' as const, color: '#2563eb' }] : [])]} /></div>}
    {r.stops.map((s: any, i: number) => <Card key={s.id}><div className="card-h"><div><b>{i + 1}. {s.customer}</b>{s.note?.startsWith('Extra') && <> <Badge tone="blue">Nuevo</Badge></>}<div className="muted">{s.address ?? 'Sin dirección'}{s.phone ? ` · ${s.phone}` : ''}</div></div><span className="row">{s.hasOrder ? <Badge tone="green">Con pedido</Badge> : <Badge tone="gray">Sin pedido</Badge>}<Badge tone={TONE[s.status]}>{s.status === 'PENDIENTE' ? 'Pendiente' : RESULT[s.status]}</Badge></span></div>
      <div className="row">{s.lat && <a className="btn ghost sm" href={`https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`} target="_blank" rel="noreferrer">Cómo llegar</a>}<span className="grow" />
        {r.status === 'EN_CURSO' && <Btn className="sm" onClick={() => goOrder(s.customerId, s.customer)}>{s.hasOrder ? 'Otro pedido' : 'Tomar pedido'}</Btn>}
        {r.status === 'EN_CURSO' && s.status === 'PENDIENTE' && <Btn kind="ghost" className="sm" onClick={() => { setVisit(s); setResult(s.hasOrder ? 'PEDIDO' : 'SIN_PEDIDO'); }}>Registrar visita</Btn>}</div></Card>)}
    {visit && <Modal title={visit.customer} onClose={() => setVisit(null)}><Field label="Resultado de la visita"><select value={result} onChange={(e) => setResult(e.target.value)}>{Object.entries(RESULT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field><Field label="Nota"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field><p className="muted">Se guarda el lugar donde estás para el mapa.</p><Btn disabled={busy} onClick={() => run(saveVisit)}>Guardar visita</Btn></Modal>}
    {add && <Modal title="Agregar cliente a mi ruta de hoy" onClose={() => setAdd(null)}><Field label="Cliente" hint="Si es un comercio nuevo, primero cargalo en tu cartera."><select value={add.customerId} onChange={(e) => setAdd({ ...add, customerId: e.target.value })}><option value="">Elegí…</option>{customers.filter((c) => !r.stops.some((s: any) => s.customerId === c.id) && c.kind !== 'CONSUMIDOR_FINAL').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <label><input type="checkbox" checked={add.fixed} onChange={(e) => setAdd({ ...add, fixed: e.target.checked })} /> Dejarlo fijo en mi ruta de este día</label><div style={{ height: 8 }} /><Btn disabled={busy || !add.customerId} onClick={() => run(async () => { await post(`/runs/${r.id}/extra-stop`, { customerId: add.customerId, addToRoute: add.fixed }); setAdd(null); await load(); }, 'Cliente agregado')}>Agregar</Btn></Modal>}
  </>;
}

export default function Preventa() {
  const [tab, setTab] = useState('ruta'); const toast = useToast(); const { run } = useAction(); const [customers, setCustomers] = useState<any[]>([]); const plan = useAsync(() => get('/visit-plan').catch(() => []), []); const [orderFor, setOrderFor] = useState(''); const [orderName, setOrderName] = useState('');
  const [vc, setVc] = useState(''); const [result, setResult] = useState('SIN_PEDIDO'); const [note, setNote] = useState('');
  useEffect(() => { loadCatalog().then((r) => r && setCustomers(r.cat.customers)); }, []);
  const visit = async (customerId: string, res = result, n = note) => { const name = customers.find((c) => c.id === customerId)?.name ?? ''; const g = await getPosition(); await outboxAdd({ id: newId(), kind: 'VISIT', payload: { customerId, result: res, note: n || undefined, ...(g ? { lat: g.lat, lng: g.lng } : {}) }, label: `${name} · ${res}` }); toast('Visita registrada'); setNote(''); };
  return <Page title="Preventa"><Tabs value={tab} onChange={(t) => { setTab(t); if (t !== 'pedido') setOrderFor(''); }} tabs={[['ruta', 'Mi ruta de hoy'], ['pedido', 'Nuevo pedido'], ['plan', 'Atrasados'], ['visita', 'Visita suelta']]} />
    {tab === 'ruta' && <MiRuta goOrder={(cid, name) => { setOrderFor(cid); setOrderName(name ?? ''); setTab('pedido'); }} />}
    {tab === 'pedido' && <SaleScreen key={orderFor || 'libre'} preventa initialCustomerId={orderFor || undefined} initialCustomerName={orderName || undefined} onSaved={(cid) => { (window as any).__pedidoTomado?.(cid); if (orderFor) { setOrderFor(''); setTab('ruta'); } }} />}
    {tab === 'plan' && <Card title="Clientes atrasados" right={<Btn kind="ghost" className="sm" onClick={() => run(() => post('/visit-plan/suggest'), 'Plan guardado')}>Guardar plan</Btn>}><p className="muted">Clientes de tu cartera que ya pasaron su ritmo habitual de compra, ordenados en un recorrido corto.</p>
      <Table rows={plan.data ?? []} empty="No hay clientes atrasados hoy." cols={[{ h: 'Cliente', r: (x: any) => x.name }, { h: 'Compra cada', r: (x: any) => `${x.usualEvery} días` }, { h: 'Última compra', r: (x: any) => x.daysSince > 900 ? 'Nunca' : <Badge tone={x.overdue > 2 ? 'red' : 'amber'}>hace {x.daysSince} días</Badge> }, { h: '', r: (x: any) => <Btn kind="ghost" className="sm" onClick={() => { setVc(x.customerId); setTab('visita'); }}>Visitar</Btn> }]} /></Card>}
    {tab === 'visita' && <Card title="Registrar visita suelta"><p className="muted">Para clientes que no están en tu ruta de hoy.</p><Field label="Cliente"><select value={vc} onChange={(e) => setVc(e.target.value)}><option value="">Elegí…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Resultado"><select value={result} onChange={(e) => setResult(e.target.value)}>{Object.entries(RESULT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="Nota"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field><Btn disabled={!vc} onClick={() => visit(vc)}>Guardar visita</Btn></Card>}</Page>;
}
