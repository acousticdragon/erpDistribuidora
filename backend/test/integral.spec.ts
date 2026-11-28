import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n = 0) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
let b: any, w: any, pos: any, reg: any, sup: any, queso: any, fiambre: any, cli: any, ids: Record<string, string> = {};

beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' })); reg = ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }));
  sup = ok(await admin('POST', '/suppliers', { name: 'Proveedor Sur', paymentTermDays: 15 }));
  queso = ok(await admin('POST', '/products', { code: 'Q1', name: 'Queso cremoso', price: '3000', cost: '1800', tracksLots: true, storage: 'REFRIGERADO', minTemp: '0', maxTemp: '8' }));
  fiambre = ok(await admin('POST', '/products', { code: 'F1', name: 'Jamón cocido', price: '12000', cost: '7000', soldByWeight: true, tracksLots: true, storage: 'REFRIGERADO' }));
  cli = ok(await admin('POST', '/customers', { tradeName: 'Almacén Integral', cuit: '30712345698', creditLimit: '10000000', paymentTermDays: 7 }));
  ok(await admin('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '0' }));
});
afterAll(async () => { await c.app.close(); });

describe('Recorrido completo del negocio', () => {
  it('compra con lotes y frío; el ingreso fuera de rango queda bloqueado', async () => {
    ok(await admin('POST', '/purchase-receipts', { supplierId: sup.id, warehouseId: w.id, docType: 'REMITO', docNumber: 'R-1', docDate: day(), vatTotal: '0', lines: [{ productId: queso.id, quantity: '50', unitCost: '1800', lotCode: 'Q-A', expiryDate: day(20), temperature: '4' }, { productId: fiambre.id, quantity: '20.5', unitCost: '7000', lotCode: 'F-A', expiryDate: day(15), temperature: '3' }] }));
    const r = ok(await admin('POST', '/purchase-receipts', { supplierId: sup.id, warehouseId: w.id, docType: 'REMITO', docNumber: 'R-2', docDate: day(), vatTotal: '0', lines: [{ productId: queso.id, quantity: '10', unitCost: '1800', lotCode: 'Q-MAL', expiryDate: day(20), temperature: '15' }] }));
    expect(r.coldChainAlerts.length).toBe(1);
  });
  it('ventas: mostrador en efectivo, cuenta corriente con FEFO, y una anulada', async () => {
    ids.cash = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CONTADO', paymentMethod: 'EFECTIVO', lines: [{ productId: queso.id, quantity: '2' }] }), 201).id;
    const cc = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: queso.id, quantity: '10' }, { productId: fiambre.id, quantity: '1.250' }] }), 201); ids.cc = cc.id;
    const dup = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: queso.id, quantity: '1' }] }), 201);
    ok(await admin('POST', `/sales/${dup.id}/cancel`, { reason: 'Pedido duplicado' }));
    expect((await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: queso.id, quantity: '999' }] })).status).toBe(409); // el lote bloqueado no se vende
  });
  it('entrega parcial, cobro y comprobante fiscal manual', async () => {
    const full = ok(await admin('GET', `/sales/${ids.cc}`)); const l = full.lines.find((x: any) => x.productId === queso.id);
    const d = ok(await admin('POST', `/sales/${ids.cc}/deliver`, { lines: full.lines.map((x: any) => ({ lineId: x.id, delivered: x.id === l.id ? '9' : x.quantityRequested })) })); expect(Number(d.total)).toBeLessThan(Number(full.total));
    ok(await admin('POST', '/payments', { customerId: cli.id, amount: '5000', method: 'EFECTIVO' }));
    ok(await admin('POST', '/fiscal-vouchers', { type: 'FACTURA_A', pointOfSale: '1', number: '1', issueDate: day(), customerId: cli.id, total: d.total, links: [{ saleId: ids.cc, amount: d.total }] }));
    expect(ok(await admin('GET', `/sales/${ids.cc}`)).fiscalStatus).toBe('FACTURADA_MANUAL');
  });
  it('calidad: bloqueo y descarte del lote observado', async () => {
    const lots = ok(await admin('GET', '/quality/trace?q=Q-MAL')); const h = ok(await admin('GET', '/quality/quarantine')).find((x: any) => x.lotId === lots[0].id);
    const r = ok(await admin('POST', `/quality/quarantine/${h.id}/discard`, { note: 'Se destruye por temperatura' })); expect(r.writtenOff).toBe('10.000');
  });
  it('la contabilidad se genera sola, cuadra y es idempotente', async () => {
    const r = ok(await admin('POST', '/accounting/sync')); expect(r.posted).toBeGreaterThan(1);
    expect(ok(await admin('GET', '/accounting/trial-balance')).balanced).toBe(true); expect(ok(await admin('POST', '/accounting/sync'))).toEqual({ posted: 0, adjusted: 0 });
  });
  it('los reportes coinciden entre sí', async () => {
    const sum = ok(await admin('GET', `/bi/summary?from=${day(-1)}&to=${day(1)}`)); const byProd = ok(await admin('GET', `/bi/sales-by/product?from=${day(-1)}&to=${day(1)}`));
    const tot = (Array.isArray(byProd) ? byProd : byProd.rows).reduce((t: number, x: any) => t + Number(x.total ?? x.revenue ?? 0), 0); expect(Math.abs(tot - Number(sum.total ?? sum.revenue ?? sum.sales))).toBeLessThan(1);
    expect(ok(await admin('GET', '/bi/stock-valuation'))).toBeDefined(); expect(ok(await admin('GET', '/bi/receivables-aging'))).toBeDefined();
  });
  it('los controles de integridad no encuentran diferencias', async () => {
    const i = ok(await admin('GET', '/system/integrity')); expect(i.checks.filter((x: any) => x.n !== 0)).toEqual([]); expect(i.ok).toBe(true);
  });
  it('estado del sistema y respaldo', async () => {
    const h = await c.call()('GET', '/health'); expect(h.status).toBe(200); expect(h.body.ok).toBe(true);
    expect((await admin('POST', '/system/backups')).status).toBe(400); // la base de pruebas está en memoria
    expect((await c.call()('GET', '/system/integrity')).status).toBe(401);
  });
});
