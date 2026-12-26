# Cierra en Windows lo que no hace falta que este abierto. Lo abre windows/asegurar.ps1,
# como administrador. Se puede correr mas de una vez. Con -Deshacer vuelve atras.
param([switch]$Deshacer)
$ErrorActionPreference = 'Stop'
$salida = Join-Path $PSScriptRoot 'resultado.txt'
$antes = Join-Path $PSScriptRoot 'antes.json'
$lineas = New-Object System.Collections.Generic.List[string]
function Add-Linea($t) { $lineas.Add($t); Write-Host "  $t" }
function Invoke-Paso($nombre, $accion) { try { & $accion } catch { Add-Linea "FALLO $nombre`: $($_.Exception.Message)" } }
$REGLA = 'El Manantial - PCs del local'

if ($Deshacer) {
  $a = Get-Content $antes -Raw -Encoding UTF8 | ConvertFrom-Json
  Invoke-Paso 'reglas' { foreach ($n in $a.reglas) { Enable-NetFirewallRule -Name $n }; Get-NetFirewallRule -DisplayName $REGLA -ErrorAction SilentlyContinue | Remove-NetFirewallRule; Add-Linea 'Firewall como estaba.' }
  Add-Linea "La carpeta $($a.carpeta) no se vuelve a compartir sola."
} else {
  Invoke-Paso 'carpeta compartida' {
    $s = Get-SmbShare -Name 'Users' -ErrorAction SilentlyContinue
    if (-not $s) { Add-Linea 'OK La carpeta C:\Users ya no estaba compartida.' }
    elseif (Get-SmbOpenFile | Where-Object { $_.ShareRelativePath -and $_.Path -like 'C:\Users\*' }) { Add-Linea 'NO SE TOCO C:\Users: otra PC tiene un archivo abierto ahi en este momento.' }
    else { Remove-SmbShare -Name 'Users' -Force; Add-Linea 'OK La carpeta C:\Users dejo de estar compartida en la red. Los archivos siguen en su lugar.' }
  }
  Invoke-Paso 'firewall' {
    $node = (Get-Command node.exe).Source
    # La regla nueva primero: si algo falla despues, el sistema igual queda accesible
    if (-not (Get-NetFirewallRule -DisplayName $REGLA -ErrorAction SilentlyContinue)) {
      New-NetFirewallRule -DisplayName $REGLA -Description 'El sistema de stock, solo para la red del local.' -Direction Inbound -Action Allow -Program $node -Protocol TCP -LocalPort 4321, 4322 -RemoteAddress LocalSubnet -Profile Any | Out-Null
    }
    $entrada = Get-NetFirewallRule -Direction Inbound -Action Allow -Enabled True
    $cerrar = @($entrada | Where-Object { $_.Name -like 'FPS-*' -and $_.Profile -match 'Public' }) +
      @($entrada | Where-Object { $_.Name -like '*Query User*node.exe' })
    if ($cerrar.Count) {
      if (-not (Test-Path $antes)) { @{ carpeta = 'C:\Users'; reglas = @($cerrar.Name) } | ConvertTo-Json | Set-Content $antes -Encoding UTF8 }
      $cerrar | Disable-NetFirewallRule
    }
    Add-Linea "OK Firewall: $($cerrar.Count) permisos de mas apagados. Node solo recibe de la red del local, en los puertos 4321 y 4322."
  }
  Invoke-Paso 'cifrado del disco' {
    $v = Get-CimInstance -Namespace 'root\cimv2\Security\MicrosoftVolumeEncryption' -ClassName Win32_EncryptableVolume -Filter "DriveLetter='C:'"
    $p = (Invoke-CimMethod -InputObject $v -MethodName GetProtectionStatus).ProtectionStatus
    $c = (Invoke-CimMethod -InputObject $v -MethodName GetConversionStatus)
    Add-Linea "Disco C: proteccion=$p (1=prendida) cifrado=$($c.EncryptionPercentage)%"
  }
}
$lineas | Set-Content $salida -Encoding UTF8
