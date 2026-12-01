import { useEffect, useState } from 'react';
import { get, NetworkError, newId, post } from '../api';
import { kvGet, kvSet, outboxAdd } from '../offline';
import { Badge, Btn, Card, Field, Modal, Page, Stat, useAction, useToast } from '../ui';
import { money, today } from '../format';
import { useSession } from '../session';
import { getPosition, shareMessage, useShareLocation } from '../geo';
import { MapMarker, MapView, STATUS_COLOR } from '../MapView';

function RunTemps({ runId }: { runId: string }) {
  const { can } = useSession(); const { run, busy } = useAction(); const [t, setT] = useState(''); const [phase, setPhase] = useState('RECORRIDO'); const [s, setS] = useState<any>(null);
  const load = () => get(`/quality/runs/${runId}/temperatures`).then(setS).catch(() => setS(null)); useEffect(() => { load(); }, [runId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!can('calidad.registrar')) return null;
  return <Card title="Temperatura del vehículo"><div className="row"><select value={phase} onChange={(e) => setPhase(e.target.value)}><option value="SALIDA">Salida</option><option value="RECORRIDO">En recorrido</option><option value="LLEGADA">Llegada</option></select><input inputMode="decimal" placeholder="°C" style={{ width: 80 }} value={t} onChange={(e) => setT(e.target.value.replace(',', '.'))} /><Btn disabled={busy || !/^-?\d+(\.\d)?$/.test(t)} onClick={() => run(async () => { const r = await post(`/quality/runs/${runId}/temperatures`, { phase, temperature: t }); setT(''); load(); if (!r.inRange) throw new Error('Temperatura FUERA DE RANGO: se avisó a calidad'); }, 'Registrada')}>Registrar</Btn></div>{s && <p className="muted">Salida {s.departure ?? '—'} °C · llegada {s.arrival ?? '—'} °C · fuera de rango: {s.outOfRangeReadings}</p>}</Card>;
}
const TONE: any = { PENDIENTE: 'gray', ENTREGADA: 'green', PARCIAL: 'amber', NO_ENTREGADA: 'red' };
const LABEL = (s: any) => (!s.saleId && s.status === 'ENTREGADA' ? 'VISITADO' : s.status.replace('_', ' '));
export default function Reparto() {
  const toast = useToast(); const { run, busy } = useAction(); const [run0, setRun] = useState<any>(null); const [sug, setSug] = useState<any[]>([]); const [offline, setOffline] = useState(false); const [stop, setStop] = useState<any>(null); const [collect, setCollect] = useState(''); const [lines, setLines] = useState<Record<string, string>>({}); const [note, setNote] = useState('');
  const load = async () => { try { const runs = await get(`/runs?date=${today()}&mine=1`); const cur = runs.find((r: any) => r.status !== 'CERRADA') ?? runs[0]; if (cur) { const full = await get(`/runs/${cur.id}`); setRun(full); await kvSet('run', full); } else { setRun(null); await kvSet('run', null); } setSug(await get('/suggestions').catch(() => [])); setOffline(false); } catch (e) { if (e instanceof NetworkError) { setRun((await kvGet('run')) ?? null); setOffline(true); } else toast((e as Error).message, 'err'); } };
  useEffect(() => { load(); }, []);
  const share = useShareLocation(run0?.status === 'EN_CURSO', run0?.id); const [showMap, setShowMap] = useState(false);
  const mark = async (s: any, status: string, extra: any = {}) => { // actualiza la copia local para seguir trabajando sin conexión
    const nr = { ...run0, stops: run0.stops.map((x: any) => (x.id === s.id ? { ...x, status } : x)) }; setRun(nr); await kvSet('run', nr); };
  const submit = async (status: string) => {
    const g = await getPosition(); const payload: any = { stopId: stop.id, status, note: note || undefined, collect: collect && Number(collect) > 0 ? collect : undefined, ...(g ? { lat: g.lat, lng: g.lng, accuracy: g.accuracy } : {}) };
    if (status === 'PARCIAL') payload.lines = Object.entries(lines).map(([lineId, delivered]) => ({ lineId, delivered }));
    const id = newId(); const label = `${stop.customer} · ${status}`;
    try { await post('/runs/stops/update', { ...payload, clientRequestId: id }); toast('Parada registrada'); await load(); }
    catch (e) { if (e instanceof NetworkError) { await outboxAdd({ id, kind: 'STOP', payload, label }); await mark(stop, status); toast('Sin conexión: guardado, se envía solo'); } else throw e; }
    setStop(null); setCollect(''); setLines({}); setNote('');
  };
  const openStop = async (s: any) => { setStop(s); if (s.saleId) { try { const sale = await get(`/sales/${s.saleId}`); setStop({ ...s, lines: sale.lines, saleTotal: sale.total }); setLines(Object.fromEntries(sale.lines.map((l: any) => [l.id, l.quantityRequested]))); } catch { /* sin detalle */ } } };
  const decide = async (sg: any, accept: boolean) => { const id = newId(); try { await post(`/suggestions/${sg.id}/decide`, { accept }); } catch (e) { if (e instanceof NetworkError) await outboxAdd({ id, kind: 'DECISION', payload: { suggestionId: sg.id, accept }, label: accept ? 'Aceptó nuevo orden' : 'Rechazó nuevo orden' }); else throw e; } setSug(sug.filter((x) => x.id !== sg.id)); if (accept) await load(); };
  if (!run0) return <Page title="Mi reparto"><div className="card muted pad center">No tenés un reparto asignado para hoy.</div></Page>;
  const done = run0.stops.filter((s: any) => s.status !== 'PENDIENTE').length;
  return <Page title="Mi reparto" actions={<>{offline && <Badge tone="amber">Sin conexión</Badge>}{run0.status === 'PLANIFICADA' && <Btn disabled={busy} onClick={() => run(async () => post(`/runs/${run0.id}/start`, (await getPosition()) ?? {}), 'Reparto iniciado: tu ubicación se comparte mientras dure').then(load)}>Iniciar reparto</Btn>}{run0.status === 'EN_CURSO' && <><Btn kind="ghost" onClick={() => run(async () => { const r = await post(`/runs/${run0.id}/suggest-reorder`); if (!r.suggestion) toast(r.reason ?? 'Ya está bien ordenado'); else await load(); })}>¿Hay mejor orden?</Btn><Btn disabled={busy || done < run0.stops.length} onClick={() => run(async () => post(`/runs/${run0.id}/close`, (await getPosition()) ?? {}), 'Reparto cerrado: ahora rendí la plata en la oficina').then(load)}>Cerrar reparto</Btn></>}</>}>
    {!offline && <RunTemps runId={run0.id} />}
    <div className="grid g3" style={{ marginBottom: 12 }}><Stat label="Paradas" value={`${done} / ${run0.stops.length}`} /><Stat label="Estado" value={run0.status.replace('_', ' ')} />{run0.collected && <Stat label="Efectivo cobrado (a rendir)" value={money(run0.collected.cash)} />}</div>
    {run0.status === 'EN_CURSO' && <div className={`alert ${share.state === 'compartiendo' ? 'ok' : 'warn'}`}>{shareMessage(share.state) || 'Buscando tu ubicación…'}{share.state === 'compartiendo' ? '. Dejá la app abierta.' : ''}</div>}
    <div className="row" style={{ marginBottom: 8 }}><Btn kind="ghost" className="sm" onClick={() => setShowMap(!showMap)}>{showMap ? 'Ocultar mapa' : 'Ver mapa del recorrido'}</Btn></div>
    {showMap && <div style={{ marginBottom: 12 }}><MapView height={300} fitKey={run0.id + (share.pos ? 'p' : '')} markers={[...run0.stops.filter((x: any) => x.lat && x.lng).map((x: any, i: number): MapMarker => ({ lat: Number(x.lat), lng: Number(x.lng), label: String(i + 1), color: STATUS_COLOR[x.status] ?? '#6b7280', title: x.customer, popup: `${i + 1}. ${x.customer}\n${x.hasOrder ? 'Con pedido' : 'Sin pedido'}` })), ...(share.pos ? [{ lat: Number(share.pos.lat), lng: Number(share.pos.lng), label: 'Yo', shape: 'person' as const, color: '#2563eb' }] : [])]} /></div>}
    {sug.map((s) => <div key={s.id} className="alert warn"><b>Sugerencia:</b> un orden distinto ahorra unos {s.payload.savedKm} km. Es solo una sugerencia, vos decidís.<div className="row" style={{ marginTop: 8 }}><Btn className="sm" onClick={() => run(() => decide(s, true))}>Aceptar</Btn><Btn kind="ghost" className="sm" onClick={() => run(() => decide(s, false))}>No, sigo como está</Btn></div></div>)}
    {run0.stops.map((s: any, i: number) => <Card key={s.id}><div className="card-h"><div><b>{i + 1}. {s.customer}</b><div className="muted">{s.address ?? 'Sin dirección'}{s.phone ? ` · ${s.phone}` : ''}</div></div><Badge tone={TONE[s.status]}>{LABEL(s)}</Badge></div>
      <div className="row">{s.saleId ? <span>Venta #{s.saleNumber} · <b>{money(s.saleTotal)}</b> · {s.paymentTerm === 'CUENTA_CORRIENTE' ? 'cuenta corriente' : s.paymentTerm}</span> : <span><Badge tone="gray">Sin pedido hoy</Badge> <span className="muted">visita / cobranza</span></span>}<span className="grow" />{s.lat && <a className="btn ghost sm" href={`https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`} target="_blank" rel="noreferrer">Cómo llegar</a>}{s.status === 'PENDIENTE' && run0.status === 'EN_CURSO' && <Btn className="sm" onClick={() => openStop(s)}>Resolver</Btn>}</div></Card>)}
    {stop && <Modal title={stop.customer} onClose={() => setStop(null)}>
      {stop.lines?.map((l: any) => <div key={l.id} className="inline" style={{ marginBottom: 6 }}><div style={{ flex: 2 }}>{l.description}<div className="muted">Pedido: {l.quantityRequested}</div></div><Field label="Entregado"><input inputMode="decimal" value={lines[l.id] ?? ''} onChange={(e) => setLines({ ...lines, [l.id]: e.target.value.replace(',', '.') })} /></Field></div>)}
      <Field label={stop.saleId ? 'Cobro en la entrega (efectivo)' : 'Cobro de deuda (efectivo)'} hint={stop.saleId ? `Total de la venta: ${money(stop.saleTotal)}` : 'Si el cliente te paga algo de lo que debe'}><input inputMode="decimal" value={collect} onChange={(e) => setCollect(e.target.value.replace(',', '.'))} /></Field><Field label="Nota"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {stop.saleId ? <div className="row"><Btn onClick={() => run(() => submit('ENTREGADA'))}>Entregado completo</Btn><Btn kind="ghost" onClick={() => run(() => submit('PARCIAL'))}>Entrega parcial</Btn><Btn kind="danger" onClick={() => run(() => submit('NO_ENTREGADA'))}>No se entregó</Btn></div>
        : <div className="row"><Btn onClick={() => run(() => submit('ENTREGADA'))}>Visitado{collect ? ' y cobrado' : ''}</Btn><Btn kind="danger" onClick={() => run(() => submit('NO_ENTREGADA'))}>Cerrado / no estaba</Btn></div>}</Modal>}</Page>;
}
