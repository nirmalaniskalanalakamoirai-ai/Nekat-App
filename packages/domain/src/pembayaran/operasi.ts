// Aturan murni operasi pembayaran admin (T-065; docs/flow/pembayaran.md §6.2 W5, §8.1.6, §11 FP-05/FP-13).
// DIPUTUSKAN 2026-12-24 (sementara, keputusan §17): TT-04/AG-02 aksi "tutup tagihan" four-eyes untuk tinjauan
// NOMINAL_TIDAK_COCOK; AG-03 pelepasan DANA_DITAHAN hanya setelah akun AKTIF, four-eyes, kunci ledger sama.
// K-58 (DIPUTUSKAN 21 Des): tidak pernah otomatis LUNAS; pemilik dana jelas → saldo lewat KOREKSI_ADMIN
// four-eyes. Tidak ada angka bisnis di sini: semua nominal berasal dari data tinjauan (hasil GET Xendit) dan DB.

/**
 * Tindakan yang diajukan admin A dan diputus admin B:
 * - `TERIMA_NOMINAL`: nominal yang diterima ≥ nominal tagihan → pembayaran & tagihan LUNAS; kelebihan → saldo.
 * - `KEMBALIKAN_KE_SALDO`: seluruh nominal yang diterima → saldo; pembayaran → LUNAS_TERLAMBAT, tagihan tetap
 *   DITERBITKAN (dibayar dari saldo / kedaluwarsa normal lewat J-01).
 * - `LEPAS_DANA`: kredit yang tertahan (F-10) ditulis dengan kunci yang sama setelah akun AKTIF kembali.
 */
export const TINDAKAN_PENGAJUAN_TINJAUAN = [
  "TERIMA_NOMINAL",
  "KEMBALIKAN_KE_SALDO",
  "LEPAS_DANA",
] as const;
export type TindakanPengajuanTinjauan = (typeof TINDAKAN_PENGAJUAN_TINJAUAN)[number];
export type TindakanTutupTagihan = Exclude<TindakanPengajuanTinjauan, "LEPAS_DANA">;

export const STATUS_PENGAJUAN_TINJAUAN = ["MENUNGGU_PERSETUJUAN", "DISETUJUI", "DITOLAK"] as const;
export type StatusPengajuanTinjauan = (typeof STATUS_PENGAJUAN_TINJAUAN)[number];

export type KodeGalatOperasiPembayaran =
  | "KONFLIK"
  | "TIDAK_TERBUKA"
  | "SUDAH_ADA_PENGAJUAN"
  | "TIDAK_ADA_PENGAJUAN"
  | "ADMIN_SAMA"
  | "TINDAKAN_TIDAK_SESUAI"
  | "TIDAK_BISA_DITERIMA"
  | "JUMLAH_BEDA"
  | "DATA_TIDAK_LENGKAP"
  | "BUKAN_IDR"
  | "AKUN_BELUM_AKTIF"
  | "SUMBER_TIDAK_DIKENAL";

/** Galat bisnis operasi pembayaran admin. Pesan aman ditampilkan di panel. */
export class GalatOperasiPembayaran extends Error {
  constructor(
    readonly kode: KodeGalatOperasiPembayaran,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatOperasiPembayaran";
  }
}

/** Kode yang dipetakan ke 409 (keadaan berubah / bentrok); sisanya 422. */
export const KODE_KONFLIK_OPERASI: readonly KodeGalatOperasiPembayaran[] = [
  "KONFLIK",
  "TIDAK_TERBUKA",
  "SUDAH_ADA_PENGAJUAN",
];

/** Data tinjauan NOMINAL_TIDAK_COCOK (ditulis T-030 dari GET Xendit, bukan payload webhook). */
export interface DataNominalTidakCocok {
  readonly jumlahDbRp: number;
  readonly jumlahGatewayRp: number;
  readonly mataUang: string;
}

const bulatPositif = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** Baca data tinjauan; bentuk tidak lengkap → DATA_TIDAK_LENGKAP (gagal tertutup, admin memeriksa manual). */
export function bacaDataNominal(data: unknown): DataNominalTidakCocok {
  const d = (data ?? {}) as Record<string, unknown>;
  const jumlahDbRp = d["jumlahDbRp"];
  const jumlahGatewayRp = d["jumlahGatewayRp"];
  const mataUang = d["mataUang"];
  if (!bulatPositif(jumlahDbRp) || !bulatPositif(jumlahGatewayRp) || typeof mataUang !== "string") {
    throw new GalatOperasiPembayaran(
      "DATA_TIDAK_LENGKAP",
      "Data nominal dari Xendit tidak lengkap. Periksa di dasbor Xendit dan hubungi tim teknis.",
    );
  }
  return { jumlahDbRp, jumlahGatewayRp, mataUang };
}

/**
 * Nominal yang masuk saldo untuk satu tindakan tutup tagihan (rupiah integer, tanpa pembulatan):
 * TERIMA_NOMINAL → kelebihan (diterima − tagihan, boleh 0; kurang bayar ditolak TIDAK_BISA_DITERIMA);
 * KEMBALIKAN_KE_SALDO → seluruh nominal diterima. Mata uang selain IDR ditolak (tidak ada konversi).
 * `jumlahTagihanRp` = `pembayaran.jumlah_rp` saat ini (harus sama dengan data tinjauan).
 */
export function hitungTutupTagihan(
  d: DataNominalTidakCocok,
  jumlahTagihanRp: number,
  tindakan: TindakanTutupTagihan,
): { readonly jumlahSaldoRp: number } {
  if (d.mataUang !== "IDR") {
    throw new GalatOperasiPembayaran(
      "BUKAN_IDR",
      "Mata uang pembayaran bukan rupiah. Selesaikan lewat Xendit/CS di luar aplikasi.",
    );
  }
  if (d.jumlahDbRp !== jumlahTagihanRp) {
    throw new GalatOperasiPembayaran(
      "DATA_TIDAK_LENGKAP",
      "Nominal tagihan di tinjauan tidak sama dengan data pembayaran. Hubungi tim teknis.",
    );
  }
  if (tindakan === "KEMBALIKAN_KE_SALDO") return { jumlahSaldoRp: d.jumlahGatewayRp };
  if (d.jumlahGatewayRp < jumlahTagihanRp) {
    throw new GalatOperasiPembayaran(
      "TIDAK_BISA_DITERIMA",
      "Nominal yang diterima kurang dari tagihan. Pilih kembalikan ke saldo.",
    );
  }
  return { jumlahSaldoRp: d.jumlahGatewayRp - jumlahTagihanRp };
}

/**
 * Syarat TERIMA_NOMINAL di dalam kunci (sama dengan I3 / `putuskanKonfirmasi` LUNAS): tagihan DITERBITKAN,
 * dibayar sebelum batas (paid_at ≤ kedaluwarsa), grup masih menerima pembayaran, semua peserta menunggu bayar.
 */
export function cekBolehTerimaNominal(k: {
  readonly invoiceStatus: string;
  readonly paidAt: Date | null;
  readonly kedaluwarsaPada: Date | null;
  readonly grupMenerimaBayar: boolean;
  readonly pesertaMenungguBayar: boolean;
}): void {
  const dalamTtl =
    k.paidAt !== null &&
    k.kedaluwarsaPada !== null &&
    k.paidAt.getTime() <= k.kedaluwarsaPada.getTime();
  if (
    k.invoiceStatus !== "DITERBITKAN" ||
    !dalamTtl ||
    !k.grupMenerimaBayar ||
    !k.pesertaMenungguBayar
  ) {
    throw new GalatOperasiPembayaran(
      "TIDAK_BISA_DITERIMA",
      "Tagihan ini sudah tidak bisa dilunasi (lewat batas waktu, grup/peserta tidak lagi menunggu bayar). Pilih kembalikan ke saldo.",
    );
  }
}

/** Alasan admin: 3–500 karakter tanpa karakter kontrol (CHECK DB juga menjaga panjang). */
export function validasiAlasanOperasi(alasan: string): string {
  const a = alasan.trim();
  let kontrol = false;
  for (let i = 0; i < a.length; i++) {
    const c = a.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127) kontrol = true;
  }
  if (a.length < 3 || a.length > 500 || kontrol) {
    throw new GalatOperasiPembayaran(
      "DATA_TIDAK_LENGKAP",
      "Alasan wajib 3–500 karakter tanpa karakter khusus.",
    );
  }
  return a;
}

/** Alasan entri KOREKSI_ADMIN (maks 500, CHECK `koreksi_alasan_wajib`): jejak tindakan + nomor tagihan. */
export function alasanKoreksiOperasi(
  tindakan: TindakanTutupTagihan,
  nomorTagihan: string,
  alasan: string,
): string {
  const label = tindakan === "TERIMA_NOMINAL" ? "kelebihan bayar" : "pembayaran dikembalikan";
  return `Tutup tagihan ${nomorTagihan} (${label}): ${alasan}`.slice(0, 500);
}
