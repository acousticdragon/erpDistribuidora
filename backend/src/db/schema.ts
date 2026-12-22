import { boolean, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().default(sql`now()`);
const money = (n: string) => numeric(n, { precision: 14, scale: 2 });
const qty = (n: string) => numeric(n, { precision: 14, scale: 3 });

// ---------------------------------------------------------------- Fundación
export const companies = pgTable('companies', {
  id: id(), name: text('name').notNull(), legalName: text('legal_name'), cuit: text('cuit'),
  taxCondition: text('tax_condition').notNull().default('RESPONSABLE_INSCRIPTO'),
  pricesIncludeVat: boolean('prices_include_vat').notNull().default(true),
  offlinePriceHours: integer('offline_price_hours').notNull().default(24),
  depotName: text('depot_name'), depotLat: numeric('depot_lat', { precision: 9, scale: 6 }), depotLng: numeric('depot_lng', { precision: 9, scale: 6 }),
  lastJournalNumber: integer('last_journal_number').notNull().default(0),
  portalEnabled: boolean('portal_enabled').notNull().default(true), portalMinOrder: money('portal_min_order').notNull().default('0'), portalPointOfSaleId: uuid('portal_point_of_sale_id'), lastClaimNumber: integer('last_claim_number').notNull().default(0),
  lastIncidentNumber: integer('last_incident_number').notNull().default(0), lastRecallNumber: integer('last_recall_number').notNull().default(0), commSettings: jsonb('comm_settings').notNull().default(sql`'{}'::jsonb`), qualitySettings: jsonb('quality_settings').notNull().default(sql`'{"expiryAlertDays":[90,60,30,15,7,3,0],"missingReadingHours":12}'::jsonb`),
  createdAt: createdAt(),
});
export const branches = pgTable('branches', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id),
  code: text('code').notNull(), name: text('name').notNull(), address: text('address'), isHeadquarters: boolean('is_headquarters').notNull().default(false), active: boolean('active').notNull().default(true),
}, (t) => [uniqueIndex('branches_company_code').on(t.companyId, t.code)]);
export const warehouses = pgTable('warehouses', {
  id: id(), branchId: uuid('branch_id').notNull().references(() => branches.id),
  code: text('code').notNull(), name: text('name').notNull(), kind: text('kind').notNull().default('DEPOSITO'), active: boolean('active').notNull().default(true),
}, (t) => [uniqueIndex('warehouses_branch_code').on(t.branchId, t.code)]);
export const pointsOfSale = pgTable('points_of_sale', {
  id: id(), branchId: uuid('branch_id').notNull().references(() => branches.id), warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
  code: text('code').notNull(), name: text('name').notNull(), fiscalNumber: integer('fiscal_number'), lastSaleNumber: integer('last_sale_number').notNull().default(0), active: boolean('active').notNull().default(true),
}, (t) => [uniqueIndex('pos_branch_code').on(t.branchId, t.code)]);
export const cashRegisters = pgTable('cash_registers', {
  id: id(), pointOfSaleId: uuid('point_of_sale_id').notNull().references(() => pointsOfSale.id),
  code: text('code').notNull(), name: text('name').notNull(), active: boolean('active').notNull().default(true),
}, (t) => [uniqueIndex('cash_registers_pos_code').on(t.pointOfSaleId, t.code)]);

export const users = pgTable('users', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id),
  username: text('username').notNull().unique(), email: text('email').unique(), fullName: text('full_name').notNull(), passwordHash: text('password_hash').notNull(),
  active: boolean('active').notNull().default(true), failedLogins: integer('failed_logins').notNull().default(0), lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }), driverId: uuid('driver_id'), driverIds: uuid('driver_ids').array(), /* preventista: choferes que entregan sus pedidos (driverId quedo sin uso) */ phone: text('phone'), whatsapp: text('whatsapp'), resetHash: text('reset_hash'), resetExpires: timestamp('reset_expires', { withTimezone: true }), createdAt: createdAt(),
});
export const roles = pgTable('roles', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), description: text('description'), isSystem: boolean('is_system').notNull().default(false),
}, (t) => [uniqueIndex('roles_company_name').on(t.companyId, t.name)]);
export const permissions = pgTable('permissions', { id: id(), code: text('code').notNull().unique(), description: text('description') });
export const rolePermissions = pgTable('role_permissions', { roleId: uuid('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }), permissionId: uuid('permission_id').notNull().references(() => permissions.id) }, (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })]);
export const userRoles = pgTable('user_roles', { userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), roleId: uuid('role_id').notNull().references(() => roles.id) }, (t) => [primaryKey({ columns: [t.userId, t.roleId] })]);
export const userBranches = pgTable('user_branches', { userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), branchId: uuid('branch_id').notNull().references(() => branches.id) }, (t) => [primaryKey({ columns: [t.userId, t.branchId] })]);
export const auditLog = pgTable('audit_log', {
  id: id(), at: createdAt(), userId: uuid('user_id'), action: text('action').notNull(), entity: text('entity'), entityId: text('entity_id'), reason: text('reason'),
  before: jsonb('before'), after: jsonb('after'), ip: text('ip'), device: text('device'),
}, (t) => [index('audit_entity').on(t.entity, t.entityId)]);

// ---------------------------------------------------------------- Catálogo e inventario
export const productCategories = pgTable('product_categories', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), active: boolean('active').notNull().default(true) }, (t) => [uniqueIndex('cat_company_name').on(t.companyId, t.name)]);
export const products = pgTable('products', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), code: text('code').notNull(), name: text('name').notNull(),
  categoryId: uuid('category_id').references(() => productCategories.id), barcode: text('barcode'),
  price: numeric('price', { precision: 14, scale: 4 }).notNull().default('0'), cost: numeric('cost', { precision: 14, scale: 4 }).notNull().default('0'),
  vatRate: numeric('vat_rate', { precision: 5, scale: 2 }).notNull().default('21'),
  minTemp: numeric('min_temp', { precision: 5, scale: 1 }), maxTemp: numeric('max_temp', { precision: 5, scale: 1 }),
  brand: text('brand'), presentation: text('presentation'), imageUrl: text('image_url'),
  soldByWeight: boolean('sold_by_weight').notNull().default(false), tracksLots: boolean('tracks_lots').notNull().default(false),
  storage: text('storage').notNull().default('AMBIENTE'), // AMBIENTE | REFRIGERADO | CONGELADO
  minStock: qty('min_stock').notNull().default('0'), scalePlu: integer('scale_plu'), shelfLifeDays: integer('shelf_life_days'),
  active: boolean('active').notNull().default(true), createdAt: createdAt(),
}, (t) => [uniqueIndex('products_company_code').on(t.companyId, t.code), index('products_barcode').on(t.barcode)]);
export const stockBalances = pgTable('stock_balances', { warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id), productId: uuid('product_id').notNull().references(() => products.id), onHand: qty('on_hand').notNull().default('0') }, (t) => [primaryKey({ columns: [t.warehouseId, t.productId] })]);
export const stockMovements = pgTable('stock_movements', {
  id: id(), at: createdAt(), warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id), productId: uuid('product_id').notNull().references(() => products.id),
  delta: qty('delta').notNull(), kind: text('kind').notNull(), referenceType: text('reference_type'), referenceId: text('reference_id'), reason: text('reason'), userId: uuid('user_id'),
}, (t) => [index('stock_mov_product').on(t.productId, t.at)]);
export const lots = pgTable('lots', {
  id: id(), productId: uuid('product_id').notNull().references(() => products.id), lotCode: text('lot_code').notNull(), expiryDate: text('expiry_date'),
  status: text('status').notNull().default('ACTIVO'), // ACTIVO | BLOQUEADO | BAJA
  supplierId: uuid('supplier_id'), receivedAt: createdAt(),
}, (t) => [uniqueIndex('lots_product_code').on(t.productId, t.lotCode)]);
export const lotBalances = pgTable('lot_balances', { lotId: uuid('lot_id').notNull().references(() => lots.id), warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id), onHand: qty('on_hand').notNull().default('0') }, (t) => [primaryKey({ columns: [t.lotId, t.warehouseId] })]);

// ---------------------------------------------------------------- Clientes, proveedores, listas
export const priceLists = pgTable('price_lists', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), active: boolean('active').notNull().default(true) });
export const priceListItems = pgTable('price_list_items', { priceListId: uuid('price_list_id').notNull().references(() => priceLists.id, { onDelete: 'cascade' }), productId: uuid('product_id').notNull().references(() => products.id), price: numeric('price', { precision: 14, scale: 4 }).notNull() }, (t) => [primaryKey({ columns: [t.priceListId, t.productId] })]);
export const customers = pgTable('customers', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), code: text('code').notNull(),
  kind: text('kind').notNull().default('NORMAL'), // NORMAL | PROVISORIO | CONSUMIDOR_FINAL
  tradeName: text('trade_name').notNull(), legalName: text('legal_name'), cuit: text('cuit'), taxStatus: text('tax_status'), phone: text('phone'), address: text('address'), email: text('email'), notes: text('notes'),
  priceListId: uuid('price_list_id').references(() => priceLists.id), creditLimit: money('credit_limit'), salespersonId: uuid('salesperson_id').references(() => users.id),
  lat: numeric('lat', { precision: 9, scale: 6 }), lng: numeric('lng', { precision: 9, scale: 6 }), geoNote: text('geo_note'),
  openingHours: jsonb('opening_hours'), receivingHours: jsonb('receiving_hours'), serviceMinutes: integer('service_minutes'),
  deliveryRouteId: uuid('delivery_route_id'), paymentTermDays: integer('payment_term_days').notNull().default(0), creditBlocked: boolean('credit_blocked').notNull().default(false),
  whatsapp: text('whatsapp'), contactName: text('contact_name'), businessType: text('business_type'), visitDays: jsonb('visit_days'), visitWindow: text('visit_window'),
  active: boolean('active').notNull().default(true), createdAt: createdAt(),
}, (t) => [uniqueIndex('customers_company_code').on(t.companyId, t.code), index('customers_cuit').on(t.cuit)]);
export const suppliers = pgTable('suppliers', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), cuit: text('cuit'), phone: text('phone'), email: text('email'), address: text('address'),
  paymentTermDays: integer('payment_term_days').notNull().default(0), active: boolean('active').notNull().default(true), createdAt: createdAt(),
});
export const customerLedger = pgTable('customer_ledger', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  kind: text('kind').notNull(), // VENTA | AJUSTE_VENTA | ANULACION_VENTA | COBRO | ANULACION_COBRO | AJUSTE
  amount: money('amount').notNull(), saleId: uuid('sale_id'), paymentId: uuid('payment_id'), reason: text('reason'), userId: uuid('user_id').notNull().references(() => users.id), createdAt: createdAt(),
}, (t) => [index('cust_ledger_customer').on(t.customerId, t.createdAt)]);
export const supplierLedger = pgTable('supplier_ledger', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), supplierId: uuid('supplier_id').notNull().references(() => suppliers.id),
  kind: text('kind').notNull(), // COMPRA | ANULACION_COMPRA | PAGO | ANULACION_PAGO | AJUSTE
  amount: money('amount').notNull(), receiptId: uuid('receipt_id'), paymentId: uuid('payment_id'), reason: text('reason'), userId: uuid('user_id').notNull().references(() => users.id), createdAt: createdAt(),
}, (t) => [index('sup_ledger_supplier').on(t.supplierId, t.createdAt)]);

// ---------------------------------------------------------------- Cajas
export const cashSessions = pgTable('cash_sessions', {
  id: id(), cashRegisterId: uuid('cash_register_id').notNull().references(() => cashRegisters.id), openedById: uuid('opened_by_id').notNull().references(() => users.id),
  openedAt: createdAt(), openingAmount: money('opening_amount').notNull().default('0'), status: text('status').notNull().default('ABIERTA'),
  closedAt: timestamp('closed_at', { withTimezone: true }), countedAmount: money('counted_amount'), expectedAmount: money('expected_amount'), difference: money('difference'), closeNote: text('close_note'),
});
export const cashMovements = pgTable('cash_movements', {
  id: id(), sessionId: uuid('session_id').notNull().references(() => cashSessions.id), at: createdAt(),
  kind: text('kind').notNull(), // VENTA | COBRO | PAGO_PROVEEDOR | GASTO | INGRESO | EGRESO | ANULACION
  method: text('method').notNull().default('EFECTIVO'), amount: money('amount').notNull(), // con signo
  referenceType: text('reference_type'), referenceId: text('reference_id'), note: text('note'), userId: uuid('user_id'),
}, (t) => [index('cash_mov_session').on(t.sessionId)]);
export const payments = pgTable('payments', { // cobros a clientes
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  amount: money('amount').notNull(), method: text('method').notNull(), sessionId: uuid('session_id'), bankAccountId: uuid('bank_account_id'), chequeId: uuid('cheque_id'),
  status: text('status').notNull().default('VIGENTE'), note: text('note'), clientRequestId: text('client_request_id').unique(), userId: uuid('user_id').notNull().references(() => users.id), createdAt: createdAt(),
});

// ---------------------------------------------------------------- Compras
export const purchaseReceipts = pgTable('purchase_receipts', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), supplierId: uuid('supplier_id').notNull().references(() => suppliers.id), warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
  docType: text('doc_type').notNull().default('REMITO'), docNumber: text('doc_number').notNull(), docDate: text('doc_date').notNull(), vatTotal: money('vat_total').notNull().default('0'), total: money('total').notNull(),
  status: text('status').notNull().default('VIGENTE'), notes: text('notes'), userId: uuid('user_id').notNull().references(() => users.id), createdAt: createdAt(),
}, (t) => [uniqueIndex('receipts_unique_doc').on(t.supplierId, t.docType, t.docNumber)]);
export const purchaseReceiptLines = pgTable('purchase_receipt_lines', {
  id: id(), receiptId: uuid('receipt_id').notNull().references(() => purchaseReceipts.id), productId: uuid('product_id').notNull().references(() => products.id),
  quantity: qty('quantity').notNull(), unitCost: numeric('unit_cost', { precision: 14, scale: 4 }).notNull(), baseQuantity: qty('base_quantity').notNull(), lotCode: text('lot_code'), expiryDate: text('expiry_date'), temperature: numeric('temperature', { precision: 5, scale: 1 }),
});
export const supplierPayments = pgTable('supplier_payments', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), supplierId: uuid('supplier_id').notNull().references(() => suppliers.id),
  amount: money('amount').notNull(), method: text('method').notNull(), sessionId: uuid('session_id'), bankAccountId: uuid('bank_account_id'), chequeId: uuid('cheque_id'),
  status: text('status').notNull().default('VIGENTE'), note: text('note'), userId: uuid('user_id').notNull().references(() => users.id), createdAt: createdAt(),
});

// ---------------------------------------------------------------- Ventas
export const sales = pgTable('sales', {
  id: id(), branchId: uuid('branch_id').notNull().references(() => branches.id), pointOfSaleId: uuid('point_of_sale_id').notNull().references(() => pointsOfSale.id), cashRegisterId: uuid('cash_register_id'),
  customerId: uuid('customer_id').notNull().references(() => customers.id), number: integer('number').notNull(), clientRequestId: text('client_request_id').unique(),
  status: text('status').notNull().default('CONFIRMADA'), // BORRADOR|CONFIRMADA|PREPARADA|DESPACHADA|ENTREGADA|COMPLETA|ANULADA
  paymentTerm: text('payment_term').notNull().default('CONTADO'), subtotal: money('subtotal').notNull(), discount: money('discount').notNull().default('0'), total: money('total').notNull(),
  paid: money('paid').notNull().default('0'), notes: text('notes'), origin: text('origin').notNull().default('ONLINE'), deviceId: text('device_id'), clientCreatedAt: timestamp('client_created_at', { withTimezone: true }),
  deliveryDate: text('delivery_date'), fiscalStatus: text('fiscal_status').notNull().default('SIN_FACTURAR'), // SIN_FACTURAR | FACTURADA_PARCIAL | FACTURADA_MANUAL | FACTURADA_ARCA
  geoLat: numeric('geo_lat', { precision: 9, scale: 6 }), geoLng: numeric('geo_lng', { precision: 9, scale: 6 }), /* donde se levanto el pedido */ cancelReason: text('cancel_reason'), createdById: uuid('created_by_id').notNull().references(() => users.id), createdAt: createdAt(),
}, (t) => [uniqueIndex('sales_pos_number').on(t.pointOfSaleId, t.number), index('sales_customer').on(t.customerId, t.createdAt), index('sales_created').on(t.createdAt)]);
export const saleLines = pgTable('sale_lines', {
  id: id(), saleId: uuid('sale_id').notNull().references(() => sales.id), productId: uuid('product_id').notNull().references(() => products.id), description: text('description').notNull(),
  quantityRequested: qty('quantity_requested').notNull(), quantityDelivered: qty('quantity_delivered'), unitPrice: numeric('unit_price', { precision: 14, scale: 4 }).notNull(),
  unitCost: numeric('unit_cost', { precision: 14, scale: 4 }).notNull().default('0'), discount: money('discount').notNull().default('0'), total: money('total').notNull(),
}, (t) => [index('sale_lines_sale').on(t.saleId)]);
export const saleLineLots = pgTable('sale_line_lots', { id: id(), saleLineId: uuid('sale_line_id').notNull().references(() => saleLines.id), lotId: uuid('lot_id').notNull().references(() => lots.id), warehouseId: uuid('warehouse_id').notNull(), quantity: qty('quantity').notNull() });
export const fiscalVouchers = pgTable('fiscal_vouchers', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), type: text('type').notNull(), // FACTURA_A | FACTURA_B | FACTURA_C | NOTA_CREDITO_A | NOTA_CREDITO_B | NOTA_DEBITO_A | NOTA_DEBITO_B
  pointOfSale: integer('point_of_sale').notNull(), number: integer('number').notNull(), issueDate: text('issue_date').notNull(), customerId: uuid('customer_id').references(() => customers.id), cuit: text('cuit'),
  total: money('total').notNull(), cae: text('cae'), origin: text('origin').notNull().default('MANUAL'), status: text('status').notNull().default('VIGENTE'), userId: uuid('user_id').notNull().references(() => users.id), createdAt: createdAt(),
}, (t) => [uniqueIndex('vouchers_unique').on(t.companyId, t.type, t.pointOfSale, t.number)]);
export const voucherSales = pgTable('voucher_sales', { voucherId: uuid('voucher_id').notNull().references(() => fiscalVouchers.id), saleId: uuid('sale_id').notNull().references(() => sales.id), amount: money('amount').notNull() }, (t) => [primaryKey({ columns: [t.voucherId, t.saleId] })]);
export const visits = pgTable('visits', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id), userId: uuid('user_id').notNull().references(() => users.id),
  result: text('result').notNull(), // PEDIDO | SIN_PEDIDO | CERRADO | AUSENTE
  note: text('note'), lat: numeric('lat', { precision: 9, scale: 6 }), lng: numeric('lng', { precision: 9, scale: 6 }), clientRequestId: text('client_request_id').unique(), at: createdAt(),
});

// ---------------------------------------------------------------- Logística
export const deliveryRoutes = pgTable('delivery_routes', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), code: text('code').notNull(), name: text('name').notNull(), startTime: text('start_time').notNull().default('07:00'), active: boolean('active').notNull().default(true),
  kind: text('kind').notNull().default('REPARTO'), // REPARTO | PREVENTA
  weekday: integer('weekday'),
  weekdays: integer('weekdays').array(), // 1 = lunes ... 7 = domingo; null = sin día fijo
  defaultUserId: uuid('default_user_id').references(() => users.id), // el primero de userIds (compatibilidad)
  userIds: uuid('user_ids').array(), // choferes / preventistas de esta ruta (puede haber varios)
}, (t) => [uniqueIndex('routes_company_code').on(t.companyId, t.code)]);
export const deliveryRuns = pgTable('delivery_runs', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), routeId: uuid('route_id').notNull().references(() => deliveryRoutes.id), date: text('date').notNull(), driverId: uuid('driver_id').references(() => users.id),
  status: text('status').notNull().default('PLANIFICADA'), // PLANIFICADA | EN_CURSO | CERRADA
  vehicleId: uuid('vehicle_id'),
  startedAt: timestamp('started_at', { withTimezone: true }), closedAt: timestamp('closed_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('runs_route_date_driver').on(t.routeId, t.date, t.driverId)]);
export const runStops = pgTable('run_stops', {
  id: id(), runId: uuid('run_id').notNull().references(() => deliveryRuns.id), customerId: uuid('customer_id').notNull().references(() => customers.id), saleId: uuid('sale_id').references(() => sales.id),
  seq: integer('seq').notNull(), status: text('status').notNull().default('PENDIENTE'), // PENDIENTE | ENTREGADA | PARCIAL | NO_ENTREGADA
  etaSeconds: integer('eta_seconds'), arrivedAt: timestamp('arrived_at', { withTimezone: true }), doneAt: timestamp('done_at', { withTimezone: true }), note: text('note'), clientRequestId: text('client_request_id').unique(),
}, (t) => [index('run_stops_run').on(t.runId, t.seq)]);
/** Clientes fijos de una ruta semanal: se repiten en todas las jornadas de ese día hasta que se los saque. */
export const routeCustomers = pgTable('route_customers', {
  routeId: uuid('route_id').notNull().references(() => deliveryRoutes.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  position: integer('position').notNull().default(0), createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.routeId, t.customerId] })]);
/** Cada movimiento hecho desde el celular durante una jornada, con el lugar físico donde ocurrió. */
export const fieldEvents = pgTable('field_events', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), userId: uuid('user_id').notNull().references(() => users.id), runId: uuid('run_id').references(() => deliveryRuns.id),
  kind: text('kind').notNull(), // INICIO | ENTREGA | ENTREGA_PARCIAL | NO_ENTREGA | COBRO | PEDIDO | VISITA | CIERRE
  customerId: uuid('customer_id').references(() => customers.id), saleId: uuid('sale_id'), paymentId: uuid('payment_id'), stopId: uuid('stop_id'),
  amount: money('amount'), method: text('method'), result: text('result'), note: text('note'),
  lat: numeric('lat', { precision: 9, scale: 6 }), lng: numeric('lng', { precision: 9, scale: 6 }), accuracy: integer('accuracy'),
  at: createdAt(), clientRequestId: text('client_request_id').unique(),
}, (t) => [index('field_events_run').on(t.runId, t.at), index('field_events_user').on(t.userId, t.at)]);
/** Posición compartida en vivo por el celular (cada ~30 s mientras la jornada está en curso). */
export const locationPings = pgTable('location_pings', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), userId: uuid('user_id').notNull().references(() => users.id), runId: uuid('run_id'),
  lat: numeric('lat', { precision: 9, scale: 6 }).notNull(), lng: numeric('lng', { precision: 9, scale: 6 }).notNull(), accuracy: integer('accuracy'), at: createdAt(),
}, (t) => [index('pings_user_at').on(t.userId, t.at), index('pings_run').on(t.runId, t.at)]);
/** Rendición: lo que el sistema dice que el repartidor debe tener contra lo que entregó de verdad. */
export const runSettlements = pgTable('run_settlements', {
  runId: uuid('run_id').primaryKey().references(() => deliveryRuns.id), expectedCash: money('expected_cash').notNull(), expectedTransfer: money('expected_transfer').notNull().default('0'), expectedOther: money('expected_other').notNull().default('0'),
  countedCash: money('counted_cash').notNull(), countedOther: money('counted_other').notNull().default('0'), difference: money('difference').notNull(), note: text('note'), settledById: uuid('settled_by_id').notNull().references(() => users.id), settledAt: createdAt(),
});
export const routeSuggestions = pgTable('route_suggestions', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), runId: uuid('run_id').references(() => deliveryRuns.id), userId: uuid('user_id').notNull().references(() => users.id),
  kind: text('kind').notNull(), // REORDEN_REPARTO | PLAN_VISITAS
  signature: text('signature').notNull(), payload: jsonb('payload').notNull(), status: text('status').notNull().default('PENDIENTE'), decidedAt: timestamp('decided_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('suggestions_sig').on(t.userId, t.kind, t.signature)]);

// ---------------------------------------------------------------- Finanzas
export const bankAccounts = pgTable('bank_accounts', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), kind: text('kind').notNull().default('BANCO'), // BANCO | BILLETERA | CAJA_FUERTE
  bank: text('bank'), cbu: text('cbu'), alias: text('alias'), openingBalance: money('opening_balance').notNull().default('0'), openingDate: text('opening_date'), active: boolean('active').notNull().default(true),
});
export const treasuryMovements = pgTable('treasury_movements', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), bankAccountId: uuid('bank_account_id').notNull().references(() => bankAccounts.id), date: text('date').notNull(),
  direction: text('direction').notNull(), amount: money('amount').notNull(), kind: text('kind').notNull(), concept: text('concept').notNull(), reference: text('reference'), referenceType: text('reference_type'), referenceId: text('reference_id'),
  counterAccountId: uuid('counter_account_id'), reconciled: boolean('reconciled').notNull().default(false), reversesId: uuid('reverses_id'), userId: uuid('user_id'), createdAt: createdAt(),
}, (t) => [index('treasury_acc').on(t.bankAccountId, t.date)]);
export const cheques = pgTable('cheques', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), kind: text('kind').notNull(), // RECIBIDO | PROPIO
  number: text('number').notNull(), bank: text('bank').notNull(), issuerName: text('issuer_name'), issuerCuit: text('issuer_cuit'), amount: money('amount').notNull(), issueDate: text('issue_date').notNull(), dueDate: text('due_date').notNull(),
  status: text('status').notNull(), // RECIBIDO: EN_CARTERA|DEPOSITADO|ACREDITADO|RECHAZADO|ENDOSADO|ANULADO ; PROPIO: EMITIDO|DEBITADO|ANULADO
  customerId: uuid('customer_id'), supplierId: uuid('supplier_id'), supplierPaymentId: uuid('supplier_payment_id'), bankAccountId: uuid('bank_account_id'), statusDate: text('status_date'), rejectReason: text('reject_reason'), createdAt: createdAt(),
}, (t) => [uniqueIndex('cheques_unique').on(t.companyId, t.kind, t.bank, t.number)]);
export const expenseCategories = pgTable('expense_categories', { id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), group: text('group').notNull().default('administracion') }, (t) => [uniqueIndex('exp_cat_unique').on(t.companyId, t.name)]);
export const expenses = pgTable('expenses', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), categoryId: uuid('category_id').notNull().references(() => expenseCategories.id), supplierId: uuid('supplier_id'), date: text('date').notNull(), description: text('description').notNull(),
  net: money('net').notNull(), vat: money('vat').notNull().default('0'), total: money('total').notNull(), voucherType: text('voucher_type'), voucherNumber: text('voucher_number'), dueDate: text('due_date'),
  payMethod: text('pay_method'), cashSessionId: uuid('cash_session_id'), bankAccountId: uuid('bank_account_id'), paidAt: text('paid_at'), status: text('status').notNull().default('A_PAGAR'), clientRequestId: text('client_request_id').unique(), userId: uuid('user_id'), createdAt: createdAt(),
});
export const chartAccounts = pgTable('chart_accounts', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), code: text('code').notNull(), name: text('name').notNull(), type: text('type').notNull(), // ACTIVO|PASIVO|PATRIMONIO|INGRESO|EGRESO
  parentId: uuid('parent_id'), imputable: boolean('imputable').notNull().default(true), systemKey: text('system_key'), active: boolean('active').notNull().default(true),
}, (t) => [uniqueIndex('chart_unique').on(t.companyId, t.code)]);
export const journalEntries = pgTable('journal_entries', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), number: integer('number').notNull(), date: text('date').notNull(), description: text('description').notNull(),
  sourceType: text('source_type'), sourceId: text('source_id'), status: text('status').notNull().default('VIGENTE'), reversesId: uuid('reverses_id'), userId: uuid('user_id'), createdAt: createdAt(),
}, (t) => [uniqueIndex('journal_number').on(t.companyId, t.number), uniqueIndex('journal_source').on(t.companyId, t.sourceType, t.sourceId)]);
export const journalLines = pgTable('journal_lines', { id: id(), entryId: uuid('entry_id').notNull().references(() => journalEntries.id), accountId: uuid('account_id').notNull().references(() => chartAccounts.id), debit: money('debit').notNull().default('0'), credit: money('credit').notNull().default('0'), note: text('note') }, (t) => [index('journal_lines_account').on(t.accountId)]);

export const alertSnoozes = pgTable('alert_snoozes', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), userId: uuid('user_id').notNull().references(() => users.id), alertKey: text('alert_key').notNull(), until: timestamp('until', { withTimezone: true }).notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex('alert_snoozes_user_key').on(t.userId, t.alertKey)]);

// ---------------------------------------------------------------- Portal de clientes (fase 10)
export const portalUsers = pgTable('portal_users', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  username: text('username').notNull().unique(), fullName: text('full_name').notNull(), role: text('role').notNull().default('COMPRADOR'), // DUENO | ENCARGADO | COMPRADOR | ADMINISTRACION | PERSONAL
  perms: jsonb('perms').notNull().default(sql`'[]'::jsonb`), passwordHash: text('password_hash').notNull(), status: text('status').notNull().default('ACTIVO'), // PENDIENTE | ACTIVO | RECHAZADO
  active: boolean('active').notNull().default(true), failedLogins: integer('failed_logins').notNull().default(0), lockedUntil: timestamp('locked_until', { withTimezone: true }), lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  resetHash: text('reset_hash'), resetExpires: timestamp('reset_expires', { withTimezone: true }), phone: text('phone'),
  prefs: jsonb('prefs').notNull().default(sql`'{"pedidos":true,"facturas":true,"pagos":true,"promociones":false,"horarios":true}'::jsonb`), createdAt: createdAt(),
}, (t) => [index('portal_users_customer').on(t.customerId)]);
export const portalInvites = pgTable('portal_invites', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  codeHash: text('code_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), usedAt: timestamp('used_at', { withTimezone: true }), createdById: uuid('created_by_id').notNull().references(() => users.id), createdAt: createdAt(),
});
export const customerContacts = pgTable('customer_contacts', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  name: text('name').notNull(), position: text('position'), phone: text('phone'), email: text('email'), notes: text('notes'), createdAt: createdAt(),
}, (t) => [index('customer_contacts_customer').on(t.customerId)]);
export const customerFavorites = pgTable('customer_favorites', { customerId: uuid('customer_id').notNull().references(() => customers.id), productId: uuid('product_id').notNull().references(() => products.id), createdAt: createdAt() }, (t) => [primaryKey({ columns: [t.customerId, t.productId] })]);
export const promotions = pgTable('promotions', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), description: text('description'), productId: uuid('product_id').references(() => products.id), categoryId: uuid('category_id').references(() => productCategories.id),
  discountPct: numeric('discount_pct', { precision: 5, scale: 2 }).notNull(), minQuantity: qty('min_quantity').notNull().default('0'), validFrom: text('valid_from').notNull(), validTo: text('valid_to').notNull(), active: boolean('active').notNull().default(true), createdAt: createdAt(),
});
export const claims = pgTable('claims', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), number: integer('number').notNull(), customerId: uuid('customer_id').notNull().references(() => customers.id), saleId: uuid('sale_id').references(() => sales.id), ledgerId: uuid('ledger_id'),
  kind: text('kind').notNull(), // FALTANTE | PRODUCTO_EQUIVOCADO | CALIDAD | DIFERENCIA_PESO | FACTURACION | COBRANZA | DEMORA | DEVOLUCION
  description: text('description').notNull(), photos: jsonb('photos').notNull().default(sql`'[]'::jsonb`), status: text('status').notNull().default('ABIERTO'), // ABIERTO | EN_REVISION | RESUELTO | RECHAZADO
  assignedToId: uuid('assigned_to_id').references(() => users.id), resolution: text('resolution'), portalUserId: uuid('portal_user_id'), createdById: uuid('created_by_id').references(() => users.id), resolvedAt: timestamp('resolved_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('claims_company_number').on(t.companyId, t.number), index('claims_customer').on(t.customerId)]);
export const customerChangeRequests = pgTable('customer_change_requests', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id), changes: jsonb('changes').notNull(),
  status: text('status').notNull().default('PENDIENTE'), // PENDIENTE | APROBADA | RECHAZADA
  portalUserId: uuid('portal_user_id'), decidedById: uuid('decided_by_id').references(() => users.id), decidedAt: timestamp('decided_at', { withTimezone: true }), note: text('note'), createdAt: createdAt(),
});
export const customerNotifications = pgTable('customer_notifications', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  category: text('category').notNull(), // pedidos | facturas | pagos | promociones | horarios
  title: text('title').notNull(), body: text('body'), saleId: uuid('sale_id'), createdAt: createdAt(),
}, (t) => [index('cust_notif_customer').on(t.customerId, t.createdAt)]);
export const notificationReads = pgTable('notification_reads', { notificationId: uuid('notification_id').notNull().references(() => customerNotifications.id), portalUserId: uuid('portal_user_id').notNull().references(() => portalUsers.id), readAt: createdAt() }, (t) => [primaryKey({ columns: [t.notificationId, t.portalUserId] })]);

// ---------------------------------------------------------------- Dispositivos (fase 11)
export const devices = pgTable('devices', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), kind: text('kind').notNull(), // BALANZA | IMPRESORA | LECTOR | OTRO
  code: text('code').notNull(), name: text('name').notNull(), manufacturer: text('manufacturer'), model: text('model'),
  protocol: text('protocol').notNull().default('MANUAL'), // MANUAL | SIMULADOR | ADAPTADOR_FABRICANTE
  connection: jsonb('connection').notNull().default(sql`'{}'::jsonb`), config: jsonb('config').notNull().default(sql`'{}'::jsonb`),
  branchId: uuid('branch_id').references(() => branches.id), warehouseId: uuid('warehouse_id').references(() => warehouses.id), cashRegisterId: uuid('cash_register_id').references(() => cashRegisters.id), notes: text('notes'),
  keyHash: text('key_hash'), active: boolean('active').notNull().default(true),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }), lastStatus: text('last_status'), lastErrorCode: text('last_error_code'), lastTransmissionAt: timestamp('last_transmission_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('devices_company_code').on(t.companyId, t.code), index('devices_key').on(t.keyHash)]);
export const deviceEvents = pgTable('device_events', {
  id: id(), deviceId: uuid('device_id').notNull().references(() => devices.id), kind: text('kind').notNull(), ok: boolean('ok').notNull().default(true), detail: text('detail'), createdAt: createdAt(),
}, (t) => [index('device_events_device').on(t.deviceId, t.createdAt)]);
export const scaleReadings = pgTable('scale_readings', {
  id: id(), deviceId: uuid('device_id').notNull().references(() => devices.id), branchId: uuid('branch_id'), status: text('status').notNull(), // OK | DESCONECTADA | ERROR
  weight: qty('weight').notNull().default('0'), tare: qty('tare').notNull().default('0'), unit: text('unit').notNull().default('kg'), stable: boolean('stable').notNull().default(false), plu: integer('plu'), productId: uuid('product_id'), errorCode: text('error_code'),
  measuredAt: timestamp('measured_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [index('scale_readings_device').on(t.deviceId, t.createdAt)]);
export const barcodeFormats = pgTable('barcode_formats', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), manufacturer: text('manufacturer'), model: text('model'),
  prefix: text('prefix').notNull(), idDigits: integer('id_digits').notNull(), valueKind: text('value_kind').notNull().default('WEIGHT'), // WEIGHT | AMOUNT
  valueDigits: integer('value_digits').notNull(), decimals: integer('decimals').notNull().default(3), checkDigit: text('check_digit').notNull().default('EAN13'), // EAN13 | NONE
  verified: boolean('verified').notNull().default(false), active: boolean('active').notNull().default(true), createdAt: createdAt(),
});
export const labelTemplates = pgTable('label_templates', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), name: text('name').notNull(), widthMm: integer('width_mm').notNull().default(60), heightMm: integer('height_mm').notNull().default(40),
  fields: jsonb('fields').notNull(), formatId: uuid('format_id').references(() => barcodeFormats.id), active: boolean('active').notNull().default(true), createdAt: createdAt(),
});

// ---------------------------------------------------------------- Calidad y cadena de frío (fase 12)
const temp = (n: string) => numeric(n, { precision: 5, scale: 1 });
export const coldChambers = pgTable('cold_chambers', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), code: text('code').notNull(), name: text('name').notNull(), kind: text('kind').notNull().default('CAMARA'), // CAMARA | FREEZER | HELADERA | OTRO
  branchId: uuid('branch_id').references(() => branches.id), warehouseId: uuid('warehouse_id').references(() => warehouses.id), location: text('location'), minTemp: temp('min_temp').notNull(), maxTemp: temp('max_temp').notNull(), active: boolean('active').notNull().default(true), createdAt: createdAt(),
}, (t) => [uniqueIndex('chambers_company_code').on(t.companyId, t.code)]);
export const vehicles = pgTable('vehicles', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), plate: text('plate').notNull(), name: text('name').notNull(), minTemp: temp('min_temp'), maxTemp: temp('max_temp'), hasSensor: boolean('has_sensor').notNull().default(false), active: boolean('active').notNull().default(true), createdAt: createdAt(),
}, (t) => [uniqueIndex('vehicles_company_plate').on(t.companyId, t.plate)]);
export const temperatureLogs = pgTable('temperature_logs', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), chamberId: uuid('chamber_id').references(() => coldChambers.id), vehicleId: uuid('vehicle_id').references(() => vehicles.id), runId: uuid('run_id').references(() => deliveryRuns.id),
  phase: text('phase').notNull().default('CAMARA'), // CAMARA | SALIDA | RECORRIDO | LLEGADA | RECEPCION
  temperature: temp('temperature').notNull(), minAllowed: temp('min_allowed'), maxAllowed: temp('max_allowed'), inRange: boolean('in_range').notNull(), source: text('source').notNull().default('MANUAL'), // MANUAL | SENSOR
  deviceId: uuid('device_id'), userId: uuid('user_id').references(() => users.id), notes: text('notes'), measuredAt: timestamp('measured_at', { withTimezone: true }).notNull().defaultNow(), createdAt: createdAt(),
}, (t) => [index('temp_logs_chamber').on(t.chamberId, t.measuredAt), index('temp_logs_run').on(t.runId)]);
export const qualityIncidents = pgTable('quality_incidents', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), number: integer('number').notNull(),
  kind: text('kind').notNull(), // RUPTURA_FRIO | ENVASE_DANADO | CONTAMINACION | CALIDAD | LOTE_OBSERVADO | VENCIMIENTO | RECLAMO_PROVEEDOR | OTRO
  description: text('description').notNull(), lotId: uuid('lot_id').references(() => lots.id), productId: uuid('product_id').references(() => products.id), chamberId: uuid('chamber_id').references(() => coldChambers.id), vehicleId: uuid('vehicle_id').references(() => vehicles.id), runId: uuid('run_id').references(() => deliveryRuns.id),
  status: text('status').notNull().default('ABIERTO'), // ABIERTO | EN_INVESTIGACION | CERRADO
  resolution: text('resolution'), reportedById: uuid('reported_by_id').references(() => users.id), closedById: uuid('closed_by_id').references(() => users.id), closedAt: timestamp('closed_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('incidents_company_number').on(t.companyId, t.number)]);
export const correctiveActions = pgTable('corrective_actions', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), incidentId: uuid('incident_id').notNull().references(() => qualityIncidents.id), description: text('description').notNull(), responsibleId: uuid('responsible_id').references(() => users.id), dueDate: text('due_date'),
  status: text('status').notNull().default('PENDIENTE'), // PENDIENTE | HECHA
  doneNote: text('done_note'), doneAt: timestamp('done_at', { withTimezone: true }), createdById: uuid('created_by_id').references(() => users.id), createdAt: createdAt(),
});
export const quarantineHolds = pgTable('quarantine_holds', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), lotId: uuid('lot_id').notNull().references(() => lots.id),
  kind: text('kind').notNull(), // RUPTURA_FRIO | ENVASE_DANADO | CONTAMINACION | CALIDAD | LOTE_OBSERVADO | VENCIMIENTO | RECLAMO_PROVEEDOR | RETIRO | OTRO
  reason: text('reason').notNull(), incidentId: uuid('incident_id').references(() => qualityIncidents.id), recallId: uuid('recall_id'),
  status: text('status').notNull().default('ACTIVA'), // ACTIVA | LIBERADA | DESCARTADA
  placedById: uuid('placed_by_id').references(() => users.id), placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(), resolvedById: uuid('resolved_by_id').references(() => users.id), resolvedAt: timestamp('resolved_at', { withTimezone: true }), resolutionNote: text('resolution_note'),
}, (t) => [index('holds_lot').on(t.lotId, t.status)]);
export const foodRecalls = pgTable('food_recalls', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), number: integer('number').notNull(), reason: text('reason').notNull(), status: text('status').notNull().default('ABIERTO'), // ABIERTO | CERRADO
  disposition: text('disposition'), createdById: uuid('created_by_id').references(() => users.id), closedById: uuid('closed_by_id').references(() => users.id), closedAt: timestamp('closed_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [uniqueIndex('recalls_company_number').on(t.companyId, t.number)]);
export const recallLots = pgTable('recall_lots', { recallId: uuid('recall_id').notNull().references(() => foodRecalls.id), lotId: uuid('lot_id').notNull().references(() => lots.id), onHandAtStart: qty('on_hand_at_start').notNull().default('0'), disposedAt: timestamp('disposed_at', { withTimezone: true }) }, (t) => [primaryKey({ columns: [t.recallId, t.lotId] })]);
export const recallCustomers = pgTable('recall_customers', {
  id: id(), recallId: uuid('recall_id').notNull().references(() => foodRecalls.id), customerId: uuid('customer_id').notNull().references(() => customers.id), lotId: uuid('lot_id').notNull().references(() => lots.id), saleId: uuid('sale_id').references(() => sales.id),
  quantityDelivered: qty('quantity_delivered').notNull(), status: text('status').notNull().default('PENDIENTE'), // PENDIENTE | NOTIFICADO | DEVUELTO
  notifiedAt: timestamp('notified_at', { withTimezone: true }), notifyChannel: text('notify_channel'), notifyNote: text('notify_note'), quantityReturned: qty('quantity_returned').notNull().default('0'), returnNote: text('return_note'), returnedAt: timestamp('returned_at', { withTimezone: true }),
}, (t) => [index('recall_customers_recall').on(t.recallId)]);

export const messages = pgTable('messages', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), channel: text('channel').notNull(), // EMAIL | WHATSAPP
  toAddress: text('to_address'), toName: text('to_name'), subject: text('subject'), body: text('body').notNull(), kind: text('kind').notNull().default('LIBRE'),
  status: text('status').notNull().default('PENDIENTE'), // PENDIENTE | ENVIADO | ERROR | MANUAL (WhatsApp por enlace, falta confirmar) | CONFIRMADO
  attempts: integer('attempts').notNull().default(0), error: text('error'), customerId: uuid('customer_id'), supplierId: uuid('supplier_id'), userId: uuid('user_id'), refType: text('ref_type'), refId: text('ref_id'),
  createdById: uuid('created_by_id'), sentAt: timestamp('sent_at', { withTimezone: true }), createdAt: createdAt(),
});

/** Respuesta guardada de cada operación enviada con clave de idempotencia: si un dispositivo reintenta lo mismo, se devuelve lo ya hecho y no se duplica. */
export const idempotencyKeys = pgTable('idempotency_keys', { userId: uuid('user_id').notNull(), key: text('key').notNull(), method: text('method').notNull(), path: text('path').notNull(), status: integer('status').notNull(), body: jsonb('body'), createdAt: createdAt() }, (t) => [uniqueIndex('idem_user_key').on(t.userId, t.key)]);
/** Contador de cambios de la empresa: sube con cada modificación. Los dispositivos lo consultan para saber cuándo volver a leer los datos compartidos. */
export const companyRevisions = pgTable('company_revisions', { companyId: uuid('company_id').primaryKey(), rev: integer('rev').notNull().default(0), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(sql`now()`) });

/** Meta de venta y comisión de cada vendedor por mes (month = AAAA-MM). */
export const sellerGoals = pgTable('seller_goals', {
  id: id(), companyId: uuid('company_id').notNull().references(() => companies.id), userId: uuid('user_id').notNull().references(() => users.id), month: text('month').notNull(),
  targetAmount: money('target_amount').notNull().default('0'), commissionPct: numeric('commission_pct', { precision: 5, scale: 2 }).notNull().default('0'), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('seller_goals_user_month').on(t.userId, t.month)]);
