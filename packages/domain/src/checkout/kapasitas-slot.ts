// Kapasitas slot kirim (CD-06, DIPUTUSKAN 24 Des 2026 sementara — keputusan.md §17; ongkir-slot.md §5.3).
// Fungsi murni. Ditegakkan repo DI DALAM transaksi penerbitan (checkout grup & pesanan individu) setelah
// `slot_kirim` FOR SHARE + kunci advisory `slot-kapasitas:{slot}` (serial per slot, hanya bila kapasitas terisi).
//
// - `kapasitas_gram` NULL = tanpa batas (T-004; panel menampilkan "kapasitas belum diisi"). Bukan angka bisnis
//   yang diisi agen: kosong → tidak membatasi (sama dengan semantik kolom sejak T-004).
// - Muatan slot = Σ berat × qty semua baris BARANG aktif dari tagihan hidup (DITERBITKAN/LUNAS) di slot itu,
//   antar rumah DAN drop point (barang drop point juga diangkut dari gudang). Dihitung ulang dari baris (bukan
//   counter), sehingga peserta keluar / baris batal / tagihan kedaluwarsa otomatis membebaskan kapasitas.
// - BS-04 (DIPUTUSKAN 25 Des 2026 sementara, keputusan-terbuka.md BS-04): berat di-SNAPSHOT ke baris tagihan saat
//   terbit (`baris_invoice.berat_gram_snapshot`, migrasi 0034) dan muatan slot dihitung dari snapshot (baris lama
//   tanpa snapshot: berat satuan saat ini). Barang BARU tanpa berat (0 / tidak diketahui / tidak tayang) DITOLAK
//   di slot berkapasitas (`BERAT_BELUM_DIISI`, rincian = id satuan jual). Slot tanpa kapasitas tidak berubah.
//   Muatan baris yang SUDAH terbit dengan berat 0 tetap dihitung 0 (tidak membatalkan tagihan lama).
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

/** Berat satuan yang dianggap "belum diisi": tidak diketahui, 0 (T-038 BERAT_KOSONG), atau rusak. */
export const beratTidakDiketahui = (g: number | null | undefined): boolean =>
  g === null || g === undefined || !Number.isSafeInteger(g) || g <= 0;

/**
 * Σ berat × qty (gram) untuk baris BARU di slot berkapasitas (BS-04). Satuan tanpa berat → `BERAT_BELUM_DIISI`
 * dengan rincian semua id satuan jual yang beratnya belum diisi (urut, unik). Qty rusak / di luar batas aman →
 * SLOT_PENUH (gagal tertutup).
 */
export function beratMuatan(
  baris: readonly { readonly satuanJualId: string; readonly qty: number }[],
  beratPerSatuan: ReadonlyMap<string, number | null>,
): number {
  const tanpaBerat = new Set<string>();
  let total = 0n;
  for (const b of baris) {
    if (!Number.isSafeInteger(b.qty) || b.qty < 0) throw new GalatCheckout("SLOT_PENUH");
    const g = beratPerSatuan.get(b.satuanJualId);
    if (beratTidakDiketahui(g)) {
      tanpaBerat.add(b.satuanJualId);
      continue;
    }
    total += BigInt(g ?? 0) * BigInt(b.qty);
  }
  if (tanpaBerat.size > 0) {
    throw new GalatCheckout("BERAT_BELUM_DIISI", { satuanJualIds: [...tanpaBerat].sort() });
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new GalatCheckout("SLOT_PENUH");
  return Number(total);
}
