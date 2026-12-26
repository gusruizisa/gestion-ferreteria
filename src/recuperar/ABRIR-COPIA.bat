@echo off
chcp 65001 >nul
title Abrir una copia de El Manantial
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Primero instala Node.js, version LTS, desde https://nodejs.org
  echo.
  pause
  exit /b 1
)
node "%~dp0abrir-copia.js" %1
pause
