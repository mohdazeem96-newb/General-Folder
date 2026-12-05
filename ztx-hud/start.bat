@echo off
title ZTX HUD
cd /d "%~dp0"
rem Helpers: keyboard shortcuts and the screen reader. Delete a line to turn that helper off.
start "ZTX HUD shortcuts" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0hotkeys.ps1"
start "ZTX Vision" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0vision.ps1"
node server.js
pause
