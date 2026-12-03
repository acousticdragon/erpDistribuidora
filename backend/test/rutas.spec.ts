import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>, prev: ReturnType<Ctx['call']>, chofer: ReturnType<Ctx['call']>, cajero: ReturnType<Ctx['call']>;
let b: any, w: any, pos: any, p1: any, A: any, B: any, C: any, D: any, driver: any, prevU: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const wd = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay() || 7;
const addDays = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const proximoLunes = (() => { let d = addDays(hoy, 1); while (wd(d) !== 1) d = addDays(d, 1); return d; })();
beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' }));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
  for (const [u, r] of [['prev', 'Preventista'], ['cajero', 'Cajero'], ['chofer', 'Chofer']]) ok(await admin('POST', '/users', { username: u, fullName: u, password: 'clave-larga-123', roleIds: [R(r)], branchIds: [b.id] }));
  prev = c.call(await c.login('prev', 'clave-larga-123')); cajero = c.call(await c.login('cajero', 'clave-larga-123')); chofer = c.call(await c.login('chofer', 'clave-larga-123'));
  const us = ok(await admin('GET', '/users')) as any[]; driver = us.find((u) => u.username === 'chofer'); prevU = us.find((u) => u.username === 'prev');
  p1 = ok(await admin('POST', '/products', { code: 'P1', name: 'Papas', price: '1000', cost: '600' })); ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: p1.id, quantity: '100' }));
  A = ok(await prev('POST', '/customers', { tradeName: 'Kiosco A', lat: '-34.60', lng: '-58.40' })); B = ok(await prev('POST', '/customers', { tradeName: 'Kiosco B', lat: '-34.61', lng: '-58.41' })); C = ok(await prev('POST', '/customers', { tradeName: 'Kiosco C', lat: '-34.62', lng: '-58.42' })); D = ok(await prev('POST', '/customers', { tradeName: 'Nuevo D' }));
});
afterAll(async () => { await c.app.close(); });
const venta = (cust: any, delivery?: string) => ({ pointOfSaleId: pos.id, customerId: cust.id, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', deliveryDate: delivery, lines: [{ productId: p1.id, quantity: '2', unitPrice: '1000' }] });

describe('Rutas fijas por día', () => {
  let rep: any, run: any;
  it('una ruta de reparto de los lunes con clientes fijos genera la jornada de cada lunes, con y sin pedido', async () => {
    rep = ok(await admin('POST', '/delivery-routes', { code: 'LU1', name: 'Lunes norte', kind: 'REPARTO', weekday: 1, defaultUserId: driver.id }), 201);
    expect((await cajero('POST', '/delivery-routes', { code: 'X', name: 'No puede' })).status).toBe(403);
    ok(await admin('POST', `/delivery-routes/${rep.id}/customers`, { customerIds: [A.id, B.id] }));
    ok(await admin('POST', '/sales', venta(A, proximoLunes)), 201); // A tiene pedido para ese lunes, B no
    const g = ok(await admin('POST', '/runs/generate', { date: proximoLunes })); expect(g.created).toBe(1);
    run = (ok(await admin('GET', `/runs?date=${proximoLunes}`)) as any[])[0]; expect(run.driverId).toBe(driver.id); expect(run.stops).toBe(2); expect(run.withSale).toBe(1);
    const full = ok(await admin('GET', `/runs/${run.id}`)); expect(full.stops.map((s: any) => [s.customer, s.hasOrder])).toEqual([['Kiosco A', true], ['Kiosco B', false]]);
    expect(ok(await admin('POST', '/runs/generate', { date: proximoLunes })).created).toBe(0); // no duplica
    const next = ok(await admin('GET', `/delivery-routes/${rep.id}/customers?date=${proximoLunes}`)); expect(next.map((x: any) => [x.name, x.hasOrder])).toEqual([['Kiosco A', true], ['Kiosco B', false]]);
  });
  it('sumar y restar negocios de la ruta se refleja en las próximas jornadas', async () => {
    ok(await admin('DELETE', `/delivery-routes/${rep.id}/customers/${B.id}`)); ok(await admin('POST', `/delivery-routes/${rep.id}/customers`, { customerIds: [C.id] }));
    const full = ok(await admin('GET', `/runs/${run.id}`)); expect(full.stops.map((s: any) => s.customer)).toEqual(['Kiosco A', 'Kiosco C']);
    ok(await admin('PUT', `/delivery-routes/${rep.id}/customers/order`, { customerIds: [C.id, A.id] }));
    ok(await admin('POST', `/runs/${run.id}/refresh`)); expect((ok(await admin('GET', `/delivery-routes/${rep.id}/customers`)) as any[]).map((x) => x.name)).toEqual(['Kiosco C', 'Kiosco A']);
    expect((await prev('POST', `/delivery-routes/${rep.id}/customers`, { customerIds: [D.id] })).status).toBe(403);
  });
  it('el chofer cumple la jornada con ubicación; el sistema calcula lo que debe rendir y se compara con lo real', async () => {
    expect(ok(await chofer('GET', `/runs?date=${proximoLunes}&mine=1`)) as any[]).toHaveLength(1);
    ok(await chofer('POST', `/runs/${run.id}/start`, { lat: '-34.6', lng: '-58.4', accuracy: '12' }));
    const stops = ok(await chofer('GET', `/runs/${run.id}`)).stops as any[]; const sA = stops.find((s) => s.customer === 'Kiosco A'), sC = stops.find((s) => s.customer === 'Kiosco C');
    ok(await chofer('POST', '/runs/stops/update', { stopId: sA.id, status: 'ENTREGADA', collect: '500', lat: '-34.6001', lng: '-58.4002', accuracy: '8', clientRequestId: 'stop-a-0001' }));
    ok(await chofer('POST', '/runs/stops/update', { stopId: sC.id, status: 'NO_ENTREGADA', collect: '200', note: 'Sin pedido: pagó deuda', lat: '-34.62', lng: '-58.42', clientRequestId: 'stop-c-0001' }));
    expect(ok(await chofer('POST', '/runs/stops/update', { stopId: sA.id, status: 'ENTREGADA', clientRequestId: 'stop-a-0001' })).duplicate).toBe(true);
    ok(await chofer('POST', `/runs/${run.id}/close`, {}));
    expect((await chofer('GET', `/runs/${run.id}/settlement`)).status).toBe(403);
    const info = ok(await admin('GET', `/runs/${run.id}/settlement`)); expect(info.expected.cash).toBe('700.00'); expect(info.collections).toHaveLength(2); expect(info.stops.delivered).toBe(1); expect(info.settlement).toBeNull();
    const done = ok(await admin('POST', `/runs/${run.id}/settlement`, { countedCash: '650', note: 'Faltan 50' })); expect(done.settlement.difference).toBe('-50.00'); expect(done.settlement.expectedCash).toBe('700.00');
    expect(ok(await admin('GET', `/runs?date=${proximoLunes}`))[0].settled).toBe(true);
    const tr = ok(await admin('GET', `/tracking/runs/${run.id}`)); const kinds = tr.events.map((e: any) => e.kind); expect(kinds).toEqual(['INICIO', 'ENTREGA', 'COBRO', 'NO_ENTREGA', 'COBRO', 'CIERRE']); expect(tr.events.find((e: any) => e.kind === 'ENTREGA').lat).toBeCloseTo(-34.6001, 4);
  });
  it('la ubicación en vivo la ve quien gestiona; quien no reparte ni visita no puede compartirla', async () => {
    ok(await chofer('POST', '/tracking/ping', { lat: '-34.61', lng: '-58.41', accuracy: '10', runId: run.id }));
    expect((await chofer('POST', '/tracking/ping', { lat: '0', lng: '0' })).body.ok).toBe(false);
    expect((await cajero('POST', '/tracking/ping', { lat: '-34.6', lng: '-58.4' })).status).toBe(403);
    const live = ok(await admin('GET', '/tracking/live')) as any[]; expect(live).toHaveLength(1); expect(live[0].name).toBe('chofer'); expect(live[0].lat).toBeCloseTo(-34.61, 3); expect(live[0].run.route).toBe('Lunes norte');
    expect((await chofer('GET', '/tracking/live')).status).toBe(403);
  });
  it('preventa: ruta del día con clientes fijos, con/sin pedido, visita con ubicación y cliente nuevo que se suma a la ruta', async () => {
    const pv = ok(await admin('POST', '/delivery-routes', { code: 'PV-HOY', name: 'Preventa de hoy', kind: 'PREVENTA', weekday: wd(hoy), defaultUserId: prevU.id }), 201);
    ok(await admin('POST', `/delivery-routes/${pv.id}/customers`, { customerIds: [A.id, B.id] }));
    const mine = ok(await prev('GET', `/runs?date=${hoy}&mine=1`)) as any[]; expect(mine).toHaveLength(1); expect(mine[0].kind).toBe('PREVENTA'); const rid = mine[0].id;
    ok(await prev('POST', `/runs/${rid}/start`, { lat: '-34.6', lng: '-58.4' }));
    const items = [{ clientRequestId: 'sync-sale-0001', kind: 'SALE', payload: { ...venta(A), geo: { lat: '-34.6003', lng: '-58.4004', accuracy: 15 } } }];
    expect(ok(await prev('POST', '/sync', { items })).results[0].ok).toBe(true);
    let full = ok(await prev('GET', `/runs/${rid}`)); expect(full.stops.map((s: any) => [s.customer, s.hasOrder, s.orderCount])).toEqual([['Kiosco A', true, 1], ['Kiosco B', false, 0]]);
    const sA = full.stops[0], sB = full.stops[1];
    ok(await prev('POST', '/runs/stops/visit', { stopId: sA.id, result: 'PEDIDO', lat: '-34.6003', lng: '-58.4004', clientRequestId: 'vis-a-0001' }));
    ok(await prev('POST', '/sync', { items: [{ clientRequestId: 'vstop-b-0001', kind: 'VSTOP', payload: { stopId: sB.id, result: 'CERRADO', lat: '-34.61', lng: '-58.41' } }] }));
    expect((await prev('POST', '/runs/stops/visit', { stopId: sB.id, result: 'AUSENTE' })).status).toBe(409);
    const nuevo = ok(await prev('POST', `/runs/${rid}/extra-stop`, { customerId: D.id, addToRoute: true })); expect(nuevo.note).toContain('Extra');
    expect((ok(await admin('GET', `/delivery-routes/${pv.id}/customers`)) as any[]).map((x) => x.name)).toEqual(['Kiosco A', 'Kiosco B', 'Nuevo D']);
    expect((await prev('POST', `/runs/${rid}/extra-stop`, { customerId: D.id })).status).toBe(409);
    full = ok(await prev('GET', `/runs/${rid}`)); expect(full.stops.map((s: any) => s.status)).toEqual(['PEDIDO', 'CERRADO', 'PENDIENTE']);
    const tr = ok(await admin('GET', `/tracking/runs/${rid}`)); expect(tr.events.map((e: any) => e.kind)).toEqual(['INICIO', 'PEDIDO', 'VISITA', 'VISITA']); expect(tr.events[1].lat).toBeCloseTo(-34.6003, 4);
    expect((await prev('GET', '/tracking/live')).status).toBe(403);
    const otro = c.call(await c.login('chofer', 'clave-larga-123')); expect((await otro('GET', `/runs/${rid}`)).status).toBe(403);
  });
  it('el preventista puede tomar pedido a un cliente de su ruta aunque no sea de su cartera', async () => {
    const E = ok(await admin('POST', '/customers', { tradeName: 'Ajeno E', lat: '-34.63', lng: '-58.43' }), 201);
    const boot0 = ok(await prev('GET', '/sync/bootstrap')); expect(boot0.customers.some((x: any) => x.id === E.id)).toBe(false);
    expect((await prev('POST', '/sales', { ...venta(E), origin: 'PREVENTA' })).status).toBe(404);
    const r = (ok(await admin('GET', '/delivery-routes')) as any[]).find((x) => x.code === 'PV-HOY'); ok(await admin('POST', `/delivery-routes/${r.id}/customers`, { customerIds: [E.id] }));
    expect(ok(await prev('GET', '/sync/bootstrap')).customers.some((x: any) => x.id === E.id)).toBe(true);
    const out = ok(await prev('POST', '/sync', { items: [{ clientRequestId: 'sync-sale-E001', kind: 'SALE', payload: { ...venta(E), origin: 'PREVENTA' } }] })); expect(out.results[0].ok).toBe(true);
  });
});

describe('Rutas de varios días y pedidos pendientes', () => {
  it('una ruta con dos días genera jornada en ambos; un pedido no entregado queda pendiente y vuelve en la próxima; uno de mañana es opcional', async () => {
    const X = addDays(hoy, 14), Y = addDays(X, 3);
    const F = ok(await admin('POST', '/customers', { tradeName: 'Kiosco F', lat: '-34.64', lng: '-58.44' }), 201); const G = ok(await admin('POST', '/customers', { tradeName: 'Kiosco G', lat: '-34.65', lng: '-58.45' }), 201);
    const rt = ok(await admin('POST', '/delivery-routes', { code: 'MJ', name: 'Multi día', kind: 'REPARTO', weekdays: [wd(X), wd(Y)], defaultUserId: driver.id }), 201); expect(rt.weekdays).toEqual([wd(X), wd(Y)].sort());
    ok(await admin('POST', `/delivery-routes/${rt.id}/customers`, { customerIds: [F.id, G.id] }));
    const sF = ok(await admin('POST', '/sales', venta(F, X)), 201); const sG = ok(await admin('POST', '/sales', venta(G, addDays(X, 1))), 201); // G: pedido para mañana
    ok(await admin('POST', '/runs/generate', { date: X }));
    const rx = (ok(await admin('GET', `/runs?date=${X}`)) as any[]).find((r) => r.route === 'Multi día'); const full = ok(await admin('GET', `/runs/${rx.id}`));
    const stF = full.stops.find((s: any) => s.customerId === F.id), stG = full.stops.find((s: any) => s.customerId === G.id); expect(stF.required).toBe(true); expect(stG.saleId).toBe(sG.id); expect(stG.required).toBe(false);
    ok(await chofer('POST', `/runs/${rx.id}/start`, {}));
    ok(await chofer('POST', '/runs/stops/update', { stopId: stF.id, status: 'NO_ENTREGADA', note: 'Cerrado', clientRequestId: 'cerrado-f-0001' }));
    expect(ok(await admin('GET', `/sales/${sF.id}`)).status).toBe('CONFIRMADA');
    expect((ok(await chofer('GET', '/pending-deliveries')) as any[]).find((p) => p.id === sF.id).retry).toBe(true);
    ok(await chofer('POST', `/runs/${rx.id}/close`, {})); // G (para mañana) no bloquea el cierre
    expect(ok(await admin('GET', `/runs/${rx.id}`)).stops.find((s: any) => s.customerId === G.id).status).toBe('OMITIDA');
    ok(await admin('POST', '/runs/generate', { date: Y }));
    const ry = (ok(await admin('GET', `/runs?date=${Y}`)) as any[]).find((r) => r.route === 'Multi día'); const fy = ok(await admin('GET', `/runs/${ry.id}`));
    expect(fy.stops.filter((s: any) => s.saleId).map((s: any) => s.saleId).sort()).toEqual([sF.id, sG.id].sort()); // el no entregado vuelve y el de mañana ya es del día
    expect((ok(await chofer('GET', '/pending-deliveries')) as any[]).some((p) => p.id === sF.id)).toBe(false);
    expect((await cajero('POST', `/runs/${ry.id}/stops`, { saleId: sF.id })).status).toBe(403);
  });
  it('el chofer elige el orden de las paradas pendientes; la sugerencia de costumbre no cambia nada sin historia', async () => {
    const Z = addDays(hoy, 30); const H = ok(await admin('POST', '/customers', { tradeName: 'Kiosco H', lat: '-34.66', lng: '-58.46' }), 201); const I = ok(await admin('POST', '/customers', { tradeName: 'Kiosco I', lat: '-34.67', lng: '-58.47' }), 201);
    const rt = ok(await admin('POST', '/delivery-routes', { code: 'OR', name: 'Orden libre', kind: 'REPARTO', weekdays: [wd(Z)], defaultUserId: driver.id }), 201); ok(await admin('POST', `/delivery-routes/${rt.id}/customers`, { customerIds: [H.id, I.id] }));
    ok(await admin('POST', '/sales', venta(H, Z), 201)); ok(await admin('POST', '/sales', venta(I, Z), 201)); ok(await admin('POST', '/runs/generate', { date: Z }));
    const r = (ok(await admin('GET', `/runs?date=${Z}`)) as any[]).find((x) => x.route === 'Orden libre'); const names = async () => (ok(await chofer('GET', `/runs/${r.id}`)).stops as any[]).map((x) => x.customer);
    expect(await names()).toEqual(['Kiosco H', 'Kiosco I']);
    const ids = (ok(await chofer('GET', `/runs/${r.id}`)).stops as any[]).map((x) => x.id).reverse(); ok(await chofer('PUT', `/runs/${r.id}/order`, { stopIds: ids }));
    expect(await names()).toEqual(['Kiosco I', 'Kiosco H']);
    expect(ok(await chofer('GET', `/runs/${r.id}/habit-order`)).changed).toBe(false);
    expect((await prev('PUT', `/runs/${r.id}/order`, { stopIds: ids })).status).toBe(403); // otro usuario no puede reordenar
  });
});
