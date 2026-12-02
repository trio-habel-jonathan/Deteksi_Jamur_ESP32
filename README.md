# Sistem Deteksi Dini Risiko Pertumbuhan Jamur pada Lemari dan Ruang Hunian Berbasis ESP32 di Daerah Tropis Lembap

> **Proyek Individu Ujian Tengah Semester (UTS) — Perancangan Rekayasa Desain (PRD)**  
> **Mahasiswa:** Trio Habel Jonathan (`NIM: 2622007`)  
> **Program Studi:** Teknik Komputer, Fakultas Teknologi Informasi, Institut Teknologi Batam (ITEBA)  
> **Dosen Pengampu:** Zainul Munir, S.T., Me.TC  

---

## Deskripsi Singkat Proyek

Tingginya kelembapan udara tahunan di **Kota Batam** (`78–86% RH`, melonjak `>85% RH` saat musim hujan) sering memicu tumbuhnya jamur (*Aspergillus* / *Penicillium*) pada pakaian, tas kulit, sepatu, dan dokumen penting di dalam lemari tertutup kamar kos maupun rumah tapak. Alat higrometer murah di pasaran umumnya hanya menampilkan angka sesaat tanpa menghitung **durasi paparan lembap kumulatif** dan tidak mengirimkan peringatan dini ke ponsel.

Sistem ini merancang node pemantau mikroklimat lemari mandiri berbasis **ESP32 + Sensor Presisi SHT31-D (`+-2% RH`)** berdaya baterai **Li-ion 18650** yang sanggup beroperasi **`~33,3 hari`** sekali isi ulang berkat manajemen *Deep Sleep* (`892 detik tidur` / `8 detik aktif`, arus rata-rata `2,60 mA` melalui LDO *ultra-low quiescent* `HT7333`) serta algoritma **Mold Risk Index (MRI `0–100`)**.

---

## Rumusan Diskrit *Mold Risk Index* (MRI)

Dievaluasi setiap siklus bangun `15 menit` (`Δt = 0,25 jam`):

* **Akumulasi Cepat (`RH >= 75%` dan `20 <= T <= 35 °C`):** `MRI(t) = min(100, MRI(t-1) + 0,40 * (RH - 70) * Δt)`
* **Akumulasi Moderat (`70% <= RH < 75%` dan `20 <= T <= 35 °C`):** `MRI(t) = min(100, MRI(t-1) + 0,15 * (RH - 65) * Δt)`
* **Zona Netral (`65% <= RH < 70%`):** `MRI(t) = MRI(t-1)`
* **Pemulihan Udara Kering (`RH < 65%`):** `MRI(t) = max(0, MRI(t-1) - 2,00 * Δt)`

**Klasifikasi Ambang Peringatan:**
* **AMAN (`MRI < 30`):** LED Hijau (`GPIO 25`)
* **WASPADA (`30 <= MRI < 70`):** LED Kuning (`GPIO 26`) + Notifikasi Dini *Telegram Bot*
* **BAHAYA (`MRI >= 70`):** LED Merah (`GPIO 27`) + *Active Buzzer* (`GPIO 33`) + Peringatan Mendesak *Telegram Bot*

---

## Struktur Direktori Repositori

```text
esp32-deteksi-jamur-tropis/
├── docs/                                  # Website Digital Twin & Simulator MRI (Siap GitHub Pages!)
│   ├── index.html                         # Antarmuka Digital Twin Enclosure, Grafik 48 Jam & Chat Telegram
│   ├── style.css                          # Gaya visual instrumen laboratorium (Deep Teal & Light Slate)
│   └── simulator.js                       # Mesin kalkulasi MRI diskrit, OLED 128x64, EXT0 Wake & Ekspor CSV
├── firmware/
│   └── esp32_mold_detector/
│       └── esp32_mold_detector.ino        # Firmware C++ ESP32 (SHT31 CRC-8, SSD1306, LittleFS, Deep Sleep)
├── simulation/
│   ├── simulasi_mri_48jam.py              # Skrip numerik Python pengujian profil kelembapan 48 jam
│   └── hasil_simulasi_mri_48jam.csv       # Keluaran data deret waktu (192 siklus x 15 menit)
├── wokwi/
│   ├── diagram.json                       # Rangkaian interaktif ESP32 + OLED + 3 LED + Tombol EXT0 + Buzzer
│   └── wokwi.toml                         # Konfigurasi simulator Wokwi
└── README.md
```

---

## Panduan Menjalankan Website Prototipe & Simulasi

### 1. Menjalankan Website Digital Twin & Simulator Kurva MRI
* **Buka Langsung (Offline):** Klik ganda berkas `docs/index.html` di peramban web. Tekan **`Tombol Cek Manual (EXT0)`** untuk membangunkan layar OLED dari *Deep Sleep*, pilih salah satu dari **5 Skenario Uji Iklim Batam**, atau jalankan **Simulasi Cepat 48 Jam**.
* **Publikasi ke GitHub Pages:** Setelah repositori di-*push* ke GitHub, masuk ke menu **Settings -> Pages**, atur sumber *deploy* ke **Branch: `main`** dan folder **`/docs`**, lalu klik **Save**.

### 2. Menjalankan Skrip Simulasi Numerik Python (48 Jam)
```bash
python3 simulation/simulasi_mri_48jam.py
```

### 3. Menguji Rangkaian pada Simulator Wokwi
Salin kode `firmware/esp32_mold_detector/esp32_mold_detector.ino` dan `wokwi/diagram.json` ke proyek ESP32 di [wokwi.com](https://wokwi.com) untuk melihat respons OLED I2C, indikator 3 LED risiko, tombol bangun `GPIO 32`, dan buzzer `GPIO 33`.
