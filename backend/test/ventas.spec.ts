import { boot } from './harness';
import { optimize, pathKm } from '../src/logistics/vrp';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>, prev: ReturnType<Ctx['call']>, cajero: ReturnType<Ctx['call']>, chofer: ReturnType<Ctx['call']>;
let b: any, w: any, pos: any, reg: any, p1: any, py: any, pw: any, cli: any, mine: any, route: any, driver: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const stock = async (p: any) => Number((ok(await admin('GET', `/inventory/stock?productId=${p.id}`)) as any[]).reduce((t, x) => t + Number(x.onHand), 0));
beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' })); reg = ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
  for (const [u, r] of [['prev', 'Preventista'], ['cajero', 'Cajero'], ['chofer', 'Chofer']]) ok(await admin('POST', '/users', { username: u, fullName: u, password: 'clave-larga-123', roleIds: [R(r)], branchIds: [b.id] }));
  prev = c.call(await c.login('prev', 'clave-larga-123')); cajero = c.call(await c.login('cajero', 'clave-larga-123')); chofer = c.call(await c.login('chofer', 'clave-larga-123'));
  driver = (ok(await admin('GET', '/users')) as any[]).find((u) => u.username === 'chofer');
  p1 = ok(await admin('POST', '/products', { code: 'P1', name: 'Papas', price: '1000', cost: '600' })); py = ok(await admin('POST', '/products', { code: 'Y1', name: 'Yogur', price: '2000', cost: '1200', tracksLots: true, storage: 'REFRIGERADO' }));
  pw = ok(await admin('POST', '/products', { code: 'Q1', name: 'Queso', price: '10000', cost: '6000', soldByWeight: true, scalePlu: 12 }));
  ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: p1.id, quantity: '100' })); ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: pw.id, quantity: '50' }));
  ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: py.id, quantity: '10', lotCode: 'Y-A', expiryDate: day(10) })); ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: py.id, quantity: '10', lotCode: 'Y-B', expiryDate: day(5) }));
  cli = ok(await admin('POST', '/customers', { tradeName: 'Kiosco Uno', cuit: '30712345698', creditLimit: '5000' }));
  mine = ok(await prev('POST', '/customers', { tradeName: 'De la calle' }));
});
afterAll(async () => { await c.app.close(); });
const line = (p: any, q: string, extra: any = {}) => ({ productId: p.id, quantity: q, ...extra });

describe('Ventas', () => {
  let cashSession: any; let credit: any;
  it('el cajero necesita caja abierta para vender al contado', async () => {
    expect((await cajero('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CONTADO', lines: [line(p1, '1')] })).status).toBe(400);
    cashSession = ok(await cajero('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '0' }));
  });
  it('venta de mostrador: COMPLETA, descuenta stock por FEFO y entra a caja', async () => {
    const s = ok(await cajero('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CONTADO', clientRequestId: 'req-venta-0001', lines: [line(py, '12'), line(pw, '1.5')] }));
    expect(s.status).toBe('COMPLETA'); expect(s.total).toBe('39000.00'); expect(s.number).toBe(1); expect(await stock(py)).toBe(8);
    const lots = ok(await admin('GET', `/inventory/lots?productId=${py.id}`)) as any[]; expect(lots.find((l) => l.lotCode === 'Y-B')).toBeUndefined(); expect(Number(lots.find((l) => l.lotCode === 'Y-A').onHand)).toBe(8);
    expect(ok(await cajero('GET', '/cash/sessions/current')).cashMovements).toBe('39000.00');
    const dup = ok(await cajero('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CONTADO', clientRequestId: 'req-venta-0001', lines: [line(py, '12'), line(pw, '1.5')] })); expect(dup.duplicate).toBe(true); expect(await stock(py)).toBe(8);
  });
  it('valida cantidades, stock, precio y descuento', async () => {
    const base = { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CONTADO' };
    expect((await cajero('POST', '/sales', { ...base, lines: [line(p1, '1.5')] })).status).toBe(400); // unidad con decimales
    expect((await cajero('POST', '/sales', { ...base, lines: [line(p1, '1000')] })).status).toBe(409); // sin stock
    expect((await cajero('POST', '/sales', { ...base, lines: [line(p1, '1', { unitPrice: '1')] })).status).toBe(403); // cambiar precio
    expect((await cajero('POST', '/sales', { ...base, lines: [line(p1, '1', { discountPct: '10' })] })).status).toBe(403);
    expect((await cajero('POST', '/sales', { ...base, lines: [] })).status).toBe(400);
    const cf = ok(await admin('GET', '/customers?kind=CONSUMIDOR_FINAL')) as any[];
    if (cf[0]) expect((await cajero('POST', '/sales', { ...base, customerId: cf[0].id, paymentTerm: 'CUENTA_CORRIENTE', lines: [line(p1, '1')] })).status).toBe(400);
    expect(await stock(p1)).toBe(100);
  });
  it('cuenta corriente: genera deuda y respeta el límite de crédito', async () => {
    credit = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', deliveryDate: day(0), lines: [line(p1, '3')] }));
    expect(credit.status).toBe('CONFIRMADA'); expect(ok(await admin('GET', `/customers/${cli.id}/ledger`)).balance).toBe('3000.00');
    expect((await cajero('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [line(p1, '3')] })).status).toBe(409);
  });
  it('entrega parcial: devuelve stock y corrige la deuda', async () => {
    const full = ok(await admin('GET', `/sales/${credit.id}`)); const l = full.lines[0];
    const r = ok(await admin('POST', `/sales/${credit.id}/deliver`, { lines: [{ lineId: l.id, delivered: '2' }] })); expect(r.total).toBe('2000.00');
    expect(ok(await admin('GET', `/customers/${cli.id}/ledger`)).balance).toBe('2000.00'); expect(await stock(p1)).toBe(98);
    expect((await admin('POST', `/sales/${credit.id}/deliver`, { lines: [] })).status).toBe(409);
  });
  it('anular: devuelve stock y deuda; no si tiene comprobante fiscal', async () => {
    const s = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [line(p1, '1')] })); expect(await stock(p1)).toBe(97);
    expect((await admin('POST', `/sales/${s.id}/cancel`, { reason: 'x' })).status).toBe(400);
    ok(await admin('POST', `/sales/${s.id}/cancel`, { reason: 'Error de carga' })); expect(await stock(p1)).toBe(98); expect(ok(await admin('GET', `/customers/${cli.id}/ledger`)).balance).toBe('2000.00');
    expect((await admin('POST', `/sales/${s.id}/cancel`, { reason: 'Otra vez' })).status).toBe(409);
  });
  it('el preventista solo vende a su cartera', async () => {
    expect((await prev('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', lines: [line(p1, '1')] })).status).toBe(404);
    expect((await prev('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CONTADO', lines: [line(p1, '1')] })).status).toBe(403); // el preventista no vende en mostrador
  });
});

describe('Facturación manual (N:M)', () => {
  let s1: any, s2: any, v: any;
  it('un comprobante cubre varias ventas; el estado fiscal se recalcula', async () => {
    s1 = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [line(p1, '1')] })); s2 = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [line(p1, '2')] }));
    const pend = ok(await admin('GET', '/invoicing/pending')) as any[]; expect(pend.some((p) => p.id === s1.id)).toBe(true);
    v = ok(await admin('POST', '/fiscal-vouchers', { type: 'FACTURA_A', pointOfSale: '1', number: '100', issueDate: day(0), customerId: cli.id, total: '2500', links: [{ saleId: s1.id, amount: '1000' }, { saleId: s2.id, amount: '1500' }] }));
    expect(ok(await admin('GET', `/sales/${s1.id}`)).fiscalStatus).toBe('FACTURADA_MANUAL'); expect(ok(await admin('GET', `/sales/${s2.id}`)).fiscalStatus).toBe('FACTURADA_PARCIAL');
    expect(ok(await admin('GET', '/invoicing/pending')).some((p: any) => p.id === s1.id)).toBe(false);
  });
  it('rechaza totales que no cierran, duplicados y sobrefacturación', async () => {
    expect((await admin('POST', '/fiscal-vouchers', { type: 'FACTURA_A', pointOfSale: '1', number: '101', issueDate: day(0), total: '999', links: [{ saleId: s2.id, amount: '500' }] })).status).toBe(400);
    expect((await admin('POST', '/fiscal-vouchers', { type: 'FACTURA_A', pointOfSale: '1', number: '100', issueDate: day(0), total: '500', links: [{ saleId: s2.id, amount: '500' }] })).status).toBe(409);
    expect((await admin('POST', '/fiscal-vouchers', { type: 'FACTURA_A', pointOfSale: '1', number: '102', issueDate: day(0), total: '5000', links: [{ saleId: s2.id, amount: '5000' }] })).status).toBe(409);
  });
  it('no se anula una venta facturada; la nota de crédito y el void revierten el estado', async () => {
    expect((await admin('POST', `/sales/${s1.id}/cancel`, { reason: 'quiero anular' })).status).toBe(409);
    const nc = ok(await admin('POST', '/fiscal-vouchers', { type: 'NOTA_CREDITO_A', pointOfSale: '1', number: '5', issueDate: day(0), total: '1000', links: [{ saleId: s1.id, amount: '1000' }] }));
    expect(ok(await admin('GET', `/sales/${s1.id}`)).fiscalStatus).toBe('SIN_FACTURAR');
    ok(await admin('POST', `/fiscal-vouchers/${nc.id}/void`, { reason: 'Mal cargada' })); expect(ok(await admin('GET', `/sales/${s1.id}`)).fiscalStatus).toBe('FACTURADA_MANUAL');
    ok(await admin('POST', `/fiscal-vouchers/${v.id}/void`, { reason: 'Mal cargada' })); expect(ok(await admin('GET', `/sales/${s1.id}`)).fiscalStatus).toBe('SIN_FACTURAR');
  });
});

describe('Sincronización y preventista', () => {
  it('procesa lote con ítems independientes e idempotentes', async () => {
    const items = [
      { clientRequestId: 'off-sale-0001', kind: 'SALE', payload: { pointOfSaleId: pos.id, customerId: mine.id, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', deliveryDate: day(1), lines: [line(p1, '4', { unitPrice: '900' })] } },
      { clientRequestId: 'off-visit-0001', kind: 'VISIT', payload: { customerId: mine.id, result: 'PEDIDO' } },
      { clientRequestId: 'off-sale-0002', kind: 'SALE', payload: { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [line(p1, '1')] } }, // no es de su cartera
    ];
    const r = ok(await prev('POST', '/sync', { items, deviceId: 'tablet-1' })); expect(r.okCount).toBe(2); expect(r.failed).toBe(1); expect(r.results[2].ok).toBe(false);
    const again = ok(await prev('POST', '/sync', { items: items.slice(0, 2) })); expect(again.results.every((x: any) => x.duplicate)).toBe(true);
    const sales = ok(await prev('GET', '/sales')) as any[]; expect(sales).toHaveLength(1); expect(sales[0].total).toBe('3600.00'); expect(sales[0].origin).toBe('PREVENTA'); expect(sales[0].status).toBe('CONFIRMADA');
  });
  it('una venta offline se registra aunque falte stock (force)', async () => {
    const r = ok(await prev('POST', '/sync', { items: [{ clientRequestId: 'off-sale-0003', kind: 'SALE', payload: { pointOfSaleId: pos.id, customerId: mine.id, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', lines: [line(p1, '500', { unitPrice: '1000' })] } }] })); expect(r.okCount).toBe(1);
    expect(await stock(p1)).toBeLessThan(0);
    ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: p1.id, quantity: '1000' }));
  });
  it('bootstrap offline: catálogo + clientes de su cartera', async () => {
    const bs = ok(await prev('GET', '/sync/bootstrap')); expect(bs.customers.map((x: any) => x.name)).toEqual(['De la calle']); expect(bs.products.length).toBeGreaterThanOrEqual(3); expect(bs.validHours).toBe(24);
  });
});

describe('Logística', () => {
  it('el optimizador mejora un recorrido desordenado', () => {
    const start = { lat: -34.6, lng: -58.4 }; const pts = [{ lat: -34.6, lng: -58.1 }, { lat: -34.6, lng: -58.38 }, { lat: -34.6, lng: -58.2 }, { lat: -34.6, lng: -58.3 }];
    const o = optimize(start, pts); expect(pathKm(start, pts, o)).toBeLessThan(pathKm(start, pts, [0, 1, 2, 3])); expect(o).toEqual([1, 3, 2, 0]);
  });
  let run: any; let geo: any[];
  it('arma el reparto con las ventas del día de esa ruta y lo planifica desde la base', async () => {
    ok(await admin('PATCH', '/org/company', { depotLat: '-34.600000', depotLng: '-58.400000' }));
    route = ok(await admin('POST', '/delivery-routes', { code: 'R1', name: 'Zona norte' }));
    geo = [];
    for (const [i, lng] of ['-58.1', '-58.38', '-58.2'].entries()) { const cu = ok(await admin('POST', '/customers', { tradeName: `Almacén ${i}`, lat: '-34.6', lng, deliveryRouteId: route.id, serviceMinutes: 5 })); geo.push(cu); ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cu.id, paymentTerm: 'CUENTA_CORRIENTE', deliveryDate: day(2), lines: [line(p1, '1')] })); }
    run = ok(await admin('POST', '/runs', { routeId: route.id, date: day(2), driverId: driver.id })); expect(run.stops).toBe(3);
    expect((await admin('POST', '/runs', { routeId: route.id, date: day(2) })).status).toBe(409);
    const p = ok(await admin('POST', `/runs/${run.id}/plan`)); expect(p.optimizedKm).toBeLessThanOrEqual(p.currentKm);
    const full = ok(await admin('GET', `/runs/${run.id}`)); expect(full.stops.map((s: any) => s.customer)).toEqual(['Almacén 1', 'Almacén 2', 'Almacén 0']);
  });
  it('solo el chofer asignado opera el reparto; entrega, cobra y cierra', async () => {
    expect((await prev('POST', `/runs/${run.id}/start`)).status).toBe(403);
    ok(await chofer('POST', `/runs/${run.id}/start`));
    let full = ok(await chofer('GET', `/runs/${run.id}`)); expect(full.stops[0].saleStatus).toBe('DESPACHADA');
    expect((await chofer('POST', `/runs/${run.id}/close`)).status).toBe(409);
    
    for (const [i, st] of full.stops.entries()) {
      const body: any = i === 2 ? { stopId: st.id, status: 'NO_ENTREGADA', note: 'Cerrado' } : { stopId: st.id, status: 'ENTREGADA', clientRequestId: `stop-req-000${i}`, ...(i === 0 ? { collect: '500' } : {}) };
      ok(await chofer('POST', '/runs/stops/update', body));
    }
    expect((await chofer('POST', '/runs/stops/update', { stopId: full.stops[0].id, status: 'ENTREGADA' })).status).toBe(409);
    ok(await chofer('POST', `/runs/${run.id}/close`)); full = ok(await admin('GET', `/runs/${run.id}`)); expect(full.status).toBe('CERRADA');
    expect(ok(await admin('GET', `/sales/${full.stops[0].saleId}`)).status).toBe('ENTREGADA'); expect(ok(await admin('GET', `/customers/${full.stops[0].customerId}/ledger`)).balance).toBe('500.00'); // 1000 de la venta − 500 cobrados en la entrega
  });
  it('sugerencia de reorden: el chofer la acepta o la rechaza y no se repite', async () => {
    const cu = [] as any[]; for (const [i, lng] of ['-58.05', '-58.39', '-58.25'].entries()) { const x = ok(await admin('POST', '/customers', { tradeName: `Kiosco ${i}`, lat: '-34.6', lng, deliveryRouteId: route.id })); cu.push(x); ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: x.id, paymentTerm: 'CUENTA_CORRIENTE', deliveryDate: day(3), lines: [line(p1, '1')] })); }
    const r2 = ok(await admin('POST', '/runs', { routeId: route.id, date: day(3), driverId: driver.id })); ok(await chofer('POST', `/runs/${r2.id}/start`)); // sin plan: queda en orden de carga (desordenado)
    const sg = ok(await chofer('POST', `/runs/${r2.id}/suggest-reorder`)); expect(sg.suggestion).toBeTruthy(); expect(sg.savedKm).toBeGreaterThan(0);
    expect(ok(await chofer('POST', `/runs/${r2.id}/suggest-reorder`)).existing).toBe(true);
    ok(await chofer('POST', `/suggestions/${sg.suggestion.id}/decide`, { accept: true }));
    const full = ok(await chofer('GET', `/runs/${r2.id}`)); expect(full.stops.filter((s: any) => s.saleId).map((s: any) => s.customer)).toEqual(['Kiosco 1', 'Kiosco 2', 'Almacén 0', 'Kiosco 0']);
    expect(ok(await chofer('POST', `/suggestions/${sg.suggestion.id}/decide`, { accept: false })).duplicate).toBe(true);
  });
  it('plan de visitas del preventista según su ritmo de compra', async () => {
    const plan = ok(await prev('GET', '/visit-plan')) as any[]; expect(Array.isArray(plan)).toBe(true);
    const s = ok(await prev('POST', '/visit-plan/suggest')); expect(s).toHaveProperty('plan');
  });
  it('anular con stock negativo devuelve igual; y se puede anular parcialmente', async () => {
    const pn = ok(await admin('POST', '/products', { code: 'N1', name: 'Nuevo sin boleta', price: '100', cost: '60' }));
    const bal0 = ok(await admin('GET', `/customers/${mine.id}/ledger`)).balance;
    // vendido antes de cargar la boleta: el stock queda en negativo y aun así se puede anular
    const r = ok(await prev('POST', '/sync', { items: [{ clientRequestId: 'off-sale-neg-1', kind: 'SALE', payload: { pointOfSaleId: pos.id, customerId: mine.id, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', lines: [line(pn, '5', { unitPrice: '100' })] } }] })); expect(r.okCount).toBe(1);
    expect(await stock(pn)).toBe(-5);
    const sid = (ok(await admin('GET', `/sales?customerId=${mine.id}&status=CONFIRMADA`)) as any[]).find((x: any) => x.total === '500.00').id;
    const full = ok(await admin('GET', `/sales/${sid}`)); const l = full.lines[0];
    expect((await admin('POST', `/sales/${sid}/cancel`, { reason: 'devuelve de más', lines: [{ lineId: l.id, quantity: '9' }] })).status).toBe(409);
    const p = ok(await admin('POST', `/sales/${sid}/cancel`, { reason: 'Se devolvieron dos', lines: [{ lineId: l.id, quantity: '2' }] })); expect(p.total).toBe('300.00'); expect(await stock(pn)).toBe(-3);
    const after = ok(await admin('GET', `/sales/${sid}`)); expect(after.status).not.toBe('ANULADA'); expect(after.lines[0].quantityRequested).toBe('3.000'); expect(after.lines[0].total).toBe('300.00');
    ok(await admin('POST', `/sales/${sid}/cancel`, { reason: 'Anulo todo lo que queda' })); expect(await stock(pn)).toBe(0);
    expect(ok(await admin('GET', `/sales/${sid}`)).status).toBe('ANULADA'); expect(ok(await admin('GET', `/customers/${mine.id}/ledger`)).balance).toBe(bal0);
    // anular todas las líneas "parcialmente" equivale a anular la venta completa
    ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: pn.id, quantity: '10' }));
    const s2 = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [line(pn, '4')] })); expect(await stock(pn)).toBe(6);
    ok(await admin('POST', `/sales/${s2.id}/cancel`, { reason: 'Todo junto', lines: [{ lineId: s2.lines[0]?.id ?? ok(await admin('GET', `/sales/${s2.id}`)).lines[0].id, quantity: '4' }] }));
    expect(ok(await admin('GET', `/sales/${s2.id}`)).status).toBe('ANULADA'); expect(await stock(pn)).toBe(10);
  });
  it('metas y comisiones: el vendido neto del mes sale de las ventas no anuladas de cada vendedor', async () => {
    const month = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).slice(0, 7);
    const cajeroUser = (ok(await admin('GET', '/users')) as any[]).find((u) => u.username === 'cajero');
    ok(await admin('PUT', '/goals', { userId: cajeroUser.id, month, targetAmount: '1000000', commissionPct: '2.5' }));
    const filas = ok(await admin('GET', `/goals?month=${month}`)) as any[]; const f = filas.find((x) => x.userId === cajeroUser.id);
    expect(f).toBeTruthy(); expect(Number(f.sold)).toBeGreaterThan(0); expect(Number(f.commission)).toBeCloseTo(Number(f.sold) * 0.025, 1); expect(f.progress).toBeGreaterThan(0);
    const mia = ok(await cajero('GET', `/goals/mine?month=${month}`)) as any; expect(mia.userId).toBe(cajeroUser.id); expect(mia.target).toBe('1000000.00');
    expect((await cajero('GET', `/goals?month=${month}`)).status).toBe(403); expect((await cajero('PUT', '/goals', { userId: cajeroUser.id, month, targetAmount: '1' })).status).toBe(403);
    expect((await admin('PUT', '/goals', { userId: cajeroUser.id, month: '2026-13', targetAmount: '1' })).status).toBe(400); expect((await admin('PUT', '/goals', { userId: cajeroUser.id, month, targetAmount: '1', commissionPct: '150' })).status).toBe(400);
  });
});
