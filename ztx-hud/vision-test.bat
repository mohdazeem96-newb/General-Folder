@echo off
title ZTX Vision TEST
cd /d "%~dp0"
rem Runs the screen reader in test mode: it saves what it sees into the vision-debug folder.
rem Start this AFTER start.bat (close the normal "ZTX Vision" window first), play 1-2 games, then send the vision-debug folder to Claude.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0vision.ps1" -Test
pause
