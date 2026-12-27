// Kebijakan OTP login pembeli (T-016, ADR-0001 §4.3, CWE-307/799). Angka = DEFAULT SEMENTARA
// teknis (lihat keputusan terbuka W-01 di laporan T-016); semua bisa diubah lewat env tanpa ubah kode.

export interface KebijakanOtp {
  /** Umur kode (menit). Sama dengan `{n}` di template auth_otp_v1 (T-010 WA-01). */
  readonly kedaluwarsaMenit: number;
  /** Percobaan per kode; habis → kode hangus, wajib minta kode baru. */
  readonly maksPercobaan: number;
  /** Jeda minimal antar kirim ke nomor yang sama (detik). */
  readonly jedaKirimUlangDetik: number;
  /** Kirim per nomor per hari WIB (`otp_gagal_harian.kirim`). */
  readonly maksKirimPerHari: number;
  /**
   * Percobaan salah per (nomor, IP) per hari WIB, TIDAK di-reset oleh kirim ulang (`otp_gagal_ip_harian`, T-072
   * W-06). Sebelumnya per nomor saja: penyerang yang tahu nomor korban bisa mengunci korban sampai 00.00 WIB.
   */
  readonly maksGagalPerHari: number;
  /**
   * W-06 jeda bertahap per (nomor, IP): setelah `jedaGagalMulai` gagal, percobaan berikutnya baru boleh setelah
   * `jedaGagalDasarDetik` × 2^(gagal − mulai), maks `jedaGagalMaksDetik`. Nilai teknis keamanan (env), bukan bisnis.
   */
  readonly jedaGagalMulai: number;
  readonly jedaGagalDasarDetik: number;
  readonly jedaGagalMaksDetik: number;
  /** Permintaan kirim per IP (atau /64 IPv6) per jam. */
  readonly maksKirimPerIpPerJam: number;
  /** Percobaan verifikasi per IP per menit. */
  readonly maksVerifikasiPerIpPerMenit: number;
  /** Anggaran global seluruh OTP (anti pumping). 0 = tanpa batas. */
  readonly anggaranPerJam: number;
  readonly anggaranPerHari: number;
}

export const KEBIJAKAN_OTP_BAWAAN: KebijakanOtp = {
  kedaluwarsaMenit: 5,
  maksPercobaan: 5,
  jedaKirimUlangDetik: 60,
  maksKirimPerHari: 8,
  maksGagalPerHari: 15,
  jedaGagalMulai: 3,
  jedaGagalDasarDetik: 30,
  jedaGagalMaksDetik: 900,
  maksKirimPerIpPerJam: 30,
  maksVerifikasiPerIpPerMenit: 30,
  anggaranPerJam: 600,
  anggaranPerHari: 5000,
};

/** Panjang kode OTP. */
export const PANJANG_KODE_OTP = 6;
export const POLA_KODE_OTP = /^[0-9]{6}$/;

const WIB_MS = 7 * 60 * 60_000;

/** Tanggal kalender WIB (YYYY-MM-DD) untuk penghitung harian `otp_gagal_harian`. */
export function tanggalWib(waktu: Date): string {
  return new Date(waktu.getTime() + WIB_MS).toISOString().slice(0, 10);
}

/** Awal hari WIB (00.00 WIB) sebagai instan UTC. */
export function awalHariWib(waktu: Date): Date {
  return new Date(Date.parse(`${tanggalWib(waktu)}T00:00:00.000Z`) - WIB_MS);
}

/**
 * W-06 (T-072): jeda (detik) yang wajib ditunggu sebelum percobaan verifikasi berikutnya dari (nomor, IP) yang sudah
 * gagal `gagal` kali hari ini. 0 = boleh langsung. Bertahap: dasar × 2^(gagal − mulai), dibatasi maks.
 */
export function jedaGagalOtpDetik(
  gagal: number,
  k: Pick<KebijakanOtp, "jedaGagalMulai" | "jedaGagalDasarDetik" | "jedaGagalMaksDetik">,
): number {
  if (!Number.isSafeInteger(gagal) || gagal < k.jedaGagalMulai) return 0;
  const pangkat = Math.min(gagal - k.jedaGagalMulai, 30);
  return Math.min(k.jedaGagalDasarDetik * 2 ** pangkat, k.jedaGagalMaksDetik);
}

/**
 * Sisa detik jeda W-06 pada `sekarang` (0 = boleh). `terakhir` = waktu gagal terakhir (null = belum pernah).
 */
export function sisaJedaGagalOtpDetik(
  gagal: number,
  terakhir: Date | null,
  sekarang: Date,
  k: Pick<KebijakanOtp, "jedaGagalMulai" | "jedaGagalDasarDetik" | "jedaGagalMaksDetik">,
): number {
  const jeda = jedaGagalOtpDetik(gagal, k);
  if (jeda === 0 || terakhir === null) return 0;
  const sisaMs = terakhir.getTime() + jeda * 1000 - sekarang.getTime();
  return sisaMs > 0 ? Math.ceil(sisaMs / 1000) : 0;
}

/**
 * W-06 (T-072): captcha diminta bila pemakaian anggaran OTP global (jam ATAU hari) ≥ ambang persen. Anggaran 0
 * (tanpa batas) tidak dihitung. Ambang teknis (env `OTP_CAPTCHA_AMBANG_PERSEN`, usulan 70).
 */
export function perluCaptchaOtp(
  pakai: { readonly jam: number; readonly hari: number },
  k: Pick<KebijakanOtp, "anggaranPerJam" | "anggaranPerHari">,
  ambangPersen: number,
): boolean {
  const lewat = (n: number, maks: number) => maks > 0 && n * 100 >= maks * ambangPersen;
  return lewat(pakai.jam, k.anggaranPerJam) || lewat(pakai.hari, k.anggaranPerHari);
}
