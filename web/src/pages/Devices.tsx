import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { get, patch, post } from '../api';
import { useSession } from '../session';
import { Badge, Btn, Card, Empty, Field, Loading, Modal, Page, Table, Tabs, useAction, useAsync } from '../ui';
import { dateTime, money } from '../format';

const STATUS: Record<string, [string, any]> = { EN_LINEA: ['En línea', 'green'], DESCONECTADO: ['Desconectado', 'red'], CON_ERROR: ['Con error', 'red'], MANUAL: ['Carga manual', 'gray'], INACTIVO: ['Inactivo', 'gray'], 'SIN_SEÑAL_NUNCA': ['Sin señal', 'amber'] };
const KIND: Record<string, string> = { BALANZA: 'Balanza', IMPRESORA: 'Impresora', LECTOR: 'Lector', OTRO: 'Otro' };

export default function Devices() {
  const { can } = useSession(); const [tab, setTab] = useState('devices');
  return <Page title="Dispositivos"><Tabs tabs={[['devices', 'Balanzas y equipos'], ['codes', 'Códigos de peso'], ['labels', 'Etiquetas']]} value={tab} onChange={setTab} />
    {tab === 'devices' && <DeviceList manage={can('dispositivos.gestionar')} />}{tab === 'codes' && <Codes manage={can('dispositivos.gestionar')} />}{tab === 'labels' && <Labels />}</Page>;
}

function DeviceList({ manage }: { manage: boolean }) {
  const l = useAsync(() => get('/devices'), []); const cat = useAsync(() => get('/devices/catalog'), []); const br = useAsync(() => get('/org/branches'), []); const { run, busy } = useAction();
  const [f, setF] = useState<any>(null); const [secret, setSecret] = useState<string | null>(null); const [sel, setSel] = useState<any>(null); const ev = useAsync(() => (sel ? get(`/devices/${sel.id}/events`) : Promise.resolve([])), [sel?.id]); const set = (k: string, v: any) => setF({ ...f, [k]: v });
  useEffect(() => { const t = setInterval(l.reload, 10000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <div className="row" style={{ marginBottom: 10 }}><div className="grow" />{manage && <Btn onClick={() => setF({ kind: 'BALANZA', protocol: 'SIMULADOR', connection: { type: 'ETHERNET' } })}>Registrar dispositivo</Btn>}</div>
    <Card><Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} empty="Todavía no hay dispositivos registrados" onRow={setSel} cols={[{ h: 'Código', r: (d: any) => <b>{d.code}</b> }, { h: 'Nombre', r: (d: any) => <>{d.name}<div className="muted">{[d.manufacturer, d.model].filter(Boolean).join(' ')}</div></> }, { h: 'Tipo', r: (d: any) => KIND[d.kind] }, { h: 'Conexión', r: (d: any) => `${d.connection?.type ?? '—'}${d.connection?.host ? ` ${d.connection.host}` : ''}` }, { h: 'Estado', r: (d: any) => <Badge tone={STATUS[d.status]?.[1]}>{STATUS[d.status]?.[0] ?? d.status}</Badge> }, { h: 'Última señal', r: (d: any) => dateTime(d.lastSeenAt) }, { h: 'Último envío', r: (d: any) => dateTime(d.lastTransmissionAt) }]} />}</Card>
    <p className="muted">Los adaptadores de KRETZ y Systel CuoraMax todavía no están disponibles: hace falta el modelo/firmware exacto y el protocolo oficial del fabricante. Mientras tanto se puede probar todo con el simulador o cargar el peso a mano.</p>
    {f && <Modal title="Registrar dispositivo" onClose={() => setF(null)}>
      <div className="inline"><Field label="Tipo"><select value={f.kind} onChange={(e) => set('kind', e.target.value)}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field><Field label="Código" hint="Identificador único (ej. B1)"><input value={f.code ?? ''} onChange={(e) => set('code', e.target.value.toUpperCase())} /></Field></div>
      <Field label="Nombre"><input value={f.name ?? ''} onChange={(e) => set('name', e.target.value)} placeholder="Balanza mostrador" /></Field>
      <Field label="Modelo"><select value={`${f.manufacturer ?? ''}|${f.model ?? ''}`} onChange={(e) => { const [m, mo] = e.target.value.split('|'); setF({ ...f, manufacturer: m || undefined, model: mo || undefined, protocol: mo === 'Carga manual' ? 'MANUAL' : mo === 'Simulador' ? 'SIMULADOR' : 'ADAPTADOR_FABRICANTE' }); }}><option value="|">Elegir…</option>{(cat.data?.models ?? []).map((m: any) => <option key={m.manufacturer + m.model} value={`${m.manufacturer}|${m.model}`}>{m.manufacturer} {m.model}{m.adapter === 'PENDIENTE' ? ' (adaptador pendiente)' : ''}</option>)}</select></Field>
      <div className="inline"><Field label="Conexión"><select value={f.connection?.type ?? ''} onChange={(e) => set('connection', { ...f.connection, type: e.target.value })}>{(cat.data?.connections ?? []).map((c: string) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Dirección / puerto"><input value={f.connection?.host ?? f.connection?.comPort ?? ''} placeholder="192.168.0.50 o COM3" onChange={(e) => set('connection', { ...f.connection, ...(/^COM/i.test(e.target.value) ? { comPort: e.target.value } : { host: e.target.value }) })} /></Field></div>
      <Field label="Sucursal"><select value={f.branchId ?? ''} onChange={(e) => set('branchId', e.target.value || undefined)}><option value="">—</option>{(br.data ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      <Btn disabled={busy || !f.code || !f.name} onClick={async () => { const r = await run(() => post('/devices', f), 'Dispositivo registrado'); if (r) { setF(null); l.reload(); if (r.apiKey) setSecret(r.apiKey); } }}>Guardar</Btn></Modal>}
    {secret && <Modal title="Clave del conector" onClose={() => setSecret(null)}><p>Copiá esta clave ahora y pegala en el <code>config.json</code> del servicio conector de la PC de la balanza. <b>No se vuelve a mostrar.</b></p><div className="total" style={{ fontSize: '1rem', wordBreak: 'break-all' }}>{secret}</div><Btn onClick={() => navigator.clipboard?.writeText(secret)}>Copiar</Btn></Modal>}
    {sel && <Modal title={`${sel.code} — ${sel.name}`} onClose={() => setSel(null)}>
      <p><Badge tone={STATUS[sel.status]?.[1]}>{STATUS[sel.status]?.[0]}</Badge> {sel.lastErrorCode && <Badge tone="red">Error {sel.lastErrorCode}</Badge>}</p>
      {manage && <div className="row"><Btn kind="ghost" disabled={busy} onClick={async () => { const r = await run(() => post(`/devices/${sel.id}/test`)); if (r) { alert(`${r.ok ? '✔' : '✖'} ${r.detail}`); ev.reload(); l.reload(); } }}>Probar comunicación</Btn>
        {sel.hasKey && <Btn kind="ghost" disabled={busy} onClick={async () => { const r = await run(() => post(`/devices/${sel.id}/rotate-key`), undefined, { title: 'Renovar la clave del dispositivo', danger: true, note: 'La clave actual deja de funcionar y vas a tener que cargar la nueva en el equipo.', confirm: 'Renovar clave' }); if (r) setSecret(r.apiKey); }}>Renovar clave</Btn>}
        {sel.kind === 'BALANZA' && <Btn kind="ghost" disabled={busy} onClick={async () => { const r = await run(() => get(`/devices/${sel.id}/plu-export`)); if (r) { const csv = ['plu;descripcion;precio_por_kg;dias_vencimiento', ...r.items.map((i: any) => `${i.plu};${i.description};${i.pricePerKg};${i.shelfLifeDays ?? ''}`)].join('\n'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `plu-${sel.code}.csv`; a.click(); } }}>Exportar PLU</Btn>}
        <Btn kind="ghost" disabled={busy} onClick={async () => { await run(() => patch(`/devices/${sel.id}`, { active: !sel.active }), 'Actualizado'); setSel(null); l.reload(); }}>{sel.active ? 'Desactivar' : 'Activar'}</Btn></div>}
      <h3 style={{ marginTop: 14 }}>Registro de eventos</h3><Loading loading={ev.loading} error={ev.error} />{ev.data && <Table rows={ev.data} empty="Sin eventos" cols={[{ h: 'Fecha', r: (e: any) => dateTime(e.createdAt) }, { h: 'Evento', r: (e: any) => e.kind }, { h: '', r: (e: any) => <Badge tone={e.ok ? 'green' : 'red'}>{e.ok ? 'OK' : 'Error'}</Badge> }, { h: 'Detalle', r: (e: any) => e.detail }]} />}</Modal>}
  </>;
}

function Codes({ manage }: { manage: boolean }) {
  const l = useAsync(() => get('/devices/barcode/formats'), []); const { run, busy } = useAction(); const [f, setF] = useState<any>(null); const [code, setCode] = useState(''); const [res, setRes] = useState<any>(null); const [err, setErr] = useState('');
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  return <>
    <Card title="Probar un código"><div className="row"><input value={code} onChange={(e) => setCode(e.target.value.trim())} placeholder="Escaneá o pegá el código de una etiqueta" style={{ flex: 1 }} /><Btn disabled={busy || code.length < 4} onClick={async () => { setErr(''); setRes(null); try { setRes(await post('/devices/barcode/parse', { code })); } catch (e: any) { setErr(e.message); } }}>Interpretar</Btn></div>
      {err && <div className="alert err">{err}</div>}{res && <div className="alert ok">{res.kind === 'PESO_VARIABLE' ? <>{res.name} · PLU {res.plu} · <b>{res.weightKg} kg</b> · {money(res.total)} <span className="muted">(formato: {res.format}{res.verified ? '' : ', sin verificar con etiqueta real'})</span></> : <>{res.name} · {money(res.unitPrice)}</>}</div>}</Card>
    <Card title="Formatos de código de peso variable" right={manage ? <Btn kind="ghost" className="sm" onClick={() => setF({ prefix: '2', idDigits: 6, valueKind: 'WEIGHT', valueDigits: 5, decimals: 3, checkDigit: 'EAN13' })}>Nuevo formato</Btn> : undefined}>
      <Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} cols={[{ h: 'Nombre', r: (x: any) => x.name }, { h: 'Estructura', r: (x: any) => `${x.prefix} + producto(${x.idDigits}) + ${x.valueKind === 'WEIGHT' ? 'peso' : 'importe'}(${x.valueDigits}, ${x.decimals} dec.)${x.checkDigit === 'EAN13' ? ' + verificador' : ''}` }, { h: 'Verificado', r: (x: any) => <Badge tone={x.verified ? 'green' : 'amber'}>{x.verified ? 'Con etiqueta real' : 'Supuesto'}</Badge> }, { h: 'Estado', r: (x: any) => (x.active ? 'Activo' : 'Inactivo') },
        ...(manage ? [{ h: '', r: (x: any) => <div className="row"><Btn kind="ghost" className="sm" onClick={() => run(async () => { await patch(`/devices/barcode/formats/${x.id}`, { verified: !x.verified }); l.reload(); })}>{x.verified ? 'Marcar supuesto' : 'Marcar verificado'}</Btn><Btn kind="ghost" className="sm" onClick={() => run(async () => { await patch(`/devices/barcode/formats/${x.id}`, { active: !x.active }); l.reload(); })}>{x.active ? 'Desactivar' : 'Activar'}</Btn></div> }] : [])]} />}
      <p className="muted">El formato exacto depende de cada balanza: probalo con etiquetas reales y recién ahí marcalo como verificado.</p></Card>
    {f && <Modal title="Nuevo formato" onClose={() => setF(null)}><Field label="Nombre"><input value={f.name ?? ''} onChange={(e) => set('name', e.target.value)} /></Field>
      <div className="inline"><Field label="Prefijo"><input value={f.prefix} onChange={(e) => set('prefix', e.target.value)} /></Field><Field label="Dígitos del PLU"><input inputMode="numeric" value={f.idDigits} onChange={(e) => set('idDigits', Number(e.target.value) || 0)} /></Field></div>
      <div className="inline"><Field label="El código trae"><select value={f.valueKind} onChange={(e) => set('valueKind', e.target.value)}><option value="WEIGHT">Peso</option><option value="AMOUNT">Importe</option></select></Field><Field label="Dígitos del valor"><input inputMode="numeric" value={f.valueDigits} onChange={(e) => set('valueDigits', Number(e.target.value) || 0)} /></Field><Field label="Decimales"><input inputMode="numeric" value={f.decimals} onChange={(e) => set('decimals', Number(e.target.value) || 0)} /></Field></div>
      <Field label="Dígito de control"><select value={f.checkDigit} onChange={(e) => set('checkDigit', e.target.value)}><option value="EAN13">EAN-13</option><option value="NONE">Sin dígito</option></select></Field>
      <Btn disabled={busy || !f.name} onClick={async () => { const r = await run(() => post('/devices/barcode/formats', f), 'Formato creado'); if (r) { if (r.warning) alert(r.warning); setF(null); l.reload(); } }}>Guardar</Btn></Modal>}</>;
}

function Barcode({ value, symbology }: { value: string; symbology: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => { if (ref.current) try { JsBarcode(ref.current, value, { format: symbology === 'EAN13' ? 'EAN13' : 'CODE128', height: 44, fontSize: 12, margin: 0, displayValue: true }); } catch { /* código inválido */ } }, [value, symbology]);
  return <svg ref={ref} />;
}

function Labels() {
  const prods = useAsync(() => get('/products'), []); const tpls = useAsync(() => get('/devices/labels/templates'), []); const [pid, setPid] = useState(''); const [kg, setKg] = useState(''); const [lot, setLot] = useState(''); const [tid, setTid] = useState(''); const [lab, setLab] = useState<any>(null); const [err, setErr] = useState(''); const { run, busy } = useAction();
  const p = (prods.data ?? []).find((x: any) => x.id === pid);
  const render = async () => { setErr(''); try { setLab(await post('/devices/labels/render', { productId: pid, weightKg: kg || undefined, lotCode: lot || undefined, templateId: tid || undefined })); } catch (e: any) { setErr(e.message); setLab(null); } };
  const print = () => { const w = window.open('', '_blank', 'width=420,height=360'); const el = document.getElementById('label-sheet'); if (!w || !el) return; w.document.write(`<html><head><title>Etiqueta</title><style>body{font-family:Arial,sans-serif;margin:0}.l{width:${lab.template.widthMm}mm;min-height:${lab.template.heightMm}mm;padding:2mm;box-sizing:border-box;font-size:11px}h4{margin:0 0 2px;font-size:13px}@page{size:${lab.template.widthMm}mm ${lab.template.heightMm}mm;margin:0}</style></head><body>${el.innerHTML}<script>window.onload=()=>{window.print()}<\/script></body></html>`); w.document.close(); };
  const D = lab?.data; const has = (f: string) => lab?.fields.includes(f);
  return <div className="grid g2"><Card title="Armar etiqueta">
    <Field label="Producto"><select value={pid} onChange={(e) => { setPid(e.target.value); setLab(null); }}><option value="">Elegir…</option>{(prods.data ?? []).map((x: any) => <option key={x.id} value={x.id}>{x.name}{x.soldByWeight ? ' (pesable)' : ''}</option>)}</select></Field>
    {p?.soldByWeight && <Field label="Peso (kg)"><input inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value.replace(',', '.'))} /></Field>}
    <div className="inline"><Field label="Lote (opcional)"><input value={lot} onChange={(e) => setLot(e.target.value)} /></Field><Field label="Plantilla"><select value={tid} onChange={(e) => setTid(e.target.value)}><option value="">Estándar 60×40</option>{(tpls.data ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field></div>
    <Btn disabled={!pid || busy} onClick={render}>Vista previa</Btn>{err && <div className="alert err">{err}</div>}</Card>
    <Card title="Vista previa" right={lab ? <Btn className="sm" onClick={print}>Imprimir</Btn> : undefined}>{!lab ? <Empty>Elegí un producto</Empty> : <>
      <div id="label-sheet"><div className="l" style={{ border: '1px dashed #999', width: `${lab.template.widthMm * 3.2}px`, padding: 8, fontSize: 12 }}>
        <h4>{D.producto}</h4>{has('codigo') && <div>Cód. {D.codigo}</div>}{has('plu') && D.plu != null && <div>PLU {D.plu}</div>}{has('peso') && D.peso && <div>Peso: <b>{D.peso} kg</b></div>}{has('precio_kg') && <div>Precio/kg: {money(D.precio_kg)}</div>}{has('importe') && D.importe && <div style={{ fontSize: 16 }}><b>{money(D.importe)}</b></div>}
        {has('envasado') && <div>Env.: {D.envasado}</div>}{has('vencimiento') && D.vencimiento && <div>Vence: {D.vencimiento}</div>}{has('lote') && D.lote && <div>Lote: {D.lote}</div>}{has('codigo_barras') && lab.barcode && <div style={{ marginTop: 4 }}><Barcode value={lab.barcode.value} symbology={lab.barcode.symbology} /></div>}</div></div>
      {!lab.formatVerified && lab.barcode && <p className="muted">El formato de código "{lab.format}" todavía no fue verificado con una etiqueta real de la balanza.</p>}</>}</Card></div>;
}
