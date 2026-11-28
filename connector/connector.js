#!/usr/bin/env node
/**
 * SCALE CONNECTOR — servicio local que une una balanza con el ERP.
 *   ERP central <-> API (/api/connector/*) <-> este servicio <-> adaptador del fabricante <-> balanza
 * Se instala en la PC que está físicamente conectada a la balanza. Solo usa Node 20+ (sin dependencias).
 * Uso:  node connector.js [config.json]
 */
const fs = require('fs');
const path = require('path');
const { getAdapter } = require('./adapters');

const cfgPath = process.argv[2] || path.join(__dirname, 'config.json');
if (!fs.existsSync(cfgPath)) { console.error(`Falta ${cfgPath}. Copiá config.example.json a config.json y completalo.`); process.exit(1); }
const cfg = { intervalMs: 500, pluSyncMinutes: 10, ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')) };
if (!cfg.server || !cfg.deviceKey) { console.error('config.json necesita "server" y "deviceKey" (la clave se genera al registrar la balanza en el ERP).'); process.exit(1); }

const adapter = getAdapter(cfg.adapter, cfg.adapterOptions || {});
const log = (...a) => console.log(new Date().toISOString(), ...a);
const call = async (method, p, body) => {
  const res = await fetch(`${cfg.server.replace(/\/$/, '')}/api/connector${p}`, { method, headers: { 'content-type': 'application/json', 'x-device-key': cfg.deviceKey }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${await res.text().catch(() => '')}`);
  return res.json();
};

let lastKey = ''; let lastSend = 0;
async function tickReading() {
  let r;
  try { r = await adapter.read(); } catch (e) { r = { status: 'ERROR', errorCode: String(e.code || e.message || 'LECTURA').slice(0, 40) }; }
  // Se reenvía siempre que cambie, y como latido cada 1 s aunque no cambie (el ERP descarta lecturas viejas).
  const key = JSON.stringify(r);
  if (key === lastKey && Date.now() - lastSend < 1000) return;
  try { await call('POST', '/readings', r); lastKey = key; lastSend = Date.now(); } catch (e) { log('no se pudo informar la lectura:', e.message); }
}
async function syncPlu() {
  try {
    const { items } = await call('GET', '/plu'); await adapter.sendPlu(items);
    await call('POST', '/ack', { ok: true, items: items.length }); log(`PLU enviados a la balanza: ${items.length}`);
  } catch (e) { log('falló el envío de PLU:', e.message); try { await call('POST', '/ack', { ok: false, error: String(e.message).slice(0, 200) }); } catch { /* sin red */ } }
}
(async () => {
  log(`Conector iniciado. Adaptador: ${cfg.adapter}. ERP: ${cfg.server}`);
  await syncPlu(); setInterval(syncPlu, cfg.pluSyncMinutes * 60_000);
  for (;;) { await tickReading(); await new Promise((r) => setTimeout(r, cfg.intervalMs)); }
})();
