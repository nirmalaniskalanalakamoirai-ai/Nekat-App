// Penyelesaian pesanan COD (T-051; docs/flow/pembayaran.md §10.3, §12.4). Fungsi murni, tanpa DB.
// Keputusan yang mengikat:
//   K-55  ongkir COD yang ditolak / gagal antar TIDAK ditagih (Fase 1): pembatalan hanya mengembalikan saldo
//         yang dipakai (SALDO_BALIK); tidak ada debit/tagihan tambahan apa pun.
//   K-60  konfirmasi tunai: wajib bukti, peran, log; four-eyes di atas ambang konfigurasi
//         `cod.ambang_four_eyes_rp`. Ambang KOSONG (tidak diisi agen) = gagal tertutup → SETIAP konfirmasi
//         tunai butuh persetujuan admin kedua yang berbeda (pola K-34 pencairan).
//   §10.3 gagal antar: jadwal ulang maksimal `cod.maks_jadwal_ulang` kali (nilai diisi Operations). KOSONG =
//         gagal antar TIDAK PERNAH membatalkan otomatis (pesanan tetap DITERBITKAN dan masuk laporan COD lewat
//         slot); penolakan selalu membatalkan.

/** Kunci tabel `konfigurasi` penyelesaian COD (nilai TIDAK diisi agen). */
export const KUNCI_KONFIG_PENYELESAIAN_COD = {
  ambangFourEyesRp: "cod.ambang_four_eyes_rp",
  maksJadwalUlang: "cod.maks_jadwal_ulang",
} as const;

/** Batas sanitasi (bukan angka bisnis): kolom smallint percobaan & nilai rupiah aman. */
const MAKS_JADWAL_ULANG_SANITASI = 100;

/** Nilai mentah jsonb → ambang rupiah. Kosong / rusak / negatif → null (semua butuh admin kedua). */
export function bacaAmbangFourEyesCod(nilai: unknown): number | null {
  if (typeof nilai !== "number" || !Number.isSafeInteger(nilai) || nilai < 0) return null;
  return nilai;
}

/** Nilai mentah jsonb → maksimal jadwal ulang. Kosong / rusak → null (tidak pernah batal otomatis). */
export function bacaMaksJadwalUlangCod(nilai: unknown): number | null {
  if (typeof nilai !== "number" || !Number.isSafeInteger(nilai)) return null;
  if (nilai < 0 || nilai > MAKS_JADWAL_ULANG_SANITASI) return null;
  return nilai;
}

/** K-60: true bila konfirmasi tunai sebesar `jumlahRp` wajib disetujui admin kedua. */
export function perluPersetujuanKeduaCod(jumlahRp: number, ambangRp: number | null): boolean {
  return ambangRp === null || jumlahRp > ambangRp;
}

export interface HasilGagalAntar {
  /** Urutan kejadian antar (gagal antar / ditolak) untuk invoice ini, mulai 1. */
  readonly percobaanKe: number;
  /** true = invoice → DIBATALKAN + SALDO_BALIK (batas jadwal ulang terlampaui). */
  readonly batalkan: boolean;
}

/**
 * Gagal antar ke-n (§10.3): jadwal ulang selama n ≤ maks; n > maks → batal (`GAGAL_ANTAR`).
 * `maks` null (belum diisi) → tidak pernah batal otomatis.
 */
export function putuskanGagalAntar(
  jumlahGagalSebelum: number,
  maks: number | null,
): HasilGagalAntar {
  if (!Number.isSafeInteger(jumlahGagalSebelum) || jumlahGagalSebelum < 0) {
    throw new RangeError("hitungan gagal antar tidak valid");
  }
  const percobaanKe = jumlahGagalSebelum + 1;
  return { percobaanKe, batalkan: maks !== null && percobaanKe > maks };
}

export type KodeGalatPenyelesaianCod =
  | "BUKAN_COD"
  | "TIDAK_TERBUKA"
  | "JUMLAH_BEDA"
  | "BUKTI_TIDAK_VALID"
  | "ALASAN_WAJIB"
  | "SUDAH_ADA_KONFIRMASI"
  | "TIDAK_ADA_KONFIRMASI"
  | "ADMIN_SAMA"
  | "KONFLIK";

/** Galat penyelesaian COD; pesan aman ditampilkan ke admin. */
export class GalatPenyelesaianCod extends Error {
  constructor(
    readonly kode: KodeGalatPenyelesaianCod,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatPenyelesaianCod";
  }
}

/** Nomor nota / bukti serah terima (§10.3): 3–64 karakter huruf, angka, `/._-`. */
export const POLA_NOMOR_BUKTI_COD = /^[A-Za-z0-9/._-]{3,64}$/;

export function validasiNomorBuktiCod(v: string): string {
  const t = v.trim();
  if (!POLA_NOMOR_BUKTI_COD.test(t)) {
    throw new GalatPenyelesaianCod(
      "BUKTI_TIDAK_VALID",
      "Nomor nota/bukti serah terima wajib diisi (3–64 karakter: huruf, angka, / . _ -).",
    );
  }
  return t;
}

export function validasiAlasanCod(v: string): string {
  const a = v.trim();
  // eslint-disable-next-line no-control-regex
  if (a.length < 3 || a.length > 500 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(a)) {
    throw new GalatPenyelesaianCod("ALASAN_WAJIB", "Alasan wajib diisi (3–500 karakter).");
  }
  return a;
}

/**
 * §10.3 konfirmasi tunai: jumlah wajib = `sisa_bayar_rp` (selain itu jalur "selisih tunai", belum dibangun —
 * admin tidak bisa menutup invoice dengan nominal berbeda lewat jalur ini).
 */
export function cekJumlahTunai(jumlahRp: number, sisaBayarRp: number): void {
  if (!Number.isSafeInteger(jumlahRp) || jumlahRp <= 0 || jumlahRp !== sisaBayarRp) {
    throw new GalatPenyelesaianCod(
      "JUMLAH_BEDA",
      "Jumlah tunai harus sama dengan sisa bayar pesanan. Selisih tunai belum bisa dicatat di sini.",
    );
  }
}
