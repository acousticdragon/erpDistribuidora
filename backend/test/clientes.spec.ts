import { boot } from './harness';
import { validCuit } from '../src/accounts/accounts.module';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>, prev: ReturnType<Ctx['call']>, cajero: ReturnType<Ctx['call']>;
let b: any, reg: any, p1: any, cli: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' }));
  const w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' })); const pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' }));
  reg = ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
  ok(await admin('POST', '/users', { username: 'prev', fullName: 'Prev', password: 'clave-larga-123', roleIds: [R('Preventista')], branchIds: [b.id] }));
  ok(await admin('POST', '/users', { username: 'cajero', fullName: 'Cajero', password: 'clave-larga-123', roleIds: [R('Cajero')], branchIds: [b.id] }));
  prev = c.call(await c.login('prev', 'clave-larga-123')); cajero = c.call(await c.login('cajero', 'clave-larga-123'));
});
afterAll(async () => { await c.app.close(); });

describe('Clientes', () => {
  it('valida el CUIT (dígito verificador) y no permite duplicados', async () => {
    expect(validCuit('30-71234569-8')).toBe(true); expect(validCuit('30-71234569-9')).toBe(false);
    expect((await admin('POST', '/customers', { tradeName: 'Mal', cuit: '30-71234569-9' })).status).toBe(400);
    cli = ok(await admin('POST', '/customers', { tradeName: 'Kiosco Uno', cuit: '30712345698', creditLimit: '1000' }));
    expect(cli.cuit).toBe('30-71234569-8'); expect(cli.kind).toBe('NORMAL'); expect(cli.code).toBe('C0001');
    expect((await admin('POST', '/customers', { tradeName: 'Otro', cuit: '30-71234569-8' })).status).toBe(409);
  });
  it('cliente provisorio sin CUIT, y se completa después', async () => {
    const p = ok(await admin('POST', '/customers', { tradeName: 'Local nuevo' })); expect(p.kind).toBe('PROVISORIO');
    expect((await admin('POST', '/customers', { tradeName: 'X', kind: 'NORMAL' })).status).toBe(400);
    const done = ok(await admin('PATCH', `/customers/${p.id}`, { cuit: '20-12345678-6' })); expect(done.kind).toBe('NORMAL');
  });
  it('el preventista ve solo su cartera y no puede fijar crédito', async () => {
    const mine = ok(await prev('POST', '/customers', { tradeName: 'De la calle' })); expect(mine.salespersonId).toBeTruthy();
    expect((await prev('POST', '/customers', { tradeName: 'Con crédito', creditLimit: '5000' })).status).toBe(400);
    const list = ok(await prev('GET', '/customers')) as any[]; expect(list.map((x) => x.tradeName)).toEqual(['De la calle']);
    expect((await prev('GET', `/customers/${cli.id}`)).status).toBe(404);
  });
  it('cambios de crédito se auditan; no se desactiva a un cliente con saldo', async () => {
    ok(await admin('PATCH', `/customers/${cli.id}`, { creditLimit: '2000' }));
    expect(ok(await admin('GET', `/audit?entity=customer&entityId=${cli.id}&action=CLIENTE_CREDITO`))).toHaveLength(1);
    ok(await admin('POST', `/customers/${cli.id}/adjustments`, { amount: '300', reason: 'Saldo inicial migrado' }));
    expect((await admin('PATCH', `/customers/${cli.id}`, { active: false })).status).toBe(409);
  });
});

describe('Cuenta corriente y cobros', () => {
  it('el saldo sale del libro: ajuste + cobros; cobro en efectivo exige caja abierta', async () => {
    expect((await cajero('POST', '/payments', { customerId: cli.id, amount: '100', method: 'EFECTIVO' })).status).toBe(400);
    const s = ok(await cajero('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '1000' }));
    const p = ok(await cajero('POST', '/payments', { customerId: cli.id, amount: '100', method: 'EFECTIVO', clientRequestId: 'cobro-0001' }));
    expect(ok(await cajero('POST', '/payments', { customerId: cli.id, amount: '100', method: 'EFECTIVO', clientRequestId: 'cobro-0001' })).id).toBe(p.id); // idempotente
    ok(await admin('POST', '/payments', { customerId: cli.id, amount: '50', method: 'TRANSFERENCIA' }));
    const l = ok(await admin('GET', `/customers/${cli.id}/ledger`)); expect(l.balance).toBe('150.00'); expect(l.rows[0].runningBalance).toBe('150.00');
    expect(ok(await cajero('GET', `/cash/sessions/${s.id}`)).cashMovements).toBe('100.00');
  });
  it('cierre de caja: diferencia obliga a justificar', async () => {
    const cur = ok(await cajero('GET', '/cash/sessions/current')); expect(cur.cashMovements).toBe('100.00');
    expect((await cajero('POST', `/cash/sessions/${cur.id}/close`, { countedAmount: '1000' })).status).toBe(400);
    const closed = ok(await cajero('POST', `/cash/sessions/${cur.id}/close`, { countedAmount: '1090', note: 'Faltaron $10 de vuelto' })); expect(closed.difference).toBe('-10.00');
    expect((await cajero('POST', `/cash/sessions/${cur.id}/close`, { countedAmount: '1090' })).status).toBe(409);
  });
  it('anular un cobro devuelve la deuda y saca el dinero de la caja', async () => {
    const pays = ok(await admin('GET', `/payments?customerId=${cli.id}`)) as any[]; const cash = pays.find((p) => p.method === 'EFECTIVO');
    expect((await cajero('POST', `/payments/${cash.id}/annul`, { reason: 'Error de carga' })).status).toBe(403); // el cajero no puede anular
    expect((await admin('POST', `/payments/${cash.id}/annul`, { reason: 'Error de carga' })).status).toBe(400); // sin caja abierta no hay de dónde sacar el dinero
    const s = ok(await admin('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '0' }));
    ok(await admin('POST', `/payments/${cash.id}/annul`, { reason: 'Error de carga' }));
    expect(ok(await admin('GET', `/cash/sessions/${s.id}`)).cashMovements).toBe('-100.00'); expect(ok(await admin('GET', `/customers/${cli.id}/ledger`)).balance).toBe('250.00');
    expect((await admin('POST', `/payments/${cash.id}/annul`, { reason: 'Otra vez' })).status).toBe(409);
  });
});

describe('Proveedores y listas de precios', () => {
  it('proveedor con CUIT válido y sin duplicados', async () => {
    ok(await admin('POST', '/suppliers', { name: 'Lácteos SA', cuit: '30-71234569-8', paymentTermDays: 15 }));
    expect((await admin('POST', '/suppliers', { name: 'Dup', cuit: '30712345698' })).status).toBe(409);
    expect((await admin('POST', '/suppliers', { name: 'Mal', cuit: '1' })).status).toBe(400);
  });
  it('lista de precios: reemplaza el precio general del cliente asignado', async () => {
    p1 = ok(await admin('POST', '/products', { code: 'P1', name: 'Papas', price: '1000' }));
    const l = ok(await admin('POST', '/price-lists', { name: 'Mayorista' }));
    ok(await admin('PUT', `/price-lists/${l.id}/items`, { items: [{ productId: p1.id, price: '800' }] }));
    expect(ok(await admin('GET', `/price-lists/${l.id}/items`))[0].price).toBe('800.0000');
    expect((await admin('PUT', `/price-lists/${l.id}/items`, { items: [{ productId: '00000000-0000-4000-8000-000000000000', price: '1' }] })).status).toBe(400);
    ok(await admin('PATCH', `/customers/${cli.id}`, { priceListId: l.id })); expect(ok(await admin('GET', `/customers/${cli.id}`)).priceListId).toBe(l.id);
  });
});
