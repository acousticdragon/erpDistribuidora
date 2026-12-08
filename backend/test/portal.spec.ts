import { boot } from './harness';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>;
let pos: any, w: any, p1: any, py: any, pw: any, pz: any, cli: any, otro: any, drv: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const PASS = 'clave-portal-123';
const portalLogin = async (username: string, password = PASS) => { const r = await c.call()('POST', '/portal/auth/login', { username, password }); return r; };
let owner: ReturnType<Ctx['call']>, buyer: ReturnType<Ctx['call']>, outsider: ReturnType<Ctx['call']>;

beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  const b = ok(await admin('POST', '/org/branches', { code: 'A', name: 'Central' })); w = ok(await admin('POST', '/org/warehouses', { branchId: b.id, code: 'D1', name: 'Depósito' }));
  pos = ok(await admin('POST', '/org/points-of-sale', { branchId: b.id, warehouseId: w.id, code: 'PV1', name: 'Mostrador' }));
  p1 = ok(await admin('POST', '/products', { code: 'P1', name: 'Papas', price: '1000', cost: '600', brand: 'Campo', presentation: 'Bolsa 1 kg' }));
  py = ok(await admin('POST', '/products', { code: 'Y1', name: 'Yogur', price: '2000', cost: '1200' }));
  pw = ok(await admin('POST', '/products', { code: 'Q1', name: 'Queso', price: '10000', cost: '6000', soldByWeight: true, scalePlu: 12 }));
  pz = ok(await admin('POST', '/products', { code: 'Z1', name: 'Sin stock', price: '500', cost: '300' }));
  for (const [p, q] of [[p1, '100'], [py, '10'], [pw, '20']] as any) ok(await admin('POST', '/inventory/receipts', { warehouseId: w.id, productId: p.id, quantity: q }));
  cli = ok(await admin('POST', '/customers', { tradeName: 'Kiosco Uno', cuit: '30712345698', creditLimit: '50000', paymentTermDays: 7, whatsapp: '1155550000', visitDays: ['LUN', 'JUE'], visitWindow: '9 a 11' }));
  otro = ok(await admin('POST', '/customers', { tradeName: 'Otro comercio', cuit: '20123456786' }));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; const R = (n: string) => roles.find((r) => r.name === n).id;
  ok(await admin('POST', '/users', { username: 'chofer', fullName: 'Carlos Chofer', password: 'clave-larga-123', roleIds: [R('Chofer')], branchIds: [b.id] })); drv = 1;
});
afterAll(async () => { await c.app.close(); });

describe('Portal: alta y acceso', () => {
  it('un CUIT desconocido recibe la misma respuesta genérica y no crea nada', async () => {
    const r = ok(await c.call()('POST', '/portal/auth/register', { cuit: '33693450239', username: 'fantasma', fullName: 'Persona X', password: PASS }));
    const r2 = ok(await c.call()('POST', '/portal/auth/register', { cuit: '33693450239', username: 'fantasma2', fullName: 'Persona X', password: PASS }));
    expect(r2.message).toBe(r.message ?? r2.message);
  });
  it('registro con CUIT del cliente queda pendiente hasta que la distribuidora lo valida', async () => {
    ok(await c.call()('POST', '/portal/auth/register', { cuit: '30712345698', username: 'dueno1', fullName: 'Dueña Kiosco', password: PASS }));
    expect((await portalLogin('dueno1')).status).toBe(401);
    const pend = ok(await admin('GET', '/portal/admin/users?status=PENDIENTE')) as any[]; const u = pend.find((x) => x.username === 'dueno1'); expect(u.customer).toBe('Kiosco Uno');
    ok(await admin('POST', `/portal/admin/users/${u.id}/approve`)); const l = ok(await portalLogin('dueno1')); owner = c.call(l.token);
    expect((await admin('POST', `/portal/admin/users/${u.id}/approve`)).status).toBe(409);
  });
  it('contraseña corta o usuario duplicado se rechazan; clave incorrecta no entra', async () => {
    expect((await c.call()('POST', '/portal/auth/register', { cuit: '30712345698', username: 'corto1', fullName: 'Persona X', password: 'corta' })).status).toBe(400);
    expect((await c.call()('POST', '/portal/auth/register', { cuit: '30712345698', username: 'dueno1', fullName: 'Persona X', password: PASS })).status).toBe(409);
    expect((await portalLogin('dueno1', 'incorrecta-123')).status).toBe(401);
  });
  it('con código de invitación el alta es inmediata, y el código sirve una sola vez', async () => {
    const inv = ok(await admin('POST', '/portal/admin/invites', { customerId: otro.id }));
    expect((await c.call()('POST', '/portal/auth/register', { cuit: '20123456786', inviteCode: 'CODIGOMALO', username: 'otro1', fullName: 'Otro', password: PASS })).status).toBe(400);
    const r = ok(await c.call()('POST', '/portal/auth/register', { cuit: '20123456786', inviteCode: inv.code, username: 'otro1', fullName: 'Otro', password: PASS })); expect(r.active).toBe(true);
    outsider = c.call(ok(await portalLogin('otro1')).token);
    expect((await c.call()('POST', '/portal/auth/register', { cuit: '20123456786', inviteCode: inv.code, username: 'otro2', fullName: 'Otro', password: PASS })).status).toBe(400);
  });
  it('los tokens de personal y de portal no son intercambiables', async () => {
    const staff = await c.login('admin', 'una-clave-larga-123'); expect((await c.call(staff)('GET', '/portal/home')).status).toBe(401);
    expect((await owner('GET', '/customers')).status).toBe(401); expect((await owner('GET', '/portal/admin/users')).status).toBe(401); expect((await c.call()('GET', '/portal/home')).status).toBe(401);
  });
  it('recuperación de contraseña con código entregado por la distribuidora', async () => {
    ok(await c.call()('POST', '/portal/auth/forgot', { username: 'no-existe' }));
    const u = (ok(await admin('GET', '/portal/admin/users')) as any[]).find((x) => x.username === 'dueno1'); const rc = ok(await admin('POST', `/portal/admin/users/${u.id}/reset-code`));
    expect((await c.call()('POST', '/portal/auth/reset', { username: 'dueno1', code: 'AAAAAAAA', password: 'otra-clave-123' })).status).toBe(400);
    ok(await c.call()('POST', '/portal/auth/reset', { username: 'dueno1', code: rc.code, password: 'otra-clave-123' }));
    expect((await portalLogin('dueno1')).status).toBe(401); owner = c.call(ok(await portalLogin('dueno1', 'otra-clave-123')).token);
    expect((await c.call()('POST', '/portal/auth/reset', { username: 'dueno1', code: rc.code, password: 'otra-clave-456' })).status).toBe(400);
  });
});

describe('Portal: catálogo y pedidos', () => {
  let order: any;
  it('el catálogo muestra precios del cliente, marca sin stock y no expone costos', async () => {
    const pl = ok(await admin('POST', '/price-lists', { name: 'Mayorista' })); ok(await admin('PUT', `/price-lists/${pl.id}/items`, { items: [{ productId: p1.id, price: '800' }] })); ok(await admin('PATCH', `/customers/${cli.id}`, { priceListId: pl.id }));
    const cat = ok(await owner('GET', '/portal/catalog')) as any[]; const papas = cat.find((x) => x.code === 'P1'); expect(papas.price).toBe('800.00'); expect(papas.brand).toBe('Campo'); expect(papas.available).toBe('SI');
    expect(cat.find((x) => x.code === 'Z1').available).toBe('NO'); expect(cat.find((x) => x.code === 'Q1').weightNote).toContain('peso'); expect(JSON.stringify(cat)).not.toContain('"cost"');
    expect((ok(await owner('GET', '/portal/catalog?q=yog')) as any[]).length).toBe(1);
  });
  it('promociones: se aplican al llegar a la cantidad mínima', async () => {
    ok(await admin('POST', '/portal/admin/promotions', { name: 'Yogur x6', productId: py.id, discountPct: '10', minQuantity: '6', validFrom: day(-1), validTo: day(5) }));
    const cat = ok(await owner('GET', '/portal/catalog?promo=1')) as any[]; expect(cat.length).toBe(1); expect(cat[0].promo.promoPrice).toBe('1800.00');
    const q1 = ok(await owner('POST', '/portal/quote', { lines: [{ productId: py.id, quantity: '5' }] })); expect(q1.total).toBe('10000.00');
    const q2 = ok(await owner('POST', '/portal/quote', { lines: [{ productId: py.id, quantity: '6' }] })); expect(q2.total).toBe('10800.00');
  });
  it('valida mínimo de compra, cantidades enteras y productos', async () => {
    ok(await admin('PUT', '/portal/admin/settings', { portalMinOrder: '5000' }));
    expect((await owner('POST', '/portal/orders', { lines: [{ productId: p1.id, quantity: '2' }] })).status).toBe(400);
    expect((await owner('POST', '/portal/orders', { lines: [{ productId: p1.id, quantity: '1.5' }] })).status).toBe(400);
    expect((await owner('POST', '/portal/orders', { lines: [] })).status).toBe(400);
    expect((await owner('POST', '/portal/orders', { lines: [{ productId: p1.id, quantity: '1000' }] })).status).toBe(409);
  });
  it('confirma el pedido con precios del servidor, descuenta stock y genera deuda', async () => {
    order = ok(await owner('POST', '/portal/orders', { clientRequestId: 'portal-req-0001', lines: [{ productId: py.id, quantity: '6' }, { productId: p1.id, quantity: '10' }, { productId: pw.id, quantity: '2.5' }], notes: 'Antes de las 10' }));
    expect(order.status).toBe('CONFIRMADO'); expect(order.total).toBe(String((10800 + 8000 + 25000).toFixed(2))); expect(order.canCancel).toBe(true);
    const dup = ok(await owner('POST', '/portal/orders', { clientRequestId: 'portal-req-0001', lines: [{ productId: py.id, quantity: '6' }, { productId: p1.id, quantity: '10' }, { productId: pw.id, quantity: '2.5' }] })); expect(dup.id).toBe(order.id);
    expect(ok(await admin('GET', `/customers/${cli.id}/ledger`)).balance).toBe('43800.00');
    const s = ok(await admin('GET', `/sales/${order.id}`)); expect(s.origin).toBe('PORTAL'); expect(s.notes).toContain('Portal');
    expect(ok(await owner('GET', '/portal/catalog')).find((x: any) => x.code === 'Y1').available).toBe('POCO');
  });
  it('respeta el límite de crédito del cliente', async () => {
    expect((await owner('POST', '/portal/orders', { lines: [{ productId: pw.id, quantity: '10' }] })).status).toBe(409);
  });
  it('un comercio no ve pedidos de otro', async () => {
    expect((await outsider('GET', `/portal/orders/${order.id}`)).status).toBe(404); expect(ok(await outsider('GET', '/portal/orders'))).toEqual([]); expect((await outsider('POST', `/portal/orders/${order.id}/cancel`, { reason: 'intento ajeno' })).status).toBe(404);
  });
  it('seguimiento: el estado del portal acompaña al del depósito y al reparto', async () => {
    ok(await admin('POST', `/sales/${order.id}/status`, { status: 'PREPARADA' })); expect(ok(await owner('GET', `/portal/orders/${order.id}`)).status).toBe('PREPARADO');
    ok(await admin('POST', `/sales/${order.id}/status`, { status: 'DESPACHADA' })); const d = ok(await owner('GET', `/portal/orders/${order.id}`)); expect(d.status).toBe('DESPACHADO'); expect(d.canCancel).toBe(false);
    expect(d.salesperson).toBeNull();
    expect((await owner('POST', `/portal/orders/${order.id}/cancel`, { reason: 'ya no lo necesito' })).status).toBe(409);
    const full = ok(await admin('GET', `/sales/${order.id}`)); const ql = full.lines.find((l: any) => l.description === 'Queso');
    ok(await admin('POST', `/sales/${order.id}/deliver`, { lines: full.lines.map((l: any) => ({ lineId: l.id, delivered: l.id === ql.id ? '2.1' : l.quantityRequested })) }));
    const e = ok(await owner('GET', `/portal/orders/${order.id}`)); expect(e.status).toBe('ENTREGADO_PARCIALMENTE'); expect(e.steps.every((s: any) => s.done)).toBe(true);
    expect(e.lines.find((l: any) => l.description === 'Queso').delivered).toBe('2.100');
  });
  it('el cliente puede cancelar un pedido sin preparar y se devuelve el stock', async () => {
    const o2 = ok(await owner('POST', '/portal/orders', { lines: [{ productId: p1.id, quantity: '10' }] })); const before = ok(await admin('GET', `/inventory/stock?productId=${p1.id}`)).reduce((t: number, x: any) => t + Number(x.onHand), 0);
    expect((await owner('POST', `/portal/orders/${o2.id}/cancel`, { reason: 'x' })).status).toBe(400);
    const x = ok(await owner('POST', `/portal/orders/${o2.id}/cancel`, { reason: 'Me equivoqué de producto' })); expect(x.status).toBe('CANCELADO');
    const after = ok(await admin('GET', `/inventory/stock?productId=${p1.id}`)).reduce((t: number, y: any) => t + Number(y.onHand), 0); expect(after - before).toBe(10);
  });
  it('repetir pedido arma el carrito con lo disponible', async () => {
    const r = ok(await owner('GET', `/portal/orders/${order.id}/repeat`)); expect(r.items.length).toBe(3);
  });
});

describe('Portal: cuenta, avisos y favoritos', () => {
  it('estado de cuenta con saldo corrido, vencido/a vencer y PDF', async () => {
    const a = ok(await owner('GET', '/portal/account')); expect(a.balance).toBe('39800.00'); expect(a.receivables.overdue).toBe('0.00'); expect(a.receivables.upcoming).toBe('39800.00'); expect(a.rows[0].runningBalance).toBe('39800.00'); expect(a.receivables.available).toBe('10200.00');
    const r = await (await import('supertest')).default(c.http).get('/api/portal/account/pdf').set('Authorization', `Bearer ${(ok(await portalLogin('dueno1', 'otra-clave-123'))).token}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(r.status).toBe(200); expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });
  it('cobro y factura generan avisos; las preferencias los ocultan', async () => {
    ok(await admin('POST', `/payments`, { customerId: cli.id, amount: '1000', method: 'TRANSFERENCIA' }));
    const n = ok(await owner('GET', '/portal/notifications')); expect(n.items.some((x: any) => x.category === 'pagos')).toBe(true); expect(n.items.some((x: any) => x.title.includes('entregado parcialmente'))).toBe(true); const u0 = n.unread;
    ok(await owner('POST', '/portal/notifications/read', { ids: [n.items[0].id] })); expect(ok(await owner('GET', '/portal/notifications')).unread).toBe(u0 - 1);
    ok(await owner('PUT', '/portal/me/prefs', { prefs: { pagos: false } })); expect(ok(await owner('GET', '/portal/notifications')).items.some((x: any) => x.category === 'pagos')).toBe(false);
    ok(await owner('POST', '/portal/notifications/read', { all: true })); expect(ok(await owner('GET', '/portal/notifications')).unread).toBe(0);
  });
  it('inicio con saldo, próxima visita, pedidos y promociones', async () => {
    const h = ok(await owner('GET', '/portal/home')); expect(h.business.name).toBe('Kiosco Uno'); expect(h.account.balance).toBe('38800.00'); expect(h.recentOrders.length).toBeGreaterThan(0); expect(h.promotions.length).toBe(1); expect(h.minOrder).toBe('5000.00');
  });
  it('favoritos se activan y desactivan', async () => {
    expect(ok(await owner('POST', `/portal/favorites/${p1.id}`)).favorite).toBe(true); expect((ok(await owner('GET', '/portal/catalog?favorites=1')) as any[]).length).toBe(1);
    expect(ok(await owner('POST', `/portal/favorites/${p1.id}`)).favorite).toBe(false);
  });
});

describe('Portal: reclamos, datos y usuarios', () => {
  let claim: any;
  it('reclamo con número, vínculo al pedido y seguimiento por el personal', async () => {
    const o = ok(await owner('GET', '/portal/orders'))[0];
    claim = ok(await owner('POST', '/portal/claims', { kind: 'DIFERENCIA_PESO', description: 'El queso llegó con menos peso', saleId: o.id }));
    expect(claim.number).toBe(1); expect(claim.status).toBe('ABIERTO');
    expect((await owner('POST', '/portal/claims', { kind: 'INVENTADO', description: 'xxxxxxx' })).status).toBe(400);
    expect((await owner('POST', '/portal/claims', { kind: 'CALIDAD', description: 'foto mala', photos: ['http://evil/x.png'] })).status).toBe(400);
    expect((await outsider('POST', '/portal/claims', { kind: 'CALIDAD', description: 'de otro', saleId: o.id })).status).toBe(404);
    expect((await owner('GET', `/portal/claims/${claim.id}`)).status).toBe(200); expect((await outsider('GET', `/portal/claims/${claim.id}`)).status).toBe(404);
    expect((await admin('PATCH', `/portal/admin/claims/${claim.id}`, { status: 'RESUELTO' })).status).toBe(400);
    ok(await admin('PATCH', `/portal/admin/claims/${claim.id}`, { status: 'RESUELTO', resolution: 'Se acreditó la diferencia' }));
    expect(ok(await owner('GET', `/portal/claims/${claim.id}`)).status).toBe('RESUELTO'); expect(ok(await owner('GET', '/portal/notifications')).items.some((x: any) => x.title.includes('Reclamo #1'))).toBe(true);
    expect(ok(await admin('GET', '/portal/admin/claims?status=ABIERTO')).length).toBe(0);
  });
  it('pedir revisión de un movimiento crea un reclamo vinculado', async () => {
    const mv = ok(await owner('GET', '/portal/account')).rows[0]; const r = ok(await owner('POST', '/portal/account/review', { ledgerId: mv.id, description: 'No reconozco este importe' }));
    expect(r.number).toBe(2); expect(r.kind).toBe('COBRANZA'); expect(r.ledgerId).toBe(mv.id);
  });
  it('datos del comercio: lo común se aplica; lo fiscal queda pendiente de validación', async () => {
    const r = ok(await owner('POST', '/portal/business/changes', { changes: { phone: '11-4444-5555', legalName: 'Kiosco Uno SRL', address: 'Calle 123' } }));
    expect(r.applied.phone).toBe('11-4444-5555'); expect(r.pendingValidation.legalName).toBe('Kiosco Uno SRL');
    const b = ok(await owner('GET', '/portal/business')); expect(b.phone).toBe('11-4444-5555'); expect(b.legalName).toBeNull(); expect(b.changeRequests[0].status).toBe('PENDIENTE');
    expect((await owner('POST', '/portal/business/changes', { changes: { creditLimit: '999999' } })).status).toBe(400); expect((await owner('POST', '/portal/business/changes', { changes: { cuit: '11111111111' } })).status).toBe(400);
    const pend = ok(await admin('GET', '/portal/admin/change-requests')) as any[]; expect(pend.length).toBe(1);
    ok(await admin('POST', `/portal/admin/change-requests/${pend[0].r.id}/approve`)); expect(ok(await owner('GET', '/portal/business')).legalName).toBe('Kiosco Uno SRL');
    expect((await admin('POST', `/portal/admin/change-requests/${pend[0].r.id}/reject`, {})).status).toBe(409);
  });
  it('usuarios del comercio con permisos configurables', async () => {
    const u = ok(await owner('POST', '/portal/users', { username: 'comprador1', fullName: 'Compras', role: 'COMPRADOR', password: PASS })); buyer = c.call(ok(await portalLogin('comprador1')).token);
    expect((await buyer('GET', '/portal/account')).status).toBe(403); expect((await buyer('GET', '/portal/users')).status).toBe(403); expect((await buyer('POST', '/portal/business/changes', { changes: { phone: '1' } })).status).toBe(403);
    expect((await buyer('GET', '/portal/catalog')).status).toBe(200); expect(ok(await buyer('GET', '/portal/home')).account).toBeNull();
    ok(await owner('PATCH', `/portal/users/${u.id}`, { perms: ['pedidos.ver', 'pedidos.crear', 'cuenta.ver'] })); expect((await buyer('GET', '/portal/account')).status).toBe(200);
    expect((await owner('PATCH', `/portal/users/${u.id}`, { active: false })).status).toBe(200); expect((await buyer('GET', '/portal/catalog')).status).toBe(401); expect((await portalLogin('comprador1')).status).toBe(401);
    expect((await owner('POST', '/portal/users', { username: 'otro-dueno', fullName: 'Persona X', role: 'DUENO', password: PASS })).status).toBe(201);
  });
  it('el portal puede deshabilitarse y el personal necesita permiso para administrarlo', async () => {
    const roles = ok(await admin('GET', '/users/roles')) as any[]; ok(await admin('POST', '/users', { username: 'cajero', fullName: 'Cajero', password: 'clave-larga-123', roleIds: [roles.find((r) => r.name === 'Cajero').id] }));
    const cj = c.call(await c.login('cajero', 'clave-larga-123')); expect((await cj('GET', '/portal/admin/users')).status).toBe(403); expect((await cj('GET', '/portal/admin/claims')).status).toBe(403);
    ok(await admin('PUT', '/portal/admin/settings', { portalEnabled: false })); expect((await owner('POST', '/portal/orders', { lines: [{ productId: p1.id, quantity: '10' }] })).status).toBe(403);
    ok(await admin('PUT', '/portal/admin/settings', { portalEnabled: true }));
  });
  it('foto de producto: se publica sin sesión y rechaza formatos inválidos', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    ok(await admin('PATCH', `/products/${p1.id}`, { imageUrl: png })); const r = await (await import('supertest')).default(c.http).get(`/api/portal/images/${p1.id}`); expect(r.status).toBe(200); expect(r.headers['content-type']).toContain('image/png');
    expect((await (await import('supertest')).default(c.http).get(`/api/portal/images/${p1.id.replace(/.$/, (ch: string) => (ch === '0' ? '1' : '0'))}`)).status).toBe(404);
    expect(ok(await owner('GET', '/portal/catalog?q=papas'))[0].hasImage).toBe(true);
  });
});
