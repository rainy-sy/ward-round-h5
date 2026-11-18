@echo off
setlocal
cd /d "%~dp0"

rem Mobile entry over HTTP. Recording needs start-8443.bat instead.
rem If the PC LAN IP changes, update the two lines below. Check with: ipconfig
set "WARD_ROUND_PORT=8788"
set "WARD_ROUND_HOST=0.0.0.0"
set "WARD_ROUND_PUBLIC_ORIGIN=http://192.168.110.235:8788"

rem Allowed accounts. Remove this line to allow every account.
rem admin was locked out before because this list only had "phone".
set "WARD_ROUND_ALLOWED_USERS=admin,teacher1,teacher2,teacher3,phone"

node server.js
echo.
echo Server stopped. Press any key to close.
pause >nul
