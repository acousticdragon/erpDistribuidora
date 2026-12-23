export const PERMISSIONS: Record<string, string> = {
  'organizacion.ver': 'Ver empresa, sucursales, depósitos y cajas', 'organizacion.gestionar': 'Administrar empresa, sucursales, depósitos y puntos de venta',
  'usuarios.ver': 'Ver usuarios', 'usuarios.gestionar': 'Crear y modificar usuarios y roles', 'auditoria.ver': 'Consultar la auditoría',
  'productos.ver': 'Ver productos', 'productos.gestionar': 'Crear y modificar productos y listas de precios', 'productos.ver_costos': 'Ver costos de los productos', 'productos.cambiar_precios': 'Cambiar precios y costos (incluye la actualización masiva)',
  'inventario.ver': 'Ver stock y lotes', 'inventario.ingresar': 'Ingresar mercadería', 'inventario.ajustar': 'Ajustar, transferir y dar de baja stock y lotes', 'balanza.gestionar': 'Exportar precios a la balanza',
  'calidad.ver': 'Ver calidad, cadena de frío y trazabilidad', 'calidad.registrar': 'Registrar temperaturas e incidentes', 'calidad.gestionar': 'Configurar cámaras y parámetros, acciones correctivas, retiros', 'calidad.liberar': 'Liberar mercadería en cuarentena (responsable habilitado)',
  'dispositivos.ver': 'Ver balanzas, impresoras y lectores', 'dispositivos.gestionar': 'Registrar y configurar dispositivos, formatos de código y etiquetas', 'dispositivos.usar': 'Leer la balanza e imprimir etiquetas',
  'comunicaciones.ver': 'Ver mensajes enviados (mail y WhatsApp)', 'comunicaciones.enviar': 'Enviar mensajes a clientes y proveedores', 'comunicaciones.gestionar': 'Configurar el envío de mails',
  'portal.gestionar': 'Administrar el portal de clientes (usuarios, altas, promociones)', 'reclamos.gestionar': 'Atender reclamos de clientes',
  'clientes.ver': 'Ver clientes', 'clientes.gestionar': 'Crear y modificar clientes', 'clientes.credito': 'Configurar crédito de clientes', 'clientes.crear_movil': 'Crear clientes desde la app del celular',
  'cuentacorriente.ver': 'Ver cuentas corrientes de clientes', 'cobranzas.registrar': 'Registrar cobros',
  'proveedores.ver': 'Ver proveedores', 'proveedores.gestionar': 'Administrar proveedores', 'proveedores.cuenta_corriente': 'Ver deuda con proveedores',
  'compras.ver': 'Ver compras', 'compras.crear': 'Registrar compras', 'compras.anular': 'Anular compras', 'compras.sugerencias': 'Ver sugerencias de reposición', 'pagos.registrar': 'Pagar a proveedores',
  'cajas.operar': 'Abrir y cerrar caja propia', 'cajas.supervisar': 'Ver y cerrar cualquier caja', 'cajas.movimientos': 'Registrar ingresos y egresos de caja',
  'ventas.ver': 'Ver todas las ventas', 'ventas.ver_propias': 'Ver las ventas propias', 'ventas.ver_todas_sucursales': 'Ver datos de todas las sucursales', 'ventas.crear': 'Registrar ventas', 'ventas.mostrador': 'Vender en el mostrador (venta inmediata y cobro)', 'pedidos.tomar': 'Levantar pedidos en la calle (preventa)',
  'ventas.anular': 'Anular ventas', 'ventas.cambiar_precio': 'Cambiar precios en la venta', 'ventas.descuentos': 'Aplicar descuentos', 'ventas.exceder_credito': 'Vender por encima del límite de crédito',
  'facturacion.ver': 'Ver comprobantes fiscales', 'facturacion.cargar': 'Cargar comprobantes fiscales',
  'visitas.registrar': 'Registrar visitas a clientes', 'logistica.ver': 'Ver repartos', 'logistica.gestionar': 'Planificar repartos y rutas', 'logistica.repartir': 'Hacer los repartos asignados',
  'tesoreria.ver': 'Ver tesorería', 'tesoreria.operar': 'Operar cuentas bancarias', 'cheques.gestionar': 'Gestionar cheques',
  'gastos.ver': 'Ver gastos', 'gastos.registrar': 'Registrar gastos', 'gastos.anular': 'Anular gastos',
  'contabilidad.ver': 'Ver contabilidad', 'contabilidad.gestionar': 'Registrar asientos y plan de cuentas', 'iva.ver': 'Ver libro IVA',
  'reportes.ver': 'Ver reportes', 'reportes.margenes': 'Ver costos y márgenes en reportes', 'alertas.ver': 'Ver el centro de alertas',
};
const ALL = Object.keys(PERMISSIONS);
const only = (...p: string[]) => { for (const x of p) if (!PERMISSIONS[x]) throw new Error(`Permiso inexistente: ${x}`); return p; };

export const SYSTEM_ROLES: Record<string, { description: string; permissions: string[] }> = {
  Administrador: { description: 'Acceso total', permissions: ALL },
  Gerente: { description: 'Gestión completa menos usuarios', permissions: ALL.filter((p) => p !== 'usuarios.gestionar') },
  Administrativo: { description: 'Administración diaria: precios, costos, compras y comprobantes (sin usuarios ni configuración)', permissions: only('productos.ver', 'productos.gestionar', 'productos.ver_costos', 'productos.cambiar_precios', 'inventario.ver', 'compras.ver', 'compras.crear', 'compras.sugerencias', 'proveedores.ver', 'proveedores.gestionar', 'ventas.ver', 'clientes.ver', 'clientes.gestionar', 'facturacion.ver', 'facturacion.cargar', 'alertas.ver', 'organizacion.ver') },
  Cajero: { description: 'Vende y cobra en el mostrador', permissions: only('ventas.mostrador', 'ventas.crear', 'ventas.ver_propias', 'cajas.operar', 'productos.ver', 'clientes.ver', 'clientes.gestionar', 'inventario.ver', 'cuentacorriente.ver', 'cobranzas.registrar', 'organizacion.ver', 'dispositivos.usar') },
  Preventista: { description: 'Toma pedidos en la calle (cartera propia, funciona sin conexión)', permissions: only('clientes.crear_movil', 'pedidos.tomar', 'ventas.crear', 'ventas.ver_propias', 'productos.ver', 'clientes.ver', 'clientes.gestionar', 'inventario.ver', 'cuentacorriente.ver', 'visitas.registrar', 'organizacion.ver', 'logistica.ver') },
  Chofer: { description: 'Hace los repartos asignados y cobra', permissions: only('calidad.registrar', 'logistica.repartir', 'logistica.ver', 'ventas.ver_propias', 'productos.ver', 'clientes.ver', 'cuentacorriente.ver', 'cobranzas.registrar', 'organizacion.ver') },
  'Coordinador de logística': { description: 'Planifica repartos y rutas', permissions: only('ventas.mostrador', 'pedidos.tomar', 'calidad.ver', 'alertas.ver', 'logistica.ver', 'logistica.gestionar', 'ventas.ver', 'ventas.crear', 'clientes.ver', 'clientes.gestionar', 'productos.ver', 'inventario.ver', 'organizacion.ver', 'usuarios.ver') },
  'Encargado de depósito': { description: 'Stock, lotes, compras y balanza', permissions: only('alertas.ver', 'compras.sugerencias', 'productos.ver', 'inventario.ver', 'inventario.ingresar', 'inventario.ajustar', 'balanza.gestionar', 'calidad.ver', 'calidad.registrar', 'calidad.gestionar', 'dispositivos.ver', 'dispositivos.usar', 'compras.ver', 'compras.crear', 'proveedores.ver', 'ventas.ver', 'organizacion.ver') },
  Tesorero: { description: 'Bancos, cheques, pagos y gastos', permissions: only('alertas.ver', 'tesoreria.ver', 'tesoreria.operar', 'cheques.gestionar', 'pagos.registrar', 'proveedores.cuenta_corriente', 'gastos.ver', 'gastos.registrar', 'gastos.anular', 'cajas.supervisar', 'cajas.movimientos', 'proveedores.ver', 'clientes.ver', 'cuentacorriente.ver', 'organizacion.ver') },
  Contador: { description: 'Contabilidad e IVA (solo consulta de la operación)', permissions: only('alertas.ver', 'contabilidad.ver', 'contabilidad.gestionar', 'iva.ver', 'tesoreria.ver', 'gastos.ver', 'facturacion.ver', 'compras.ver', 'ventas.ver', 'ventas.ver_todas_sucursales', 'clientes.ver', 'proveedores.ver', 'organizacion.ver', 'reportes.ver', 'reportes.margenes') },
  Auditor: { description: 'Solo lectura de todo', permissions: ALL.filter((p) => p.endsWith('.ver')) },
};
