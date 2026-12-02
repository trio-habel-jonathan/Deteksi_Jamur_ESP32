/**
 * ============================================================================
 * SISTEM DETEKSI DINI RISIKO PERTUMBUHAN JAMUR PADA LEMARI & RUANG HUNIAN
 * BERBASIS ESP32 DI DAERAH TROPIS LEMBAP
 * ============================================================================
 * Penulis   : Trio Habel Jonathan (NIM: 2622007)
 * Prodi     : Teknik Komputer, Fakultas Teknologi Informasi, ITEBA Batam
 *
 * Pemetaan Pinout Perangkat Keras (Sesuai Skema Rangkaian Laporan UTS):
 *   - GPIO 21 (SDA) & GPIO 22 (SCL) : Bus I2C Sensor SHT31-D (0x44) & OLED SSD1306 (0x3C)
 *   - GPIO 25 : Indikator LED Hijau  (Status AMAN    : MRI < 30)
 *   - GPIO 26 : Indikator LED Kuning (Status WASPADA : 30 <= MRI < 70)
 *   - GPIO 27 : Indikator LED Merah  (Status BAHAYA  : MRI >= 70)
 *   - GPIO 32 : Tombol Cek Manual Active-Low (Wake-up Interupsi RTC EXT0)
 *   - GPIO 33 : Active Buzzer Peringatan Lokal (Aktif saat BAHAYA)
 *
 * Manajemen Daya Baterai 18650 + LDO HT7333 (Iq = 4 uA):
 *   - Siklus Bangun 8 detik / Deep Sleep 892 detik (Total periode = 900 dtk / 15 menit)
 *   - Arus rata-rata ~2,60 mA -> Otonomi ~33,3 hari (>= 14 hari target desain)
 * ============================================================================
 */

#include <Wire.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <LittleFS.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

// -------------------- DEFINISI PIN & ALAMAT I2C -------------------------
constexpr uint8_t PIN_I2C_SDA      = 21;
constexpr uint8_t PIN_I2C_SCL      = 22;
constexpr uint8_t PIN_LED_AMAN     = 25;
constexpr uint8_t PIN_LED_WASPADA  = 26;
constexpr uint8_t PIN_LED_BAHAYA   = 27;
constexpr gpio_num_t PIN_BTN_WAKE  = GPIO_NUM_32;
constexpr uint8_t PIN_BUZZER       = 33;

constexpr uint8_t SHT31_I2C_ADDR   = 0x44;
constexpr uint8_t OLED_I2C_ADDR    = 0x3C;
constexpr uint64_t SLEEP_TIME_US   = 892ULL * 1000000ULL; // 892 dtk sleep + ~8 dtk aktif = 15 mnt

// -------------------- KONFIGURASI WI-FI & TELEGRAM BOT ------------------
const char* WIFI_SSID              = "KOS_BATUAJI_WIFI";
const char* WIFI_PASS              = "GantiPasswordWifi123";
const char* TG_BOT_TOKEN           = "ISI_TOKEN_TELEGRAM_BOT_ANDA";
const char* TG_CHAT_ID             = "ISI_CHAT_ID_PENGGUNA";

// -------------------- MEMORI RTC (BERTAHAN SELAMA DEEP SLEEP) -----------
RTC_DATA_ATTR float    mri_score     = 0.0f;
RTC_DATA_ATTR uint8_t  prev_status   = 0;     // 0: AMAN, 1: WASPADA, 2: BAHAYA
RTC_DATA_ATTR bool     pending_alert = false; // Flag tunda jika sinyal Wi-Fi lemari lemah
RTC_DATA_ATTR uint32_t boot_cycle    = 0;

Adafruit_SSD1306 display(128, 64, &Wire, -1);

enum RiskStatus : uint8_t {
  STATUS_AMAN    = 0,
  STATUS_WASPADA = 1,
  STATUS_BAHAYA  = 2
};

const char* statusToText(uint8_t st) {
  if (st == STATUS_BAHAYA)  return "BAHAYA";
  if (st == STATUS_WASPADA) return "WASPADA";
  return "AMAN";
}

// Verifikasi Polinomial CRC-8 (0x31, init 0xFF) asli datasheet Sensirion SHT31
uint8_t sht31Crc8(const uint8_t* data, size_t len) {
  uint8_t crc = 0xFF;
  for (size_t i = 0; i < len; i++) {
    crc ^= data[i];
    for (uint8_t b = 0; b < 8; b++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x31) : (crc << 1);
    }
  }
  return crc;
}

// Pembacaan presisi tinggi SHT31-D dengan 3x percobaan ulang (Fault Handling)
bool readSht31WithRetry(float& outTempC, float& outRhPct) {
  for (uint8_t attempt = 0; attempt < 3; attempt++) {
    Wire.beginTransmission(SHT31_I2C_ADDR);
    Wire.write(0x24); // High repeatability, clock stretching disabled
    Wire.write(0x00);
    if (Wire.endTransmission() == 0) {
      delay(18);
      if (Wire.requestFrom(SHT31_I2C_ADDR, (uint8_t)6) == 6) {
        uint8_t raw[6];
        for (uint8_t i = 0; i < 6; i++) raw[i] = Wire.read();
        if (sht31Crc8(raw, 2) == raw[2] && sht31Crc8(raw + 3, 2) == raw[5]) {
          uint16_t rawT  = ((uint16_t)raw[0] << 8) | raw[1];
          uint16_t rawRH = ((uint16_t)raw[3] << 8) | raw[4];
          outTempC = -45.0f + 175.0f * ((float)rawT / 65535.0f);
          outRhPct = 100.0f * ((float)rawRH / 65535.0f);
          return true;
        }
      }
    }
    delay(40);
  }
  return false;
}

// Model Diskrit Mold Risk Index (MRI) 4 Rezim (Delta_t = 0,25 jam)
uint8_t updateMoldRiskIndex(float tempC, float rhPct) {
  const float dt = 0.25f;
  if (rhPct >= 75.0f && tempC >= 20.0f && tempC <= 35.0f) {
    mri_score = min(100.0f, mri_score + 0.40f * (rhPct - 70.0f) * dt);
  } else if (rhPct >= 70.0f && rhPct < 75.0f && tempC >= 20.0f && tempC <= 35.0f) {
    mri_score = min(100.0f, mri_score + 0.15f * (rhPct - 65.0f) * dt);
  } else if (rhPct < 65.0f) {
    mri_score = max(0.0f, mri_score - 2.00f * dt);
  }
  // Rezim netral (65% <= RH < 70% atau suhu di luar rentang mesofilik): mri_score tetap

  if (mri_score >= 70.0f) return STATUS_BAHAYA;
  if (mri_score >= 30.0f) return STATUS_WASPADA;
  return STATUS_AMAN;
}

// Pencatatan CSV ke Flash Internal LittleFS + Rotasi Otomatis saat >90% penuh
void appendCsvLog(float tempC, float rhPct, uint8_t status) {
  if (!LittleFS.begin(true)) return;

  size_t totalBytes = LittleFS.totalBytes();
  size_t usedBytes  = LittleFS.usedBytes();
  if (totalBytes > 0 && ((usedBytes * 100) / totalBytes) >= 90) {
    LittleFS.remove("/mold_log_old.csv");
    LittleFS.rename("/mold_log.csv", "/mold_log_old.csv");
  }

  bool exists = LittleFS.exists("/mold_log.csv");
  File f = LittleFS.open("/mold_log.csv", FILE_APPEND);
  if (!f) return;
  if (!exists) {
    f.println("cycle,temp_c,rh_pct,mri_score,status,pending_alert");
  }
  f.printf("%lu,%.2f,%.2f,%.2f,%s,%d\n",
           (unsigned long)boot_cycle, tempC, rhPct, mri_score,
           statusToText(status), pending_alert ? 1 : 0);
  f.close();
}

// Pengiriman Notifikasi Telegram HTTPS Non-Blocking (Timeout Wi-Fi <= 8 dtk, TLS <= 5 dtk)
bool sendTelegramAlertNonBlocking(float tempC, float rhPct, uint8_t status) {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  uint32_t tStart = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - tStart) < 8000) {
    delay(100);
  }
  if (WiFi.status() != WL_CONNECTED) {
    // Jangan kuras baterai di dalam lemari tertutup; tunda ke siklus berikutnya
    WiFi.disconnect(true);
    WiFi.mode(WIFI_OFF);
    return false;
  }

  WiFiClientSecure client;
  client.setInsecure(); // Untuk kemudahan prototipe akademik; dapat diganti root CA Telegram
  client.setTimeout(5); // Batas tegas 5 detik

  bool sentOk = false;
  if (client.connect("api.telegram.org", 443)) {
    String text = String("[PERINGATAN JAMUR LEMARI - ") + statusToText(status) + "]%0A"
                + "Suhu: " + String(tempC, 1) + " C%0A"
                + "Kelembapan: " + String(rhPct, 1) + " %RH%0A"
                + "Skor MRI: " + String(mri_score, 1) + " / 100%0A"
                + "Tindakan: Buka ventilasi lemari / periksa silica gel.";

    String req = String("GET /bot") + TG_BOT_TOKEN + "/sendMessage?chat_id="
               + TG_CHAT_ID + "&text=" + text + " HTTP/1.1\r\n"
               + "Host: api.telegram.org\r\nConnection: close\r\n\r\n";
    client.print(req);

    uint32_t tHttp = millis();
    while (client.connected() && (millis() - tHttp) < 5000) {
      if (client.available()) {
        String line = client.readStringUntil('\n');
        if (line.startsWith("HTTP/1.1 200")) {
          sentOk = true;
          break;
        }
      }
    }
    client.stop();
  }

  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
  return sentOk;
}

void showOledSummary(float tempC, float rhPct, uint8_t status, bool sensorOk) {
  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_I2C_ADDR)) return;
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.printf("MOLD-GUARD #%lu", (unsigned long)boot_cycle);
  display.drawLine(0, 10, 127, 10, SSD1306_WHITE);

  if (!sensorOk) {
    display.setCursor(0, 22);
    display.println("ERR: SHT31 I2C 0x44");
    display.println("Cek kabel / lembap!");
  } else {
    display.setCursor(0, 16);
    display.printf("Suhu  : %.1f C\n", tempC);
    display.printf("Lembap: %.1f %%RH\n", rhPct);
    display.printf("MRI   : %.1f / 100\n", mri_score);
    display.printf("STATUS: %s", statusToText(status));
  }
  display.display();
}

void indicateLocalHardware(uint8_t status, bool sensorOk, bool manualWake) {
  if (!sensorOk) {
    // Pola kedip Kuning-Merah penanda kegagalan baca sensor SHT31
    for (int i = 0; i < 3; i++) {
      digitalWrite(PIN_LED_WASPADA, HIGH);
      digitalWrite(PIN_LED_BAHAYA, HIGH);
      delay(150);
      digitalWrite(PIN_LED_WASPADA, LOW);
      digitalWrite(PIN_LED_BAHAYA, LOW);
      delay(150);
    }
    return;
  }

  digitalWrite(PIN_LED_AMAN,    status == STATUS_AMAN    ? HIGH : LOW);
  digitalWrite(PIN_LED_WASPADA, status == STATUS_WASPADA ? HIGH : LOW);
  digitalWrite(PIN_LED_BAHAYA,  status == STATUS_BAHAYA  ? HIGH : LOW);

  if (status == STATUS_BAHAYA) {
    for (int i = 0; i < 3; i++) {
      digitalWrite(PIN_BUZZER, HIGH);
      delay(160);
      digitalWrite(PIN_BUZZER, LOW);
      delay(120);
    }
  } else if (manualWake) {
    // Beep singkat konfirmasi tombol Cek Manual ditekan
    digitalWrite(PIN_BUZZER, HIGH);
    delay(60);
    digitalWrite(PIN_BUZZER, LOW);
  }
}

void enterDeepSleepSafely() {
  // Matikan layar OLED dan seluruh LED sebelum tidur agar arus turun ke ~0,15 mA
  display.ssd1306_command(SSD1306_DISPLAYOFF);
  digitalWrite(PIN_LED_AMAN, LOW);
  digitalWrite(PIN_LED_WASPADA, LOW);
  digitalWrite(PIN_LED_BAHAYA, LOW);
  digitalWrite(PIN_BUZZER, LOW);

  esp_sleep_enable_timer_wakeup(SLEEP_TIME_US);
  esp_sleep_enable_ext0_wakeup(PIN_BTN_WAKE, 0); // Bangun instan saat GPIO 32 ditekan ke GND
  Serial.println(F("[SLEEP] Memasuki Deep Sleep 892 detik..."));
  Serial.flush();
  esp_deep_sleep_start();
}

void setup() {
  Serial.begin(115200);
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);

  pinMode(PIN_LED_AMAN, OUTPUT);
  pinMode(PIN_LED_WASPADA, OUTPUT);
  pinMode(PIN_LED_BAHAYA, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode((uint8_t)PIN_BTN_WAKE, INPUT_PULLUP);

  esp_sleep_wakeup_cause_t wakeCause = esp_sleep_get_wakeup_cause();
  bool isManualCheck = (wakeCause == ESP_SLEEP_WAKEUP_EXT0);
  if (!isManualCheck) {
    boot_cycle++;
  }

  float tempC = 0.0f, rhPct = 0.0f;
  bool sensorOk = readSht31WithRetry(tempC, rhPct);

  uint8_t currentStatus = prev_status;
  if (sensorOk && !isManualCheck) {
    currentStatus = updateMoldRiskIndex(tempC, rhPct);
    appendCsvLog(tempC, rhPct, currentStatus);
  } else if (sensorOk && isManualCheck) {
    currentStatus = (mri_score >= 70.0f) ? STATUS_BAHAYA : (mri_score >= 30.0f ? STATUS_WASPADA : STATUS_AMAN);
  }

  showOledSummary(tempC, rhPct, currentStatus, sensorOk);
  indicateLocalHardware(currentStatus, sensorOk, isManualCheck);

  // Kirim peringatan Telegram hanya saat eskalasi ambang risiko atau ada antrean tertunda
  bool escalated = (currentStatus > prev_status) && (currentStatus >= STATUS_WASPADA);
  if (sensorOk && !isManualCheck && (escalated || pending_alert)) {
    bool delivered = sendTelegramAlertNonBlocking(tempC, rhPct, currentStatus);
    pending_alert = !delivered;
  }
  if (sensorOk && !isManualCheck) {
    prev_status = currentStatus;
  }

  // Tahan tampilan OLED selama ~4,5 detik agar mudah dibaca pengguna
  delay(isManualCheck ? 5000 : 3500);
  enterDeepSleepSafely();
}

void loop() {
  // Tidak pernah dieksekusi karena arsitektur berbasis siklus Deep Sleep ESP32
}
