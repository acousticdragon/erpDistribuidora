import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>, cajero: ReturnType<Ctx['call']>, gerente: ReturnType<Ctx['call']>;
let b: any, w: any, pos: any, reg: any, pa: any, pb: any, pc: any, cli: any, sup: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' })); reg = ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
  ok(await admin('POST', '/users', { username: 'cajero', fullName: 'Cajero', password: 'clave-larga-123', roleIds: [R('Cajero')], branchIds: [b.id] })); ok(await admin('POST', '/users', { username: 'ger', fullName: 'Gerente', password: 'clave-larga-123', roleIds: [R('Gerente')], branchIds: [b.id] }));
  cajero = c.call(await c.login('cajero', 'clave-larga-123')); gerente = c.call(await c.login('ger', 'clave-larga-123'));
  sup = ok(await admin('POST', '/suppliers', { name: 'Distribuidora Sur', paymentTermDays: 7 }));
  pa = ok(await admin('POST', '/products', { code: 'A', name: 'Arroz', price: '1210', cost: '600', minStock: '20' })); pb = ok(await admin('POST', '/products', { code: 'B', name: 'Fideos', price: '605', cost: '300' }));
  pc = ok(await admin('POST', '/products', { code: 'C', name: 'Yogur', price: '2000', cost: '1000', tracksLots: true, storage: 'REFRIGERADO' }));
  cli = ok(await admin('POST', '/customers', { tradeName: 'Almacén Central', cuit: '30712345698', creditLimit: '1000' }));
  ok(await admin('POST', '/purchase-receipts', { supplierId: sup.id, warehouseId: w.id, docType: 'REMITO', docNumber: 'R-1', docDate: day(-10), vatTotal: '0', lines: [{ productId: pa.id, quantity: '100', unitCost: '600' }, { productId: pb.id, quantity: '100', unitCost: '300' }, { productId: pc.id, quantity: '10', unitCost: '1000', lotCode: 'Y-1', expiryDate: day(2) }] }));
  ok(await admin('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '0' }));
  ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CONTADO', lines: [{ productId: pa.id, quantity: '85' }, { productId: pb.id, quantity: '10' }] })); // arroz 102850, fideos 6050
  ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: pb.id, quantity: '2' }] }));
});
afterAll(async () => { await c.app.close(); });

describe('BI', () => {
  it('resumen del período con margen neto de IVA', async () => {
    const s = ok(await admin('GET', '/bi/summary')); expect(s.salesCount).toBe(2); expect(s.revenue).toBe('110110.00'); expect(s.averageTicket).toBe('55055.00');
    expect(s.netRevenue).toBe('91000.00'); expect(s.cost).toBe('54600.00'); expect(s.margin).toBe('36400.00'); expect(s.marginPct).toBe('40.0'); expect(s.daily).toHaveLength(1);
  });
  it('ventas por producto, cliente, categoría y forma de pago', async () => {
    const p = ok(await admin('GET', '/bi/sales-by/product')); expect(p[0].name).toBe('Arroz'); expect(p[0].quantity).toBe('85.000'); expect(p[0].share).toBe('93.4');
    expect(ok(await admin('GET', '/bi/sales-by/customer'))[0].name).toBe('Almacén Central'); expect(ok(await admin('GET', '/bi/sales-by/payment'))).toHaveLength(2); expect(ok(await admin('GET', '/bi/sales-by/category'))[0].name).toBe('Sin categoría');
    expect((await admin('GET', '/bi/sales-by/cualquiera')).status).toBe(400);
  });
  it('ABC de productos', async () => { const r = ok(await admin('GET', '/bi/abc')); expect(r.items[0].class).toBe('A'); expect(r.summary.A + r.summary.B + r.summary.C).toBe(2); });
  it('antigüedad de deuda y valorización de stock', async () => {
    const ag = ok(await admin('GET', '/bi/receivables-aging')); expect(ag.total).toBe('1210.00'); expect(ag.buckets.current).toBe('1210.00'); expect(ag.customers[0].name).toBe('Almacén Central');
    const sv = ok(await admin('GET', '/bi/stock-valuation')); expect(Number(sv.totalCost)).toBe(15 * 600 + 88 * 300 + 10 * 1000);
  });
  it('rango inválido y permisos; el cajero no ve márgenes', async () => {
    expect((await admin('GET', '/bi/summary?from=2026-12-01&to=2026-01-01')).status).toBe(400); expect((await admin('GET', '/bi/summary?from=ayer')).status).toBe(400);
    expect((await cajero('GET', '/bi/summary')).status).toBe(403);
  });
});

describe('Alertas y reposición', () => {
  it('lista lotes por vencer', async () => { expect(ok(await admin('GET', '/inventory/lots?expiringDays=10')).length).toBeGreaterThan(0); });
  it('detecta stock bajo, vencimientos, crédito excedido y ventas', async () => {
    const r = ok(await admin('GET', '/alerts')); const kinds = r.alerts.map((x: any) => x.kind);
    expect(kinds).toContain('STOCK_BAJO'); expect(kinds).toContain('VENCIMIENTO_PROXIMO'); expect(kinds).toContain('CREDITO_EXCEDIDO');
    expect(r.alerts.find((x: any) => x.kind === 'STOCK_BAJO').title).toContain('Arroz'); expect(r.alerts[0].severity).not.toBe('BAJA'); expect(r.count).toBe(r.alerts.length);
  });
  it('posponer una alerta la oculta y se puede reactivar', async () => {
    const a = ok(await admin('GET', '/alerts')).alerts.find((x: any) => x.kind === 'STOCK_BAJO'); ok(await admin('POST', `/alerts/snooze/${encodeURIComponent(a.key)}`, { hours: 24 }));
    expect(ok(await admin('GET', '/alerts')).alerts.some((x: any) => x.key === a.key)).toBe(false); ok(await admin('DELETE', `/alerts/snooze/${encodeURIComponent(a.key)}`)); expect(ok(await admin('GET', '/alerts')).alerts.some((x: any) => x.key === a.key)).toBe(true);
    expect((await admin('POST', `/alerts/snooze/x`, { hours: 0 })).status).toBe(400);
  });
  it('sugiere reposición según la demanda y agrupa por proveedor habitual', async () => {
    const r = ok(await admin('GET', '/replenishment?coverDays=14')); const arroz = r.items.find((x: any) => x.name === 'Arroz');
    expect(arroz.dailyDemand).toBeCloseTo(0.6 * (85 / 14) + 0.4 * (85 / 30), 1); expect(arroz.supplier).toBe('Distribuidora Sur'); expect(arroz.suggestedQuantity).toBeGreaterThan(20); expect(r.bySupplier[0].supplier).toBe('Distribuidora Sur');
    expect((await cajero('GET', '/replenishment')).status).toBe(403);
  });
  it('tablero con ventas, deuda, bancos y alertas según permisos', async () => {
    const d = ok(await admin('GET', '/dashboard')); expect(d.today.count).toBe(2); expect(d.receivables).toBe('1210.00'); expect(d.payables).toBe('100000.00'); expect(d.alerts.count).toBeGreaterThan(0);
    const dc = ok(await cajero('GET', '/dashboard')); expect(dc.today).toBeDefined(); expect(dc.bankBalance).toBeUndefined();
  });
});
