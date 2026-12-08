// Penyegaran cache "grup saya" (T-027) saat keanggotaan atau sesi berubah. Satu tempat agar setiap
// pemanggil (gabung, keluar grup, masuk, keluar akun) memakai kunci & cara yang sama.
import type { QueryClient } from "@tanstack/react-query";
import { apiMasuk } from "../masuk/api";

/** Kunci query `GET /api/grup/saya` (pita & chip katalog). */
export const KUNCI_GRUP_SAYA = ["grup", "saya"] as const;

/** Setelah gabung / keluar grup: tandai basi; pita katalog dimuat ulang saat dipakai. */
export function segarkanGrupSaya(qc: QueryClient): Promise<void> {
  return qc.invalidateQueries({ queryKey: KUNCI_GRUP_SAYA, exact: true });
}

/**
 * Setelah masuk / keluar akun: data akun sebelumnya DIBUANG (bukan sekadar basi) agar grup akun lama
 * tidak sempat tampil untuk akun baru / tamu, lalu observer aktif memuat ulang.
 */
export function aturUlangGrupSaya(qc: QueryClient): Promise<void> {
  return qc.resetQueries({ queryKey: KUNCI_GRUP_SAYA, exact: true });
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
