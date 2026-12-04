import { useEffect, useState } from 'react';
import { discardRejected, flush, onOutboxChange, outboxList, OutboxItem } from '../offline';
import { Badge, Btn, Card, Page, Table, useAction } from '../ui';
import { dateTime } from '../format';
const KIND: Record<string, string> = { SALE: 'Venta', VISIT: 'Visita', STOP: 'Entrega', DECISION: 'Respuesta a sugerencia', HTTP: 'Cambio' };
export default function Outbox() {
  const [items, setItems] = useState<OutboxItem[]>([]); const { run, busy } = useAction();
  useEffect(() => { const u = async () => setItems(await outboxList()); u(); return onOutboxChange(u); }, []);
  return <Page title="Pendientes de enviar" actions={<Btn disabled={busy} onClick={() => run(async () => { const r = await flush(); if (!r.sent && !r.failed) throw new Error('No se pudo enviar: revisá la conexión'); }, 'Enviado')}>Enviar ahora</Btn>}>
    <Card><p className="muted">Todo lo que hiciste sin conexión se guarda en este dispositivo y se envía solo cuando vuelve la red. Si el servidor rechaza algo por una regla del negocio, queda acá para que lo revises.</p>
      <Table rows={items} empty="No hay nada pendiente." cols={[{ h: 'Cuándo', r: (x) => dateTime(new Date(x.createdAt)) }, { h: 'Tipo', r: (x) => KIND[x.kind] }, { h: 'Detalle', r: (x) => x.label }, { h: 'Estado', r: (x) => x.rejected ? <Badge tone="red">Rechazado: {x.error}</Badge> : <Badge tone="amber">Esperando</Badge> }, { h: '', r: (x) => x.rejected ? <Btn kind="ghost" className="sm" onClick={() => run(() => discardRejected(x.id), 'Descartado', { title: 'Descartar este pendiente', danger: true, lines: [['Qué era', x.label]], note: 'No se va a enviar nunca: se pierde lo que cargaste.', confirm: 'Sí, descartar' })}>Descartar</Btn> : null }]} /></Card></Page>;
}
