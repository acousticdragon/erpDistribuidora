@echo off
chcp 65001 >nul
cd /d "%~dp0backend"
echo Administrar usuarios. IMPORTANTE: cerra antes la ventana de iniciar.bat.
echo.
call npm run --silent reset-password -- --list
echo Que queres hacer?
echo   1 = Cambiar la clave
echo   2 = Cambiar el nombre de usuario (con el que se ingresa)
echo   3 = Cambiar el nombre completo (el que se muestra en pantalla)
set /p OPCION=Opcion (1, 2 o 3): 
set /p USUARIO=Usuario actual (de la lista, por ejemplo admin): 
if "%OPCION%"=="1" (
  set /p CLAVE=Clave nueva ^(minimo 10 caracteres^): 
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
pause
