import { boot } from './harness';
import { sql } from 'drizzle-orm';
import { DB } from '../src/db/db';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>; let chofer: ReturnType<Ctx['call']>; let enc: ReturnType<Ctx['call']>; let cajero: ReturnType<Ctx['call']>;
let b: any, w: any, pos: any, reg: any, sup: any, yogur: any, queso: any, cli: any, cam: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const recv = (n: string, p: any, qty: string, lotCode: string, exp: string, temperature?: string) => admin('POST', '/purchase-receipts', { supplierId: sup.id, warehouseId: w.id, docType: 'REMITO', docNumber: n, docDate: day(0), vatTotal: '0', lines: [{ productId: p.id, quantity: qty, unitCost: '1000', lotCode, expiryDate: exp, temperature }] });
const lotOf = async (code: string) => (ok(await admin('GET', `/quality/trace?q=${code}`)) as any[]).find((l) => l.lotCode === code);

beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' })); reg = ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
  for (const [u, r] of [['chofer', 'Chofer'], ['enc', 'Encargado de depósito'], ['cajero', 'Cajero']]) ok(await admin('POST', '/users', { username: u, fullName: `Persona ${u}`, password: 'clave-larga-123', roleIds: [R(r)], branchIds: [b.id] }));
  chofer = c.call(await c.login('chofer', 'clave-larga-123')); enc = c.call(await c.login('enc', 'clave-larga-123')); cajero = c.call(await c.login('cajero', 'clave-larga-123'));
  sup = ok(await admin('POST', '/suppliers', { name: 'Lácteos Sur', paymentTermDays: 7 }));
  yogur = ok(await admin('POST', '/products', { code: 'Y1', name: 'Yogur', price: '2000', cost: '1000', tracksLots: true, storage: 'REFRIGERADO', minTemp: '0', maxTemp: '5' }));
  queso = ok(await admin('POST', '/products', { code: 'Q1', name: 'Queso', price: '3000', cost: '1500', tracksLots: true, storage: 'REFRIGERADO' }));
  cli = ok(await admin('POST', '/customers', { tradeName: 'Almacén Central', cuit: '30712345698', creditLimit: '10000000' }));
  ok(await admin('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '0' }));
  cam = ok(await admin('POST', '/quality/chambers', { code: 'C1', name: 'Cámara 1', kind: 'CAMARA', branchId: b.id, warehouseId: w.id, minTemp: '0', maxTemp: '5' }));
});
afterAll(async () => { await c.app.close(); });

describe('Calidad: cámaras y temperaturas', () => {
  it('cámara con código único y rango válido', async () => {
    expect((await admin('POST', '/quality/chambers', { code: 'C1', name: 'Otra', minTemp: '0', maxTemp: '5' })).status).toBe(409);
    expect((await admin('POST', '/quality/chambers', { code: 'C2', name: 'Mal', minTemp: '9', maxTemp: '5' })).status).toBe(400);
    expect((await cajero('GET', '/quality/chambers')).status).toBe(403);
  });
  it('lectura dentro de rango no genera incidente; fuera de rango sí, una sola vez', async () => {
    let r = ok(await enc('POST', '/quality/temperatures', { chamberId: cam.id, temperature: '3.5' })); expect(r.inRange).toBe(true); expect(r.incidentNumber).toBeNull();
    r = ok(await enc('POST', '/quality/temperatures', { chamberId: cam.id, temperature: '8.2' })); expect(r.inRange).toBe(false); expect(r.incidentNumber).toBe(1);
    r = ok(await enc('POST', '/quality/temperatures', { chamberId: cam.id, temperature: '9' })); expect(r.incidentNumber).toBeNull(); // ya hay uno abierto
    const ch = ok(await admin('GET', '/quality/chambers')).find((x: any) => x.id === cam.id); expect(ch.state).toBe('FUERA_DE_RANGO');
    const s = ok(await admin('GET', `/quality/chambers/${cam.id}/summary`)); expect(s.readings).toBe(3); expect(s.outOfRange).toBe(2); expect(s.max).toBe('9.0');
  });
  it('aparece en las alertas', async () => { const al = ok(await admin('GET', '/alerts')); const list = Array.isArray(al) ? al : al.alerts; expect(list.some((a: any) => a.kind === 'CAMARA_FUERA_DE_RANGO')).toBe(true); });
  it('sensor: el conector registra lecturas en la cámara asociada', async () => {
    const d = ok(await admin('POST', '/devices', { kind: 'SENSOR', code: 'S1', name: 'Sensor cámara 1', protocol: 'SIMULADOR', config: { chamberId: cam.id } })); expect(d.apiKey).toMatch(/^dk_/);
    const r = await c.call()('POST', '/connector/temperature', { temperature: '2.0' }, { 'x-device-key': d.apiKey }); expect(r.status).toBe(200); expect(r.body.inRange).toBe(true);
    const rd = ok(await admin('GET', `/quality/chambers/${cam.id}/readings?days=1`)); expect(rd[0].source).toBe('SENSOR');
    expect((await c.call()('POST', '/connector/temperature', { temperature: '2' })).status).toBe(401);
  });
});

describe('Calidad: incidentes, acciones y cierre', () => {
  it('no se cierra sin resolución ni con acciones pendientes; con todo en orden sí', async () => {
    const list = ok(await admin('GET', '/quality/incidents')); const inc = list[0];
    expect((await admin('PATCH', `/quality/incidents/${inc.id}`, { status: 'CERRADO' })).status).toBe(400);
    const act = ok(await admin('POST', `/quality/incidents/${inc.id}/actions`, { description: 'Llamar al técnico de frío', dueDate: day(-1) }));
    expect((await admin('PATCH', `/quality/incidents/${inc.id}`, { status: 'CERRADO', resolution: 'Se reparó el compresor' })).status).toBe(409);
    const al = ok(await admin('GET', '/alerts')); expect((Array.isArray(al) ? al : al.alerts).some((a: any) => a.kind === 'ACCION_CORRECTIVA_VENCIDA')).toBe(true);
    ok(await admin('POST', `/quality/actions/${act.id}/done`, { note: 'Técnico reparó' }));
    ok(await admin('PATCH', `/quality/incidents/${inc.id}`, { status: 'CERRADO', resolution: 'Se reparó el compresor' }));
    expect(ok(await admin('GET', `/quality/incidents/${inc.id}`)).status).toBe('CERRADO');
  });
});

describe('Calidad: recepción en frío y cuarentena', () => {
  it('recepción dentro de rango no bloquea', async () => {
    ok(await recv('R1', yogur, '20', 'Y-OK', day(30), '3.0')); expect((await lotOf('Y-OK')).status).toBe('ACTIVO');
  });
  it('recepción fuera de rango abre incidente y bloquea el lote; no se puede vender ni reactivar por inventario', async () => {
    const r = ok(await recv('R2', yogur, '10', 'Y-MAL', day(30), '11.0')); expect(r.coldChainAlerts.length).toBe(1);
    const lot = await lotOf('Y-MAL'); expect(lot.status).toBe('BLOQUEADO');
    expect((await admin('POST', `/inventory/lots/${lot.id}/status`, { status: 'ACTIVO', reason: 'quiero venderlo' })).status).toBe(409);
    const over = await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: yogur.id, quantity: '25' }] });
    expect(over.status).toBe(409); // solo hay 20 vendibles: los 10 bloqueados no se venden
  });
  it('la liberación exige permiso, motivo, y queda auditada; el encargado puede descartar', async () => {
    const lot = await lotOf('Y-MAL'); const hold = ok(await admin('GET', '/quality/quarantine')).find((h: any) => h.lotId === lot.id);
    expect((await enc('POST', `/quality/quarantine/${hold.id}/release`, { note: 'Está bien' })).status).toBe(403);
    expect((await admin('POST', `/quality/quarantine/${hold.id}/release`, { note: 'x' })).status).toBe(400);
    const r = ok(await admin('POST', `/quality/quarantine/${hold.id}/release`, { note: 'Análisis de laboratorio conforme' })); expect(r.lotSellable).toBe(true);
    expect((await lotOf('Y-MAL')).status).toBe('ACTIVO');
  });
  it('lote bloqueado manualmente: descartar da de baja el saldo', async () => {
    ok(await recv('R3', queso, '8', 'Q-1', day(20)));
    const lot = await lotOf('Q-1'); const h = ok(await enc('POST', '/quality/quarantine', { lotId: lot.id, kind: 'ENVASE_DANADO', reason: 'Cajas aplastadas' }));
    expect((await lotOf('Q-1')).status).toBe('BLOQUEADO');
    const d = ok(await enc('POST', `/quality/quarantine/${h.id}/discard`, { note: 'Se destruye' })); expect(d.writtenOff).toBe('8.000');
    expect((await lotOf('Q-1')).status).toBe('BAJA');
  });
  it('dos bloqueos: liberar uno no habilita el lote', async () => {
    ok(await recv('R4', queso, '5', 'Q-2', day(20))); const lot = await lotOf('Q-2');
    const h1 = ok(await enc('POST', '/quality/quarantine', { lotId: lot.id, kind: 'CALIDAD', reason: 'Sabor raro' })); ok(await enc('POST', '/quality/quarantine', { lotId: lot.id, kind: 'LOTE_OBSERVADO', reason: 'Reclamo cliente' }));
    const r = ok(await admin('POST', `/quality/quarantine/${h1.id}/release`, { note: 'Descartado el primero' })); expect(r.lotSellable).toBe(false); expect((await lotOf('Q-2')).status).toBe('BLOQUEADO');
  });
  it('un lote vencido no se puede liberar', async () => {
    ok(await recv('R5', queso, '3', 'Q-V', day(1))); const lot = await lotOf('Q-V'); const h = ok(await enc('POST', '/quality/quarantine', { lotId: lot.id, kind: 'CALIDAD', reason: 'Observado' }));
    await (c.app.get(DB) as any).execute(sql.raw(`update lots set expiry_date = '${day(-1)}' where id = '${lot.id}'`));
    expect((await admin('POST', `/quality/quarantine/${h.id}/release`, { note: 'Probemos igual' })).status).toBe(409);
  });
});

describe('Calidad: reparto con temperatura', () => {
  let run: any; let veh: any;
  it('el chofer registra salida/recorrido/llegada; fuera de rango abre incidente', async () => {
    const route = ok(await admin('POST', '/delivery-routes', { code: 'R1', name: 'Norte' })); const drv = ok(await admin('GET', '/users')).find((u: any) => u.username === 'chofer');
    ok(await admin('PATCH', '/org/company', { depotLat: '-34.6', depotLng: '-58.4' })); const cu = ok(await admin('POST', '/customers', { tradeName: 'Kiosco', lat: '-34.6', lng: '-58.3', deliveryRouteId: route.id }));
    ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cu.id, paymentTerm: 'CUENTA_CORRIENTE', deliveryDate: day(1), lines: [{ productId: yogur.id, quantity: '2' }] }));
    run = ok(await admin('POST', '/runs', { routeId: route.id, date: day(1), driverId: drv.id }));
    veh = ok(await admin('POST', '/quality/vehicles', { plate: 'ab 123 cd', name: 'Furgón refrigerado', minTemp: '0', maxTemp: '5', hasSensor: false })); expect(veh.plate).toBe('AB123CD');
    ok(await admin('PATCH', `/quality/runs/${run.id}/vehicle`, { vehicleId: veh.id }));
    let r = ok(await chofer('POST', `/quality/runs/${run.id}/temperatures`, { phase: 'SALIDA', temperature: '3' })); expect(r.inRange).toBe(true);
    r = ok(await chofer('POST', `/quality/runs/${run.id}/temperatures`, { phase: 'RECORRIDO', temperature: '7.5' })); expect(r.inRange).toBe(false); expect(r.incidentNumber).toBeGreaterThan(0);
    ok(await chofer('POST', `/quality/runs/${run.id}/temperatures`, { phase: 'LLEGADA', temperature: '4' }));
    const s = ok(await admin('GET', `/quality/runs/${run.id}/temperatures`)); expect(s.departure).toBe('3.0'); expect(s.arrival).toBe('4.0'); expect(s.outOfRangeReadings).toBe(1);
  });
  it('otro chofer no puede cargar temperaturas en un reparto ajeno', async () => {
    const roles = ok(await admin('GET', '/users/roles')) as any[]; ok(await admin('POST', '/users', { username: 'chofer2', fullName: 'Otro Chofer', password: 'clave-larga-123', roleIds: [roles.find((r) => r.name === 'Chofer').id], branchIds: [b.id] }));
    const c2 = c.call(await c.login('chofer2', 'clave-larga-123')); expect((await c2('POST', `/quality/runs/${run.id}/temperatures`, { phase: 'SALIDA', temperature: '3' })).status).toBe(403);
  });
});

describe('Calidad: trazabilidad y retiro de producto', () => {
  let lot: any; let recall: any; let sold: any;
  it('la trazabilidad muestra proveedor, recepción y a qué clientes se vendió', async () => {
    ok(await recv('R6', queso, '30', 'Q-RET', day(40))); lot = await lotOf('Q-RET');
    const cli2 = ok(await admin('POST', '/customers', { tradeName: 'Verdulería', creditLimit: '10000000' }));
    sold = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: queso.id, quantity: '10' }] }), 201);
    ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli2.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: queso.id, quantity: '4' }] }), 201);
    const t = ok(await admin('GET', `/quality/trace/lots/${lot.id}`)); expect(t.supplier.name).toBe('Lácteos Sur'); expect(t.receipts[0].doc).toBe('R6'); expect(t.totals.received).toBe('30.000'); expect(t.totals.sold).toBe('14.000'); expect(t.totals.available).toBe('16.000'); expect(t.customers.length).toBe(2);
    expect(ok(await admin('GET', '/quality/trace?q=Q-RET'))[0].id).toBe(lot.id);
  });
  it('un retiro bloquea el lote, lista a los clientes alcanzados y no se libera mientras esté abierto', async () => {
    recall = ok(await admin('POST', '/quality/recalls', { lotIds: [lot.id], reason: 'Listeria detectada por el proveedor' })); expect(recall.affectedDeliveries).toBe(2);
    expect((await lotOf('Q-RET')).status).toBe('BLOQUEADO');
    expect((await admin('POST', '/quality/recalls', { lotIds: [lot.id], reason: 'Duplicado intentado' })).status).toBe(409);
    const hold = ok(await admin('GET', '/quality/quarantine')).find((h: any) => h.lotId === lot.id); expect((await admin('POST', `/quality/quarantine/${hold.id}/release`, { note: 'Quiero liberarlo' })).status).toBe(409);
    const d = ok(await admin('GET', `/quality/recalls/${recall.id}`)); expect(d.totals.delivered).toBe('14.000'); expect(d.totals.available).toBe('16.000'); expect(d.totals.pendingCustomers).toBe(2);
  });
  it('no se cierra con clientes sin avisar; al avisar, devolver y descartar sí', async () => {
    expect((await admin('POST', `/quality/recalls/${recall.id}/close`, { disposition: 'Todo resuelto' })).status).toBe(409);
    const d = ok(await admin('GET', `/quality/recalls/${recall.id}`)); const big = d.customers.find((x: any) => x.quantityDelivered === '10.000'); const small = d.customers.find((x: any) => x.quantityDelivered === '4.000');
    expect((await admin('POST', `/quality/recalls/${recall.id}/customers/${big.id}/return`, { quantity: '11' })).status).toBe(409);
    ok(await admin('POST', `/quality/recalls/${recall.id}/customers/${big.id}/notify`, { channel: 'TELEFONO', note: 'Se avisó al dueño' }));
    ok(await admin('POST', `/quality/recalls/${recall.id}/customers/${big.id}/return`, { quantity: '10', note: 'Devolvió todo' }));
    ok(await admin('POST', `/quality/recalls/${recall.id}/customers/${small.id}/notify`, { channel: 'WHATSAPP', note: 'Ya lo había consumido' }));
    expect((await admin('POST', `/quality/recalls/${recall.id}/close`, { disposition: 'Todo resuelto' })).status).toBe(409); // falta disposición del lote
    const x = ok(await admin('POST', `/quality/recalls/${recall.id}/lots/${lot.id}/dispose`, { note: 'Destruido con acta' })); expect(x.writtenOff).toBe('16.000');
    ok(await admin('POST', `/quality/recalls/${recall.id}/close`, { disposition: 'Se destruyó el remanente y se avisó a todos' }));
    expect((await lotOf('Q-RET')).status).toBe('BAJA'); expect(ok(await admin('GET', `/quality/recalls/${recall.id}`)).status).toBe('CERRADO');
    const t = ok(await admin('GET', `/quality/trace/lots/${lot.id}`)); expect(t.totals.returned).toBe('10.000'); expect(t.recalls.length).toBe(1);
  });
});

describe('Calidad: configuración', () => {
  it('ventana de alertas de vencimiento configurable', async () => {
    expect(ok(await admin('GET', '/quality/settings')).expiryAlertDays).toContain(90);
    const s = ok(await admin('PUT', '/quality/settings', { expiryAlertDays: [30, 7, 0] })); expect(s.expiryAlertDays).toEqual([30, 7, 0]);
    expect((await enc('PUT', '/quality/settings', { missingReadingHours: 6 })).status).toBe(200); // el encargado gestiona
    expect((await cajero('PUT', '/quality/settings', { missingReadingHours: 6 })).status).toBe(403);
  });
});
