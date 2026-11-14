@echo off
:: ============================================================================
:: Attendance System - Boot Autostart Configuration Script
:: Configures the system to start immediately when the PC powers on,
:: without needing any user to log in or enter a Windows password.
:: ============================================================================

cd /d "D:\Whatsapp Attendance Tracking"

echo [%date% %time%] Setting up Auto Attendance System boot task... > "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"

:: 1. Remove old task if it exists
echo [%date% %time%] [1/4] Cleaning up existing scheduled task... >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
schtasks /delete /tn "Auto Attendance System" /f >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log" 2>&1

:: 2. Create the SYSTEM boot task
echo [%date% %time%] [2/4] Registering new Boot Autostart task under NT AUTHORITY\SYSTEM... >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
schtasks /create /tn "Auto Attendance System" /tr "\"D:\Whatsapp Attendance Tracking\start_system.bat\"" /sc onstart /ru "SYSTEM" /rl HIGHEST /f >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log" 2>&1

if %errorlevel% equ 0 (
    echo [%date% %time%] [OK] Successfully registered "Auto Attendance System" under SYSTEM! >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
) else (
    echo [%date% %time%] [FAIL] Failed to register scheduled task. Error code: %errorlevel% >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
)

:: 3. Create .insightface junction for systemprofile
echo [%date% %time%] [3/4] Ensuring face recognition models are accessible to SYSTEM account... >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
if not exist "C:\Windows\System32\config\systemprofile\.insightface" (
    if exist "C:\Users\New\.insightface" (
        mklink /J "C:\Windows\System32\config\systemprofile\.insightface" "C:\Users\New\.insightface" >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log" 2>&1
        echo [%date% %time%] [OK] Linked face model database to systemprofile. >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
    )
) else (
    echo [%date% %time%] [OK] Model database is already linked. >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
)

:: 4. Clean up legacy files from Startup folder to prevent duplicate instances at login
echo [%date% %time%] [4/4] Cleaning up duplicate entries in user Startup folder... >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
if exist "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance.vbs" (
    del /f /q "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance.vbs" >nul 2>&1
    echo [%date% %time%] [OK] Removed legacy launch_attendance.vbs. >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
)
if exist "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance_system.bat" (
    del /f /q "C:\Users\New\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\launch_attendance_system.bat" >nul 2>&1
    echo [%date% %time%] [OK] Removed legacy launch_attendance_system.bat. >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
)

echo [%date% %time%] Setup completed successfully! >> "D:\Whatsapp Attendance Tracking\setup_boot_autostart.log"
