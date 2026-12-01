@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Detiene el sistema si estaba iniciado y vuelve a compilar con los ultimos cambios.
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\detener.ps1
call npm run build
if errorlevel 1 (
  echo Hubo un error al compilar. Revisa los mensajes de arriba.
  pause
  exit /b 1
)
echo.
echo Listo. Ejecuta iniciar.bat.
pause
