@echo off
:: ============================================================================
:: Attendance System - Boot Autostart Configuration Script
:: Configures the system to start immediately when the PC powers on,
:: without needing any user to log in or enter a Windows password.
:: ============================================================================

title Setup Boot Autostart - Attendance System

:: Check for Administrative privileges; self-elevate if needed
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [Setup] Requesting Administrator privileges...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process cmd.exe -ArgumentList '/c \"\"%~f0\"\"' -Verb RunAs"
    exit /b
)

echo.
echo ============================================================================
echo   CONFIGURING ATTENDANCE SYSTEM TO START AT BOOT WITHOUT PASSWORD
echo ============================================================================
echo.

cd /d "D:\Whatsapp Attendance Tracking"

:: 1. Remove old task if it exists
echo [1/4] Cleaning up existing scheduled task...
schtasks /delete /tn "Auto Attendance System" /f >nul 2>&1

:: 2. Create the SYSTEM boot task
echo [2/4] Registering new Boot Autostart task under NT AUTHORITY\SYSTEM...
schtasks /create /tn "Auto Attendance System" /tr "\"D:\Whatsapp Attendance Tracking\start_system.bat\"" /sc onstart /ru "SYSTEM" /rl HIGHEST /f

if %errorlevel% equ 0 (
    echo       [OK] Successfully registered "Auto Attendance System" under SYSTEM!
) else (
    echo       [FAIL] Failed to register scheduled task. Error code: %errorlevel%
)

:: 3. Create .insightface junction for systemprofile
echo [3/4] Ensuring face recognition models are accessible to SYSTEM account...
if not exist "C:\Windows\System32\config\systemprofile\.insightface" (
    if exist "C:\Users\New\.insightface" (
        mklink /J "C:\Windows\System32\config\systemprofile\.insightface" "C:\Users\New\.insightface" >nul 2>&1
        echo       [OK] Linked face model database to systemprofile.
    )
) else (
    echo       [OK] Model database is already linked.
)

:: 4. Clean up legacy files from Startup folder to prevent duplicate instances at login
echo [4/4] Cleaning up duplicate entries in user Startup folder...
if exist "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance.vbs" (
    del /f /q "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance.vbs" >nul 2>&1
    echo       [OK] Removed legacy launch_attendance.vbs.
)
if exist "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance_system.bat" (
    del /f /q "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance_system.bat" >nul 2>&1
    echo       [OK] Removed legacy launch_attendance_system.bat.
)

echo.
echo ============================================================================
echo   CONFIGURATION COMPLETED SUCCESSFULLY!
echo   The Attendance Tracking System will now automatically boot and run 24/7
echo   immediately when the computer is turned on, before anyone logs in.
echo ============================================================================
echo.
pause
