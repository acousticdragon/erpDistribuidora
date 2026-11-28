import { useEffect, useState } from 'react';
import { get, newId, post } from '../api';
import { loadCatalog } from '../catalog';
import { outboxAdd } from '../offline';
import { Badge, Btn, Card, Field, Page, Table, Tabs, useAction, useAsync, useToast } from '../ui';
import { SaleScreen } from './Sell';
export default function Preventa() {
  const [tab, setTab] = useState('plan'); const toast = useToast(); const { run } = useAction(); const [customers, setCustomers] = useState<any[]>([]); const plan = useAsync(() => get('/visit-plan').catch(() => []), []);
  const [vc, setVc] = useState(''); const [result, setResult] = useState('SIN_PEDIDO'); const [note, setNote] = useState('');
  useEffect(() => { loadCatalog().then((r) => r && setCustomers(r.cat.customers)); }, []);
  const visit = async (customerId: string, res = result, n = note) => { const name = customers.find((c) => c.id === customerId)?.name ?? ''; await outboxAdd({ id: newId(), kind: 'VISIT', payload: { customerId, result: res, note: n || undefined }, label: `${name} · ${res}` }); toast('Visita registrada'); setNote(''); };
  return <Page title="Preventa"><Tabs value={tab} onChange={setTab} tabs={[['plan', 'A quién visitar'], ['pedido', 'Nuevo pedido'], ['visita', 'Registrar visita']]} />
    {tab === 'pedido' && <SaleScreen preventa />}
    {tab === 'plan' && <Card title="Plan de visitas sugerido" right={<Btn kind="ghost" className="sm" onClick={() => run(() => post('/visit-plan/suggest'), 'Plan guardado')}>Guardar plan</Btn>}><p className="muted">Clientes de tu cartera que ya pasaron su ritmo habitual de compra, ordenados en un recorrido corto.</p>
      <Table rows={plan.data ?? []} empty="No hay clientes atrasados hoy." cols={[{ h: '#', r: (_, ) => '' }, { h: 'Cliente', r: (x: any) => x.name }, { h: 'Compra cada', r: (x: any) => `${x.usualEvery} días` }, { h: 'Última compra', r: (x: any) => x.daysSince > 900 ? 'Nunca' : <Badge tone={x.overdue > 2 ? 'red' : 'amber'}>hace {x.daysSince} días</Badge> }, { h: '', r: (x: any) => <Btn kind="ghost" className="sm" onClick={() => { setVc(x.customerId); setTab('visita'); }}>Visitar</Btn> }]} /></Card>}
    {tab === 'visita' && <Card title="Registrar visita"><Field label="Cliente"><select value={vc} onChange={(e) => setVc(e.target.value)}><option value="">Elegí…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Resultado"><select value={result} onChange={(e) => setResult(e.target.value)}><option value="PEDIDO">Hizo pedido</option><option value="SIN_PEDIDO">No pidió</option><option value="CERRADO">Local cerrado</option><option value="AUSENTE">Encargado ausente</option></select></Field>
      <Field label="Nota"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field><Btn disabled={!vc} onClick={() => visit(vc)}>Guardar visita</Btn></Card>}</Page>;
}
