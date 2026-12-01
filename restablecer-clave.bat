@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Administrar usuarios. Primero se detiene el sistema si estaba iniciado...
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\detener.ps1
cd backend
echo.
call npm run --silent reset-password -- --list
echo Que queres hacer?
echo   1 = Cambiar la clave
echo   2 = Cambiar el nombre de usuario (con el que se ingresa)
echo   3 = Cambiar el nombre completo (el que se muestra en pantalla)
echo   4 = Probar si una clave entra (diagnostico)
set /p OPCION=Opcion (1, 2, 3 o 4): 
set /p USUARIO=Usuario actual (de la lista, por ejemplo admin): 
if "%OPCION%"=="1" (
  set /p CLAVE=Clave nueva: 
  call npm run --silent reset-password -- "%USUARIO%" "%CLAVE%"
)
if "%OPCION%"=="2" (
  set /p NUEVO=Usuario nuevo ^(sin espacios^): 
  call npm run --silent reset-password -- --rename "%USUARIO%" "%NUEVO%"
)
if "%OPCION%"=="3" (
  set /p NOMBRE=Nombre completo nuevo: 
  call npm run --silent reset-password -- --fullname "%USUARIO%" "%NOMBRE%"
)
if "%OPCION%"=="4" (
  set /p CLAVE=Clave a probar: 
  call npm run --silent reset-password -- --probar "%USUARIO%" "%CLAVE%"
)
echo.
echo Cuando termines, ejecuta iniciar.bat para volver a usar el sistema.
pause
