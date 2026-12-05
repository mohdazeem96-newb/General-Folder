@echo off
title ZTX HUD
cd /d "%~dp0"
rem Keyboard shortcuts helper (Ctrl+Alt+1..8 etc). Delete the next line to turn it off.
start "ZTX HUD shortcuts" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0hotkeys.ps1"
node server.js
pause
