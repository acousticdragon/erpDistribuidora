import { boot } from './harness';
import request from 'supertest';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let token = ''; let admin: ReturnType<Ctx['call']>;
beforeAll(async () => { c = await boot(); token = await c.login('admin', 'una-clave-larga-123'); admin = c.call(token); });
afterAll(async () => { await c.app.close(); });
const post = (path: string, body: any, key?: string) => { let r = request(c.http).post(`/api${path}`).set('Authorization', `Bearer ${token}`); if (key) r = r.set('Idempotency-Key', key); return r.send(body); };

describe('Sincronización entre dispositivos', () => {
  it('reintentar la misma operación con la misma clave no la duplica y devuelve lo ya hecho', async () => {
    const k = 'clave-prueba-0001'; const a = await post('/customers', { tradeName: 'Cliente offline' }, k); expect(a.status).toBe(201);
    const b = await post('/customers', { tradeName: 'Cliente offline' }, k); expect(b.status).toBe(201); expect(b.body.id).toBe(a.body.id); expect(b.headers['idempotent-replay']).toBe('true');
    const list = (await admin('GET', '/customers')).body as any[]; expect(list.filter((x) => x.tradeName === 'Cliente offline')).toHaveLength(1);
    const d = await post('/customers', { tradeName: 'Cliente offline' }, 'otra-clave-00002'); expect(d.body.id).not.toBe(a.body.id); // otra clave = otra operación
  });
  it('cada cambio sube el contador que usan los dispositivos para actualizarse', async () => {
    const r0 = (await admin('GET', '/sync/rev')).body.rev; await post('/customers', { tradeName: 'Otro cliente' }, 'clave-prueba-0003');
    const r1 = (await admin('GET', '/sync/rev')).body.rev; expect(r1).toBeGreaterThan(r0);
    await admin('GET', '/customers'); expect((await admin('GET', '/sync/rev')).body.rev).toBe(r1); // leer no cambia nada
  });
  it('la clave es de cada usuario: otro usuario con la misma clave hace su propia operación', async () => {
    const roles = (await admin('GET', '/users/roles')).body as any[]; const br = (await admin('POST', '/org/branches', { code: 'Z', name: 'Zona' })); if (br.status !== 201 && br.status !== 200) throw new Error(JSON.stringify(br.body));
    const cu = await admin('POST', '/users', { username: 'otro', fullName: 'Otro', password: 'clave-larga-123', roleIds: [roles.find((r) => r.name === 'Gerente').id], branchIds: [br.body.id] });
    if (cu.status !== 201) throw new Error(JSON.stringify(cu.body)); const t2 = await c.login('otro', 'clave-larga-123'); const x = await request(c.http).post('/api/customers').set('Authorization', `Bearer ${t2}`).set('Idempotency-Key', 'clave-prueba-0001').send({ tradeName: 'De otro usuario' });
    expect(x.status).toBe(201); expect(x.headers['idempotent-replay']).toBeUndefined();
  });
  it('el código del cliente lo pone siempre el sistema, aunque lleguen varias altas a la vez o se mande uno a mano', async () => {
    const rs = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((n, i) => post('/customers', { tradeName: 'Simultáneo ' + n, code: 'C0001' }, 'clave-simul-000' + i)));
    rs.forEach((r) => expect(r.status).toBe(201)); const codes = rs.map((r) => r.body.code); expect(new Set(codes).size).toBe(5); codes.forEach((c) => expect(c).toMatch(/^C\d{4}$/));
  });
});
