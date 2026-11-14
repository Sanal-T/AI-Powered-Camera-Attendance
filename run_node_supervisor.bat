@echo off
cd /d "D:\Whatsapp Attendance Tracking"
set PATH=C:\Program Files\nodejs;%PATH%
:loop
node supervisor.js >> server_stdout.log 2>> server_stderr.log
echo. >> server_stderr.log
echo [Supervisor Loop] Node supervisor crashed or exited. Restarting in 5 seconds... >> server_stderr.log
ping 127.0.0.1 -n 6 >nul
goto loop
