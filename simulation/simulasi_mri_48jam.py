#!/usr/bin/env python3
"""
===============================================================================
SIMULASI NUMERIK 48 JAM MODEL DISKRIT MOLD RISK INDEX (MRI) DI KOTA BATAM
===============================================================================
Penulis  : Trio Habel Jonathan (NIM: 2622007) — Teknik Komputer ITEBA Batam
Deskripsi:
  Mensimulasikan 192 siklus pengukuran diskrit (periode 15 menit / dt = 0.25 jam)
  pada lemari pakaian kamar kos di daerah tropis lembap (Batu Aji, Batam):
    - Jam 00..18 : Hujan lebat malam-pagi (RH ~84%, T ~27.5 C) -> Akumulasi cepat
    - Jam 18..32 : Kelembapan tinggi persisten di lemari tertutup (RH ~82%) -> Tembus BAHAYA
    - Jam 32..48 : Intervensi pengguna (buka pintu lemari + silica gel, RH ~56%) -> Pemulihan
===============================================================================
"""

import csv
import os
from typing import List, Tuple

DT_HOURS = 0.25


def step_mri(mri_prev: float, temp_c: float, rh_pct: float) -> float:
    if rh_pct >= 75.0 and 20.0 <= temp_c <= 35.0:
        return min(100.0, mri_prev + 0.40 * (rh_pct - 70.0) * DT_HOURS)
    if 70.0 <= rh_pct < 75.0 and 20.0 <= temp_c <= 35.0:
        return min(100.0, mri_prev + 0.15 * (rh_pct - 65.0) * DT_HOURS)
    if rh_pct < 65.0:
        return max(0.0, mri_prev - 2.00 * DT_HOURS)
    return mri_prev


def classify(mri: float) -> str:
    if mri >= 70.0:
        return "BAHAYA"
    if mri >= 30.0:
        return "WASPADA"
    return "AMAN"


def generate_48h_profile() -> List[Tuple[int, float, float, float, float, str]]:
    mri = 0.0
    records = []
    for cycle in range(1, 193):
        hour = cycle * DT_HOURS
        if hour <= 18.0:
            temp_c, rh_pct = 27.4, 84.0
        elif hour <= 32.0:
            temp_c, rh_pct = 28.2, 82.5
        else:
            temp_c, rh_pct = 28.5, 56.0

        mri = step_mri(mri, temp_c, rh_pct)
        status = classify(mri)
        records.append((cycle, hour, temp_c, rh_pct, round(mri, 2), status))
    return records


def main() -> None:
    rows = generate_48h_profile()
    out_csv = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hasil_simulasi_mri_48jam.csv")
    with open(out_csv, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["siklus", "jam_ke", "suhu_c", "kelembapan_rh", "skor_mri", "status_risiko"])
        writer.writerows(rows)

    print("=" * 74)
    print("VERIFIKASI KURVA 48 JAM MOLD RISK INDEX (MRI) — NIM 2622007")
    print("=" * 74)
    milestones = [1, 24, 56, 72, 128, 160, 192]
    for r in rows:
        if r[0] in milestones:
            print(
                f"Siklus #{r[0]:>3} ({r[1]:>5.2f} jam) | Suhu={r[2]:.1f}°C | RH={r[3]:.1f}% "
                f"| MRI={r[4]:>5.2f}/100 | Status={r[5]}"
            )
    print("-" * 74)
    print(f"Berkas log CSV tersimpan di: {out_csv}")
    print("=" * 74)


if __name__ == "__main__":
    main()
