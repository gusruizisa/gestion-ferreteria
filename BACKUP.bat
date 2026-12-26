@echo off
title Backup - Control de Stock El Manantial
cd /d "%~dp0"
echo.
node src/backup.js
echo.
pause
