@echo off
title Diagnostico - Control de Stock
cd /d "%~dp0"
echo.
echo   DIAGNOSTICO DEL SISTEMA
echo   ===========================================
echo.
echo   Carpeta actual:
echo     %~dp0
echo.
echo   Node.js instalado:
where node >nul 2>nul
if errorlevel 1 (echo     NO INSTALADO - bajarlo de https://nodejs.org) else (node -v)
echo.
echo   SQLite incorporado en Node:
node -e "require('node:sqlite');console.log('    SI - funciona')" 2>nul || echo     NO - la version de Node es muy vieja, hace falta 22 o mas
echo.
echo   Archivos del sistema:
if exist "src\server.js" (echo     SI) else (echo     FALTAN - la carpeta esta incompleta)
echo.
echo   Base de datos:
if exist "datos\manantial.db" (echo     SI - datos\manantial.db) else (echo     todavia no existe, se crea sola al arrancar)
echo.
echo   Puerto 4321:
netstat -ano ^| findstr :4321 >nul 2>nul
if errorlevel 1 (echo     libre) else (echo     OCUPADO - ya hay algo corriendo ahi)
echo.
echo   ===========================================
echo   Sacale una foto a esta ventana y mandamela.
echo.
pause
