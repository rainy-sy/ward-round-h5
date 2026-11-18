@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ============================================================
rem 手机入口（HTTP）。录音功能需要 HTTPS，请用 start-8443.bat
rem 如果电脑的局域网 IP 变了，改下面两处的 IP 即可
rem 查看当前 IP：ipconfig
rem ============================================================
set "WARD_ROUND_PORT=8788"
set "WARD_ROUND_HOST=0.0.0.0"
set "WARD_ROUND_PUBLIC_ORIGIN=http://192.168.110.235:8788"

rem 允许登录的账号。不写这一行表示全部账号都能登录。
rem 今天 admin 登不上，就是因为这里曾经只写了 phone。
set "WARD_ROUND_ALLOWED_USERS=admin,teacher1,teacher2,teacher3,phone"

node server.js
echo.
echo 服务已停止。按任意键关闭窗口。
pause >nul
