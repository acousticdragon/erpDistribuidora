/**
 * Registro de adaptadores. Cada fabricante/modelo tiene el suyo y todos entregan el mismo formato normalizado:
 *   read()    -> { status: 'OK'|'DESCONECTADA'|'ERROR', weight, tare, unit: 'kg'|'g', stable, plu?, errorCode? }
 *   sendPlu() -> recibe [{ plu, description, pricePerKg, shelfLifeDays }] y los carga en la balanza.
 * Hoy solo existe el simulador. Los adaptadores de KRETZ y Systel CuoraMax NO están escritos: se agregan acá cuando se
 * cuente con el protocolo oficial del modelo instalado (manual, drivers, JDataGate/iTegra, licencias). No se inventan protocolos.
 */
const adapters = { simulador: require('./simulador') };
function getAdapter(name, options) {
  const f = adapters[name];
  if (!f) { console.error(`Adaptador "${name}" inexistente. Disponibles: ${Object.keys(adapters).join(', ')}`); process.exit(1); }
  return f(options);
}
module.exports = { getAdapter };
