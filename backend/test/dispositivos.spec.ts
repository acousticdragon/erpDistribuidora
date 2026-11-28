import { boot } from './harness';
import { buildCode, parseWithFormat, DEFAULT_FORMAT } from '../src/devices/devices.module';
type Ctx = Awaited<ReturnType<typeof boot>>;
let c: Ctx; let admin: ReturnType<Ctx['call']>; let cajero: ReturnType<Ctx['call']>; let dev: any, key: string, queso: any, pan: any;
const ok = (r: { status: number; body: any }, s?: number) => { if (s ? r.status !== s : r.status !== 200 && r.status !== 201) throw new Error(`esperaba ${s ?? '2xx'}, llegó ${r.status}: ${JSON.stringify(r.body)}`); return r.body; };
const push = (body: any, k = key) => c.call()('POST', '/connector/readings', body, { 'x-device-key': k });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  c = await boot(); admin = c.call(await c.login('admin', 'una-clave-larga-123'));
  const roles = ok(await admin('GET', '/users/roles')) as any[]; ok(await admin('POST', '/users', { username: 'cajero', fullName: 'Cajero Uno', password: 'clave-larga-123', roleIds: [roles.find((r) => r.name === 'Cajero').id] })); cajero = c.call(await c.login('cajero', 'clave-larga-123'));
  queso = ok(await admin('POST', '/products', { code: 'Q1', name: 'Queso cremoso', price: '10000', cost: '6000', soldByWeight: true, scalePlu: 12, shelfLifeDays: 30 }));
  pan = ok(await admin('POST', '/products', { code: 'P1', name: 'Pan', price: '500', cost: '300', barcode: '7790001000017' }));
  dev = ok(await admin('POST', '/devices', { kind: 'BALANZA', code: 'B1', name: 'Balanza mostrador', manufacturer: 'Genérico', model: 'Simulador', protocol: 'SIMULADOR', connection: { type: 'ETHERNET', host: '192.168.0.50', port: 4001 }, config: { maxAgeSeconds: 1 } }));
  key = dev.apiKey;
});
afterAll(async () => { await c.app.close(); });

describe('Dispositivos: registro y conector', () => {
  it('el alta devuelve la clave una sola vez y no se expone después', async () => {
    expect(key).toMatch(/^dk_/); const l = ok(await admin('GET', '/devices')); expect(l[0].hasKey).toBe(true); expect(JSON.stringify(l)).not.toContain(key); expect(l[0].keyHash).toBeUndefined(); expect(l[0].status).toBe('SIN_SEÑAL_NUNCA');
    expect((await admin('POST', '/devices', { kind: 'BALANZA', code: 'B1', name: 'Repetida' })).status).toBe(409);
  });
  it('sin clave o con clave inválida el conector no entra; los tokens de usuario tampoco', async () => {
    expect((await c.call()('POST', '/connector/readings', { status: 'OK' })).status).toBe(401); expect((await push({ status: 'OK' }, 'dk_' + 'x'.repeat(30))).status).toBe(401);
    expect((await admin('GET', '/connector/plu')).status).toBe(401);
  });
  it('lectura segura: rechaza sin lectura, inestable, no positiva, desconectada, con error y vieja', async () => {
    const q = async () => (await cajero('GET', `/devices/${dev.id}/reading?productId=${queso.id}`));
    let r = await q(); expect(r.status).toBe(409); expect(r.body.code).toBe('SIN_LECTURA');
    ok(await push({ status: 'OK', weight: '1.250', stable: false })); r = await q(); expect(r.body.code).toBe('INESTABLE');
    ok(await push({ status: 'OK', weight: '0.000', stable: true })); r = await q(); expect(r.body.code).toBe('PESO_NO_POSITIVO');
    ok(await push({ status: 'OK', weight: '-0.020', stable: true })); r = await q(); expect(r.body.code).toBe('PESO_NO_POSITIVO');
    ok(await push({ status: 'DESCONECTADA' })); r = await q(); expect(r.body.code).toBe('DESCONECTADA');
    ok(await push({ status: 'ERROR', errorCode: 'E07' })); r = await q(); expect(r.body.code).toBe('ERROR'); expect(r.body.message).toContain('E07');
    ok(await push({ status: 'OK', weight: '1.250', tare: '0.050', stable: true })); const g = ok(await q());
    expect(g.weightKg).toBe('1.250'); expect(g.total).toBe('12500.00'); expect(g.product.plu).toBe(12);
    await sleep(1200); r = await q(); expect(r.status).toBe(409); expect(r.body.code).toBe('LECTURA_VIEJA');
  });
  it('acepta gramos, calcula con precio del cliente y rechaza productos no pesables', async () => {
    const pl = ok(await admin('POST', '/price-lists', { name: 'May' })); ok(await admin('PUT', `/price-lists/${pl.id}/items`, { items: [{ productId: queso.id, price: '8000' }] })); const cu = ok(await admin('POST', '/customers', { tradeName: 'Fiambrería', priceListId: pl.id }));
    ok(await push({ status: 'OK', weight: '500', unit: 'g', stable: true })); const g = ok(await cajero('GET', `/devices/${dev.id}/reading?productId=${queso.id}&customerId=${cu.id}`)); expect(g.weightKg).toBe('0.500'); expect(g.total).toBe('4000.00');
    expect((await cajero('GET', `/devices/${dev.id}/reading?productId=${pan.id}`)).status).toBe(400);
  });
  it('estado, última transmisión y errores consultables; prueba de comunicación', async () => {
    ok(await push({ status: 'OK', weight: '1.000', stable: true })); const t = ok(await admin('POST', `/devices/${dev.id}/test`)); expect(t.ok).toBe(true); expect(t.status).toBe('EN_LINEA');
    const plu = ok(await c.call()('GET', '/connector/plu', undefined, { 'x-device-key': key })); expect(plu.items).toEqual([{ plu: 12, description: 'Queso cremoso', pricePerKg: '10000.00', shelfLifeDays: 30 }]);
    ok(await c.call()('POST', '/connector/ack', { ok: true, items: 1 }, { 'x-device-key': key })); ok(await c.call()('POST', '/connector/ack', { ok: false, error: 'Puerto ocupado' }, { 'x-device-key': key }));
    expect(ok(await admin('GET', `/devices/${dev.id}`)).lastTransmissionAt).toBeTruthy();
    const errs = ok(await admin('GET', `/devices/${dev.id}/events?errors=1`)); expect(errs.some((e: any) => e.detail.includes('Puerto ocupado'))).toBe(true); expect(errs.some((e: any) => e.detail.includes('E07'))).toBe(true);
  });
  it('renovar la clave invalida la anterior; el dispositivo inactivo no transmite', async () => {
    const r = ok(await admin('POST', `/devices/${dev.id}/rotate-key`)); expect((await push({ status: 'OK' })).status).toBe(401); expect((await push({ status: 'OK', weight: '1', stable: true }, r.apiKey)).status).toBe(200);
    ok(await admin('PATCH', `/devices/${dev.id}`, { active: false })); expect((await push({ status: 'OK' }, r.apiKey)).status).toBe(401); ok(await admin('PATCH', `/devices/${dev.id}`, { active: true }));
  });
  it('permisos: el cajero usa pero no configura', async () => {
    expect((await cajero('POST', '/devices', { kind: 'BALANZA', code: 'B2', name: 'No' })).status).toBe(403); expect((await cajero('GET', '/devices')).status).toBe(403); expect((await cajero('POST', `/devices/${dev.id}/rotate-key`)).status).toBe(403);
  });
  it('la balanza en carga manual no genera clave', async () => { const m = ok(await admin('POST', '/devices', { kind: 'BALANZA', code: 'B3', name: 'Manual', protocol: 'MANUAL' })); expect(m.apiKey).toBeNull(); expect(m.status).toBe('SIN_SEÑAL_NUNCA'); });
  it('el catálogo no inventa adaptadores: los modelos de fabricante figuran pendientes', async () => { const k = ok(await admin('GET', '/devices/catalog')); expect(k.models.filter((m: any) => m.manufacturer === 'KRETZ').every((m: any) => m.adapter === 'PENDIENTE')).toBe(true); expect(k.models.find((m: any) => m.model === 'CuoraMax').adapter).toBe('PENDIENTE'); });
});

describe('Dispositivos: códigos de peso variable y etiquetas', () => {
  it('construir y leer códigos con el formato por defecto', () => {
    const code = buildCode(DEFAULT_FORMAT, 12, '1.250'); expect(code).toHaveLength(13); expect(code.startsWith('2000012') ).toBe(true); expect(code.slice(7, 12)).toBe('01250'); expect(parseWithFormat(DEFAULT_FORMAT, code)).toEqual({ plu: 12, value: '1.250' });
    expect(parseWithFormat(DEFAULT_FORMAT, code.slice(0, 12) + ((Number(code[12]) + 1) % 10))).toBeNull(); expect(() => buildCode(DEFAULT_FORMAT, 1234567, '1')).toThrow();
  });
  it('interpreta el código del mostrador y un código de producto común', async () => {
    const code = buildCode(DEFAULT_FORMAT, 12, '2.500'); const r = ok(await cajero('POST', '/devices/barcode/parse', { code })); expect(r.kind).toBe('PESO_VARIABLE'); expect(r.weightKg).toBe('2.500'); expect(r.total).toBe('25000.00'); expect(r.verified).toBe(false);
    expect(ok(await cajero('POST', '/devices/barcode/parse', { code: '7790001000017' })).kind).toBe('PRODUCTO');
    expect((await cajero('POST', '/devices/barcode/parse', { code: code.slice(0, 12) + '0' === code ? '1' : code.slice(0, 12) + ((Number(code[12]) + 5) % 10) })).status).toBe(404);
    expect((await cajero('POST', '/devices/barcode/parse', { code: buildCode(DEFAULT_FORMAT, 99, '1.000') })).status).toBe(404);
  });
  it('formato por importe: el código trae el total y se recupera el peso', async () => {
    expect((await admin('POST', '/devices/barcode/formats', { name: 'Malo', prefix: '2', idDigits: 6, valueKind: 'AMOUNT', valueDigits: 6, decimals: 2, checkDigit: 'EAN13' })).status).toBe(400);
    const f = ok(await admin('POST', '/devices/barcode/formats', { name: 'Importe prefijo 20', prefix: '20', idDigits: 5, valueKind: 'AMOUNT', valueDigits: 5, decimals: 2, checkDigit: 'EAN13', verified: true })); expect(f.warning).toContain('superpone');
    const code = buildCode(f, 12, '125.00'); const r = ok(await cajero('POST', '/devices/barcode/parse', { code })); expect(r.valueKind).toBe('AMOUNT'); expect(r.total).toBe('125.00'); expect(r.weightKg).toBe('0.013'); expect(r.verified).toBe(true);
    ok(await admin('PATCH', `/devices/barcode/formats/${f.id}`, { active: false }));
  });
  it('etiqueta con peso, importe, vencimiento, lote y código de barras que se vuelve a leer', async () => {
    const l = ok(await cajero('POST', '/devices/labels/render', { productId: queso.id, weightKg: '1.5', lotCode: 'L-77', packedDate: '2026-11-01' }));
    expect(l.data.importe).toBe('15000.00'); expect(l.data.vencimiento).toBe('2026-12-01'); expect(l.data.lote).toBe('L-77'); expect(l.barcode.symbology).toBe('EAN13'); expect(l.formatVerified).toBe(false);
    const back = ok(await cajero('POST', '/devices/barcode/parse', { code: l.barcode.value })); expect(back.weightKg).toBe('1.500'); expect(back.productId).toBe(queso.id);
    expect((await cajero('POST', '/devices/labels/render', { productId: queso.id })).status).toBe(400);
    const sp = ok(await cajero('POST', '/devices/labels/render', { productId: pan.id })); expect(sp.barcode.value).toBe('7790001000017');
  });
  it('plantillas de etiqueta validan los campos', async () => {
    expect((await admin('POST', '/devices/labels/templates', { name: 'X', widthMm: 60, heightMm: 40, fields: ['producto', 'inventado'] })).status).toBe(400);
    const t = ok(await admin('POST', '/devices/labels/templates', { name: 'Mínima', widthMm: 50, heightMm: 30, fields: ['producto', 'peso', 'codigo_barras'] })); const l = ok(await cajero('POST', '/devices/labels/render', { productId: queso.id, weightKg: '1', templateId: t.id })); expect(l.fields).toEqual(['producto', 'peso', 'codigo_barras']); expect(l.template.widthMm).toBe(50);
  });
});
