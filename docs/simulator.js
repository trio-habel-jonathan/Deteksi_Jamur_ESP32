/**
 * Sistem Deteksi Dini Risiko Pertumbuhan Jamur Berbasis ESP32 — Simulator Digital Twin & Kurva MRI 48 Jam
 * Mahasiswa : Trio Habel Jonathan (NIM 2622007)
 * Prodi     : Teknik Komputer, ITEBA Batam
 */

(function () {
  "use strict";

  const DT_HOURS = 0.25; // Siklus bangun 15 menit = 0,25 jam
  const oledCanvas = document.getElementById("oledCanvas");
  const oledCtx = oledCanvas.getContext("2d");
  const chartCanvas = document.getElementById("mriChart");
  const chartCtx = chartCanvas.getContext("2d");

  const sim = {
    cycle: 1,
    hoursElapsed: 0.0,
    tempC: 27.5,
    rhPct: 84.0,
    mri: 8.0,
    status: "AMAN",
    prevStatus: "AMAN",
    battV: 4.12,
    fsPct: 14.2,
    oledAwake: true,
    oledTimer: null,
    faultSht31: false,
    faultWeakWifi: false,
    pendingAlert: false,
    autoTimer: null,
    soundEnabled: true,
    history: []
  };

  let audioCtx = null;
  function beepBuzzer(freq, durationSec) {
    if (!sim.soundEnabled) return;
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        audioCtx = new Ctx();
      }
      if (audioCtx.state === "suspended") audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.07, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationSec);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + durationSec + 0.02);
    } catch (_) {}
  }

  function classifyMri(score) {
    if (score >= 70.0) return "BAHAYA";
    if (score >= 30.0) return "WASPADA";
    return "AMAN";
  }

  function computeNextMri(currentMri, tempC, rhPct) {
    let next = currentMri;
    let regimeLabel = "";
    if (rhPct >= 75.0 && tempC >= 20.0 && tempC <= 35.0) {
      next = Math.min(100.0, currentMri + 0.40 * (rhPct - 70.0) * DT_HOURS);
      regimeLabel = "Rezim: Akumulasi Cepat (+0,40 × (RH-70) × 0,25)";
    } else if (rhPct >= 70.0 && rhPct < 75.0 && tempC >= 20.0 && tempC <= 35.0) {
      next = Math.min(100.0, currentMri + 0.15 * (rhPct - 65.0) * DT_HOURS);
      regimeLabel = "Rezim: Akumulasi Moderat (+0,15 × (RH-65) × 0,25)";
    } else if (rhPct < 65.0) {
      next = Math.max(0.0, currentMri - 2.00 * DT_HOURS);
      regimeLabel = "Rezim: Pemulihan Kering (-2,00 × 0,25 = -0,50/siklus)";
    } else {
      regimeLabel = "Rezim: Netral / Stagnan (ΔMRI = 0)";
    }
    return { next: Number(next.toFixed(2)), regimeLabel };
  }

  function pushTelegramMessage(level, title, bodyText) {
    const feed = document.getElementById("telegramFeed");
    const div = document.createElement("div");
    div.className = `tg-bubble ${level}`;
    const hStr = `Jam ke-${sim.hoursElapsed.toFixed(2)}`;
    div.innerHTML = `<div class="tg-head"><span>@LemariJamurBot</span><span>${hStr}</span></div><div><strong>${title}</strong><br/>${bodyText}</div>`;
    feed.prepend(div);
  }

  function wakeOledTemporarily(reasonText, currentMa) {
    sim.oledAwake = true;
    document.getElementById("mcuPowerState").textContent = `MODE: ${reasonText} (${currentMa} mA)`;
    renderOled();
    if (sim.oledTimer) clearTimeout(sim.oledTimer);
    sim.oledTimer = setTimeout(() => {
      sim.oledAwake = false;
      document.getElementById("mcuPowerState").textContent = "MODE: DEEP SLEEP (0.15 mA)";
      renderOled();
    }, 4200);
  }

  function execute15MinCycle() {
    sim.cycle += 1;
    sim.hoursElapsed = Number((sim.hoursElapsed + DT_HOURS).toFixed(2));

    if (sim.faultSht31) {
      document.getElementById("lblActiveRegime").textContent = "FAULT: CRC-8 SHT31 Gagal -> Skor MRI Dipertahankan";
      wakeOledTemporarily("FAULT SENSOR SHT31", 46);
      updateHardwareLeds();
      return;
    }

    const res = computeNextMri(sim.mri, sim.tempC, sim.rhPct);
    sim.mri = res.next;
    sim.status = classifyMri(sim.mri);
    document.getElementById("lblActiveRegime").textContent = res.regimeLabel;

    // Simulasi konsumsi energi sangat hemat (33,3 hari -> ~0.03% per siklus 15 mnt)
    sim.battV = Math.max(3.45, Number((sim.battV - 0.0004).toFixed(4)));
    sim.fsPct = sim.fsPct > 90.0 ? 12.0 : Number((sim.fsPct + 0.08).toFixed(2));

    let burstWifi = false;
    const statusElevated =
      (sim.prevStatus === "AMAN" && (sim.status === "WASPADA" || sim.status === "BAHAYA")) ||
      (sim.prevStatus === "WASPADA" && sim.status === "BAHAYA");

    if (statusElevated || sim.pendingAlert) {
      if (sim.faultWeakWifi) {
        sim.pendingAlert = true;
        document.getElementById("lblWifiStatus").textContent = "TIMEOUT >8 dtk -> Tunda (pending_alert=true)";
        pushTelegramMessage(
          "warn",
          "[SIMULASI REDAMAN WI-FI LEMARI]",
          `Koneksi melampaui 8 detik pada siklus #${sim.cycle}. Firmware memutus Wi-Fi tanpa retry berulang demi menghemat baterai & menyimpan flag pending_alert di RTC RAM.`
        );
      } else {
        burstWifi = true;
        const wasPending = sim.pendingAlert;
        sim.pendingAlert = false;
        document.getElementById("lblWifiStatus").textContent = "HTTPS POST 200 OK (3.1 dtk)";
        const lvl = sim.status === "BAHAYA" ? "danger" : "warn";
        pushTelegramMessage(
          lvl,
          sim.status === "BAHAYA"
            ? "PERINGATAN BAHAYA JAMUR (MRI >= 70)!"
            : "PERINGATAN DINI WASPADA LEMBAP (MRI >= 30)",
          `Suhu: ${sim.tempC.toFixed(1)} °C | RH: ${sim.rhPct.toFixed(1)}% | Skor MRI: ${sim.mri.toFixed(1)}/100.${
            wasPending ? " (Terkirim otomatis setelah sinyal Wi-Fi pulih)" : ""
          } Rekomendasi: Buka pintu lemari / ganti silica gel.`
        );
      }
    }

    if (sim.status === "BAHAYA") {
      beepBuzzer(2650, 0.22);
      document.getElementById("buzzerVisual").classList.add("buzzing");
      document.getElementById("buzzerLabel").textContent = "AKTIF (Beep Bahaya!)";
    } else {
      document.getElementById("buzzerVisual").classList.remove("buzzing");
      document.getElementById("buzzerLabel").textContent = "Senyap (Hemat Daya)";
    }

    sim.prevStatus = sim.status;
    recordHistoryPoint();
    wakeOledTemporarily(burstWifi ? "WAKE + WIFI TLS" : "WAKE LOKAL 8 dtk", burstWifi ? 160 : 48);
    updateUiBadges();
    updateHardwareLeds();
    renderChart();
    renderCsvTable();
  }

  function recordHistoryPoint() {
    sim.history.push({
      cycle: sim.cycle,
      hour: sim.hoursElapsed,
      tempC: sim.tempC,
      rhPct: sim.rhPct,
      mri: sim.mri,
      status: sim.status
    });
    if (sim.history.length > 193) {
      sim.history.shift();
    }
  }

  function updateHardwareLeds() {
    const g = document.getElementById("ledGreen");
    const y = document.getElementById("ledYellow");
    const r = document.getElementById("ledRed");
    g.classList.remove("on");
    y.classList.remove("on");
    r.classList.remove("on");

    if (sim.faultSht31) {
      y.classList.add("on");
      r.classList.add("on");
      return;
    }
    if (sim.status === "AMAN") g.classList.add("on");
    else if (sim.status === "WASPADA") y.classList.add("on");
    else r.classList.add("on");
  }

  function updateUiBadges() {
    const hdrState = document.getElementById("hdrRiskState");
    hdrState.textContent = `${sim.status} (MRI ${sim.mri.toFixed(1)})`;
    hdrState.className = `badge-state ${sim.status.toLowerCase()}`;

    const socPct = Math.max(5, Math.min(100, Math.round(((sim.battV - 3.3) / (4.2 - 3.3)) * 100)));
    document.getElementById("lblBattVolt").textContent = `${sim.battV.toFixed(2)} V (${socPct}%)`;
    document.getElementById("battFill").style.width = `${socPct}%`;
    document.getElementById("lblBootCycle").textContent = `#${sim.cycle}`;
    document.getElementById("lblFsUsage").textContent = `${sim.fsPct.toFixed(1)}% (Rotasi >90%)`;
  }

  function renderOled() {
    oledCtx.fillStyle = "#030712";
    oledCtx.fillRect(0, 0, oledCanvas.width, oledCanvas.height);

    if (!sim.oledAwake) {
      oledCtx.fillStyle = "#1e293b";
      oledCtx.font = "11px monospace";
      oledCtx.textAlign = "center";
      oledCtx.fillText("[SSD1306 DISPLAY OFF - DEEP SLEEP 0.15mA]", oledCanvas.width / 2, 62);
      oledCtx.fillText("Tekan Tombol EXT0 (GPIO 32) untuk Cek Instan", oledCanvas.width / 2, 80);
      oledCtx.textAlign = "left";
      return;
    }

    // Baris kuning atas khas OLED dual-color 0.96"
    oledCtx.fillStyle = "#fde047";
    oledCtx.font = "bold 13px monospace";
    oledCtx.fillText(`MOLD-GUARD #${sim.cycle}`, 10, 18);
    oledCtx.fillText(`${sim.battV.toFixed(2)}V`, 202, 18);
    oledCtx.strokeStyle = "#38bdf8";
    oledCtx.beginPath();
    oledCtx.moveTo(8, 24);
    oledCtx.lineTo(248, 24);
    oledCtx.stroke();

    if (sim.faultSht31) {
      oledCtx.fillStyle = "#f87171";
      oledCtx.font = "bold 14px monospace";
      oledCtx.fillText("ERR: SHT31 I2C 0x44", 14, 56);
      oledCtx.fillStyle = "#38bdf8";
      oledCtx.font = "12px monospace";
      oledCtx.fillText("CRC-8 Invalid -> Retry 3x", 14, 78);
      oledCtx.fillText(`MRI Ditahan: ${sim.mri.toFixed(1)}/100`, 14, 102);
      return;
    }

    oledCtx.fillStyle = "#38bdf8";
    oledCtx.font = "13px monospace";
    oledCtx.fillText(`Suhu : ${sim.tempC.toFixed(1)} C`, 12, 46);
    oledCtx.fillText(`Lembap: ${sim.rhPct.toFixed(1)} %RH`, 12, 66);
    oledCtx.font = "bold 15px monospace";
    oledCtx.fillText(`MRI  : ${sim.mri.toFixed(1)} / 100`, 12, 90);

    oledCtx.fillStyle =
      sim.status === "BAHAYA" ? "#f87171" : sim.status === "WASPADA" ? "#fde047" : "#4ade80";
    oledCtx.font = "bold 14px monospace";
    oledCtx.fillText(
      `STATUS: ${sim.status}${sim.pendingAlert ? " [Q]" : ""}`,
      12,
      114
    );
  }

  function renderChart() {
    const w = chartCanvas.width;
    const h = chartCanvas.height;
    const padL = 46, padR = 42, padT = 18, padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    chartCtx.clearRect(0, 0, w, h);

    const yOfVal = (v) => padT + plotH - (v / 100.0) * plotH;

    // Pita zona risiko MRI
    chartCtx.fillStyle = "rgba(220, 38, 38, 0.09)";
    chartCtx.fillRect(padL, yOfVal(100), plotW, yOfVal(70) - yOfVal(100));
    chartCtx.fillStyle = "rgba(217, 119, 6, 0.09)";
    chartCtx.fillRect(padL, yOfVal(70), plotW, yOfVal(30) - yOfVal(70));
    chartCtx.fillStyle = "rgba(22, 163, 74, 0.08)";
    chartCtx.fillRect(padL, yOfVal(30), plotW, yOfVal(0) - yOfVal(30));

    // Garis ambang batas 30 dan 70
    chartCtx.strokeStyle = "#cbd5e1";
    chartCtx.lineWidth = 1;
    [0, 30, 70, 100].forEach((lvl) => {
      const y = yOfVal(lvl);
      chartCtx.beginPath();
      chartCtx.moveTo(padL, y);
      chartCtx.lineTo(padL + plotW, y);
      chartCtx.stroke();
      chartCtx.fillStyle = "#475569";
      chartCtx.font = "11px sans-serif";
      chartCtx.fillText(`${lvl}`, 14, y + 4);
    });

    const pts = sim.history;
    if (pts.length < 2) return;

    const maxSpan = Math.max(48, pts[pts.length - 1].hour);
    const minHour = Math.max(0, maxSpan - 48);
    const xOfHour = (hr) => padL + ((hr - minHour) / 48.0) * plotW;

    // Kurva RH (%) garis putus-putus biru-abu
    chartCtx.save();
    chartCtx.strokeStyle = "#0284c7";
    chartCtx.lineWidth = 1.6;
    chartCtx.setLineDash([4, 3]);
    chartCtx.beginPath();
    pts.forEach((p, idx) => {
      const x = xOfHour(p.hour);
      const y = yOfVal(p.rhPct);
      if (idx === 0) chartCtx.moveTo(x, y);
      else chartCtx.lineTo(x, y);
    });
    chartCtx.stroke();
    chartCtx.restore();

    // Kurva utama Skor MRI tebal Teal
    chartCtx.strokeStyle = "#0f5257";
    chartCtx.lineWidth = 2.8;
    chartCtx.beginPath();
    pts.forEach((p, idx) => {
      const x = xOfHour(p.hour);
      const y = yOfVal(p.mri);
      if (idx === 0) chartCtx.moveTo(x, y);
      else chartCtx.lineTo(x, y);
    });
    chartCtx.stroke();

    // Label sumbu X
    chartCtx.fillStyle = "#475569";
    chartCtx.font = "11px sans-serif";
    for (let hTick = 0; hTick <= 48; hTick += 8) {
      const hrVal = minHour + hTick;
      const x = xOfHour(hrVal);
      chartCtx.fillText(`${hrVal.toFixed(0)}j`, x - 8, h - 8);
    }

    // Legenda ringkas
    chartCtx.fillStyle = "#0f5257";
    chartCtx.font = "bold 11px sans-serif";
    chartCtx.fillText("━━ Skor MRI (0–100)", padL + 10, padT + 14);
    chartCtx.fillStyle = "#0284c7";
    chartCtx.fillText("┅┅ Kelembapan RH (%)", padL + 150, padT + 14);
  }

  function renderCsvTable() {
    const tbody = document.getElementById("csvTableBody");
    const recent = sim.history.slice(-24).reverse();
    tbody.innerHTML = recent
      .map(
        (r) => `<tr>
        <td><code>#${r.cycle}</code></td>
        <td>${r.hour.toFixed(2)}j</td>
        <td>${r.tempC.toFixed(1)}</td>
        <td>${r.rhPct.toFixed(1)}</td>
        <td><strong>${r.mri.toFixed(1)}</strong></td>
        <td>${r.status}</td>
      </tr>`
      )
      .join("");
  }

  function applyPreset(name) {
    sim.faultSht31 = false;
    sim.faultWeakWifi = false;
    document.getElementById("lblWifiStatus").textContent = "Wi-Fi Burst <= 8 dtk: NORMAL";

    if (name === "rainy") {
      sim.rhPct = 84.0;
      sim.tempC = 27.5;
    } else if (name === "moderate") {
      sim.rhPct = 73.0;
      sim.tempC = 29.5;
    } else if (name === "dry") {
      sim.rhPct = 56.0;
      sim.tempC = 28.0;
    } else if (name === "fault_sht") {
      sim.faultSht31 = true;
      execute15MinCycle();
    } else if (name === "fault_wifi") {
      sim.rhPct = 86.0;
      sim.tempC = 28.0;
      sim.faultWeakWifi = true;
      document.getElementById("lblWifiStatus").textContent = "Simulasi Redaman Lemari (>8 dtk)";
    }

    document.getElementById("rngRh").value = sim.rhPct;
    document.getElementById("rngTemp").value = sim.tempC;
    document.getElementById("lblRhVal").textContent = `${sim.rhPct.toFixed(1)} %`;
    document.getElementById("lblTempVal").textContent = `${sim.tempC.toFixed(1)} °C`;
  }

  // Event Listeners
  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-preset]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      applyPreset(btn.getAttribute("data-preset"));
    });
  });

  document.getElementById("rngRh").addEventListener("input", (e) => {
    sim.rhPct = Number(e.target.value);
    document.getElementById("lblRhVal").textContent = `${sim.rhPct.toFixed(1)} %`;
  });

  document.getElementById("rngTemp").addEventListener("input", (e) => {
    sim.tempC = Number(e.target.value);
    document.getElementById("lblTempVal").textContent = `${sim.tempC.toFixed(1)} °C`;
  });

  document.getElementById("btnStep15m").addEventListener("click", execute15MinCycle);

  document.getElementById("btnExt0Wake").addEventListener("click", () => {
    beepBuzzer(1950, 0.08);
    wakeOledTemporarily("WAKE INTERUPSI EXT0 GPIO 32", 48);
  });

  document.getElementById("btnAutoPlay").addEventListener("click", (e) => {
    if (sim.autoTimer) {
      clearInterval(sim.autoTimer);
      sim.autoTimer = null;
      e.target.innerHTML = "&#9654; Simulasi Cepat 48 Jam";
      return;
    }
    e.target.innerHTML = "&#9724; Hentikan Simulasi Cepat";
    sim.autoTimer = setInterval(() => {
      // Variasi profil siang-malam realistis jika tidak dalam mode fault
      if (sim.hoursElapsed >= 48.0 && sim.history.length > 190) {
        clearInterval(sim.autoTimer);
        sim.autoTimer = null;
        e.target.innerHTML = "&#9654; Simulasi Cepat 48 Jam";
        return;
      }
      execute15MinCycle();
    }, 160);
  });

  document.getElementById("btnResetSim").addEventListener("click", () => {
    if (sim.autoTimer) {
      clearInterval(sim.autoTimer);
      sim.autoTimer = null;
      document.getElementById("btnAutoPlay").innerHTML = "&#9654; Simulasi Cepat 48 Jam";
    }
    sim.cycle = 1;
    sim.hoursElapsed = 0;
    sim.mri = 0.0;
    sim.status = "AMAN";
    sim.prevStatus = "AMAN";
    sim.battV = 4.18;
    sim.pendingAlert = false;
    sim.history = [];
    recordHistoryPoint();
    updateUiBadges();
    updateHardwareLeds();
    wakeOledTemporarily("RESET SISTEM", 48);
    renderChart();
    renderCsvTable();
  });

  document.getElementById("chkSound").addEventListener("change", (e) => {
    sim.soundEnabled = e.target.checked;
  });

  document.getElementById("btnDownloadCsv").addEventListener("click", () => {
    const header = "cycle,elapsed_hours,temp_c,rh_pct,mri_score,risk_status\n";
    const rows = sim.history
      .map(
        (r) =>
          `${r.cycle},${r.hour.toFixed(2)},${r.tempC.toFixed(1)},${r.rhPct.toFixed(1)},${r.mri.toFixed(2)},${r.status}`
      )
      .join("\n");
    const blob = new Blob([header + rows], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "mold_log_littlefs_2622007.csv";
    a.click();
    URL.revokeObjectURL(url);
  });

  // Inisialisasi awal kurva & antarmuka
  recordHistoryPoint();
  execute15MinCycle();
  pushTelegramMessage(
    "ok",
    "Node ESP32 Lemari Aktif",
    "Pemantauan periodik Deep Sleep 15 menit berjalan. Notifikasi akan dikirim otomatis saat skor MRI melintasi ambang Waspada (30) atau Bahaya (70)."
  );
})();
