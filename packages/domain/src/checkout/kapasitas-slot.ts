// Kapasitas slot kirim (CD-06, DIPUTUSKAN 24 Des 2026 sementara — keputusan.md §17; ongkir-slot.md §5.3).
// Fungsi murni. Ditegakkan repo DI DALAM transaksi penerbitan (checkout grup & pesanan individu) setelah
// `slot_kirim` FOR SHARE + kunci advisory `slot-kapasitas:{slot}` (serial per slot, hanya bila kapasitas terisi).
//
// - `kapasitas_gram` NULL = tanpa batas (T-004; panel menampilkan "kapasitas belum diisi"). Bukan angka bisnis
//   yang diisi agen: kosong → tidak membatasi (sama dengan semantik kolom sejak T-004).
// - Muatan slot = Σ berat × qty semua baris BARANG aktif dari tagihan hidup (DITERBITKAN/LUNAS) di slot itu,
//   antar rumah DAN drop point (barang drop point juga diangkut dari gudang). Dihitung ulang dari baris (bukan
//   counter), sehingga peserta keluar / baris batal / tagihan kedaluwarsa otomatis membebaskan kapasitas.
// - Berat satuan 0 (belum diisi) dihitung 0 (antrean BERAT_KOSONG ditangani T-038).
import { GalatCheckout } from "./tipe.js";

export interface MasukanKapasitasSlot {
  /** `slot_kirim.kapasitas_gram`; null = tanpa batas. */
  readonly kapasitasGram: number | null;
  /** Muatan tagihan hidup yang sudah ada di slot (gram). */
  readonly terpakaiGram: number;
  /** Muatan pesanan yang sedang diterbitkan (gram). */
  readonly tambahanGram: number;
}

const gramSah = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Lolos bila tanpa batas atau `terpakai + tambahan ≤ kapasitas`. Selain itu `SLOT_PENUH` (data rusak juga). */
export function cekKapasitasSlot(m: MasukanKapasitasSlot): void {
  if (m.kapasitasGram === null) return;
  if (
    !gramSah(m.kapasitasGram) ||
    m.kapasitasGram === 0 ||
    !gramSah(m.terpakaiGram) ||
    !gramSah(m.tambahanGram) ||
    m.terpakaiGram + m.tambahanGram > m.kapasitasGram
  ) {
    throw new GalatCheckout("SLOT_PENUH");
  }
}

/** Σ berat × qty (gram). Berat tidak diketahui → 0 (lihat catatan modul). Hasil di luar batas aman → SLOT_PENUH. */
export function beratMuatan(
  baris: readonly { readonly satuanJualId: string; readonly qty: number }[],
  beratPerSatuan: ReadonlyMap<string, number | null>,
): number {
  let total = 0n;
  for (const b of baris) {
    const g = beratPerSatuan.get(b.satuanJualId) ?? 0;
    if (!gramSah(g) || !Number.isSafeInteger(b.qty) || b.qty < 0) {
      throw new GalatCheckout("SLOT_PENUH");
    }
    total += BigInt(g) * BigInt(b.qty);
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new GalatCheckout("SLOT_PENUH");
  return Number(total);
}
