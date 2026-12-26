// Keadaan tampilan H-10 dari data server (fungsi murni, dites di keadaan.test.ts). Status SELALU dari server.
// T-065: tolakan POST bayar WH-05/K-47 (409) ditampilkan sebagai keadaan bersih tanpa "Coba lagi":
// PEMBAYARAN_DITINJAU → DIPERIKSA, PEMBAYARAN_TERLAMBAT_ADA → BAYAR_SALDO (lunasi dengan Poin NEKAT),
// TAGIHAN_TIDAK_AKTIF → TIDAK_AKTIF. QR lama terbayar terlambat saat tagihan masih aktif → BAYAR_SALDO.
import type { TagihanBayar } from "@nekat/shared";

export type Keadaan =
  | "PILIH_METODE"
  | "MENYIAPKAN"
  | "MENUNGGU_BAYAR"
  | "MEMERIKSA"
  | "LUNAS"
  | "TERLAMBAT"
  | "BAYAR_SALDO"
  | "DIPERIKSA"
  | "TIDAK_AKTIF"
  | "WAKTU_HABIS"
  | "KEDALUWARSA"
  | "DIBATALKAN"
  | "DIGANTI";

/** Kode tolakan POST bayar yang final untuk keadaan server saat ini (tidak ditawari "Coba lagi"). */
export const KODE_TOLAK_BAYAR = [
  "PEMBAYARAN_DITINJAU",
  "PEMBAYARAN_TERLAMBAT_ADA",
  "TAGIHAN_TIDAK_AKTIF",
] as const;
export type KodeTolakBayar = (typeof KODE_TOLAK_BAYAR)[number];

export function kodeTolakBayar(kode: string): KodeTolakBayar | null {
  return (KODE_TOLAK_BAYAR as readonly string[]).includes(kode) ? (kode as KodeTolakBayar) : null;
}

/** Tanda keadaan server; keadaan lokal ("diperiksa", tolakan) berlaku sampai tanda ini berubah. */
export function tandaStatus(d: TagihanBayar): string {
  return `${d.tagihan.status}|${d.pembayaran?.id ?? "-"}|${d.pembayaran?.status ?? "-"}`;
}

export function keadaanDari(
  d: TagihanBayar,
  sisa: number,
  diperiksaLokal: boolean,
  tolak: KodeTolakBayar | null = null,
): Keadaan {
  const t = d.tagihan.status;
  const p = d.pembayaran;
  if (t === "LUNAS") return "LUNAS";
  if (p?.status === "LUNAS_TERLAMBAT") {
    return t === "DITERBITKAN" && sisa > 0 ? "BAYAR_SALDO" : "TERLAMBAT";
  }
  if (t === "KEDALUWARSA") return "KEDALUWARSA";
  if (t === "DIBATALKAN") return "DIBATALKAN";
  if (t === "DIGANTI") return "DIGANTI";
  if (p?.status === "NOMINAL_TIDAK_COCOK" || tolak === "PEMBAYARAN_DITINJAU") return "DIPERIKSA";
  if (p?.status === "LUNAS" || d.hasil === "SEDANG_DIPERIKSA" || diperiksaLokal) return "MEMERIKSA";
  // Waktu habis menurut jam server, tetapi server belum menutup: jangan anggap batal (§4.5).
  if (sisa <= 0) return "WAKTU_HABIS";
  if (tolak === "PEMBAYARAN_TERLAMBAT_ADA") return "BAYAR_SALDO";
  if (tolak === "TAGIHAN_TIDAK_AKTIF") return "TIDAK_AKTIF";
  if (p?.status === "MENUNGGU") return p.tahap === "SIAP" ? "MENUNGGU_BAYAR" : "MENYIAPKAN";
  return "PILIH_METODE";
}
