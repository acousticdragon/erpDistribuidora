# ERP Distribuidora (fases 1 a 13 y 15)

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
| 12 | **Calidad y cadena de frío**: cámaras con rangos y lecturas (manuales o por sensor), temperatura en recepción y en repartos, incidentes con acciones correctivas, cuarentena de lotes, trazabilidad hacia adelante/atrás, retiros de producto, alertas |
| 13 | **Comunicaciones**: mails por SMTP con registro y reintentos, WhatsApp por enlace, plantillas, recuperación de contraseña por mail, avisos de retiros y códigos del portal por mail |
| 15 | **Empaquetado**: instalador de Windows (`instalar.bat`), Docker, respaldos automáticos y restauración, controles de integridad, `/api/health`, prueba de recorrido completo, [manual](docs/MANUAL.md) |

La app web (PWA) funciona en Windows, Android e iOS desde el navegador y se puede instalar como aplicación.

## Cómo arrancarlo

**Windows**: `instalar.bat` (una sola vez) y luego `iniciar.bat`; abrir http://localhost:3000. **Servidor**: `docker compose up -d`. Guía completa, respaldos y restauración: [docs/MANUAL.md](docs/MANUAL.md).

A mano (cualquier sistema, Node.js 20 o superior):

```bash
npm run install:all && npm run build
npm run crear-env                 # crea backend/.env con una clave de sesión aleatoria
cd backend && npm run seed && npm start
```

Para probar con datos de ejemplo usá `npm run seed:demo` (usuarios `admin`, `prev`, `chofer`, `coord`, con clave `clave-larga-123` salvo el administrador, que usa `ADMIN_PASSWORD`). Con `DATABASE_URL=postgres://...` usa PostgreSQL; con `pglite://./data/erp` guarda todo en un archivo local.

## Instalarlo en el celular

La app es una PWA. Para instalarla en Android o iOS el servidor tiene que estar en **HTTPS** (por ejemplo detrás de un proxy con certificado). Después, desde el navegador: "Agregar a la pantalla de inicio". Sin conexión funciona con lo que ya descargó (catálogo, clientes, repartos del día) y envía lo pendiente al volver la red.

## Pruebas

```bash
npm test      # 138 pruebas de integración (Jest + supertest) sobre base en memoria
```

## Balanzas y dispositivos

En la app interna, **Dispositivos**: registrar la balanza (la clave del conector se muestra una sola vez), probar la comunicación, ver estado/errores, exportar PLU, configurar el formato del código de peso variable y armar/imprimir etiquetas. La PC conectada a la balanza corre el servicio de `connector/` (ver `connector/README.md`). **Hoy solo hay simulador y carga manual**: los adaptadores de KRETZ y Systel CuoraMax se escriben cuando se confirme el modelo y el protocolo oficial.

## Calidad y cadena de frío

Pantalla **Calidad y frío**: cámaras (rango y lecturas; un sensor se registra en Dispositivos como tipo SENSOR con `config.chamberId`), incidentes, cuarentena, retiros y trazabilidad. Una lectura fuera de rango abre un incidente; una recepción fuera del rango del producto bloquea el lote. Liberar un lote exige el permiso `calidad.liberar`.

## Comunicaciones

Pantalla **Comunicaciones**: configurar el servidor SMTP (Gmail, Outlook, hosting), enviar mensajes a clientes con plantillas y ver el registro de todo lo enviado. Los mails salen solos y se reintentan hasta 5 veces. **WhatsApp no se envía automáticamente** (haría falta una cuenta de WhatsApp Business API): el sistema arma el mensaje y abre el enlace para que lo mandes vos, y lo marcás como enviado. La clave SMTP se guarda cifrada. Los usuarios con email cargado pueden usar "Olvidé mi contraseña" en el login.

## Portal de clientes

Los clientes entran en `http://tu-servidor:3000/portal/` (misma instalación, otra aplicación). Para habilitar a un comercio: en la app interna, **Portal de clientes → Usuarios → Generar código de invitación** (alta inmediata) o dejar que el cliente se registre con su CUIT y aprobarlo ahí mismo. La recuperación de contraseña usa un código que entrega la distribuidora (se puede enviar por mail si el cliente tiene email cargado).

Más detalles de diseño y limitaciones: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).
