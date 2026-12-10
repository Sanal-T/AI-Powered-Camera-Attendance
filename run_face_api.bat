@echo off
cd /d "D:\Whatsapp Attendance Tracking"

:: Prevent duplicate instance if port 5000 is already active
netstat -ano | findstr /R /C:":5000 .*LISTENING" >nul 2>&1
if %errorlevel% equ 0 (
    echo [Supervisor] Face Recognition API is already running on port 5000. Exiting duplicate.
    exit /b 0
)

:: Explicit environment configuration so it runs at boot without user login
set "PYTHON_DIR=C:\Users\New\AppData\Local\Programs\Python\Python311"
set "NODE_DIR=C:\Program Files\nodejs"
set "PATH=%PYTHON_DIR%;%PYTHON_DIR%\Scripts;%NODE_DIR%;C:\Windows\system32;C:\Windows;%PATH%"
set "USERPROFILE=C:\Users\New"
set "HOME=C:\Users\New"
set "APPDATA=C:\Users\New\AppData\Roaming"
set "LOCALAPPDATA=C:\Users\New\AppData\Local"

:loop
if exist "maintenance.lock" (
    ping 127.0.0.1 -n 3 >nul
    goto loop
)
"%PYTHON_DIR%\python.exe" face_recognition_api.py --supervised > face_api_stdout.log 2> face_api_stderr.log
:: Native access violation (0xC0000005), observed in the NVIDIA DirectML driver.
if "%errorlevel%"=="-1073741819" (
    echo [Supervisor] Native access violation. Retrying without DirectML.
    set "ATTENDANCE_DISABLE_DIRECTML=1"
)
echo.
echo [Supervisor] Face Recognition API crashed or exited. Restarting in 5 seconds...
ping 127.0.0.1 -n 6 >nul
goto loop
