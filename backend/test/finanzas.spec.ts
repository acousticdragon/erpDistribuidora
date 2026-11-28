import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>, tes: ReturnType<Ctx['call']>, cajero: ReturnType<Ctx['call']>;
let b: any, w: any, pos: any, reg: any, p1: any, cli: any, sup: any, bank: any, bank2: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const bal = async (acc: any) => (ok(await admin('GET', '/treasury/accounts')) as any[]).find((x) => x.id === acc.id).balance;
const custBal = async () => ok(await admin('GET', `/customers/${cli.id}/ledger`)).balance;
const supBal = async () => ok(await admin('GET', `/suppliers/${sup.id}/ledger`)).balance;
const tb = async () => ok(await admin('GET', '/accounting/trial-balance'));
const acct = async (code: string) => { const t = await tb(); const r = t.rows.find((x: any) => x.code === code); return r ? Number(r.debtor) - Number(r.creditor) : 0; };
beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' })); reg = ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
  ok(await admin('POST', '/users', { username: 'tes', fullName: 'Tesorero', password: 'clave-larga-123', roleIds: [R('Tesorero')], branchIds: [b.id] })); ok(await admin('POST', '/users', { username: 'cajero', fullName: 'Cajero', password: 'clave-larga-123', roleIds: [R('Cajero')], branchIds: [b.id] }));
  tes = c.call(await c.login('tes', 'clave-larga-123')); cajero = c.call(await c.login('cajero', 'clave-larga-123'));
  p1 = ok(await admin('POST', '/products', { code: 'P1', name: 'Papas', price: '1000', cost: '600' })); sup = ok(await admin('POST', '/suppliers', { name: 'Lácteos SA', paymentTermDays: 15 })); cli = ok(await admin('POST', '/customers', { tradeName: 'Kiosco Uno', cuit: '30712345698', creditLimit: '100000' }));
  ok(await admin('POST', '/purchase-receipts', { supplierId: sup.id, warehouseId: w.id, docType: 'FACTURA_A', docNumber: '0001-00000001', docDate: day(0), vatTotal: '1260', lines: [{ productId: p1.id, quantity: '100', unitCost: '600' }] })); // 60000 + 1260 IVA
});
afterAll(async () => { await c.app.close(); });

describe('Tesorería', () => {
  it('cuentas con saldo inicial; los movimientos son inmutables y se corrigen con reversas', async () => {
    bank = ok(await tes('POST', '/treasury/accounts', { name: 'Banco Galicia', bank: 'Galicia', openingBalance: '100000' })); bank2 = ok(await tes('POST', '/treasury/accounts', { name: 'Mercado Pago', kind: 'BILLETERA' }));
    expect(await bal(bank)).toBe('100000.00');
    const m = ok(await tes('POST', '/treasury/movements', { accountId: bank.id, direction: 'OUT', amount: '500', kind: 'GASTO_BANCARIO', concept: 'Comisión mensual' })); expect(await bal(bank)).toBe('99500.00');
    ok(await tes('POST', `/treasury/movements/${m.id}/reverse`, { reason: 'Se cobró de más' })); expect(await bal(bank)).toBe('100000.00');
    expect((await tes('POST', `/treasury/movements/${m.id}/reverse`, { reason: 'Otra vez' })).status).toBe(409);
    ok(await tes('POST', '/treasury/transfers', { fromId: bank.id, toId: bank2.id, amount: '10000' })); expect(await bal(bank)).toBe('90000.00'); expect(await bal(bank2)).toBe('10000.00');
    expect((await tes('POST', '/treasury/transfers', { fromId: bank.id, toId: bank.id, amount: '1' })).status).toBe(400);
    const movs = ok(await tes('GET', `/treasury/movements?accountId=${bank.id}`)) as any[]; ok(await tes('POST', '/treasury/reconcile', { ids: movs.map((x) => x.id), reconciled: true }));
    expect((await cajero('GET', '/treasury/accounts')).status).toBe(403);
  });
  it('cobro por transferencia entra al banco y la anulación lo revierte', async () => {
    const s = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: p1.id, quantity: '10' }] })); expect(s.total).toBe('10000.00');
    const p = ok(await admin('POST', '/payments', { customerId: cli.id, amount: '4000', method: 'TRANSFERENCIA', bankAccountId: bank.id })); expect(await bal(bank)).toBe('94000.00'); expect(await custBal()).toBe('6000.00');
    ok(await admin('POST', `/payments/${p.id}/annul`, { reason: 'Transferencia no llegó' })); expect(await bal(bank)).toBe('90000.00'); expect(await custBal()).toBe('10000.00');
  });
  it('cheque recibido: cartera → depósito → acreditación; el rechazado vuelve a endeudar al cliente', async () => {
    const ch = ok(await admin('POST', '/cheques/received', { customerId: cli.id, number: '1001', bank: 'Santander', amount: '3000', issueDate: day(0), dueDate: day(10) })); expect(ch.status).toBe('EN_CARTERA'); expect(await custBal()).toBe('7000.00');
    expect((await admin('POST', '/cheques/received', { customerId: cli.id, number: '1001', bank: 'Santander', amount: '3000', issueDate: day(0), dueDate: day(10) })).status).toBe(409);
    expect((await admin('POST', `/cheques/${ch.id}/accredit`)).status).toBe(409);
    ok(await admin('POST', `/cheques/${ch.id}/deposit`, { bankAccountId: bank.id })); ok(await admin('POST', `/cheques/${ch.id}/accredit`)); expect(await bal(bank)).toBe('93000.00');
    const bad = ok(await admin('POST', '/cheques/received', { customerId: cli.id, number: '1002', bank: 'Santander', amount: '1000', issueDate: day(0), dueDate: day(5) })); expect(await custBal()).toBe('6000.00');
    ok(await admin('POST', `/cheques/${bad.id}/reject`, { reason: 'Sin fondos' })); expect(await custBal()).toBe('7000.00'); expect((await admin('POST', `/cheques/${bad.id}/reject`, { reason: 'Sin fondos' })).status).toBe(409);
  });
  it('cheque endosado a un proveedor reduce la deuda; el cheque propio se debita del banco', async () => {
    const before = Number(await supBal()); expect(before).toBe(61260);
    const ch = ok(await admin('POST', '/cheques/received', { customerId: cli.id, number: '1003', bank: 'Nación', amount: '2000', issueDate: day(0), dueDate: day(20) })); ok(await admin('POST', `/cheques/${ch.id}/endorse`, { supplierId: sup.id })); expect(await supBal()).toBe('59260.00');
    const own = ok(await tes('POST', '/cheques/own', { supplierId: sup.id, number: '5001', bank: 'Galicia', amount: '9000', issueDate: day(0), dueDate: day(30) })); expect(await supBal()).toBe('50260.00');
    ok(await tes('POST', `/cheques/${own.id}/debit`, { bankAccountId: bank.id })); expect(await bal(bank)).toBe('84000.00');
    const own2 = ok(await tes('POST', '/cheques/own', { supplierId: sup.id, number: '5002', bank: 'Galicia', amount: '1000', issueDate: day(0), dueDate: day(30) })); ok(await tes('POST', `/cheques/${own2.id}/void`, { reason: 'Error de carga' })); expect(await supBal()).toBe('50260.00');
    expect((await tes('POST', '/cheques/own', { supplierId: sup.id, number: '5003', bank: 'Galicia', amount: '999999', issueDate: day(0), dueDate: day(30) })).status).toBe(409);
  });
  it('gastos: a pagar, pago en efectivo (caja) o por banco, y anulación', async () => {
    const cats = ok(await tes('GET', '/expense-categories')) as any[]; expect(cats.length).toBeGreaterThan(5); const alq = cats.find((x) => x.name === 'Alquiler');
    const e = ok(await tes('POST', '/expenses', { categoryId: alq.id, date: day(0), description: 'Alquiler depósito', net: '100000', vat: '21000', dueDate: day(5) })); expect(e.total).toBe('121000.00'); expect(e.status).toBe('A_PAGAR');
    expect((await tes('POST', `/expenses/${e.id}/pay`, { method: 'TRANSFERENCIA' })).status).toBe(400);
    ok(await tes('POST', `/expenses/${e.id}/pay`, { method: 'TRANSFERENCIA', bankAccountId: bank.id })); expect(await bal(bank)).toBe('-37000.00');
    ok(await tes('POST', `/expenses/${e.id}/annul`, { reason: 'Pagado dos veces' })); expect(await bal(bank)).toBe('84000.00');
    ok(await admin('POST', '/cash/sessions', { cashRegisterId: reg.id, openingAmount: '0' }));
    const g = ok(await admin('POST', '/expenses', { categoryId: cats.find((x) => x.name.startsWith('Combustible')).id, date: day(0), description: 'Nafta', net: '8000', payMethod: 'EFECTIVO' })); expect(ok(await admin('GET', '/cash/sessions/current')).cashMovements).toBe('-8000.00');
    expect((await tes('POST', `/expenses/${g.id}/pay`, { method: 'EFECTIVO' })).status).toBe(409);
  });
  it('proyección de caja con cobros y pagos esperados', async () => {
    const f = ok(await tes('GET', '/treasury/cash-flow?days=30')); expect(f.weeks.length).toBe(5); expect(f.openingBalance).toBe('94000.00'); expect(f.items.some((i: any) => i.source === 'PAGO_PROVEEDOR')).toBe(true); expect(f.items.some((i: any) => i.source === 'COBRO_CLIENTE')).toBe(true);
  });
});

describe('Contabilidad', () => {
  it('asienta automáticamente y el balance de sumas y saldos cuadra', async () => {
    const r = ok(await admin('POST', '/accounting/sync')); expect(r.posted).toBeGreaterThan(5);
    const t = await tb(); expect(t.balanced).toBe(true); expect(t.totalDebit).toBe(t.totalCredit);
    expect(await acct('1.2.01')).toBe(Number(await custBal())); // Deudores = saldo del cliente
    expect(await acct('2.1.01')).toBe(-50260); // Proveedores = deuda
    expect(await acct('1.3.01')).toBe(60000 - 6000); // mercadería: compra – costo de 10 u.
    expect(await acct('1.2.02')).toBe(1260); // IVA crédito
  });
  it('es idempotente: sincronizar de nuevo no asienta nada', async () => { const r = ok(await admin('POST', '/accounting/sync')); expect(r).toEqual({ posted: 0, adjusted: 0 }); });
  it('el IVA débito se reconoce recién al cargar el comprobante', async () => {
    expect(await acct('2.1.04')).toBe(0);
    const s = (ok(await admin('GET', '/sales?limit=50')) as any[]).find((x) => x.total === '10000.00');
    const v = ok(await admin('POST', '/fiscal-vouchers', { type: 'FACTURA_A', pointOfSale: '1', number: '1', issueDate: day(0), customerId: cli.id, total: '10000', links: [{ saleId: s.id, amount: '10000' }] }));
    expect(await acct('2.1.04')).toBe(-1735.54); const vat = ok(await admin('GET', `/accounting/vat-book?month=${day(0).slice(0, 7)}`));
    expect(vat.ivaDebito).toBe('1735.54'); expect(vat.ivaCredito).toBe('1260.00'); expect(vat.ventas[0].net).toBe('8264.46');
    ok(await admin('POST', `/fiscal-vouchers/${v.id}/void`, { reason: 'Cargado mal' })); expect(await acct('2.1.04')).toBe(0);
    expect(ok(await admin('GET', '/accounting/journal?sourceType=IVA_DF')).some((e: any) => e.description.startsWith('Ajuste:'))).toBe(true);
  });
  it('anular una venta genera un ajuste y todo sigue cuadrando', async () => {
    const s = ok(await admin('POST', '/sales', { pointOfSaleId: pos.id, customerId: cli.id, paymentTerm: 'CUENTA_CORRIENTE', lines: [{ productId: p1.id, quantity: '2' }] })); expect(await acct('1.2.01')).toBe(Number(await custBal())); const antes = Number(await custBal()); expect(await acct('1.2.01')).toBe(antes);
    ok(await admin('POST', `/sales/${s.id}/cancel`, { reason: 'Pedido duplicado' })); expect(await acct('1.2.01')).toBe(antes - 2000);
    expect((await tb()).balanced).toBe(true); expect(ok(await admin('POST', '/accounting/sync'))).toEqual({ posted: 0, adjusted: 0 });
  });
  it('estado de resultados y balance general', async () => {
    const is = ok(await admin('GET', `/accounting/income-statement?from=${day(-1)}&to=${day(1)}`)); expect(is.sales).toBe('10000.00'); expect(is.cmv).toBe('6000.00'); expect(is.grossProfit).toBe('4000.00'); expect(is.expenses.G_COMERCIALIZACION).toBe('8000.00');
    const bs = ok(await admin('GET', '/accounting/balance-sheet')); expect(bs.balanced).toBe(true); expect(Number(bs.assets)).toBeGreaterThan(0);
    expect(bs.equityAccounts.find((x: any) => x.code === '3.1.01').amount).toBe('100000.00');
  });
  it('asiento manual: debe cuadrar; los automáticos no se revierten a mano', async () => {
    const accs = ok(await admin('GET', '/accounting/accounts')) as any[]; const id = (code: string) => accs.find((x) => x.code === code).id;
    expect((await admin('POST', '/accounting/entries', { date: day(0), description: 'Mal', lines: [{ accountId: id('1.1.01'), debit: '100' }, { accountId: id('4.2.01'), credit: '90' }] })).status).toBe(400);
    expect((await admin('POST', '/accounting/entries', { date: day(0), description: 'Cuenta madre', lines: [{ accountId: id('1.1'), debit: '100' }, { accountId: id('4.2.01'), credit: '100' }] })).status).toBe(400);
    const e = ok(await admin('POST', '/accounting/entries', { date: day(0), description: 'Aporte de capital', lines: [{ accountId: id('1.1.02'), debit: '500' }, { accountId: id('3.1.01'), credit: '500' }] }));
    ok(await admin('POST', `/accounting/entries/${e.id}/reverse`, { reason: 'Se asentó mal' })); expect((await admin('POST', `/accounting/entries/${e.id}/reverse`, { reason: 'Otra vez' })).status).toBe(409);
    const auto = (ok(await admin('GET', '/accounting/journal?sourceType=VENTA')) as any[])[0]; expect((await admin('POST', `/accounting/entries/${auto.id}/reverse`, { reason: 'No se puede' })).status).toBe(400);
    const mayor = ok(await admin('GET', `/accounting/ledger/${id('1.2.01')}`)); expect(mayor.closing).toBe(await custBal());
  });
  it('permisos: el cajero no ve la contabilidad', async () => { expect((await cajero('GET', '/accounting/trial-balance')).status).toBe(403); });
});
