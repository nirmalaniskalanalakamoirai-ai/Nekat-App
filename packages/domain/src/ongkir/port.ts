// Port ongkir (T-031). Implementasi DB di @nekat/db; adapter aplikasi eksternal (#4, K-05) menyusul.
import { jarakMeter, koordinatValid, type Koordinat } from "../zona.js";
import type { KonfigArmada } from "./tipe.js";

/**
 * Sumber konfigurasi armada & tarif (flow §3.3). Implementasi saat ini: tarif panel admin
 * (`tarif_armada.sumber_adapter = 'ADMIN'`, versi terbaru yang sudah berlaku). Adapter eksternal
 * (mode TARIF / ONGKIR_JADI) dipasang di port yang sama nanti (ONG-04).
 */
export interface SumberKonfigArmada {
  bacaArmada(): Promise<readonly KonfigArmada[]>;
}

/**
 * Sumber jarak antar-titik dalam meter (integer ≥ 0). Belum ada sumber jarak rute (O-02):
 * implementasi sementara = garis lurus (haversine) — ONG-02.
 * Koordinat rumah = data pribadi: implementasi TIDAK boleh mencatatnya di log.
 */
export interface SumberJarak {
  readonly nama: string;
  jarakMeter(asal: Koordinat, tujuan: Koordinat): Promise<number>;
}

/** Jarak garis lurus, dibulatkan ke meter terdekat (bukan uang; selisih ≤ 0,5 m). */
export function jarakGarisLurusMeter(asal: Koordinat, tujuan: Koordinat): number {
  if (!koordinatValid(asal) || !koordinatValid(tujuan)) {
    throw new RangeError("Koordinat tidak valid");
  }
  return Math.round(jarakMeter(asal, tujuan));
}

export const sumberJarakGarisLurus: SumberJarak = {
  nama: "GARIS_LURUS",
  jarakMeter: (asal, tujuan) => Promise.resolve(jarakGarisLurusMeter(asal, tujuan)),
};
