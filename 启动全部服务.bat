@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo   医院教学查房上报系统 - 启动全部入口
echo ============================================
echo.
echo 电脑端：http://127.0.0.1:8787
echo 手机端：http://192.168.110.235:8788
echo 录音用：https://192.168.110.235:8443
echo.
echo 会弹出三个窗口，关掉窗口就等于停止对应服务。
echo.

start "查房-8787电脑端" cmd /k "%~dp0start-8787.bat"
start "查房-8788手机端" cmd /k "%~dp0start-8788.bat"
start "查房-8443录音HTTPS" cmd /k "%~dp0start-8443.bat"

echo 三个入口已启动。
timeout /t 3 >nul
