@echo off
setlocal
title Tunel - Control de Stock El Manantial
cd /d "%~dp0"

echo.
echo   ===========================================
echo     EL MANANTIAL - Acceso desde afuera
echo   ===========================================
echo.

rem --- 1. Esta instalado cloudflared? ---
where cloudflared >nul 2>nul
if errorlevel 1 goto SIN_CLOUDFLARED

rem --- 2. Hay un tunel fijo configurado? ---
rem    La llave va en "datos", que solo la abre el dueno de la PC. Si quedo afuera, se guarda sola.
if exist "tunel-token.txt" if not exist "datos\tunel-token.txt" move "tunel-token.txt" "datos\tunel-token.txt" >nul
if exist "datos\tunel-token.txt" goto FIJO
goto PRUEBA

:FIJO
rem El token se pasa por variable de entorno para que no quede a la vista
rem en la lista de programas abiertos.
set /p TUNNEL_TOKEN=<"datos\tunel-token.txt"
if "%TUNNEL_TOKEN%"=="" goto TOKEN_VACIO
echo   Abriendo el tunel con la direccion fija...
echo   Deja esta ventana abierta: si se cierra, desde afuera no se entra.
echo.
cloudflared tunnel --no-autoupdate run
echo.
echo   El tunel se cerro.
pause
exit /b 0

:PRUEBA
echo   No hay direccion fija configurada (falta el archivo datos\tunel-token.txt).
echo.
echo   Se puede abrir un tunel DE PRUEBA: da una direccion que anda desde
echo   cualquier lado, pero CAMBIA cada vez que se abre. Sirve para probar,
echo   no para el dia a dia. Para la direccion fija, ver el LEEME.
echo.
echo   El sistema tiene que estar andando (INICIAR.bat) antes de seguir.
echo.
choice /c SN /m "  Abrir el tunel de prueba"
if errorlevel 2 exit /b 0
echo.
echo   Busca mas abajo la linea que termina en  trycloudflare.com
echo   Esa es la direccion. Para cerrarlo: Ctrl + C
echo.
cloudflared tunnel --no-autoupdate --url http://localhost:4321
pause
exit /b 0

:SIN_CLOUDFLARED
echo   Falta instalar el programa de Cloudflare que hace el tunel.
echo.
echo   1. Abri "Simbolo del sistema" (tecla Windows, escribir cmd, Enter)
echo   2. Pega esto y apreta Enter:
echo.
echo        winget install --id Cloudflare.cloudflared
echo.
echo   3. Cerra esta ventana y volve a hacer doble clic en TUNEL.bat
echo.
pause
exit /b 1

:TOKEN_VACIO
echo   El archivo datos\tunel-token.txt esta vacio.
echo   Tiene que tener adentro, en una sola linea, el token que da
echo   Cloudflare al crear el tunel. Ver el LEEME.
echo.
pause
exit /b 1
