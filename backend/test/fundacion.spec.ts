import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>;
const ok = (r: { status: number; body: any }, s = 200) => { if (r.status !== s) throw new Error(`esperaba ${s}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
beforeAll(async () => { c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123')); });
afterAll(async () => { await c.app.close(); });

describe('Fundación', () => {
  it('rechaza sin sesión y con credenciales malas', async () => {
    expect((await c.call()('GET', '/auth/me')).status).toBe(401);
    expect((await c.call()('POST', '/auth/login', { username: 'admin', password: 'mala' })).status).toBe(401);
  });
  it('me devuelve los permisos del administrador', async () => { const me = ok(await admin('GET', '/auth/me')); expect(me.permissions).toContain('usuarios.gestionar'); });
  it('estructura organizacional con validaciones', async () => {
    const b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central', isHeadquarters: true }), 201);
    expect((await admin('POST', '/org/branches', { code: 'A', name: 'Otra' })).status).toBe(409);
    const w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }), 201);
    const b2 = ok(await admin('POST', '/org/branches', { code: 'B', name: 'Dos' }), 201);
    const w2 = ok(await admin('POST', '/org/warehouses', { branchId: b2.id, code: 'D1', name: 'Depósito 2' }), 201);
    expect((await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w2.id, code: 'PV1', name: 'x' })).status).toBe(400);
    const pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador', fiscalNumber: 1 }), 201);
    ok(await admin('POST', '/org/cash-registers', { pointOfSaleId: pos.id, code: 'C1', name: 'Caja 1' }), 201);
    expect(ok(await admin('GET', '/org/cash-registers'))).toHaveLength(1);
  });
  it('usuarios: roles limitan el acceso, bloqueo por intentos y cambio inmediato de rol', async () => {
    const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
    expect((await admin('POST', '/users', { username: 'x', fullName: 'X', password: 'corta', roleIds: [R('Cajero')] })).status).toBe(400);
    const u = ok(await admin('POST', '/users', { username: 'Cajero1', fullName: 'Cajero Uno', password: 'clave-larga-123', roleIds: [R('Cajero')] }), 201);
    const cj = c.call(await c.login('cajero1', 'clave-larga-123'));
    expect((await cj('GET', '/users')).status).toBe(403); expect((await cj('POST', '/org/branches', { code: 'Z', name: 'zz' })).status).toBe(403);
    ok(await admin('PATCH', `/users/${u.id}`, { roleIds: [R('Auditor')] })); expect((await cj('GET', '/users')).status).toBe(200);
    for (let i = 0; i < 5; i++) await c.call()('POST', '/auth/login', { username: 'cajero1', password: 'mala' });
    expect((await c.call()('POST', '/auth/login', { username: 'cajero1', password: 'clave-larga-123' })).status).toBe(401);
    expect((await admin('PATCH', `/users/${u.id}`, { password: 'otra-clave-larga-1' })).status).toBe(200);
    expect(await c.login('cajero1', 'otra-clave-larga-1')).toBeTruthy();
  });
  it('un usuario desactivado pierde el acceso al instante y la auditoría registra los cambios', async () => {
    const roles = ok(await admin('GET', '/users/roles')) as any[];
    const u = ok(await admin('POST', '/users', { username: 'temp', fullName: 'Temp', password: 'clave-larga-123', roleIds: [roles[0].id] }), 201);
    const t = c.call(await c.login('temp', 'clave-larga-123')); expect((await t('GET', '/auth/me')).status).toBe(200);
    ok(await admin('PATCH', `/users/${u.id}`, { active: false })); expect((await t('GET', '/auth/me')).status).toBe(401);
    expect(ok(await admin('GET', `/audit?entity=user&entityId=${u.id}`)).length).toBeGreaterThanOrEqual(2);
  });
});
