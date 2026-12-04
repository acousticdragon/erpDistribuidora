import { useState } from 'react';
import { get, post, qs } from '../api';
import { useSession } from '../session';
import { Badge, Btn, Card, Field, Loading, Modal, Page, Table, useAction, useAsync } from '../ui';
import { dateTime, money, monthStart, today } from '../format';
const ST: any = { CONFIRMADA: 'blue', PREPARADA: 'blue', DESPACHADA: 'amber', ENTREGADA: 'green', COMPLETA: 'green', ANULADA: 'red' };
const FS: any = { SIN_FACTURAR: 'gray', FACTURADA_PARCIAL: 'amber', FACTURADA_MANUAL: 'green' };
export default function Sales() {
  const { can } = useSession(); const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today()); const [status, setStatus] = useState(''); const [sel, setSel] = useState<any>(null); const [reason, setReason] = useState(''); const { run, busy } = useAction();
  const list = useAsync(() => get(`/sales${qs({ from, to, status, limit: 300 })}`), [from, to, status]);
  const open = async (s: any) => setSel(await get(`/sales/${s.id}`));
  return <Page title="Ventas"><Card><div className="inline"><Field label="Desde"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Hasta"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
    <Field label="Estado"><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todos</option>{Object.keys(ST).map((k) => <option key={k}>{k}</option>)}</select></Field></div></Card>
    <Card><Loading error={list.error} loading={list.loading} /><Table rows={list.data ?? []} onRow={open} cols={[{ h: 'N°', r: (x: any) => `#${x.number}` }, { h: 'Fecha', r: (x: any) => dateTime(x.createdAt) }, { h: 'Cliente', r: (x: any) => x.customer }, { h: 'Origen', r: (x: any) => x.origin }, { h: 'Estado', r: (x: any) => <Badge tone={ST[x.status]}>{x.status}</Badge> }, { h: 'Factura', r: (x: any) => <Badge tone={FS[x.fiscalStatus] ?? 'gray'}>{x.fiscalStatus.replace('_', ' ')}</Badge> }, { h: 'Total', right: true, r: (x: any) => money(x.total) }]} /></Card>
    {sel && <Modal title={`Venta #${sel.number} · ${sel.customer}`} onClose={() => setSel(null)}>
      <Table rows={sel.lines} cols={[{ h: 'Producto', r: (l: any) => l.description }, { h: 'Pedido', right: true, r: (l: any) => l.quantityRequested }, { h: 'Entregado', right: true, r: (l: any) => l.quantityDelivered ?? '—' }, { h: 'Precio', right: true, r: (l: any) => money(l.unitPrice) }, { h: 'Total', right: true, r: (l: any) => money(l.total) }]} />
      <p className="r"><b>Total {money(sel.total)}</b> · cobrado {money(sel.paid)}</p>{sel.notes && <p className="muted">Notas: {sel.notes}</p>}
      {can('ventas.anular') && sel.status !== 'ANULADA' && sel.fiscalStatus === 'SIN_FACTURAR' && <><Field label="Motivo de anulación"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field><Btn kind="danger" disabled={busy || reason.length < 5} onClick={() => run(async () => { await post(`/sales/${sel.id}/cancel`, { reason }); setSel(null); setReason(''); list.reload(); }, 'Venta anulada', { title: `Anular la venta #${sel.number}`, danger: true, big: money(sel.total), lines: [['Cliente', sel.customer], ['Motivo', reason]], note: 'No se puede deshacer. Se devuelve el stock y se corrige la cuenta corriente.', confirm: 'Sí, anular venta' })}>Anular venta</Btn></>}
      {sel.fiscalStatus !== 'SIN_FACTURAR' && <div className="alert warn">Tiene comprobante fiscal: para corregirla cargá una nota de crédito en Facturación.</div>}</Modal>}</Page>;
}
