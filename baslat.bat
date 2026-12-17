@echo off
cd /d "%~dp0"
start "" http://localhost:3000
node --use-system-ca --disable-warning=ExperimentalWarning server.js
pause
