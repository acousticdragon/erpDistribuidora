process.env.COMMS_TRANSPORT = 'memory';
import { boot } from './harness';
import { sentMail, waNumber, waLink } from '../src/comms/comms.module';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>; let cajero: ReturnType<Ctx['call']>; let cli: any, sin: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };

beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  const roles = ok(await admin('GET', '/users/roles')) as any[];
  ok(await admin('POST', '/users', { username: 'cajero', fullName: 'Cajero Uno', password: 'clave-larga-123', roleIds: [roles.find((r) => r.name === 'Cajero').id], email: 'cajero@ejemplo.com' })); cajero = c.call(await c.login('cajero', 'clave-larga-123'));
  cli = ok(await admin('POST', '/customers', { tradeName: 'Almacén Central', email: 'almacen@ejemplo.com', whatsapp: '011 15-2345-6789' }), 201);
  sin = ok(await admin('POST', '/customers', { tradeName: 'Sin datos' }), 201);
});
afterAll(async () => { await c.app.close(); });

describe('Comunicaciones', () => {
  it('normaliza teléfonos argentinos para WhatsApp', () => {
    expect(waNumber('011 15-2345-6789')).toBe('5491123456789'); expect(waNumber('+54 9 11 2345 6789')).toBe('5491123456789'); expect(waLink('11 2345 6789', 'Hola & chau')).toContain('text=Hola%20%26%20chau');
  });
  it('sin configurar, el mail queda pendiente y avisa el motivo; la configuración exige permiso y oculta la clave', async () => {
    expect((await cajero('GET', '/comms/settings')).status).toBe(403);
    const m = ok(await admin('POST', '/comms/send', { channel: 'EMAIL', customerId: cli.id, text: 'Hola' })); expect(m.status).toBe('PENDIENTE'); expect(m.error).toContain('sin configurar');
    expect((await admin('PUT', '/comms/settings', { enabled: true })).status).toBe(400);
    ok(await admin('PUT', '/comms/settings', { enabled: true, host: 'smtp.ejemplo.com', port: 587, user: 'u', pass: 'secreta', from: 'ventas@ejemplo.com' }));
    const s = ok(await admin('GET', '/comms/settings')); expect(s.ready).toBe(true); expect(s.hasPass).toBe(true); expect(JSON.stringify(s)).not.toContain('secreta');
  });
  it('al configurar, los pendientes salen; los mails nuevos salen al enviarlos', async () => {
    const r = ok(await admin('POST', '/comms/process')); expect(r.sent).toBe(1); expect(sentMail[0].to).toBe('almacen@ejemplo.com');
    const m = ok(await admin('POST', '/comms/send', { channel: 'EMAIL', customerId: cli.id, template: 'RECORDATORIO_PAGO' })); expect(m.status).toBe('ENVIADO'); expect(sentMail[1].text).toContain('Almacén Central');
  });
  it('destinatario sin dato queda en error; WhatsApp genera enlace y se confirma a mano', async () => {
    expect(ok(await admin('POST', '/comms/send', { channel: 'EMAIL', customerId: sin.id, text: 'x' })).status).toBe('ERROR');
    const w = ok(await admin('POST', '/comms/send', { channel: 'WHATSAPP', customerId: cli.id, text: 'Tu pedido sale hoy' })); expect(w.status).toBe('MANUAL'); expect(w.waLink).toContain('wa.me/5491123456789');
    ok(await admin('POST', `/comms/messages/${w.id}/confirm`)); expect((await admin('POST', `/comms/messages/${w.id}/confirm`)).status).toBe(404);
    expect(ok(await admin('GET', '/comms/messages?status=CONFIRMADO')).length).toBe(1);
    expect((await admin('POST', '/comms/send', { channel: 'EMAIL', text: 'x' })).status).toBe(400);
  });
  it('recuperación de contraseña por mail: respuesta igual exista o no, el código sirve una vez', async () => {
    const before = sentMail.length;
    const a = await c.call()('POST', '/auth/forgot', { username: 'inexistente' }); const b = await c.call()('POST', '/auth/forgot', { username: 'cajero' });
    expect(a.status).toBe(200); expect(a.body).toEqual(b.body); expect(sentMail.length).toBe(before + 1);
    const code = /es ([A-Z2-9]{8})\./.exec(sentMail[sentMail.length - 1].text)![1];
    expect((await c.call()('POST', '/auth/reset', { username: 'cajero', code: 'AAAAAAAA', password: 'otra-clave-larga-1' })).status).toBe(400);
    expect((await c.call()('POST', '/auth/reset', { username: 'cajero', code, password: 'corta' })).status).toBe(400);
    expect((await c.call()('POST', '/auth/reset', { username: 'cajero', code, password: 'otra-clave-larga-1' })).status).toBe(200);
    expect((await c.call()('POST', '/auth/reset', { username: 'cajero', code, password: 'otra-clave-larga-2' })).status).toBe(400);
    expect((await c.call()('POST', '/auth/login', { username: 'cajero', password: 'otra-clave-larga-1' })).status).toBe(200);
  });
  it('el aviso de retiro por mail/WhatsApp queda en el registro de mensajes', async () => {
    const w = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' }), 201); const wh = ok(await admin('POST', '/org/warehouses', { branchId: w.id, code: 'D1', name: 'Depósito' }), 201);
    const pos = ok(await admin('POST', '/org/points-of-sale', { branchId: w.id, warehouseId: wh.id, code: 'PV1', name: 'Mostrador' }), 201); const sup = ok(await admin('POST', '/suppliers', { name: 'Prov' }), 201);
    const p = ok(await admin('POST', '/products', { code: 'Q', name: 'Queso', price: '100', cost: '50', tracksLots: true }), 201);
    ok(await admin('POST', '/purchase-receipts', { supplierId: sup.id, warehouseId: wh.id, docType: 'REMITO', docNumber: 'R1', docDate: new Date().toISOString().slice(0, 10), vatTotal: '0', lines: [{ productId: p.id, quantity: '10', unitCost: '50', lotCode: 'L1', expiryDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) }] }));
    ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: p.id, quantity: '3' }] }), 201);
    const lots = ok(await admin('GET', '/quality/trace?q=L1')); const rc = ok(await admin('POST', '/quality/recalls', { lotIds: [lots[0].id], reason: 'Contaminación' }));
    const d = ok(await admin('GET', `/quality/recalls/${rc.id}`)); const n = sentMail.length;
    const r = ok(await admin('POST', `/quality/recalls/${rc.id}/customers/${d.customers[0].id}/notify`, { channel: 'EMAIL', note: 'Aviso por mail' })); expect(r.message.status).toBe('ENVIADO'); expect(sentMail.length).toBe(n + 1); expect(sentMail[n].subject).toContain('retiro');
    const r2 = ok(await admin('POST', `/quality/recalls/${rc.id}/customers/${d.customers[0].id}/notify`, { channel: 'WHATSAPP', note: 'Aviso por WhatsApp' })); expect(r2.message.waLink).toContain('wa.me');
    expect(ok(await admin('GET', '/comms/messages')).filter((m: any) => m.kind === 'RETIRO').length).toBe(2);
  });
});
