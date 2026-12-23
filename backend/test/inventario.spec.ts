import { boot } from './harness';
import { ean13Check } from '../src/scale/scale.module';
import { InventoryService } from '../src/inventory/inventory.module';
import { DB } from '../src/db/db';
import { syncNewPermissions } from '../src/db/sync-permissions';
import { permissions, rolePermissions, roles, userRoles } from '../src/db/schema';
import { eq } from 'drizzle-orm';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>, encargado: ReturnType<Ctx['call']>;
let b: any, w1: any, w2: any, ham: any, soda: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const stock = async (wh: any, p: any) => Number((ok(await admin('GET', `/inventory/stock?warehouseId=${wh.id}&productId=${p.id}`)) as any[])[0]?.onHand ?? 0);
const mkEan = (plu: number, grams: number) => { const d = `2${String(plu).padStart(6, '0')}${String(grams).padStart(5, '0')}`; return d + ean13Check(d); };

beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' }), 201);
  w1 = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito 1' }), 201); w2 = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D2', name: 'Depósito 2' }), 201);
  const roles = ok(await admin('GET', '/users/roles')) as any[];
  ok(await admin('POST', '/users', { username: 'enc', fullName: 'Encargado', password: 'clave-larga-123', roleIds: [roles.find((r) => r.name === 'Encargado de depósito').id], branchIds: [b.id] }), 201);
  encargado = c.call(await c.login('enc', 'clave-larga-123'));
});
afterAll(async () => { await c.app.close(); });

describe('Productos', () => {
  it('alta con validaciones, costo oculto sin permiso y precio auditado', async () => {
    ham = ok(await admin('POST', '/products', { code: 'F1', name: 'Jamón', price: '1000', cost: '700', soldByWeight: true, tracksLots: true, storage: 'REFRIGERADO', scalePlu: 7, shelfLifeDays: 30 }), 201);
    soda = ok(await admin('POST', '/products', { code: 'B1', name: 'Gaseosa', price: '500', cost: '300', barcode: '7790001112223' }), 201);
    expect((await admin('POST', '/products', { code: 'F1', name: 'Dup', price: '1' })).status).toBe(409);
    expect((await admin('POST', '/products', { code: 'X', name: 'Sin peso', price: '1', scalePlu: 9 })).status).toBe(400);
    expect((await admin('POST', '/products', { code: 'Y', name: 'Mismo PLU', price: '1', soldByWeight: true, scalePlu: 7 })).status).toBe(409);
    expect((ok(await encargado('GET', '/products')) as any[])[0].cost).toBeUndefined(); expect((ok(await admin('GET', '/products')) as any[])[0].cost).toBeDefined();
    ok(await admin('PATCH', `/products/${soda.id}`, { price: '550' }));
    expect(ok(await admin('GET', `/audit?entity=product&entityId=${soda.id}&action=PRODUCTO_PRECIO`))).toHaveLength(1);
  });
  it('lookup por código de barras, interno y etiqueta de balanza', async () => {
    expect(ok(await admin('GET', '/products/lookup?code=7790001112223')).product.name).toBe('Gaseosa');
    expect(ok(await admin('GET', '/products/lookup?code=F1')).product.name).toBe('Jamón');
    const r = ok(await admin('GET', `/products/lookup?code=${mkEan(7, 1250)}`)); expect(r.product.name).toBe('Jamón'); expect(r.weightKg).toBe('1.250');
    expect((await admin('GET', '/products/lookup?code=9999999999999')).status).toBe(404);
  });
  it('exporta los PLU para la balanza', async () => {
    const csv = await (await import('supertest')).default(c.http).get('/api/scale/export').set('Authorization', `Bearer ${await c.login('admin', 'una-clave-larga-123')}`); expect(csv.text).toContain('7;Jamón;1000.00;30');
    const parsed = ok(await admin('GET', `/scale/parse?code=${mkEan(7, 500)}`)); expect(parsed.total).toBe('500.00');
    expect((await admin('GET', '/scale/parse?code=2000007005009')).status).toBe(400); // verificador inválido
  });
});

describe('Stock, lotes y FEFO', () => {
  it('un producto por lote exige lote y vencimiento', async () => {
    expect((await admin('POST', '/inventory/receipts', { warehouseId: w1.id, productId: ham.id, quantity: '10' })).status).toBe(400);
    expect((await admin('POST', '/inventory/receipts', { warehouseId: w1.id, productId: ham.id, quantity: '10', lotCode: 'L1' })).status).toBe(400);
    ok(await admin('POST', '/inventory/receipts', { warehouseId: w1.id, productId: ham.id, quantity: '10', lotCode: 'L-TARDE', expiryDate: day(20) }), 201);
    ok(await admin('POST', '/inventory/receipts', { warehouseId: w1.id, productId: ham.id, quantity: '5', lotCode: 'L-PRONTO', expiryDate: day(5) }), 201);
    expect((await admin('POST', '/inventory/receipts', { warehouseId: w1.id, productId: ham.id, quantity: '1', lotCode: 'L-PRONTO', expiryDate: day(9) })).status).toBe(400);
    ok(await admin('POST', '/inventory/receipts', { warehouseId: w1.id, productId: soda.id, quantity: '100' }), 201);
    expect(await stock(w1, ham)).toBe(15);
  });
  it('FEFO: sale primero el lote que vence antes y se salta el bloqueado y el vencido', async () => {
    const svc = c.app.get(InventoryService); const [co] = await c.db.query.companies.findMany(); const [u] = await c.db.query.users.findMany();
    const ctx = { companyId: co.id, userId: u.id };
    ok(await admin('POST', '/inventory/receipts', { warehouseId: w1.id, productId: ham.id, quantity: '3', lotCode: 'L-VENCIDO', expiryDate: day(-1) }), 201);
    const lotsList = ok(await admin('GET', `/inventory/lots?productId=${ham.id}`)) as any[]; const pronto = lotsList.find((l) => l.lotCode === 'L-PRONTO');
    const t = await svc.consume(c.db, ctx, { warehouseId: w1.id, productId: ham.id, quantity: '7', referenceType: 't', referenceId: '1' });
    expect(t.map((x) => x.quantity)).toEqual(['5.000', '2.000']); expect(t[0].lotId).toBe(pronto.id);
    ok(await admin('POST', `/inventory/lots/${lotsList.find((l) => l.lotCode === 'L-TARDE').id}/status`, { status: 'BLOQUEADO', reason: 'Control de calidad' }));
    await expect(svc.consume(c.db, ctx, { warehouseId: w1.id, productId: ham.id, quantity: '1', referenceType: 't', referenceId: '2' })).rejects.toThrow(/lotes vendibles/);
    expect(await stock(w1, ham)).toBe(11);
  });
  it('baja de lote vencido descuenta el saldo y queda registrada', async () => {
    const venc = (ok(await admin('GET', `/inventory/lots?productId=${ham.id}`)) as any[]).find((l) => l.lotCode === 'L-VENCIDO');
    expect((await admin('POST', `/inventory/lots/${venc.id}/status`, { status: 'BAJA', reason: 'x' })).status).toBe(400);
    ok(await admin('POST', `/inventory/lots/${venc.id}/status`, { status: 'BAJA', reason: 'Vencido, se descarta' }));
    expect(await stock(w1, ham)).toBe(8);
    expect((ok(await admin('GET', `/inventory/movements?productId=${ham.id}`)) as any[]).some((m) => m.kind === 'BAJA_LOTE')).toBe(true);
  });
  it('ajustes con motivo, sin dejar negativos; transferencias entre depósitos', async () => {
    expect((await admin('POST', '/inventory/adjustments', { warehouseId: w1.id, productId: soda.id, delta: '-5' })).status).toBe(400);
    ok(await admin('POST', '/inventory/adjustments', { warehouseId: w1.id, productId: soda.id, delta: '-5', reason: 'Botellas rotas' })); expect(await stock(w1, soda)).toBe(95);
    expect((await admin('POST', '/inventory/adjustments', { warehouseId: w1.id, productId: soda.id, delta: '-500', reason: 'Demasiado' })).status).toBe(409); expect(await stock(w1, soda)).toBe(95);
    ok(await admin('POST', '/inventory/transfers', { fromWarehouseId: w1.id, toWarehouseId: w2.id, productId: soda.id, quantity: '30' }));
    expect(await stock(w1, soda)).toBe(65); expect(await stock(w2, soda)).toBe(30);
    expect((await admin('POST', '/inventory/transfers', { fromWarehouseId: w1.id, toWarehouseId: w1.id, productId: soda.id, quantity: '1' })).status).toBe(400);
  });
  it('el encargado de depósito no puede ajustar fuera de su sucursal ni sin permiso del rol', async () => {
    const b2 = ok(await admin('POST', '/org/branches', { code: 'B', name: 'Otra' }), 201); const wx = ok(await admin('POST', '/org/warehouses', { branchId: b2.id, code: 'D1', name: 'Ajeno' }), 201);
    expect((await encargado('POST', '/inventory/receipts', { warehouseId: wx.id, productId: soda.id, quantity: '1' })).status).toBe(403);
    expect((ok(await encargado('GET', '/inventory/stock')) as any[]).every((r) => r.warehouseId !== wx.id)).toBe(true);
  });
  it('toma de inventario: ajusta solo las diferencias, rechaza lotes y negativos, y queda en el historial', async () => {
    const antes = await stock(w1, soda);
    const r = ok(await admin('POST', '/inventory/counts', { warehouseId: w1.id, reason: 'mensual', lines: [{ productId: soda.id, counted: String(antes - 4) }] })) as any;
    expect(r.adjusted).toBe(1); expect(await stock(w1, soda)).toBe(antes - 4);
    const igual = ok(await admin('POST', '/inventory/counts', { warehouseId: w1.id, lines: [{ productId: soda.id, counted: String(antes - 4) }] })) as any; expect(igual.adjusted).toBe(0);
    expect((ok(await admin('GET', `/inventory/movements?productId=${soda.id}`)) as any[]).some((m) => m.kind === 'AJUSTE' && String(m.reason).startsWith('Toma de inventario: mensual'))).toBe(true);
    expect((await admin('POST', '/inventory/counts', { warehouseId: w1.id, lines: [{ productId: ham.id, counted: '1' }] })).status).toBe(400);
    expect((await admin('POST', '/inventory/counts', { warehouseId: w1.id, lines: [{ productId: soda.id, counted: '-1' }] })).status).toBe(400); expect(await stock(w1, soda)).toBe(antes - 4);
    expect((await admin('POST', '/inventory/counts', { warehouseId: w1.id, lines: [] })).status).toBe(400);
  });
  it('actualización masiva de precios: vista previa sin tocar, redondeo, aplicar y validaciones', async () => {
    const antes = Number((ok(await admin('GET', '/products')) as any[]).find((x) => x.id === soda.id).price);
    const v = ok(await admin('POST', '/products/bulk-price', { percent: 10, round: 10, preview: true }), 201) as any;
    expect(v.applied).toBe(false); expect(v.count).toBeGreaterThan(0);
    expect(Number((ok(await admin('GET', '/products')) as any[]).find((x) => x.id === soda.id).price)).toBe(antes);
    const ch = v.changes.find((x: any) => x.id === soda.id); expect(Number(ch.after) % 10).toBe(0); expect(Math.abs(Number(ch.after) - antes * 1.1)).toBeLessThanOrEqual(5);
    const r = ok(await admin('POST', '/products/bulk-price', { percent: 10, round: 10 }), 201) as any; expect(r.applied).toBe(true);
    expect(Number((ok(await admin('GET', '/products')) as any[]).find((x) => x.id === soda.id).price)).toBe(Number(ch.after));
    expect((await admin('POST', '/products/bulk-price', { percent: 0 })).status).toBe(400);
    expect((await admin('POST', '/products/bulk-price', { percent: 900 })).status).toBe(400);
    expect((ok(await admin('GET', '/audit?action=PRECIOS_MASIVOS')) as any[]).length).toBeGreaterThan(0);
  });
  it('cambiar precios y costos exige permiso propio: el depósito no puede; existe el rol Administrativo', async () => {
    expect((await encargado('POST', '/products/bulk-price', { percent: 5, preview: true })).status).toBe(403);
    expect((await encargado('PATCH', `/products/${soda.id}`, { price: '9999' })).status).toBe(403);
    const roles = ok(await admin('GET', '/users/roles')) as any[]; const adm = roles.find((r) => r.name === 'Administrativo'); expect(adm).toBeTruthy();
    ok(await admin('POST', '/users', { username: 'administ', fullName: 'Administrativo', password: 'clave-larga-123', roleIds: [adm.id], branchIds: [b.id] }), 201);
    const ad = c.call(await c.login('administ', 'clave-larga-123'));
    expect((await ad('POST', '/products/bulk-price', { percent: 5, preview: true })).status).toBe(201);
    expect((await ad('PATCH', `/products/${soda.id}`, { price: '5000' })).status).toBe(200);
    const visto = ok(await encargado('GET', '/products')) as any[]; expect(visto.every((x) => x.cost === undefined)).toBe(true);
  });
  it('al actualizar un sistema ya instalado se crean el permiso nuevo y el rol Administrativo, y lo heredan los jefes', async () => {
    const db: any = c.app.get(DB);
    const [pm] = await db.select().from(permissions).where(eq(permissions.code, 'productos.cambiar_precios'));
    await db.delete(rolePermissions).where(eq(rolePermissions.permissionId, pm.id)); await db.delete(permissions).where(eq(permissions.id, pm.id));
    const [ro] = await db.select().from(roles).where(eq(roles.name, 'Administrativo')); await db.delete(userRoles).where(eq(userRoles.roleId, ro.id)); await db.delete(roles).where(eq(roles.id, ro.id));
    expect((ok(await admin('GET', '/users/roles')) as any[]).some((r) => r.name === 'Administrativo')).toBe(false);
    await syncNewPermissions(db);
    const rs = ok(await admin('GET', '/users/roles')) as any[]; expect(rs.some((r) => r.name === 'Administrativo')).toBe(true);
    const [pm2] = await db.select().from(permissions).where(eq(permissions.code, 'productos.cambiar_precios')); expect(pm2).toBeTruthy();
    const dado = await db.select().from(rolePermissions).where(eq(rolePermissions.permissionId, pm2.id)); expect(dado.length).toBeGreaterThanOrEqual(3);
  });
});
