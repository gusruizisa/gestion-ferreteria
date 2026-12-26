@echo off
setlocal enabledelayedexpansion
title Control de Stock - El Manantial
cd /d "%~dp0"

set "REGISTRO=%~dp0_registro_arranque.txt"
echo ================================================= >> "%REGISTRO%"
echo Arranque: %date% %time% >> "%REGISTRO%"

echo.
echo   ===========================================
echo     EL MANANTIAL - Control de Stock
echo   ===========================================
echo.

rem --- 1. Que no se este ejecutando desde adentro del ZIP ---
echo %~dp0 | find /i "\AppData\Local\Temp" >nul
if not errorlevel 1 goto DESDE_ZIP
echo %~dp0 | find /i "\Temp\" >nul
if not errorlevel 1 goto DESDE_ZIP

rem --- 2. Node.js instalado y suficientemente nuevo? ---
where node >nul 2>nul
if errorlevel 1 goto SIN_NODE

for /f "delims=" %%v in ('node -v 2^>nul') do set "VERNODE=%%v"
echo Node: !VERNODE! >> "%REGISTRO%"

rem Saca el numero mayor de una version tipo v24.19.0
set "MAYOR=!VERNODE:v=!"
for /f "tokens=1 delims=." %%m in ("!MAYOR!") do set "MAYOR=%%m"
if !MAYOR! LSS 22 goto NODE_VIEJO

echo   Node.js !VERNODE!  -  OK
echo.

rem --- 3. Copia de seguridad antes de arrancar ---
echo   Haciendo copia de seguridad...
node src/backup.js >> "%REGISTRO%" 2>&1
node src/copia-drive.js --aviso

rem --- 3b. Si hay direccion fija configurada, abre el tunel en otra ventana ---
if not exist "datos\tunel-token.txt" goto SIN_TUNEL
where cloudflared >nul 2>nul
if errorlevel 1 goto SIN_TUNEL
echo   Abriendo el acceso desde afuera (tunel)...
start "Tunel El Manantial" /min cmd /c TUNEL.bat
echo Tunel iniciado >> "%REGISTRO%"
:SIN_TUNEL

rem --- 4. Arrancar ---
echo   Abriendo el sistema en el navegador...
start "" http://localhost:4321
echo.
node src/server.js
if errorlevel 1 goto FALLO_SERVIDOR

echo.
echo   El sistema se cerro.
pause
exit /b 0

rem ================== ERRORES ==================

:DESDE_ZIP
echo   ERROR: estas ejecutando esto desde adentro del archivo ZIP.
echo.
echo   Hay que EXTRAER la carpeta primero:
echo     1. Clic derecho en el ZIP  ^>  "Extraer todo..."
echo     2. Extraerla por ejemplo en  C:\ControlStock
echo     3. Recien ahi, doble clic en INICIAR.bat
echo.
pause
exit /b 1

:SIN_NODE
echo   ERROR: en esta PC no esta instalado Node.js.
echo.
echo   1. Entra a   https://nodejs.org
echo   2. Descarga la version que dice LTS
echo   3. Instalala apretando Siguiente hasta el final
echo   4. REINICIA la PC
echo   5. Volve a hacer doble clic en INICIAR.bat
echo.
echo Falta Node.js >> "%REGISTRO%"
pause
exit /b 1

:NODE_VIEJO
echo   ERROR: la version de Node.js de esta PC es muy vieja.
echo.
echo   Instalada:  !VERNODE!
echo   Hace falta: 22 o mas nueva
echo.
echo   Entra a https://nodejs.org, descarga la version LTS,
echo   instalala y reinicia la PC.
echo.
pause
exit /b 1

:FALLO_SERVIDOR
echo.
echo   ERROR: el sistema no pudo arrancar.
echo   El detalle quedo en el archivo  _registro_arranque.txt
echo   Mandame ese archivo y lo reviso.
echo.
pause
exit /b 1
