// Restaura un respaldo de PGlite (.tgz) en backend/data. Uso: node scripts/restaurar.js backups/erp-AAAAMMDD-HHMMSS.tgz
// IMPORTANTE: con el sistema detenido. La carpeta de datos actual se conserva como data.antes-de-restaurar-<fecha>.
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const file = process.argv[2]; if (!file || !fs.existsSync(file)) { console.error('Indicá el archivo .tgz de respaldo.'); process.exit(1); }
const data = path.join(__dirname, '..', 'backend', 'data'); const target = path.join(data, 'erp');
if (fs.existsSync(target)) fs.renameSync(target, `${target}.antes-de-restaurar-${Date.now()}`);
fs.mkdirSync(target, { recursive: true }); execFileSync('tar', ['-xzf', path.resolve(file), '-C', target], { stdio: 'inherit' });
console.log('Restaurado en', target, '- ya podés iniciar el sistema.');
