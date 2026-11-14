Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "D:\Whatsapp Attendance Tracking"
WshShell.Run "cmd.exe /c ""D:\Whatsapp Attendance Tracking\run_face_api.bat""", 0, false
WshShell.Run "cmd.exe /c ""D:\Whatsapp Attendance Tracking\run_node_supervisor.bat""", 0, false
