@echo off
cd /d "D:\Whatsapp Attendance Tracking"

:: Prevent duplicate instance if port 3000 is already active
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul 2>&1
if %errorlevel% equ 0 (
    echo [Supervisor] Node server is already running on port 3000. Exiting duplicate.
    exit /b 0
)

:: Explicit environment configuration so it runs at boot without user login
set "PYTHON_DIR=C:\Users\New\AppData\Local\Programs\Python\Python311"
set "NODE_DIR=C:\Program Files\nodejs"
set "PATH=%NODE_DIR%;%PYTHON_DIR%;%PYTHON_DIR%\Scripts;C:\Windows\system32;C:\Windows;%PATH%"
set "USERPROFILE=C:\Users\New"
set "HOME=C:\Users\New"
set "APPDATA=C:\Users\New\AppData\Roaming"
set "LOCALAPPDATA=C:\Users\New\AppData\Local"
set "PUPPETEER_EXECUTABLE_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe"

:loop
"%NODE_DIR%\node.exe" supervisor.js >> server_stdout.log 2>> server_stderr.log
echo. >> server_stderr.log
echo [Supervisor Loop] Node supervisor crashed or exited. Restarting in 5 seconds... >> server_stderr.log
ping 127.0.0.1 -n 6 >nul
goto loop
