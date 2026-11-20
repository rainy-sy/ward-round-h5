@echo off
setlocal
cd /d "%~dp0"

rem Load workstation settings from outside the version-controlled files.
if exist "%~dp0.ward-round-data\start-8443.local.bat" (
  call "%~dp0.ward-round-data\start-8443.local.bat"
  if errorlevel 1 exit /b 1
)
if not defined WARD_ROUND_PORT set "WARD_ROUND_PORT=8443"
if not defined WARD_ROUND_HOST set "WARD_ROUND_HOST=0.0.0.0"
if not defined WARD_ROUND_HTTP_REDIRECT_PORTS set "WARD_ROUND_HTTP_REDIRECT_PORTS=8787,8788"
if not defined WARD_ROUND_DATA_DIR set "WARD_ROUND_DATA_DIR=%~dp0.ward-round-data"
if not defined WARD_ROUND_TLS_KEY set "WARD_ROUND_TLS_KEY=%WARD_ROUND_DATA_DIR%\certs\key.pem"
if not defined WARD_ROUND_TLS_CERT set "WARD_ROUND_TLS_CERT=%WARD_ROUND_DATA_DIR%\certs\cert.pem"
if not defined WARD_ROUND_PUBLIC_ORIGIN (
  echo Set WARD_ROUND_PUBLIC_ORIGIN as described in README.md.
  pause >nul
  exit /b 1
)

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
