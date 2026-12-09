import { useEffect, useMemo, useState } from 'react';
import { ApiError, NetworkError, get, newId, post } from '../api';
import { useSession } from '../session';
import { Catalog, loadCatalog, priceFor } from '../catalog';
import { discardRejected, flush, outboxAdd, outboxList } from '../offline';
import { getPosition } from '../geo';
import { Badge, Btn, Card, Field, Page, useAction, useToast } from '../ui';
import { money, num } from '../format';
type Line = { productId: string; name: string; qty: string; price: number; byWeight: boolean };
/** Cliente de la venta: "Consumidor final" para la venta en puerta, o cualquier cliente buscándolo por nombre, código o dirección y filtrando por preventista. */
function CustomerPicker({ cat, value, valueName, preventa, onPick }: { cat: Catalog; value: string; valueName?: string; preventa: boolean; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false); const [q, setQ] = useState(''); const [seller, setSeller] = useState('');
  const cf = cat.customers.find((c: any) => c.kind === 'CONSUMIDOR_FINAL'); const sellers = cat.sellers ?? []; const sname = (id?: string) => sellers.find((x) => x.id === id)?.name;
  const cur = cat.customers.find((c: any) => c.id === value); const show = open || !value; const s = q.trim().toLowerCase();
  const list = cat.customers.filter((c: any) => c.kind !== 'CONSUMIDOR_FINAL' && (!seller || (seller === '-' ? !c.salespersonId : c.salespersonId === seller)) && (!s || `${c.name} ${c.code ?? ''} ${c.address ?? ''}`.toLowerCase().includes(s)));
  return <div>
    <div className="row" style={{ marginBottom: 6 }}><span className="grow">Cliente: <b>{cur?.name ?? valueName ?? 'sin elegir'}</b>{cur?.kind === 'CONSUMIDOR_FINAL' && <> <Badge tone="gray">venta en puerta</Badge></>}</span>
      {cf && !preventa && value !== cf.id && <Btn kind="ghost" className="sm" onClick={() => { onPick(cf.id); setOpen(false); }}>Consumidor final</Btn>}
      {value && <Btn kind="ghost" className="sm" onClick={() => setOpen(!open)}>{open ? 'Cerrar' : 'Buscar otro cliente'}</Btn>}</div>
    {show && <div>
      <div className="inline"><Field label="Buscar cliente"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre, código o dirección" /></Field>{sellers.length > 0 && <Field label="Preventista"><select value={seller} onChange={(e) => setSeller(e.target.value)}><option value="">Todos</option>{sellers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}<option value="-">Sin preventista</option></select></Field>}</div>
      <div style={{ maxHeight: 240, overflow: 'auto', marginTop: 6 }}>{list.slice(0, 50).map((c: any) => <button key={c.id} type="button" className={`prod-btn ${c.id === value ? 'on' : ''}`} style={{ width: '100%', textAlign: 'left' }} onClick={() => { onPick(c.id); setOpen(false); setQ(''); }}><span><b>{c.name}</b>{c.kind === 'PROVISORIO' && <> <Badge tone="amber">provisorio</Badge></>}<div className="muted">{c.address ?? 'Sin dirección'}{sname(c.salespersonId) ? ` · ${sname(c.salespersonId)}` : ''}</div></span></button>)}
        {!list.length && <p className="muted">No hay clientes con ese filtro.</p>}{list.length > 50 && <p className="muted">Se muestran 50 de {list.length}: escribí más para acotar.</p>}</div></div>}</div>;
}
/** Pantalla de venta compartida entre mostrador y preventa (la preventa siempre va a cuenta corriente y se envía por la bandeja). */
export function SaleScreen({ preventa, initialCustomerId, initialCustomerName, onSaved }: { preventa?: boolean; initialCustomerId?: string; initialCustomerName?: string; onSaved?: (customerId: string) => void }) {
  const toast = useToast(); const [cat, setCat] = useState<Catalog | null>(null); const [info, setInfo] = useState<{ offline: boolean; stale: boolean }>({ offline: false, stale: false });
  const [customerId, setCustomerId] = useState(initialCustomerId ?? ''); const [locked, setLocked] = useState(!!initialCustomerId); const [pos, setPos] = useState(''); const [term, setTerm] = useState(preventa ? 'CUENTA_CORRIENTE' : 'CONTADO'); const [q, setQ] = useState(''); const [lines, setLines] = useState<Line[]>([]); const [delivery, setDelivery] = useState(''); const [notes, setNotes] = useState('');
  const { run, busy } = useAction(); const { can } = useSession(); const [scales, setScales] = useState<any[]>([]); const [scaleId, setScaleId] = useState(() => { try { return localStorage.getItem('erp.scale') ?? ''; } catch { return ''; } });
  useEffect(() => { if (!preventa && can('dispositivos.usar')) get('/devices/scales').then((s) => { setScales(s); if (s.length && !s.some((x: any) => x.id === scaleId)) setScaleId(s[0].id); }).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const readScale = (i: number) => run(async () => { const r = await get(`/devices/${scaleId}/reading?productId=${lines[i].productId}`); setLines((ls) => ls.map((x, j) => (j === i ? { ...x, qty: r.weightKg } : x))); try { localStorage.setItem('erp.scale', scaleId); } catch { /* sin almacenamiento */ } }, undefined);
  useEffect(() => { loadCatalog().then((r) => { if (r) { setCat(r.cat); setInfo(r); setPos(r.cat.pointsOfSale[0]?.id ?? ''); const cf = r.cat.customers.find((c: any) => c.kind === 'CONSUMIDOR_FINAL'); if (initialCustomerId) { setCustomerId(initialCustomerId); } else if (cf && !preventa) setCustomerId(cf.id); } }); }, []);
  const customer = cat?.customers.find((c) => c.id === customerId); const customerName = customer?.name ?? (customerId && customerId === initialCustomerId ? initialCustomerName : undefined); const total = lines.reduce((t, l) => t + Number(l.qty || 0) * l.price, 0);
  const found = useMemo(() => { if (!cat || q.length < 1) return []; const s = q.toLowerCase(); return cat.products.filter((p) => p.name.toLowerCase().includes(s) || p.code.toLowerCase().includes(s) || p.barcode === q).slice(0, 8); }, [cat, q]);
  const add = (p: any) => { if (!cat) return; setLines((ls) => ls.some((l) => l.productId === p.id) && !p.soldByWeight ? ls.map((l) => (l.productId === p.id ? { ...l, qty: String(Number(l.qty) + 1) } : l)) : [...ls, { productId: p.id, name: p.name, qty: '1', price: priceFor(cat, customer, p), byWeight: p.soldByWeight }]); setQ(''); };
  // Código de balanza: 2 + PLU(6) + gramos(5) + verificador → producto y peso
  const onScan = (v: string) => { if (!cat) return; if (/^2\d{12}$/.test(v)) { const plu = Number(v.slice(1, 7)); const grams = Number(v.slice(7, 12)); const p = cat.products.find((x) => x.scalePlu === plu); if (p) { setLines((ls) => [...ls, { productId: p.id, name: p.name, qty: String(grams / 1000), price: priceFor(cat, customer, p), byWeight: true }]); setQ(''); return; } } const p = cat.products.find((x) => x.barcode === v); if (p) add(p); else setQ(v); };
  const reprice = (cid: string) => { setCustomerId(cid); const c = cat?.customers.find((x) => x.id === cid); if (cat) setLines((ls) => ls.map((l) => ({ ...l, price: priceFor(cat, c, cat.products.find((p) => p.id === l.productId)) }))); };
  const submit = async () => {
    if (!cat || !customerId || !pos || !lines.length) return; const id = newId();
    const geo = await Promise.race([getPosition(), new Promise<undefined>((r) => setTimeout(() => r(undefined), 4000))]); const payload = { pointOfSaleId: pos, customerId, paymentTerm: term, origin: preventa ? 'PREVENTA' : undefined, deliveryDate: delivery || undefined, notes: notes || undefined, clientCreatedAt: new Date().toISOString(), lines: lines.map((l) => ({ productId: l.productId, quantity: l.qty, unitPrice: String(l.price) })) };
    const label = `${customerName ?? 'Cliente'} · ${money(total)}`;
    const done = () => { setLines([]); setNotes(''); onSaved?.(customerId); };
    if (preventa) {
      try { await outboxAdd({ id, kind: 'SALE', payload: { ...payload, geo }, label }); }
      catch { const s = await post('/sales', { ...payload, clientRequestId: id }); toast(`Pedido #${s.number} guardado`); done(); return; } // si el celular no deja guardar en la bandeja, se envía directo
      // se intenta enviar ya mismo: si el servidor lo rechaza, se le muestra el motivo en vez de dejarlo escondido en la bandeja
      await Promise.race([flush().catch(() => undefined), new Promise((r) => setTimeout(r, 8000))]);
      const it = (await outboxList()).find((i) => i.id === id);
      if (it?.rejected) { await discardRejected(id); throw new Error(`No se pudo guardar el pedido: ${it.error ?? 'el servidor lo rechazó'}`); }
      toast(it ? 'Pedido guardado: se envía solo apenas haya señal' : 'Pedido enviado'); done(); return;
    }
    try { const s = await post('/sales', { ...payload, clientRequestId: id }); toast(`Venta #${s.number} registrada · ${money(s.total)}`); done(); }
    catch (e) { if (e instanceof NetworkError) { await outboxAdd({ id, kind: 'SALE', payload: { ...payload, geo }, label }); toast('Sin conexión: la venta quedó guardada y se envía sola'); done(); } else throw e; }
  };
  if (!cat) return <Page title={preventa ? 'Nuevo pedido' : 'Vender'}><div className="alert warn">No hay catálogo en este dispositivo. Conectate una vez para descargarlo.</div></Page>;
  return <Page title={preventa ? 'Nuevo pedido' : 'Venta de mostrador'} actions={<>{info.offline && <Badge tone="amber">Catálogo sin conexión</Badge>}</>}>
    {info.stale && <div className="alert warn">Los precios de este dispositivo tienen más de {cat.validHours} h. Sincronizá cuando puedas.</div>}
    <div className="pos"><div>
      <Card>{locked && customerId ? <div className="row" style={{ marginBottom: 8 }}><span className="grow">Pedido para: <b>{customerName ?? 'cliente de tu ruta'}</b></span><Btn kind="ghost" className="sm" onClick={() => setLocked(false)}>Cambiar cliente</Btn></div> : <div className="inline"><div style={{ flex: 1, minWidth: 260 }}><CustomerPicker cat={cat} value={customerId} valueName={customerName} preventa={!!preventa} onPick={reprice} /></div>
        {cat.pointsOfSale.length > 1 && <Field label="Punto de venta"><select value={pos} onChange={(e) => setPos(e.target.value)}>{cat.pointsOfSale.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}</div>}
        {locked && customerId && cat.pointsOfSale.length > 1 && <Field label="Punto de venta"><select value={pos} onChange={(e) => setPos(e.target.value)}>{cat.pointsOfSale.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
        <Field label="Buscar producto o escanear código"><input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && q) { e.preventDefault(); onScan(q.trim()); } }} placeholder="Nombre, código o código de barras" autoFocus /></Field>
        {found.map((p) => <button key={p.id} className="prod-btn" onClick={() => add(p)}><span>{p.name} <small className="muted">{p.code}</small></span><b>{money(priceFor(cat, customer, p))}{p.soldByWeight ? ' /kg' : ''}</b></button>)}</Card>
      <Card title="Productos"><div className="pos-items">{lines.length === 0 ? <div className="muted center pad">Agregá productos con el buscador.</div> : lines.map((l, i) => <div key={i} className="inline" style={{ marginBottom: 8 }}><div style={{ flex: 2, minWidth: 140 }}><b>{l.name}</b><div className="muted">{money(l.price)}{l.byWeight ? ' /kg' : ' c/u'}</div></div>
        <Field label={l.byWeight ? 'Kg' : 'Cant.'}><input inputMode="decimal" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(',', '.') } : x)))} /></Field><b style={{ minWidth: 90, textAlign: 'right' }}>{money(Number(l.qty || 0) * l.price)}</b>{l.byWeight && scales.length > 0 && <Btn kind="ghost" className="sm" disabled={busy} onClick={() => readScale(i)}>⚖ Leer</Btn>}<Btn kind="ghost" className="sm" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</Btn></div>)}</div></Card></div>
      <Card title="Cobro"><div className="total">{money(total)}</div><small className="muted">{num(lines.length, 0)} producto(s)</small>
        {!preventa && <Field label="Forma de pago"><select value={term} onChange={(e) => setTerm(e.target.value)}><option value="CONTADO">Efectivo</option><option value="TRANSFERENCIA">Transferencia</option><option value="DEBITO">Débito</option><option value="CREDITO">Crédito</option><option value="CUENTA_CORRIENTE" disabled={customer?.kind === 'CONSUMIDOR_FINAL'}>Cuenta corriente</option></select></Field>}
        {preventa && <Field label="Fecha de entrega"><input type="date" value={delivery} onChange={(e) => setDelivery(e.target.value)} /></Field>}
        <Field label="Notas"><input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Btn disabled={busy || !customerId || !lines.length || lines.some((l) => !(Number(l.qty) > 0))} onClick={() => run(submit)} style={{ width: '100%' }}>{preventa ? 'Guardar pedido' : 'Confirmar venta'}</Btn></Card></div></Page>;
}
export default function Sell() { return <SaleScreen />; }
