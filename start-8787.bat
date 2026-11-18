@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 本机电脑端入口，只有本机能访问
set "WARD_ROUND_PORT=8787"
set "WARD_ROUND_HOST=127.0.0.1"
set "WARD_ROUND_PUBLIC_ORIGIN=http://127.0.0.1:8787"

node server.js
echo.
echo 服务已停止。按任意键关闭窗口。
pause >nul
