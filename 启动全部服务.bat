@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo   Ward Round System - start all entries
echo ==========================================
echo.
echo PC      : http://127.0.0.1:8787
echo Phone   : http://192.168.110.235:8788
echo Record  : https://192.168.110.235:8443
echo.
echo Three windows will open. Closing a window stops that entry.
echo Phone and PC must be on the same Wi-Fi.
echo.

start "ward-round-8787" /D "%~dp0" cmd /k start-8787.bat
start "ward-round-8788" /D "%~dp0" cmd /k start-8788.bat
start "ward-round-8443" /D "%~dp0" cmd /k start-8443.bat

echo All three entries are starting.
timeout /t 3 >nul
