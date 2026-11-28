@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ===== Instalacion de ERP Distribuidora =====
where node >nul 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Instalalo desde https://nodejs.org ^(version 20 o superior^) y volve a ejecutar este archivo.
  pause
  exit /b 1
)
echo [1/4] Instalando dependencias...
call npm run install:all
if errorlevel 1 (
  echo Hubo un error. Revisa los mensajes de arriba.
  pause
  exit /b 1
)
echo [2/4] Compilando...
call npm run build
if errorlevel 1 (
  echo Hubo un error. Revisa los mensajes de arriba.
  pause
  exit /b 1
)
echo [3/4] Configuracion inicial
node scripts\crear-env.js
if errorlevel 1 (
  echo Hubo un error. Revisa los mensajes de arriba.
  pause
  exit /b 1
)
echo [4/4] Creando la empresa y el usuario administrador...
cd backend
call npm run seed
if errorlevel 1 (
  echo Hubo un error. Revisa los mensajes de arriba.
  pause
  exit /b 1
)
cd ..
echo.
echo Listo. Para usar el sistema ejecuta iniciar.bat y abri http://localhost:3000
pause
