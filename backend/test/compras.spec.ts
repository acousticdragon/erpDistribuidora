import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>;
let w: any, reg: any, sup: any, p1: any, py: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const stock = async (p: any) => Number((ok(await admin('GET', `/inventory/stock?productId=${p.id}`)) as any[])[0]?.onHand ?? 0);
beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  const b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  const pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' })); reg = ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }));
  sup = ok(await admin('POST', '/suppliers', { name: 'Lácteos SA', paymentTermDays: 15 }));
  p1 = ok(await admin('POST', '/products', { code: 'P1', name: 'Papas', price: '1000', cost: '500' })); py = ok(await admin('POST', '/products', { code: 'Y1', name: 'Yogur', price: '2000', tracksLots: true, storage: 'REFRIGERADO' }));
});
afterAll(async () => { await c.app.close(); });
const receipt = (over: any = {}) => ({ supplierId: sup.id, warehouseId: w.id, docType: 'FACTURA_A', docNumber: '0001-00000001', docDate: day(0), vatTotal: '210', lines: [{ productId: p1.id, quantity: '10', unitCost: '600', packSize: '12' }], ...over });

describe('Compras', () => {
  it('ingresa stock en unidades base, actualiza el costo y suma la deuda con IVA', async () => {
    const r = ok(await admin('POST', '/purchase-receipts', receipt())); expect(r.total).toBe('6210.00');
    expect(await stock(p1)).toBe(120); expect(Number((ok(await admin('GET', '/products')) as any[]).find((x) => x.id === p1.id).cost)).toBe(50); // 600 / 12
    expect(ok(await admin('GET', `/suppliers/${sup.id}/ledger`)).balance).toBe('6210.00');
  });
  it('no permite repetir el comprobante ni cargar sin lote lo que se controla por lote', async () => {
    expect((await admin('POST', '/purchase-receipts', receipt())).status).toBe(409);
    expect((await admin('POST', '/purchase-receipts', receipt({ docNumber: 'X2', lines: [{ productId: py.id, quantity: '5', unitCost: '900' }] }))).status).toBe(400);
    expect((await admin('POST', '/purchase-receipts', receipt({ docNumber: 'X3', lines: [{ productId: p1.id, quantity: '0', unitCost: '1' }] }))).status).toBe(400);
  });
  it('con lote y vencimiento entra al lote; anular revierte stock y deuda', async () => {
    const r = ok(await admin('POST', '/purchase-receipts', receipt({ docNumber: 'F-2', vatTotal: '0', lines: [{ productId: py.id, quantity: '20', unitCost: '900', lotCode: 'Y-1', expiryDate: day(15) }] })));
    expect((ok(await admin('GET', `/inventory/lots?productId=${py.id}`)) as any[])[0].onHand).toBe('20.000'); expect(ok(await admin('GET', `/suppliers/${sup.id}/ledger`)).balance).toBe('24210.00');
    expect((await admin('POST', `/purchase-receipts/${r.id}/annul`, { reason: 'x' })).status).toBe(400);
    ok(await admin('POST', `/purchase-receipts/${r.id}/annul`, { reason: 'Cargada por error' })); expect(await stock(py)).toBe(0); expect(ok(await admin('GET', `/suppliers/${sup.id}/ledger`)).balance).toBe('6210.00');
    expect((await admin('POST', `/purchase-receipts/${r.id}/annul`, { reason: 'Otra vez' })).status).toBe(409);
  });
  it('no se anula una compra cuya mercadería ya salió', async () => {
    const r = ok(await admin('POST', '/purchase-receipts', receipt({ docNumber: 'F-3', vatTotal: '0', lines: [{ productId: p1.id, quantity: '1', unitCost: '100', packSize: '10' }] })));
    ok(await admin('POST', '/inventory/adjustments', { warehouseId: w.id, productId: p1.id, delta: '-125', reason: 'Se perdió por una falla de frío' }));
    expect((await admin('POST', `/purchase-receipts/${r.id}/annul`, { reason: 'Quiero anularla' })).status).toBe(409);
  });
});

describe('Pagos a proveedores', () => {
  it('pago en efectivo sale de la caja; no se paga más de lo que se debe', async () => {
    expect((await admin('POST', '/supplier-payments', { supplierId: sup.id, amount: '1000', method: 'EFECTIVO' })).status).toBe(400);
    const s = ok(await admin('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '10000' }));
    const p = ok(await admin('POST', '/supplier-payments', { supplierId: sup.id, amount: '2000', method: 'EFECTIVO' }));
    expect(ok(await admin('GET', `/cash/sessions/${s.id}`)).cashMovements).toBe('-2000.00'); expect(ok(await admin('GET', `/suppliers/${sup.id}/ledger`)).balance).toBe('4310.00');
    expect((await admin('POST', '/supplier-payments', { supplierId: sup.id, amount: '999999', method: 'TRANSFERENCIA' })).status).toBe(409);
    ok(await admin('POST', `/supplier-payments/${p.id}/annul`, { reason: 'Pago duplicado' })); expect(ok(await admin('GET', `/suppliers/${sup.id}/ledger`)).balance).toBe('6310.00'); expect(ok(await admin('GET', `/cash/sessions/${s.id}`)).cashMovements).toBe('0.00');
  });
});
