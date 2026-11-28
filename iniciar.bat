@echo off
chcp 65001 >nul
cd /d "%~dp0backend"
echo ERP Distribuidora - deja esta ventana abierta mientras se use el sistema.
echo Para detenerlo cerrala o presiona Ctrl+C.
node dist\main.js
pause
