@echo off
setlocal
cd /d "%~dp0"

rem Local desktop entry, accessible from this computer only.
set "WARD_ROUND_PORT=8787"
set "WARD_ROUND_HOST=127.0.0.1"
set "WARD_ROUND_PUBLIC_ORIGIN=http://127.0.0.1:8787"

node server.js
echo.
echo Server stopped. Press any key to close.
pause >nul
