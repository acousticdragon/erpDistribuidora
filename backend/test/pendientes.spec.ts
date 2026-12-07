import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
beforeAll(async () => { c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123')); });
afterAll(async () => { await c.app.close(); });

describe('Pedidos levantados sin reparto', () => {
  it('el admin los ve todos; el chofer solo los de su preventista; se pueden sumar a un reparto', async () => {
    const b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); const w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
    const pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' }));
    const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
    const mk = async (u: string, r: string, extra: any = {}) => ok(await admin('POST', '/users', { username: u, fullName: u, password: 'clave-larga-123', roleIds: [R(r)], branchIds: [b.id], ...extra }));
    const jose = await mk('jose', 'Chofer'); const otro = await mk('otro', 'Chofer'); await mk('pinocho', 'Preventista', { driverIds: [jose.id, otro.id] });
    const p = ok(await admin('POST', '/products', { code: 'P1', name: 'Papas', price: '1000', cost: '600' })); ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: p.id, quantity: '100' }));
    const pin = c.call(await c.login('pinocho', 'clave-larga-123')); const jo = c.call(await c.login('jose', 'clave-larga-123')); const ot = c.call(await c.login('otro', 'clave-larga-123'));
    const cli = ok(await pin('POST', '/customers', { tradeName: 'Sin ruta' }));
    const s = ok(await pin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', lines: [{ productId: p.id, quantity: '2' }] }));
    const users = ok(await admin('GET', '/users')) as any[]; expect(users.find((u) => u.username === 'pinocho').driverIds).toEqual([jose.id, otro.id]);
    const pa = ok(await admin('GET', '/pending-deliveries')) as any[]; expect(pa.map((x) => x.id)).toContain(s.id);
    expect(ok(await jo('GET', '/pending-deliveries')).map((x: any) => x.id)).toContain(s.id);
    expect(ok(await ot('GET', '/pending-deliveries')).map((x: any) => x.id)).toContain(s.id); // un preventista puede tener varios choferes
    const route = ok(await admin('POST', '/delivery-routes', { code: 'R1', name: 'Reparto', kind: 'REPARTO' }));
    const run = ok(await admin('POST', '/runs', { routeId: route.id, date: new Date().toISOString().slice(0, 10), driverId: jose.id }));
    ok(await admin('POST', `/runs/${run.id}/stops`, { saleId: s.id }));
    expect(ok(await admin('GET', '/pending-deliveries')).map((x: any) => x.id)).not.toContain(s.id);
    ok(await admin('PATCH', `/users/${users.find((u: any) => u.username === 'pinocho').id}`, { driverIds: [] }));
  });
});
