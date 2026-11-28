import { get } from '../api';
import { useSession } from '../session';
import { Badge, Card, Empty, Loading, Page, Stat, useAsync } from '../ui';
import { money } from '../format';
const TONE: any = { CRITICA: 'red', ALTA: 'amber', MEDIA: 'blue', BAJA: 'gray' };
export default function Dashboard() {
  const { me } = useSession(); const { data: d, error, loading } = useAsync(() => get('/dashboard'));
  return <Page title={`Hola, ${me.fullName.split(' ')[0]}`}><Loading error={error} loading={loading} />{d && <>
    <div className="grid g4" style={{ marginBottom: 14 }}>
      <Stat label="Ventas de hoy" value={money(d.today.total)} /><Stat label="Operaciones hoy" value={d.today.count} /><Stat label="Ventas del mes" value={money(d.month.total)} />
      {d.receivables !== undefined && <Stat label="A cobrar" value={money(d.receivables)} />}{d.payables !== undefined && <Stat label="A pagar" value={money(d.payables)} />}
      {d.bankBalance !== undefined && <Stat label="Bancos" value={money(d.bankBalance)} tone={Number(d.bankBalance) < 0 ? 'red' : ''} />}{d.pendingInvoicing !== undefined && <Stat label="Sin facturar" value={d.pendingInvoicing} />}
    </div>
    {d.alerts && <Card title={`Alertas (${d.alerts.count})`} right={<a href="#/alertas">Ver todas</a>}>{d.alerts.top.length ? d.alerts.top.map((a: any) => <div key={a.key} style={{ padding: '6px 0' }}><Badge tone={TONE[a.severity]}>{a.severity}</Badge> <b>{a.title}</b><div className="muted">{a.detail}</div></div>) : <Empty>Todo en orden.</Empty>}</Card>}</>}</Page>;
}
