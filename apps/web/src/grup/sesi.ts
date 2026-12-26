// Penyegaran cache "grup saya" (T-027) saat keanggotaan atau sesi berubah. Satu tempat agar setiap
// pemanggil (gabung, keluar grup, masuk, keluar akun) memakai kunci & cara yang sama.
import type { QueryClient } from "@tanstack/react-query";
import { apiMasuk } from "../masuk/api";

/** Kunci query `GET /api/grup/saya` (pita & chip katalog). */
export const KUNCI_GRUP_SAYA = ["grup", "saya"] as const;

/**
 * Awalan query katalog (sama dengan `KUNCI_KATALOG` katalog/api.ts; disalin agar modul ini tidak menarik
 * klien katalog). T-064 (KP-01): harga kartu & detail bergantung sesi + grup → ikut disegarkan.
 */
const KUNCI_KATALOG = ["katalog"] as const;

/**
 * Setelah gabung / keluar grup / tambah barang ke grup: tandai basi; pita katalog dan harga per sesi
 * (KP-01: syarat grup bisa berubah) dimuat ulang saat dipakai.
 */
export async function segarkanGrupSaya(
  qc: QueryClient,
  o: { readonly katalog?: boolean } = {},
): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: KUNCI_GRUP_SAYA, exact: true }),
    // `katalog: false` (tambah barang tanpa perubahan syarat): harga per sesi tidak berubah.
    o.katalog === false ? Promise.resolve() : qc.invalidateQueries({ queryKey: KUNCI_KATALOG }),
  ]);
}

/**
 * Setelah masuk / keluar akun: data akun sebelumnya DIBUANG (bukan sekadar basi) agar grup akun lama
 * tidak sempat tampil untuk akun baru / tamu, lalu observer aktif memuat ulang.
 */
export async function aturUlangGrupSaya(qc: QueryClient): Promise<void> {
  await Promise.all([
    qc.resetQueries({ queryKey: KUNCI_GRUP_SAYA, exact: true }),
    // Harga per sesi (KP-01) akun lama tidak boleh tampil untuk akun baru / tamu.
    qc.resetQueries({ queryKey: KUNCI_KATALOG }),
  ]);
}

/**
 * Keluar akun pembeli + bersihkan cache grup. Belum ada tombol "Keluar" pembeli di UI (H-13 Akun);
 * pemanggil berikutnya WAJIB memakai fungsi ini, bukan `apiMasuk.keluar` langsung.
 */
export async function keluarPembeli(qc: QueryClient): Promise<void> {
  try {
    await apiMasuk.keluar();
  } finally {
    await aturUlangGrupSaya(qc);
  }
}
