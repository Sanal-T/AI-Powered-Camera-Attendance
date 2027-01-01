# Gate setup

1. Run the updated restart_services.vbs during a quiet period. The administrator prompt launches the supervised server and camera restart. Wait for tracking confirmation. Check Camera Attendance for fresh video and the dashboard for outages.
2. Mark a standing position on the floor where the gate camera sees both feet and a clear face. Edit the existing camera and choose Entry Only or Exit Only to match the direction. Refresh the snapshot and click the four floor corners in order. Drag to refine. Start with one second and front-facing enabled.
3. Check one camera at a time. A walk past the box should produce no punch. A registered worker standing in it should produce one punch, even when staying inside. Test a real arrival and departure against the event log. Clear the box and save to restore the previous crossing rules.
4. Review the enrollment CSV. Missing means no usable mapped 512-value vector. Check aliases before re-enrolling. Fewer than three usable scores needs a controlled check. A median below 0.52 is a review cue, not proof of misidentification. Manually resolved events are excluded.

## Optional ESP32 indicator

Use a board with GPIO 25, 26 and 27. Follow the pin assignments at the top of esp32_gate_indicator.ino. Use one series resistor per LED and a compatible driver module for the active buzzer. Confirm the board and module ratings before wiring. Keep Wi-Fi credentials in the local copy only.

Upload the sketch with the matching Arduino ESP32 board package. Reserve its IP on the private gate network. Limit access to the attendance server. The indicator has no authentication. Test GET /health and POST /trigger?status=ok or /trigger?status=fail before connecting the camera.

Set the two webhook fields to http://DEVICE-IP/trigger?status=ok and http://DEVICE-IP/trigger?status=fail. Green signals a saved event. Red requests a retry for an unresolved read. A red retry signal alone creates no attendance record. Events older than five seconds skip feedback. Always verify the log if there is no signal.
