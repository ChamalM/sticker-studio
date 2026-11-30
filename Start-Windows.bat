@echo off
title Sticker Studio
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Opening the download page...
  echo Install the LTS version, then double-click this file again.
  start https://nodejs.org
  pause
  exit /b
)
if not exist node_modules (
  echo First run: installing dependencies, please wait...
  call npm install
  if errorlevel 1 ( echo Install failed. & pause & exit /b )
)
start "" cmd /c "timeout /t 3 >nul & start http://localhost:3000"
echo Sticker Studio is running at http://localhost:3000
echo Close this window to stop it.
node server.js
pause
