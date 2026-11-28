import { and, eq, inArray } from 'drizzle-orm';
import * as bcrypt from 'bcryptjs';
import { Db } from './db';
import { branches, cashRegisters, companies, customers, deliveryRoutes, permissions, pointsOfSale, productCategories, products, rolePermissions, roles, userBranches, userRoles, users, warehouses } from './schema';
import { PERMISSIONS, SYSTEM_ROLES } from '../common/permissions';

export interface SeedBase { companyName: string; legalName?: string; cuit?: string; adminUsername: string; adminPassword: string }

/** Idempotente: se puede correr de nuevo después de una actualización para realinear permisos y roles del sistema. */
export async function seedBase(db: Db, o: SeedBase) {
  for (const [code, description] of Object.entries(PERMISSIONS)) await db.insert(permissions).values({ code, description }).onConflictDoUpdate({ target: permissions.code, set: { description } });
  const perms = await db.select().from(permissions); const pid = new Map(perms.map((p) => [p.code, p.id]));
  let [company] = await db.select().from(companies).limit(1);
  if (!company) [company] = await db.insert(companies).values({ name: o.companyName, legalName: o.legalName, cuit: o.cuit }).returning();
  for (const [name, def] of Object.entries(SYSTEM_ROLES)) {
    let [r] = await db.select().from(roles).where(and(eq(roles.companyId, company.id), eq(roles.name, name)));
    if (!r) [r] = await db.insert(roles).values({ companyId: company.id, name, description: def.description, isSystem: true }).returning();
    await db.delete(rolePermissions).where(eq(rolePermissions.roleId, r.id));
    await db.insert(rolePermissions).values(def.permissions.map((c) => ({ roleId: r.id, permissionId: pid.get(c)! })));
  }
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.companyId, company.id), eq(roles.name, 'Administrador')));
  o = { ...o, adminUsername: o.adminUsername.trim().toLowerCase() }; // el login siempre busca en minúsculas
  let [admin] = await db.select().from(users).where(eq(users.username, o.adminUsername));
  if (!admin) {
    [admin] = await db.insert(users).values({ companyId: company.id, username: o.adminUsername, fullName: 'Administrador', passwordHash: await bcrypt.hash(o.adminPassword, 12) }).returning();
    await db.insert(userRoles).values({ userId: admin.id, roleId: adminRole.id });
  }
  return { company, admin };
}

/** Datos de demostración (marcados [DEMO]); no se usan en producción. */
export async function seedDemo(db: Db, companyId: string) {
  const [have] = await db.select().from(branches).where(eq(branches.companyId, companyId)).limit(1); if (have) return;
  const [b1] = await db.insert(branches).values({ companyId, code: 'CEN', name: 'Central', isHeadquarters: true }).returning();
  const [b2] = await db.insert(branches).values({ companyId, code: 'SUC', name: 'Sucursal 2' }).returning();
  const mk = async (b: typeof b1, code: string) => {
    const [w] = await db.insert(warehouses).values({ branchId: b.id, code: 'D1', name: `Depósito ${b.name}` }).returning();
    const [p] = await db.insert(pointsOfSale).values({ branchId: b.id, warehouseId: w.id, code: 'PV1', name: `Mostrador ${b.name}`, fiscalNumber: code === 'CEN' ? 1 : 2 }).returning();
    await db.insert(cashRegisters).values({ pointOfSaleId: p.id, code: 'C1', name: 'Caja 1' });
  };
  await mk(b1, 'CEN'); await mk(b2, 'SUC');
  const roleRows = await db.select().from(roles).where(eq(roles.companyId, companyId)); const R = (n: string) => roleRows.find((r) => r.name === n)!.id;
  const mkUser = async (username: string, fullName: string, role: string) => { const [u] = await db.insert(users).values({ companyId, username, fullName, passwordHash: await bcrypt.hash('clave-larga-123', 12) }).returning(); await db.insert(userRoles).values({ userId: u.id, roleId: R(role) }); await db.insert(userBranches).values({ userId: u.id, branchId: b1.id }); return u; };
  const prev = await mkUser('prev', '[DEMO] Preventista', 'Preventista'); await mkUser('coord', '[DEMO] Coordinador', 'Coordinador de logística'); await mkUser('chofer', '[DEMO] Chofer', 'Chofer'); await mkUser('cajero', '[DEMO] Cajero', 'Cajero');
  const cats = await db.insert(productCategories).values(['Fiambres', 'Quesos', 'Lácteos', 'Copetín', 'Bebidas'].map((name) => ({ companyId, name }))).returning(); const C = (n: string) => cats.find((c) => c.name === n)!.id;
  await db.insert(products).values([
    { companyId, code: 'F001', name: '[DEMO] Jamón cocido', categoryId: C('Fiambres'), price: '14500', cost: '10200', soldByWeight: true, tracksLots: true, storage: 'REFRIGERADO', scalePlu: 1, minStock: '10' },
    { companyId, code: 'Q001', name: '[DEMO] Queso cremoso', categoryId: C('Quesos'), price: '9800', cost: '6900', soldByWeight: true, tracksLots: true, storage: 'REFRIGERADO', scalePlu: 2, minStock: '10' },
    { companyId, code: 'L001', name: '[DEMO] Yogur 1L', categoryId: C('Lácteos'), price: '2100', cost: '1400', tracksLots: true, storage: 'REFRIGERADO', minStock: '24', barcode: '7790000000011' },
    { companyId, code: 'C001', name: '[DEMO] Papas fritas 150g', categoryId: C('Copetín'), price: '1800', cost: '1100', minStock: '30', barcode: '7790000000028', vatRate: '21' },
    { companyId, code: 'B001', name: '[DEMO] Gaseosa 2,25L', categoryId: C('Bebidas'), price: '2600', cost: '1750', minStock: '24', barcode: '7790000000035' },
  ]);
  const routes = await db.insert(deliveryRoutes).values(['R1', 'R2', 'R3'].map((code, i) => ({ companyId, code, name: `Reparto ${i + 1}` }))).returning();
  await db.insert(customers).values([
    { companyId, code: 'CF', kind: 'CONSUMIDOR_FINAL', tradeName: 'Consumidor final' },
    { companyId, code: 'C001', tradeName: '[DEMO] Kiosco San Martín', address: 'San Martín 100', salespersonId: prev.id, deliveryRouteId: routes[0].id, lat: '-34.6037', lng: '-58.3816', paymentTermDays: 7, creditLimit: '300000' },
    { companyId, code: 'C002', tradeName: '[DEMO] Almacén Don Pepe', address: 'Belgrano 250', salespersonId: prev.id, deliveryRouteId: routes[0].id, lat: '-34.6090', lng: '-58.3900', paymentTermDays: 15, creditLimit: '500000' },
  ]);
}
