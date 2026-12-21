// Teks "Bayar di tempat" (COD, T-034). Bahasa pengguna: "Bayar di tempat", bukan istilah teknis.
// Syarat yang ditampilkan mengikuti keputusan: hanya pesanan "Beli sendiri" (bukan grup, K-31), hanya diantar
// ke rumah (K-59), batas per pesanan dibanding total sebelum Poin NEKAT (P-18).
import type { StatusCodSaya } from "@nekat/shared";
import { rupiah } from "../tagihan/format";

export const T_COD = {
  judul: "Bayar di tempat tersedia untukmu",
  syarat: [
    "Bayar tunai saat barang diantar ke rumah.",
    "Hanya untuk pesanan Beli sendiri, bukan pesanan grup.",
  ],
} as const;

/** Kalimat batas: "Maksimal Rp500.000 per pesanan (sebelum Poin NEKAT dipakai)." */
export function teksBatasCod(batasRp: number): string {
  return `Maksimal ${rupiah(batasRp)} per pesanan (sebelum Poin NEKAT dipakai).`;
}

/** Kartu COD hanya tampil bila server menyatakan tersedia DAN batas diketahui. */
export function tampilkanCod(
  s: StatusCodSaya | undefined,
): s is StatusCodSaya & { batasRp: number } {
  return s !== undefined && s.tersedia && s.batasRp !== null;
}
