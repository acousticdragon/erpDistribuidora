# Detiene el servidor del ERP (el proceso node que corre dist\main.js) para poder tocar la base de datos sin conflictos.
$p = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*dist*main.js*' }
if (-not $p) { Write-Host 'El servidor del ERP no estaba corriendo.'; exit 0 }
$p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Seconds 2
Write-Host 'Servidor detenido.'
