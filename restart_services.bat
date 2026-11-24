@echo off
echo ========================================================
echo   Restarting Attendance Services to apply updates...
echo ========================================================
echo.
echo Stopping old Python service...
taskkill /F /IM python.exe
echo.
echo [OK] Old service stopped.
echo The supervisor will automatically start the new YOLO11 service in 5 seconds.
timeout /t 4 /nobreak >nul
exit
