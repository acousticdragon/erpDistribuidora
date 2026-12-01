import { PasswordInput } from '../PasswordInput';
import { useState } from 'react';
import { get, post, put } from '../api';
import { useSession } from '../session';
import { Badge, Btn, Card, Field, Loading, Modal, Page, Table, Tabs, useAction, useAsync } from '../ui';
import { dateTime } from '../format';

const ST: Record<string, [string, any]> = { PENDIENTE: ['Pendiente', 'amber'], ENVIADO: ['Enviado', 'green'], ERROR: ['Error', 'red'], MANUAL: ['Falta enviar por WhatsApp', 'amber'], CONFIRMADO: ['Enviado por WhatsApp', 'green'] };

export default function Comms() {
  const { can } = useSession(); const [tab, setTab] = useState('log');
  return <Page title="Comunicaciones"><Tabs tabs={[['log', 'Mensajes'], ['send', 'Enviar'], ...(can('comunicaciones.gestionar') ? [['cfg', 'Configuración de mail'] as [string, string]] : [])]} value={tab} onChange={setTab} />
    {tab === 'log' && <Log send={can('comunicaciones.enviar')} />}{tab === 'send' && can('comunicaciones.enviar') && <Send />}{tab === 'cfg' && <Config />}</Page>;
}

function Log({ send }: { send: boolean }) {
  const [st, setSt] = useState(''); const l = useAsync(() => get(`/comms/messages${st ? `?status=${st}` : ''}`), [st]); const { run } = useAction();
  return <><div className="row" style={{ marginBottom: 10 }}><select value={st} onChange={(e) => setSt(e.target.value)}><option value="">Todos</option>{Object.entries(ST).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select><div className="grow" />{send && <Btn kind="ghost" onClick={() => run(async () => { const r = await post('/comms/process'); l.reload(); return r; }, 'Pendientes procesados')}>Enviar pendientes</Btn>}</div>
    <Card><Loading loading={l.loading} error={l.error} />{l.data && <Table rows={l.data} empty="Todavía no se envió ningún mensaje" cols={[{ h: 'Fecha', r: (m: any) => dateTime(m.createdAt) }, { h: 'Canal', r: (m: any) => m.channel === 'EMAIL' ? 'Mail' : 'WhatsApp' }, { h: 'Para', r: (m: any) => <>{m.toName}<div className="muted">{m.toAddress ?? '—'}</div></> }, { h: 'Mensaje', r: (m: any) => <>{m.subject && <b>{m.subject}</b>}<div className="muted">{m.body.slice(0, 90)}{m.body.length > 90 ? '…' : ''}</div></> },
      { h: 'Estado', r: (m: any) => <><Badge tone={ST[m.status][1]}>{ST[m.status][0]}</Badge>{m.error && <div className="muted">{m.error}</div>}</> },
      { h: '', r: (m: any) => send ? <div className="row">{m.waLink && m.status === 'MANUAL' && <><a className="btn" href={m.waLink} target="_blank" rel="noreferrer">Abrir WhatsApp</a><Btn kind="ghost" onClick={() => run(async () => { await post(`/comms/messages/${m.id}/confirm`); l.reload(); }, 'Marcado como enviado')}>Ya lo envié</Btn></>}{m.channel === 'EMAIL' && m.status === 'ERROR' && m.toAddress && <Btn kind="ghost" onClick={() => run(async () => { await post(`/comms/messages/${m.id}/resend`); l.reload(); }, 'Reenviando')}>Reenviar</Btn>}</div> : null }]} />}</Card></>;
}

function Send() {
  const cu = useAsync(() => get('/customers'), []); const tp = useAsync(() => get('/comms/templates'), []); const { run, busy } = useAction(); const [f, setF] = useState<any>({ channel: 'WHATSAPP', template: 'LIBRE' }); const [res, setRes] = useState<any>(null);
  return <Card><div className="inline"><Field label="Cliente"><select value={f.customerId ?? ''} onChange={(e) => setF({ ...f, customerId: e.target.value })}><option value="">Elegí…</option>{(cu.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.tradeName}</option>)}</select></Field>
    <Field label="Canal"><select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}><option value="WHATSAPP">WhatsApp (se abre el enlace)</option><option value="EMAIL">Mail</option></select></Field>
    <Field label="Plantilla"><select value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })}>{Object.keys(tp.data ?? { LIBRE: 1 }).map((k) => <option key={k}>{k}</option>)}</select></Field></div>
    <Field label="Texto" hint="Las plantillas completan solas el nombre del cliente y de la empresa."><textarea rows={3} value={f.text ?? ''} onChange={(e) => setF({ ...f, text: e.target.value })} /></Field>
    <Btn disabled={busy || !f.customerId || (f.template === 'LIBRE' && !f.text)} onClick={() => run(async () => { const r = await post('/comms/send', { ...f, text: f.text || undefined }); setRes(r); }, 'Mensaje preparado')}>Preparar mensaje</Btn>
    {res && <div className="alert" style={{ marginTop: 10 }}><Badge tone={ST[res.status][1]}>{ST[res.status][0]}</Badge> {res.error ?? ''}{res.waLink && <> <a className="btn" href={res.waLink} target="_blank" rel="noreferrer" onClick={() => post(`/comms/messages/${res.id}/confirm`).catch(() => {})}>Abrir WhatsApp</a></>}</div>}</Card>;
}

function Config() {
  const s = useAsync(() => get('/comms/settings'), []); const { run, busy } = useAction(); const [f, setF] = useState<any>(null); const [to, setTo] = useState('');
  const cur = f ?? (s.data ? { enabled: !!s.data.enabled, host: s.data.host ?? '', port: s.data.port ?? 587, secure: !!s.data.secure, user: s.data.user ?? '', from: s.data.from ?? '', pass: '' } : null); if (!cur) return <Loading loading error={s.error} />; const set = (k: string, v: any) => setF({ ...cur, [k]: v });
  return <Card><p className="muted">Los mails salen por el servidor SMTP de tu proveedor (Gmail, Outlook, hosting propio). WhatsApp no se envía solo: el sistema arma el mensaje y abrís el enlace.</p>
    <label><input type="checkbox" checked={cur.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Envío de mails activado</label>
    <div className="inline"><Field label="Servidor SMTP"><input value={cur.host} onChange={(e) => set('host', e.target.value)} placeholder="smtp.gmail.com" /></Field><Field label="Puerto"><input inputMode="numeric" value={cur.port} onChange={(e) => set('port', Number(e.target.value) || 587)} /></Field><label><input type="checkbox" checked={cur.secure} onChange={(e) => set('secure', e.target.checked)} /> SSL directo (puerto 465)</label></div>
    <div className="inline"><Field label="Usuario"><input value={cur.user} onChange={(e) => set('user', e.target.value)} /></Field><Field label="Contraseña" hint={s.data?.hasPass ? 'Ya hay una guardada; dejala vacía para no cambiarla' : undefined}><PasswordInput value={cur.pass} onChange={(e) => set('pass', e.target.value)} /></Field></div>
    <Field label="Dirección de origen"><input value={cur.from} onChange={(e) => set('from', e.target.value)} placeholder="Mi Distribuidora <ventas@midistribuidora.com>" /></Field>
    <Btn disabled={busy} onClick={() => run(async () => { await put('/comms/settings', { ...cur, pass: cur.pass || undefined, host: cur.host || undefined, user: cur.user || undefined, from: cur.from || undefined }); setF(null); s.reload(); }, 'Guardado')}>Guardar</Btn>
    <h4>Probar</h4><div className="row"><input placeholder="tu@email.com" value={to} onChange={(e) => setTo(e.target.value)} /><Btn kind="ghost" disabled={busy || !to} onClick={() => run(() => post('/comms/test', { to }), 'Mail de prueba enviado')}>Enviar prueba</Btn></div></Card>;
}
