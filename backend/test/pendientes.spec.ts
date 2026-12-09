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
    // Un pedido nuevo se suma a la RUTA (sin jornada previa): se arma la jornada del próximo día en que sale y el cliente queda fijo.
    const cli2 = ok(await pin('POST', '/customers', { tradeName: 'Otro sin ruta' }));
    const s2 = ok(await pin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli2.id, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', lines: [{ productId: p.id, quantity: '1' }] }));
    const rt = ok(await admin('POST', '/delivery-routes', { code: 'R2', name: 'Reparto semanal', kind: 'REPARTO', weekdays: [1, 2, 3, 4, 5, 6, 7], userIds: [jose.id] }));
    const as = ok(await admin('POST', `/pending-deliveries/${s2.id}/assign`, { routeId: rt.id, addToRoute: true }), 200);
    expect(as.runId).toBeTruthy(); expect(ok(await admin('GET', '/pending-deliveries')).map((x: any) => x.id)).not.toContain(s2.id);
    expect((ok(await admin('GET', `/runs/${as.runId}`)) as any).stops.map((x: any) => x.customerId)).toContain(cli2.id);
    expect((ok(await admin('GET', `/delivery-routes/${rt.id}/customers`)) as any[]).map((x) => x.id)).toContain(cli2.id);
    ok(await admin('PATCH', `/users/${users.find((u: any) => u.username === 'pinocho').id}`, { driverIds: [] }));
  });
});

describe('Rutas con varios usuarios', () => {
  it('varios preventistas = una jornada por cada uno; varios choferes comparten la jornada de reparto', async () => {
    const b = ok(await admin('GET', '/org/branches'))[0]; const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
    const mk = async (u: string, r: string) => ok(await admin('POST', '/users', { username: u, fullName: u, password: 'clave-larga-123', roleIds: [R(r)], branchIds: [b.id] }));
    const p1 = await mk('prev1', 'Preventista'); const p2 = await mk('prev2', 'Preventista'); const c1 = await mk('chof1', 'Chofer'); const c2 = await mk('chof2', 'Chofer');
    const hoy = new Date(); const dow = ((hoy.getUTCDay() + 6 - (hoy.getUTCHours() < 3 ? 1 : 0) + 7) % 7) + 1; // aproximado: hora Argentina
    const cli = ok(await admin('POST', '/customers', { tradeName: 'Cliente ruta' }));
    const rp = ok(await admin('POST', '/delivery-routes', { code: 'PV', name: 'Preventa', kind: 'PREVENTA', weekdays: [1, 2, 3, 4, 5, 6, 7], userIds: [p1.id, p2.id] }));
    const rr = ok(await admin('POST', '/delivery-routes', { code: 'RP', name: 'Reparto', kind: 'REPARTO', weekdays: [1, 2, 3, 4, 5, 6, 7], userIds: [c1.id, c2.id] }));
    for (const r of [rp, rr]) ok(await admin('POST', `/delivery-routes/${r.id}/customers`, { customerIds: [cli.id] }));
    void dow;
    const q = c.call(await c.login('prev2', 'clave-larga-123')); const d1 = c.call(await c.login('chof1', 'clave-larga-123')); const d2 = c.call(await c.login('chof2', 'clave-larga-123'));
    const hoyAR = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
    const m2 = ok(await q('GET', `/runs?date=${hoyAR}&mine=1`)) as any[]; expect(m2.filter((x) => x.routeId === rp.id)).toHaveLength(1);
    const a1 = ok(await d1('GET', `/runs?date=${hoyAR}&mine=1`)) as any[]; const a2 = ok(await d2('GET', `/runs?date=${hoyAR}&mine=1`)) as any[];
    const rep1 = a1.find((x) => x.routeId === rr.id); const rep2 = a2.find((x) => x.routeId === rr.id); expect(rep1).toBeTruthy(); expect(rep2?.id).toBe(rep1.id);
    const all = ok(await admin('GET', `/runs?date=${hoyAR}`)) as any[]; expect(all.filter((x) => x.routeId === rp.id)).toHaveLength(2); expect(all.filter((x) => x.routeId === rr.id)).toHaveLength(1);
    expect((ok(await d2('GET', `/runs/${rep1.id}`)) as any).id).toBe(rep1.id);
  });
});

describe('Venta de mostrador: consumidor final y buscador de clientes', () => {
  it('toda empresa tiene "Consumidor final" y el catálogo trae los preventistas para filtrar', async () => {
    const roles = ok(await admin('GET', '/users/roles')) as any[]; const b = ok(await admin('GET', '/org/branches'))[0];
    const prev = ok(await admin('POST', '/users', { username: 'filtro1', fullName: 'Filtro Uno', password: 'clave-larga-123', roleIds: [roles.find((r) => r.name === 'Preventista').id], branchIds: [b.id] }));
    ok(await admin('POST', '/customers', { tradeName: 'Con preventista', salespersonId: prev.id }));
    const cat = ok(await admin('GET', '/sync/bootstrap')) as any;
    expect(cat.customers.filter((x: any) => x.kind === 'CONSUMIDOR_FINAL')).toHaveLength(1);
    expect(cat.sellers.map((x: any) => x.id)).toContain(prev.id); expect(cat.customers.find((x: any) => x.name === 'Con preventista').salespersonId).toBe(prev.id);
    expect((ok(await admin('GET', '/sync/bootstrap')) as any).customers.filter((x: any) => x.kind === 'CONSUMIDOR_FINAL')).toHaveLength(1); // no se duplica
  });
});
