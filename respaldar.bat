@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Los respaldos automaticos se guardan en backend\backups ^(uno por dia, se conservan 14^).
echo Para hacer uno manual con el sistema iniciado, usa un cliente de API: POST http://localhost:3000/api/system/backups con el token del administrador.
echo Copia la carpeta backend\backups a un disco externo o a la nube con regularidad.
pause
