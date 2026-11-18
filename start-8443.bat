@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ============================================================
rem 手机 HTTPS 入口，录音要用这个地址
rem 手机首次打开会提示证书不受信任，选择「继续访问」即可
rem 如果电脑 IP 变了，改下面两处 IP
rem ============================================================
set "WARD_ROUND_PORT=8443"
set "WARD_ROUND_HOST=0.0.0.0"
set "WARD_ROUND_PUBLIC_ORIGIN=https://192.168.110.235:8443"
set "WARD_ROUND_ALLOWED_USERS=admin,teacher1,teacher2,teacher3,phone"
set "WARD_ROUND_TLS_KEY=%~dp0.ward-round-data\certs\key.pem"
set "WARD_ROUND_TLS_CERT=%~dp0.ward-round-data\certs\cert.pem"

node server.js
echo.
echo 服务已停止。按任意键关闭窗口。
pause >nul
