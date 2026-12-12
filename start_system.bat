@echo off
cd /d "D:\Whatsapp Attendance Tracking"

:: Log boot startup time for diagnostic verification
echo [%date% %time%] System boot trigger received. Initializing Attendance Services... >> "D:\Whatsapp Attendance Tracking\boot_startup.log"

:: Explicit environment configuration so both Python and Node.js work at boot before user login
set "PYTHON_DIR=C:\Users\New\AppData\Local\Programs\Python\Python311"
set "NODE_DIR=C:\Program Files\nodejs"
set "PATH=%PYTHON_DIR%;%PYTHON_DIR%\Scripts;%NODE_DIR%;C:\Windows\system32;C:\Windows;%PATH%"
set "USERPROFILE=C:\Users\New"
set "HOME=C:\Users\New"
set "APPDATA=C:\Users\New\AppData\Roaming"
set "LOCALAPPDATA=C:\Users\New\AppData\Local"
set "PUPPETEER_EXECUTABLE_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe"

:: Wait 15 seconds after system boot to ensure LAN network adapter, IP assignment and camera links are up
echo [%date% %time%] Waiting 15s for network and camera connections to establish... >> "D:\Whatsapp Attendance Tracking\boot_startup.log"
ping 127.0.0.1 -n 16 >nul

:: Launch Face API Supervisor in background if not already listening
netstat -ano | findstr /R /C:":5000 .*LISTENING" >nul 2>&1
if %errorlevel% neq 0 (
    echo [%date% %time%] Launching Face API Supervisor on port 5000... >> "D:\Whatsapp Attendance Tracking\boot_startup.log"
    start "" /b cmd.exe /c "D:\Whatsapp Attendance Tracking\run_face_api.bat"
) else (
    echo [%date% %time%] Face API is already active on port 5000. Skipping launch. >> "D:\Whatsapp Attendance Tracking\boot_startup.log"
)

:: Wait 3 seconds between services
ping 127.0.0.1 -n 4 >nul

:: Launch Node Server Supervisor in background if not already listening
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul 2>&1
if %errorlevel% neq 0 (
    echo [%date% %time%] Launching Node Server Supervisor on port 3000... >> "D:\Whatsapp Attendance Tracking\boot_startup.log"
    start "" /b cmd.exe /c "D:\Whatsapp Attendance Tracking\run_node_supervisor.bat"
) else (
    echo [%date% %time%] Node Server is already active on port 3000. Skipping launch. >> "D:\Whatsapp Attendance Tracking\boot_startup.log"
)

:: The recording window must run before a Windows user signs in.
start "" /b "%PYTHON_DIR%\pythonw.exe" "scripts\morning_recorder.py" --watch

echo [%date% %time%] Boot initialization complete. Services are actively monitoring. >> "D:\Whatsapp Attendance Tracking\boot_startup.log"
