import { useState } from 'react';
import { get, put } from '../api';
import { useSession } from '../session';
import { Badge, Btn, Card, Field, Loading, Modal, Page, Stat, Table, useAction, useAsync } from '../ui';
import { money } from '../format';

/** Metas y comisiones de los vendedores: cuánto vendió cada uno en el mes contra su meta, qué proyecta cerrar y cuánta comisión le toca. */
export default function Goals() {
  const { can } = useSession(); const [month, setMonth] = useState(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).slice(0, 7));
  const list = useAsync(() => get(`/goals?month=${month}`), [month]); const rows: any[] = list.data ?? []; const [form, setForm] = useState<any>(null); const [users, setUsers] = useState<any[]>([]); const { run, busy } = useAction();
  const edit = async (r?: any) => { if (!users.length) setUsers(((await get('/users').catch(() => [])) as any[]).filter((u) => u.active !== false)); setForm(r ? { userId: r.userId, name: r.name, targetAmount: r.target, commissionPct: r.commissionPct } : { userId: '', targetAmount: '', commissionPct: '' }); };
  const sold = rows.reduce((t, r) => t + Number(r.sold), 0), target = rows.reduce((t, r) => t + Number(r.target), 0), com = rows.reduce((t, r) => t + Number(r.commission), 0);
  const tone = (p: number | null) => (p === null ? 'gray' : p >= 100 ? 'green' : p >= 60 ? 'amber' : 'red');
  return <Page title="Metas y comisiones" actions={can('usuarios.gestionar') ? <Btn onClick={() => edit()}>Definir meta</Btn> : undefined}>
    <Card><Field label="Mes"><input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>
      <div className="grid g4" style={{ margin: '8px 0 12px' }}><Stat label="Vendido en el mes" value={money(sold)} /><Stat label="Meta total" value={target ? money(target) : '—'} /><Stat label="Avance" value={target ? `${Math.round((sold / target) * 1000) / 10} %` : '—'} tone={target && sold >= target ? 'green' : undefined} /><Stat label="Comisiones a pagar" value={money(com)} /></div>
      <Loading error={list.error} loading={list.loading} />
      <Table rows={rows} empty="Todavía no hay ventas ni metas cargadas para este mes." onRow={can('usuarios.gestionar') ? (r: any) => edit(r) : undefined} cols={[
        { h: 'Vendedor', r: (r: any) => <>{r.name}<div className="muted">{r.orders} pedido{r.orders === 1 ? '' : 's'} · {r.customers} cliente{r.customers === 1 ? '' : 's'}</div></> },
        { h: 'Vendido', right: true, r: (r: any) => money(r.sold) }, { h: 'Meta', right: true, r: (r: any) => Number(r.target) ? money(r.target) : '—' },
        { h: 'Avance', r: (r: any) => r.progress === null ? <span className="muted">Sin meta</span> : <div style={{ minWidth: 120 }}><div className="goal-bar"><i className={tone(r.progress)} style={{ width: `${Math.min(r.progress, 100)}%` }} /></div><Badge tone={tone(r.progress) as any}>{r.progress} %</Badge></div> },
        { h: 'Proyección', right: true, r: (r: any) => Number(r.target) ? <span title="Lo que cerraría el mes si sigue a este ritmo">{money(r.projected)}</span> : '—' },
        { h: 'Comisión', right: true, r: (r: any) => <>{money(r.commission)}<div className="muted">{Number(r.commissionPct)} %</div></> }]} />
      {can('usuarios.gestionar') && rows.length > 0 && <p className="muted">Tocá un vendedor para cambiar su meta o su porcentaje de comisión. La comisión se calcula sobre lo vendido, sin contar las ventas anuladas.</p>}
    </Card>
    {form && <Modal title={form.name ? `Meta de ${form.name}` : 'Definir meta'} onClose={() => setForm(null)}>
      {!form.name && <Field label="Vendedor"><select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}><option value="">Elegí…</option>{users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</select></Field>}
      <Field label="Meta de venta del mes ($)"><input inputMode="decimal" value={form.targetAmount} onChange={(e) => setForm({ ...form, targetAmount: e.target.value.replace(',', '.') })} /></Field>
      <Field label="Comisión (%)" hint="Sobre lo vendido en el mes. 0 = sin comisión."><input inputMode="decimal" value={form.commissionPct} onChange={(e) => setForm({ ...form, commissionPct: e.target.value.replace(',', '.') })} /></Field>
      <Btn disabled={busy || !form.userId || form.targetAmount === ''} onClick={() => run(async () => { await put('/goals', { userId: form.userId, month, targetAmount: form.targetAmount || '0', commissionPct: form.commissionPct || '0' }); setForm(null); list.reload(); }, 'Meta guardada')}>Guardar</Btn></Modal>}
  </Page>;
}
