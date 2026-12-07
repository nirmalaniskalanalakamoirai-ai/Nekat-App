// Logika form armada & tarif ongkir (T-031). Isian KOSONG = null (belum diatur), BUKAN 0:
// panel tidak pernah mengisi angka bawaan. Server tetap memvalidasi ulang (integer ≥ 0, batas teknis).

export type HasilIsian = { ok: true; nilai: number | null } | { ok: false; pesan: string };

/**
 * Bilangan bulat polos ("1000") atau dengan titik pemisah ribuan yang BENAR ("1.000", "12.500.000").
 * Bentuk lain ("2.5", "1.50", "1.0000", "1,5", "1 000") ditolak agar salah ketik desimal tidak
 * diam-diam menjadi angka seribu kali lipat.
 */
const POLA_ANGKA = /^\d{1,3}(\.\d{3})+$|^\d+$/;

/** Teks isian → bilangan bulat ≥ `min` (bawaan 0); "" → null (belum diatur, bukan 0). */
export function bacaAngkaAtauKosong(teks: string, maks: number, min = 0): HasilIsian {
  const t = teks.trim();
  if (t === "") return { ok: true, nilai: null };
  if (!POLA_ANGKA.test(t)) {
    return {
      ok: false,
      pesan: "Isi angka bulat (titik hanya sebagai pemisah ribuan, mis. 12.500), atau kosongkan.",
    };
  }
  const n = Number(t.replace(/\./g, ""));
  if (!Number.isSafeInteger(n) || n < min || n > maks) {
    return { ok: false, pesan: `Angka harus ${String(min)}–${maks.toLocaleString("id-ID")}.` };
  }
  return { ok: true, nilai: n };
}

/** Pratinjau kapasitas dalam kg ("= 20 kg", "= 1,5 kg") untuk isian gram; "" bila tidak terbaca. */
export function pratinjauKg(teksGram: string): string {
  const h = bacaAngkaAtauKosong(teksGram, Number.MAX_SAFE_INTEGER);
  if (!h.ok || h.nilai === null) return "";
  return `= ${(h.nilai / 1000).toLocaleString("id-ID", { maximumFractionDigits: 3 })} kg`;
}

/** true bila menyimpan form ini menonaktifkan armada aktif TERAKHIR (antar rumah jadi tidak tersedia). */
export function menonaktifkanTerakhir(
  daftar: readonly { kode: string; aktif: boolean }[],
  kode: string,
  aktifBaru: boolean,
): boolean {
  const aktif = daftar.filter((a) => a.aktif);
  return !aktifBaru && aktif.length === 1 && aktif[0]?.kode === kode;
}

/** Tampilan nilai tersimpan: null → "Belum diatur". */
export function tampilAngka(n: number | null, satuan: string): string {
  return n === null ? "Belum diatur" : `${n.toLocaleString("id-ID")} ${satuan}`;
}
