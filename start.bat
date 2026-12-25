@echo off
title RailChart Local Proxy
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed yet.
  echo Download the LTS installer from https://nodejs.org/ and run this file again.
  echo.
  pause
  exit /b 1
)

echo Starting RailChart on http://localhost:3000 ...
echo Keep this window open while using the app. Press Ctrl+C to stop.
echo.
start "" "http://localhost:3000"
node server.js
pause
