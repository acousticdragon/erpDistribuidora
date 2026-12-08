import { get } from '../api';
import { useSession } from '../session';
import { Badge, Card, Empty, Loading, Page, Stat, useAsync } from '../ui';
import { money } from '../format';
import { Icon } from '../icons';
const TONE: any = { CRITICA: 'red', ALTA: 'amber', MEDIA: 'blue', BAJA: 'gray' };
const QUICK: { perm: string; href: string; icon: string; label: string; hint: string }[] = [
  { perm: 'ventas.mostrador', href: '#/vender', icon: 'vender', label: 'Vender', hint: 'Venta en el mostrador' },
  { perm: 'pedidos.tomar', href: '#/preventa', icon: 'preventa', label: 'Preventa', hint: 'Tomar pedidos de clientes' },
  { perm: 'logistica.repartir', href: '#/reparto', icon: 'reparto', label: 'Mi reparto', hint: 'Entregas y cobros del día' },
  { perm: 'logistica.gestionar', href: '#/logistica', icon: 'logistica', label: 'Logística', hint: 'Rutas, jornadas y mapa' },
  { perm: 'clientes.ver', href: '#/clientes', icon: 'clientes', label: 'Clientes', hint: 'Fichas, deudas y ubicación' },
  { perm: 'cajas.operar', href: '#/caja', icon: 'caja', label: 'Caja', hint: 'Cobros y movimientos' },
];
export default function Dashboard() {
  const { me, can } = useSession(); const { data: d, error, loading } = useAsync(() => get('/dashboard'));
  const manager = can('logistica.gestionar'); const pend = useAsync(() => (manager ? get('/pending-deliveries').catch(() => []) : Promise.resolve([])), [manager]);
  const nPend = (pend.data ?? []).length; const quick = QUICK.filter((q) => can(q.perm));
  return <Page title={`Hola, ${me.fullName.split(' ')[0]}`}><Loading error={error} loading={loading} />
    {manager && nPend > 0 && <a href="#/logistica" className="alert warn" style={{ display: 'block', marginBottom: 14, textDecoration: 'none' }}><b>{nPend} pedido(s) esperan que los asignes a un reparto.</b> Tocá acá para verlos en el mapa y sumarlos.</a>}
    {quick.length > 0 && <div className="grid quicks" style={{ marginBottom: 14 }}>{quick.map((q) => <a key={q.href} href={q.href} className="quick"><span className="qi"><Icon n={q.icon} size={22} /></span><span><b>{q.label}</b><small>{q.hint}</small></span></a>)}</div>}
    {d && <>
    <div className="grid stats" style={{ marginBottom: 14 }}>
      <Stat label="Ventas de hoy" value={money(d.today.total)} /><Stat label="Operaciones hoy" value={d.today.count} /><Stat label="Ventas del mes" value={money(d.month.total)} />
      {d.receivables !== undefined && <Stat label="A cobrar" value={money(d.receivables)} />}{d.payables !== undefined && <Stat label="A pagar" value={money(d.payables)} />}
      {d.bankBalance !== undefined && <Stat label="Bancos" value={money(d.bankBalance)} tone={Number(d.bankBalance) < 0 ? 'red' : ''} />}{d.pendingInvoicing !== undefined && <Stat label="Sin facturar" value={d.pendingInvoicing} />}
    </div>
    {d.alerts && <Card title={`Alertas (${d.alerts.count})`} right={<a href="#/alertas">Ver todas</a>}>{d.alerts.top.length ? d.alerts.top.map((a: any) => <div key={a.key} style={{ padding: '6px 0' }}><Badge tone={TONE[a.severity]}>{a.severity}</Badge> <b>{a.title}</b><div className="muted">{a.detail}</div></div>) : <Empty>Todo en orden.</Empty>}</Card>}</>}</Page>;
}
