// Crea backend/.env con una clave de sesión aleatoria. No pisa uno existente.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto'); const readline = require('readline');
const target = path.join(__dirname, '..', 'backend', '.env');
if (fs.existsSync(target)) { console.log('backend/.env ya existe: no se modifica.'); process.exit(0); }
const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); const ask = (q, d) => new Promise((ok) => rl.question(`${q}${d ? ` [${d}]` : ''}: `, (a) => ok(a.trim() || d || '')));
(async () => {
  const company = await ask('Nombre de la empresa', 'Mi distribuidora'); const admin = await ask('Usuario administrador', 'admin'); let pass = '';
  while (pass.length < 10) { pass = await ask('Clave del administrador (mínimo 10 caracteres)'); if (pass.length < 10) console.log('  Demasiado corta.'); }
  const port = await ask('Puerto', '3000');
  fs.writeFileSync(target, [`DATABASE_URL=pglite://./data/erp`, `JWT_SECRET=${crypto.randomBytes(32).toString('hex')}`, `PORT=${port}`, `COMPANY_NAME=${company}`, `ADMIN_USERNAME=${admin}`, `ADMIN_PASSWORD=${pass}`, `BACKUP_DIR=./backups`, `BACKUP_KEEP=14`, ''].join('\n'));
  console.log('Listo: se creó backend/.env'); rl.close();
})();
