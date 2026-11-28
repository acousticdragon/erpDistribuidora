# Manual de instalación y uso

## 1. Instalar en Windows (una PC o servidor en el local)
1. Instalá **Node.js 20 o superior** (https://nodejs.org).
2. Hacé doble clic en `instalar.bat`. Instala todo, compila, te pregunta el nombre de la empresa, el usuario y la clave del administrador y crea la base de datos (un archivo en `backend\data`, no hace falta instalar ninguna base).
3. Para usar el sistema: `iniciar.bat` y abrir **http://localhost:3000**. Dejá esa ventana abierta.
4. Desde otras PC o celulares de la misma red: `http://IP-DE-LA-PC:3000` (permitir Node.js en el Firewall de Windows la primera vez).

**Que arranque solo con Windows**: crear una tarea en el Programador de tareas ("Al iniciar sesión" o "Al iniciar el sistema") que ejecute `iniciar.bat`; o instalarlo como servicio con NSSM (`nssm install ERP node dist\main.js`, carpeta de inicio `backend`).

## 2. Instalar en un servidor (Docker + PostgreSQL)
Copiá `.env.example` a `.env`, completá `JWT_SECRET` (`openssl rand -hex 32`), `ADMIN_PASSWORD` y `DB_PASSWORD`. Luego:
```
docker compose up -d
docker compose run --rm erp node dist/db/seed-cli.js     # solo la primera vez
```
Para usar el sistema desde celulares como aplicación instalable hace falta **HTTPS**: poné delante un proxy con certificado (Caddy, Nginx, Cloudflare Tunnel).

## 3. Respaldos (lo más importante)
- El sistema hace **un respaldo por día** solo (al arrancar y cada hora revisa si pasaron más de 20 horas) y conserva los últimos 14 (`BACKUP_KEEP`). Se guardan en `backend\backups` (`BACKUP_DIR`).
- Respaldo manual: `POST /api/system/backups` (usuario con permiso de gestionar usuarios) o dejá que corra el automático.
- **Copiá la carpeta `backups` a otro disco o a la nube con regularidad**: un respaldo en la misma PC no sirve si la PC se rompe.
- Con PostgreSQL el respaldo usa `pg_dump` (viene en la imagen de Docker; en otros servidores tiene que estar instalado).

### Restaurar
1. Detené el sistema.
2. PGlite (instalación de Windows): `node scripts\restaurar.js backend\backups\erp-AAAAMMDD-HHMMSS.tgz` (la carpeta de datos actual se conserva con otro nombre).
3. PostgreSQL: `pg_restore -c -d erp archivo.dump`.
4. Iniciá el sistema y revisá `GET /api/system/integrity`.

## 4. Controles
- `GET /api/health`: responde si el sistema y la base funcionan (para monitoreo).
- `GET /api/system/integrity` (permiso de auditoría): controla que los asientos cuadren, que el stock coincida con los lotes y con la suma de movimientos, que no haya saldos de lote negativos ni ventas sin renglones. Todos los controles deberían dar 0. Si alguno da distinto de 0, no sigas operando y consultá.

## 5. Actualizar a una versión nueva
1. Hacé un respaldo.
2. Reemplazá los archivos del programa (sin tocar `backend\.env`, `backend\data` ni `backend\backups`).
3. Ejecutá `npm run install:all` y `npm run build`, luego `iniciar.bat`. La base se actualiza sola al arrancar.

## 6. Primeros pasos después de instalar
1. Entrá con el administrador y cambiá la clave.
2. Cargá sucursales, depósitos, puntos de venta y cajas (Organización).
3. Creá usuarios con sus roles (Cajero, Preventista, Chofer, Encargado de depósito, etc.).
4. Cargá productos (con vida útil y rango de temperatura si son refrigerados), proveedores, clientes y listas de precios.
5. Configurá el mail en **Comunicaciones** y las cámaras en **Calidad y frío**.
6. Registrá el ingreso de mercadería (Compras) y empezá a vender.

## 7. Problemas frecuentes
| Síntoma | Qué hacer |
|---|---|
| "JWT_SECRET falta o es débil" al iniciar | Ejecutá `npm run crear-env` o editá `backend\.env`. |
| No abre desde el celular | Mismo Wi-Fi, usar la IP de la PC y permitir Node.js en el Firewall. |
| Puerto ocupado | Cambiá `PORT` en `backend\.env`. |
| Se olvidó la clave | Con email cargado: "Olvidé mi contraseña" en el login. Sin email: pedile a otro administrador que la restablezca. |
| El control de integridad da diferencias | No operar; guardar un respaldo y consultar. |
