# ERP Distribuidora (fases 1 a 11)

ERP para una distribuidora de alimentos: sucursales, productos por peso/unidad, lotes y vencimientos (FEFO), cadena de frío, compras, ventas de mostrador, preventa y reparto con modo sin conexión, cuentas corrientes, tesorería, contabilidad, reportes, alertas y reposición.

> Esta es una versión **reconstruida desde cero** (se perdió el entorno anterior); puede diferir en detalles de la versión previa.

## Qué incluye

| Fase | Contenido |
|---|---|
| 1 | Empresa, sucursales, depósitos, puntos de venta, cajas, usuarios, roles y permisos, auditoría |
| 2 | Productos (peso/unidad), stock, lotes con FEFO, ajustes y transferencias, balanza (EAN-13 de peso variable, exportación de PLU) |
| 3 | Clientes (incluye provisorios), proveedores, listas de precios, cuenta corriente, cobros |
| 4 | Compras (ingreso de mercadería con lote y vencimiento), pagos a proveedores, cajas con arqueo |
| 5 | Ventas de mostrador, preventa, sincronización sin conexión, facturación manual (comprobante ↔ ventas, N:M) |
| 6 | Logística: rutas, repartos, optimizador de recorrido, sugerencias de reorden que el chofer acepta o rechaza, plan de visitas |
| 7 | Tesorería (cuentas, cheques, gastos, flujo de fondos) y contabilidad automática (diario, mayor, balances, resultados, libro IVA) |
| 8 | Reportes: ventas por producto/cliente/categoría/vendedor, margen, ABC, antigüedad de deuda, valor del stock |
| 9 | Alertas calculadas al momento, posponibles, y reposición sugerida |
| 10 | **Portal de clientes** (`/portal/`): registro con validación, usuarios por comercio con permisos, catálogo con precios propios y promociones, pedidos con seguimiento, estado de cuenta (PDF), reclamos, datos del comercio con cambios validados, avisos |
| 11 | **Dispositivos**: registro de balanzas/impresoras/lectores, lectura segura de peso, códigos de peso variable configurables, etiquetas con código de barras, exportación de PLU, servicio conector (`connector/`) con simulador |

La app web (PWA) funciona en Windows, Android e iOS desde el navegador y se puede instalar como aplicación.

## Cómo arrancarlo (sin instalar base de datos)

Requiere Node.js 20 o superior.

```bash
npm run install:all
npm run build
cp .env.example backend/.env      # editá JWT_SECRET y la clave del administrador
# Cargar el entorno y crear la empresa y el usuario administrador:
cd backend && set -a && . ./.env && set +a && npm run seed && npm start
```

Abrí http://localhost:3000 e ingresá con el usuario administrador. Para probar con datos de ejemplo usá `npm run seed:demo` (usuarios `admin`, `prev`, `chofer`, `coord`, con clave `clave-larga-123` salvo el administrador, que usa `ADMIN_PASSWORD`).

Con `DATABASE_URL=postgres://...` usa PostgreSQL; con `pglite://./data/erp` guarda todo en un archivo local (apto para probar o para una instalación chica).

## Instalarlo en el celular

La app es una PWA. Para instalarla en Android o iOS el servidor tiene que estar en **HTTPS** (por ejemplo detrás de un proxy con certificado). Después, desde el navegador: "Agregar a la pantalla de inicio". Sin conexión funciona con lo que ya descargó (catálogo, clientes, repartos del día) y envía lo pendiente al volver la red.

## Pruebas

```bash
npm test      # 107 pruebas de integración (Jest + supertest) sobre base en memoria
```

## Balanzas y dispositivos

En la app interna, **Dispositivos**: registrar la balanza (la clave del conector se muestra una sola vez), probar la comunicación, ver estado/errores, exportar PLU, configurar el formato del código de peso variable y armar/imprimir etiquetas. La PC conectada a la balanza corre el servicio de `connector/` (ver `connector/README.md`). **Hoy solo hay simulador y carga manual**: los adaptadores de KRETZ y Systel CuoraMax se escriben cuando se confirme el modelo y el protocolo oficial.

## Portal de clientes

Los clientes entran en `http://tu-servidor:3000/portal/` (misma instalación, otra aplicación). Para habilitar a un comercio: en la app interna, **Portal de clientes → Usuarios → Generar código de invitación** (alta inmediata) o dejar que el cliente se registre con su CUIT y aprobarlo ahí mismo. La recuperación de contraseña usa un código que entrega la distribuidora (el envío por mail llega con la fase 13).

Más detalles de diseño y limitaciones: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).
