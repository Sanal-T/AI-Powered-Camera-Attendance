/*
 * ESP32 Gate Attendance Indicator (Green/Red LED + Piezo Buzzer)
 * Receives local LAN HTTP POST webhooks from Node server:
 *   - onRecognizedUrl: http://<esp32-ip>/trigger?status=ok   (or POST JSON {"status":"recognized"})
 *   - onUnknownUrl:    http://<esp32-ip>/trigger?status=fail (or POST JSON {"status":"unknown"})
 *
 * Wiring:
 *   - GPIO 25 -> 220 ohm resistor -> Green LED (+) -> GND
 *   - GPIO 26 -> 220 ohm resistor -> Red LED (+)   -> GND
 *   - GPIO 27 -> logic input on active buzzer driver module
 */

#include <WiFi.h>
#include <WebServer.h>

const char* WIFI_SSID = "YOUR_SHOP_WIFI";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

const int PIN_GREEN  = 25;
const int PIN_RED    = 26;
const int PIN_BUZZER = 27;

WebServer server(80);

void pulseSuccess() {
  digitalWrite(PIN_GREEN, HIGH);
  digitalWrite(PIN_BUZZER, HIGH);
  delay(120);
  digitalWrite(PIN_BUZZER, LOW);
  delay(80);
  digitalWrite(PIN_BUZZER, HIGH);
  delay(120);
  digitalWrite(PIN_BUZZER, LOW);
  delay(1200);
  digitalWrite(PIN_GREEN, LOW);
}

void pulseFail() {
  digitalWrite(PIN_RED, HIGH);
  digitalWrite(PIN_BUZZER, HIGH);
  delay(500);
  digitalWrite(PIN_BUZZER, LOW);
  delay(1000);
  digitalWrite(PIN_RED, LOW);
}

void handleTrigger() {
  String body = server.arg("plain");
  String q = server.arg("status");
  if (!q.length()) {
    if (body.startsWith("{\"status\":\"recognized\"")) q = "ok";
    else if (body.startsWith("{\"status\":\"unknown\"")) q = "fail";
  }
  if (q != "ok" && q != "fail") {
    server.send(400, "text/plain", "Expected ok or fail");
    return;
  }
  if (q == "ok") {
    server.send(200, "application/json", "{\"ok\":true,\"indicator\":\"green\"}");
    pulseSuccess();
  } else {
    server.send(200, "application/json", "{\"ok\":true,\"indicator\":\"red\"}");
    pulseFail();
  }
}

void setup() {
  pinMode(PIN_GREEN, OUTPUT);
  pinMode(PIN_RED, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  Serial.begin(115200);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(300);
    Serial.print(".");
  }
  Serial.println("\nReady at IP: " + WiFi.localIP().toString());
  server.on("/trigger", HTTP_POST, handleTrigger);
  server.on("/health", HTTP_GET, []() { server.send(200, "text/plain", "ok"); });
  server.begin();
}

void loop() {
  server.handleClient();
}
