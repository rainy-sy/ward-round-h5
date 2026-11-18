@echo off
setlocal
cd /d "%~dp0"

rem Mobile entry over HTTPS. Use this address for audio recording.
rem The phone will warn about the self-signed certificate; choose to continue.
rem If the PC LAN IP changes, update the two lines below.
set "WARD_ROUND_PORT=8443"
set "WARD_ROUND_HOST=0.0.0.0"
set "WARD_ROUND_PUBLIC_ORIGIN=https://192.168.110.235:8443"
set "WARD_ROUND_ALLOWED_USERS=admin,teacher1,teacher2,teacher3,phone"
set "WARD_ROUND_TLS_KEY=%~dp0.ward-round-data\certs\key.pem"
set "WARD_ROUND_TLS_CERT=%~dp0.ward-round-data\certs\cert.pem"

node server.js
echo.
echo Server stopped. Press any key to close.
pause >nul
