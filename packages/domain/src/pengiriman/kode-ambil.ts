// T-062 (PK-11): kode ambil drop point. Fungsi murni: alfabet, normalisasi, format, kebijakan salah berulang,
// dan syarat bukti serah. Pembangkitan acak + AES-256-GCM + HMAC ada di apps/api (node:crypto).
//
// Aturan (docs/flow/ongkir-slot.md §8, N-10, PK-11):
// - Satu kode acak per paket yang diambil di drop point (paket DROP_POINT, atau antar gagal → drop point O-11).
// - Kode HANYA tampil di aplikasi untuk pemilik paket (H-11), tidak di WA (WA-13 menyebut "kode ambil dari
//   aplikasi"), tidak di panel admin: operator drop point mengetik kode dari layar pembeli.
// - Salah berulang → dikunci sementara + antrean tinjauan. Serah tanpa kode = TOTP ulang admin (alasan wajib).
import type { TransisiPaket } from "./paket.js";

/** Tanpa karakter ambigu (0/O, 1/I/L). 31 simbol; 6 simbol ≈ 29,7 bit (887 juta kemungkinan) per paket. */
export const ALFABET_KODE_AMBIL = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const PANJANG_KODE_AMBIL = 6;

/** Kebijakan keamanan (bukan angka bisnis), dites. Dipakai repo saat mencatat percobaan salah. */
export const KEBIJAKAN_KODE_AMBIL = {
  /** Salah beruntun sebelum paket dikunci sementara. */
  batasGagal: 5,
  /** Lama kunci (menit). Setelah lewat, jatah percobaan kembali penuh. */
  lamaKunciMenit: 15,
  /**
   * Total salah (seumur kode) yang memblokir serah dengan kode sepenuhnya: hanya serah tanpa kode (TOTP ulang
   * admin) + alert. Kunci sementara berulang (5, 10) tidak cukup menahan tebakan berkepanjangan.
   */
  batasGagalTotal: 15,
} as const;

const POLA = new RegExp(`^[${ALFABET_KODE_AMBIL}]{${String(PANJANG_KODE_AMBIL)}}$`);

/** Huruf besar, buang spasi/tanda hubung. Tidak menebak karakter ambigu (O/0 dsb. tetap ditolak). */
export function normalisasiKodeAmbil(masukan: string): string {
  return masukan.replace(/[\s-]/g, "").toUpperCase();
}

/** true bila (sesudah normalisasi) berbentuk kode ambil yang sah. */
export function kodeAmbilSah(masukan: string): boolean {
  return POLA.test(normalisasiKodeAmbil(masukan));
}

/** Tampilan untuk pembeli: `ABC-123` (dua kelompok tiga simbol, mudah dibacakan). */
export function formatKodeAmbil(kode: string): string {
  const k = normalisasiKodeAmbil(kode);
  return k.length === PANJANG_KODE_AMBIL ? `${k.slice(0, 3)}-${k.slice(3)}` : k;
}

/**
 * Kode dari byte acak dengan penolakan bias modulo (byte ≥ 248 dibuang; 248 = 8 × 31). Mengembalikan null bila
 * byte tidak cukup (pemanggil meminta byte lagi).
 */
export function kodeAmbilDariAcak(acak: Uint8Array): string | null {
  let kode = "";
  for (const b of acak) {
    if (b >= 248) continue;
    kode += ALFABET_KODE_AMBIL[b % ALFABET_KODE_AMBIL.length] ?? "";
    if (kode.length === PANJANG_KODE_AMBIL) return kode;
  }
  return null;
}

/** true bila paket ini diserahkan di drop point (SIAP_DIAMBIL dengan drop point tujuan). */
export function paketDiambilDiDropPoint(p: {
  readonly status: string;
  readonly dropPointId: string | null;
}): boolean {
  return p.status === "SIAP_DIAMBIL" && p.dropPointId !== null;
}

/**
 * Serah di drop point (SIAP_DIAMBIL → DITERIMA) butuh bukti: kode ambil pembeli yang cocok, ATAU TOTP ulang
 * admin (serah tanpa kode: pembeli kehilangan HP, kode terkunci, kunci server belum dipasang). Berlaku untuk
 * paket DROP_POINT dan antar gagal → drop point (keduanya lewat SIAP_DIAMBIL).
 */
export function serahButuhBukti(t: Pick<TransisiPaket, "dari" | "ke">): boolean {
  return t.dari === "SIAP_DIAMBIL" && t.ke === "DITERIMA";
}

export interface KeadaanPercobaanKodeAmbil {
  readonly percobaanGagal: number;
  readonly terkunciSampai: Date | null;
}

/** true bila paket sedang dikunci karena salah berulang. */
export function kodeAmbilTerkunci(k: KeadaanPercobaanKodeAmbil, sekarang: Date): boolean {
  return k.terkunciSampai !== null && k.terkunciSampai.getTime() > sekarang.getTime();
}

export interface HasilPercobaanSalah {
  readonly percobaanGagal: number;
  readonly terkunciSampai: Date | null;
  /** true bila percobaan ini yang memicu kunci (→ antrean tinjauan + audit). */
  readonly baruTerkunci: boolean;
  /** Sisa percobaan sebelum dikunci (0 bila baru terkunci). */
  readonly sisaPercobaan: number;
}

/**
 * Catat satu percobaan salah. Kunci yang sudah lewat dianggap selesai (hitungan mulai dari 0 lagi). Mencapai
 * batas → dikunci `lamaKunciMenit` dan hitungan kembali 0 (jatah penuh setelah kunci lewat).
 */
export function catatPercobaanSalah(
  k: KeadaanPercobaanKodeAmbil,
  sekarang: Date,
  kebijakan: {
    readonly batasGagal: number;
    readonly lamaKunciMenit: number;
  } = KEBIJAKAN_KODE_AMBIL,
): HasilPercobaanSalah {
  const gagal = k.percobaanGagal + 1;
  if (gagal >= kebijakan.batasGagal) {
    return {
      percobaanGagal: 0,
      terkunciSampai: new Date(sekarang.getTime() + kebijakan.lamaKunciMenit * 60_000),
      baruTerkunci: true,
      sisaPercobaan: 0,
    };
  }
  return {
    percobaanGagal: gagal,
    terkunciSampai: null,
    baruTerkunci: false,
    sisaPercobaan: kebijakan.batasGagal - gagal,
  };
}

/** Serah dengan kode diblokir permanen untuk paket ini (hanya TOTP) setelah `batasGagalTotal` salah. */
export function kodeAmbilDiblokir(
  gagalTotal: number,
  kebijakan: { readonly batasGagalTotal: number } = KEBIJAKAN_KODE_AMBIL,
): boolean {
  return gagalTotal >= kebijakan.batasGagalTotal;
}
