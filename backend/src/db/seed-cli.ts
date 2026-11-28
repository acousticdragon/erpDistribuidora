import '../env';
import { createDb } from './db';
import { seedBase, seedDemo } from './seed';
(async () => {
  const db = await createDb(process.env.DATABASE_URL ?? 'pglite://memory');
  const demo = process.argv.includes('--demo');
  const { company, admin } = await seedBase(db, { companyName: process.env.COMPANY_NAME ?? (demo ? '[DEMO] Distribuidora' : 'Mi empresa'), legalName: process.env.COMPANY_LEGAL_NAME, cuit: process.env.COMPANY_CUIT, adminUsername: process.env.ADMIN_USERNAME ?? 'admin', adminPassword: process.env.ADMIN_PASSWORD ?? 'cambiar-esta-clave-123' });
  if (demo) await seedDemo(db, company.id);
  console.log(`Listo. Empresa: ${company.name}. Usuario administrador: ${admin.username}`); process.exit(0);
})();
