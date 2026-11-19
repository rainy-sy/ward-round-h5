@echo off
setlocal
cd /d "%~dp0"

rem Reset inherited network settings before using the unified HTTPS entry.
set "WARD_ROUND_PORT="
set "WARD_ROUND_HOST="
set "WARD_ROUND_PUBLIC_ORIGIN="
set "WARD_ROUND_TLS_KEY="
set "WARD_ROUND_TLS_CERT="
set "WARD_ROUND_HTTP_REDIRECT_PORTS="

set "WARD_ROUND_PORT=8443"
set "WARD_ROUND_HOST=0.0.0.0"
set "WARD_ROUND_PUBLIC_ORIGIN=https://192.168.110.235:8443"
set "WARD_ROUND_HTTP_REDIRECT_PORTS=8787,8788"
set "WARD_ROUND_DATA_DIR=%~dp0.ward-round-data"
rem Access is controlled by account management (active users + password); no hard-coded allowlist.
set "WARD_ROUND_ALLOWED_USERS="
set "WARD_ROUND_TLS_KEY=%~dp0.ward-round-data\certs\key.pem"
set "WARD_ROUND_TLS_CERT=%~dp0.ward-round-data\certs\cert.pem"

echo Ward Round System
echo Open %WARD_ROUND_PUBLIC_ORIGIN%/
echo Legacy HTTP ports redirect to this HTTPS service.
echo The device must trust the certificate and allow microphone access.
echo.

node server.js
set "WARD_ROUND_EXIT=%ERRORLEVEL%"
echo.
echo Server stopped. Press any key to close.
pause >nul
exit /b %WARD_ROUND_EXIT%
