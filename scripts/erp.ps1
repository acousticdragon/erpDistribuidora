# Lanzador de ERP Distribuidora (lo abre "ERP Distribuidora.vbs", sin ventana de comandos).
# Prepara todo solo la primera vez (compila y crea la base), inicia el sistema, abre el navegador y muestra las direcciones de la red local.
# Solo ASCII a proposito: PowerShell 5 lee mal los acentos en archivos sin BOM.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$titulo = 'ERP Distribuidora'
function Aviso($texto, $icono = 'Information') { [void][System.Windows.Forms.MessageBox]::Show($texto, $titulo, 'OK', $icono) }
function Pregunta($texto) { return [System.Windows.Forms.MessageBox]::Show($texto, $titulo, 'YesNo', 'Question') -eq 'Yes' }

try {
  $backend = Join-Path $root 'backend'
  $envFile = Join-Path $backend '.env'

  # 1) Node.js
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Aviso "Falta Node.js (el motor del sistema).`n`nSe va a abrir la pagina de descarga: instala la version LTS, y despues volve a abrir este programa." 'Warning'
    Start-Process 'https://nodejs.org/es/download'
    exit 1
  }

  # 2) Configuracion: usa backend\.env; si no existe lo crea con una clave secreta propia y el usuario admin / admin
  $primera = $false
  if (-not (Test-Path $envFile)) {
    $bytes = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $secret = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $lineas = @('DATABASE_URL=pglite://./data/erp', "JWT_SECRET=$secret", 'PORT=3000', 'COMPANY_NAME=Mi distribuidora', 'ADMIN_USERNAME=admin', 'ADMIN_PASSWORD=admin', 'BACKUP_DIR=./backups', 'BACKUP_KEEP=14')
    [System.IO.File]::WriteAllLines($envFile, $lineas)
    $primera = $true
  }
  $cfg = @{}
  foreach ($l in Get-Content $envFile) { if ($l -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$' -and -not $l.TrimStart().StartsWith('#')) { $cfg[$Matches[1]] = $Matches[2].Trim([char[]]@([char]34, [char]39)) } }
  $port = if ($cfg['PORT']) { $cfg['PORT'] } else { '3000' }
  $url = "http://localhost:$port"

  # 3) Si ya esta funcionando, solo abre el navegador
  function Sano { try { return (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$port/api/health").StatusCode -eq 200 } catch { return $false } }
  if (Sano) { Start-Process $url; exit 0 }

  # 4) Dependencias y compilacion (solo cuando hace falta: primera vez o despues de una actualizacion)
  $hace = { param($cmd, $log) $p = Start-Process -FilePath 'cmd.exe' -ArgumentList "/c $cmd > `"$log`" 2>&1" -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru; return $p.ExitCode }
  $mainJs = Join-Path $backend 'dist\main.js'; $webIdx = Join-Path $root 'web\dist\index.html'
  $faltanModulos = -not (Test-Path (Join-Path $backend 'node_modules')) -or -not (Test-Path (Join-Path $root 'web\node_modules\leaflet'))
  $ultimoCambio = (Get-ChildItem -Path (Join-Path $backend 'src'), (Join-Path $root 'web\src') -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
  $compilado = if ((Test-Path $mainJs) -and (Test-Path $webIdx)) { (@((Get-Item $mainJs).LastWriteTime, (Get-Item $webIdx).LastWriteTime) | Sort-Object | Select-Object -First 1) } else { [datetime]::MinValue }
  if ($faltanModulos -or $compilado -lt $ultimoCambio) {
    Aviso "Se va a preparar el sistema (se hace solo la primera vez o despues de una actualizacion).`nPuede tardar unos minutos: espera a que se abra el navegador." 'Information'
    $log = Join-Path $root 'preparacion.log'
    if ($faltanModulos) { if ((& $hace 'npm run install:all' $log) -ne 0) { throw "No se pudieron instalar los componentes (hace falta internet). Detalle en preparacion.log" } }
    if ((& $hace 'npm run build' $log) -ne 0) { throw "No se pudo compilar el sistema. Detalle en preparacion.log" }
  }

  # 5) Base de datos: si todavia no existe, crea la empresa y el administrador
  $dbUrl = if ($cfg['DATABASE_URL']) { $cfg['DATABASE_URL'] } else { 'pglite://./data/erp' }
  if ($dbUrl.StartsWith('pglite://')) {
    $dir = $dbUrl.Substring(9); $abs = if ([System.IO.Path]::IsPathRooted($dir)) { $dir } else { Join-Path $backend $dir }
    if (-not (Test-Path $abs)) {
      $primera = $true
      $p = Start-Process -FilePath 'node' -ArgumentList 'dist\db\seed-cli.js' -WorkingDirectory $backend -WindowStyle Hidden -Wait -PassThru
      if ($p.ExitCode -ne 0) { throw 'No se pudo crear la base de datos.' }
    }
  }

  # 5b) Base en la nube (PostgreSQL): la primera vez crea la empresa y el administrador (las tablas se crean solas al iniciar)
  if (-not $dbUrl.StartsWith('pglite://')) {
    $marca = Join-Path $backend 'data\postgres-listo.txt'
    if (-not (Test-Path $marca)) {
      $primera = $true
      $p = Start-Process -FilePath 'node' -ArgumentList 'dist\db\seed-cli.js' -WorkingDirectory $backend -WindowStyle Hidden -Wait -PassThru
      if ($p.ExitCode -ne 0) { throw 'No se pudo preparar la base en la nube. Revisa DATABASE_URL en backend\.env (usuario, clave y direccion).' }
      New-Item -ItemType Directory -Force -Path (Split-Path $marca) | Out-Null
      Set-Content -Path $marca -Value 'Base en la nube preparada.'
    }
  }

  # 6) Iniciar el servidor (oculto)
  $srv = Start-Process -FilePath 'node' -ArgumentList 'dist\main.js' -WorkingDirectory $backend -WindowStyle Hidden -PassThru
  $ok = $false
  for ($i = 0; $i -lt 90; $i++) { if ($srv.HasExited) { break }; if (Sano) { $ok = $true; break }; Start-Sleep -Seconds 1 }
  if (-not $ok) {
    if (-not $srv.HasExited) { Stop-Process -Id $srv.Id -Force }
    throw "El sistema no pudo iniciar. Puede que el puerto $port este ocupado por otro programa, o que el sistema ya este abierto en otra ventana."
  }
  Start-Process $url

  # 7) Red local: direcciones para entrar desde el celular u otra PC, y Firewall (solo funciona si se ejecuto como administrador)
  $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { "http://$($_.IPAddress):$port" })
  $fw = & netsh advfirewall firewall add rule name="ERP Distribuidora" dir=in action=allow protocol=TCP localport=$port profile=private 2>&1
  $fwOk = ($LASTEXITCODE -eq 0)
  $red = ''
  if ($ips.Count -gt 0) {
    $red = "`n`nPara entrar desde otra PC o el celular (misma red wifi):`n  " + ($ips -join "`n  ")
    if (-not $fwOk) { $red += "`n(Si no abre desde otro equipo: cerra el programa y abrilo con clic derecho > Ejecutar como administrador, una sola vez.)" }
    Set-Content -Path (Join-Path $root 'direcciones.txt') -Value (@("Desde esta PC: $url", 'Desde otros equipos de la red:') + $ips)
  }
  $texto = "El sistema esta funcionando en $url$red`n`nDeja esta ventana abierta mientras lo usen.`nPresiona Aceptar solo cuando quieras CERRAR el sistema."
  if ($primera) { $texto = "Primera vez: si no recordas la clave, en la pantalla de ingreso toca 'Restablecer contrasena o usuario'.`n(Usuario nuevo: admin, clave: admin)`n`n" + $texto }

  # 8) Esperar: el sistema sigue funcionando hasta que se confirme el cierre
  while ($true) {
    [void][System.Windows.Forms.MessageBox]::Show($texto, "$titulo - en funcionamiento", 'OK', 'Information')
    if ($srv.HasExited) { Aviso 'El sistema se detuvo inesperadamente. Volve a abrir el programa.' 'Error'; exit 1 }
    if (Pregunta 'Cerrar el sistema? Nadie va a poder usarlo hasta que lo vuelvas a abrir.') { break }
  }
  if (-not $srv.HasExited) { Stop-Process -Id $srv.Id -Force }
}
catch {
  Aviso ("No se pudo completar:`n`n" + $_.Exception.Message) 'Error'
  exit 1
}
