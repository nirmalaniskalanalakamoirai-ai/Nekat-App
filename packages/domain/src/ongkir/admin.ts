// T-031 aturan panel admin armada & tarif ongkir (fungsi murni).
// Field kosong (null) = belum diatur dan BOLEH disimpan selama armada nonaktif. Agen tidak mengisi angka.

/**
 * Batas TEKNIS isian (pagar salah ketik & overflow), BUKAN angka bisnis: tidak ada nilai bawaan,
 * admin tetap wajib mengisi sendiri. Kapasitas ≤ 100 ton per unit; tarif ≤ Rp1 miliar per komponen.
 */
export const BATAS_TEKNIS_ONGKIR = {
  kapasitasGramMaks: 100_000_000,
  tarifRpMaks: 1_000_000_000,
} as const;

export interface KeadaanArmadaAdmin {
  readonly aktif: boolean;
  readonly kapasitasGram: number | null;
  readonly tarif: {
    readonly dasarRp: number | null;
    readonly perKgRp: number | null;
    readonly perKmRp: number | null;
  } | null;
}

export function tarifLengkap(t: KeadaanArmadaAdmin["tarif"]): boolean {
  return t !== null && [t.dasarRp, t.perKgRp, t.perKmRp].every((x) => x !== null);
}

/**
 * Keadaan armada setelah perubahan harus konsisten: armada AKTIF wajib punya kapasitas dan tarif
 * lengkap (agar kalkulator tidak pernah menemui armada aktif berfield kosong). Mengosongkan field
 * hanya boleh bila armada nonaktif.
 */
export function cekKeadaanArmadaAdmin(
  k: KeadaanArmadaAdmin,
): { ok: true } | { ok: false; alasan: string } {
  if (!k.aktif) return { ok: true };
  if (k.kapasitasGram === null) {
    return { ok: false, alasan: "Armada aktif wajib punya kapasitas. Isi kapasitas dulu." };
  }
  if (!tarifLengkap(k.tarif)) {
    return {
      ok: false,
      alasan:
        "Armada aktif wajib punya tarif dasar, tarif/kg, dan tarif/km. Isi tarif dulu atau nonaktifkan armada.",
    };
  }
  return { ok: true };
}
