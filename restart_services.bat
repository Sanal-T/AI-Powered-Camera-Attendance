@echo off
echo Restarting supervised attendance services. Camera capture will pause briefly.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-attendance.ps1"
if errorlevel 1 (
    echo Restart incomplete. Check messages above.
    pause
    exit /b 1
)
timeout /t 8 /nobreak >nul
