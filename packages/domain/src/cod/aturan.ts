// Aturan COD (T-034; docs/flow/pembayaran.md §4.3, §10, §12.4). Fungsi murni, tanpa DB.
// Keputusan yang mengikat:
//   §2    COD hanya setelah lolos evaluasi KPI mingguan 3 minggu berturut-turut; batas Rp500.000 per pesanan;
//         gagal 1 minggu → dicabut & hitungan mulai lagi; admin bisa mencabut manual dengan alasan tercatat.
//   K-31  COD tidak berlaku di pesanan grup (hanya pesanan retail/individu).
//   P-18  batas COD dibandingkan dengan total SEBELUM saldo.
//   K-59  COD hanya antar rumah (Fase 1).
// Masih terbuka (Randy) — dipakai DEFAULT SEMENTARA dokumen flow, bukan keputusan agen:
//   K-53  setelah cabut manual: hitungan di-reset 0, boleh lolos lagi lewat 3 minggu baru, admin TIDAK bisa
//         memberi COD manual (tidak ada fungsi "beri/aktifkan COD" di sini).
//   K-56  "total" untuk batas = `invoice.total_rp` (barang − diskon + biaya admin + ongkir − subsidi ongkir).
//   K-54  pesanan COD yang sudah terbit tetap COD saat status dicabut (kelayakan dinilai saat checkout).
// DIPUTUSKAN 24 Des 2026 (sementara, keputusan.md §17):
//   CD-10 eksposur COD per akun: maks. 1 pesanan COD TERBUKA (invoice COD `DITERBITKAN`, belum LUNAS/ditutup);
//         pesanan COD baru ditolak selama masih ada yang terbuka (`COD_MASIH_ADA_TERBUKA`).

/** Keputusan §2: lolos 3 minggu berturut-turut. Angka keputusan, bukan konfigurasi panel. */
export const MINGGU_LOLOS_SYARAT_COD = 3;

/**
 * Keputusan §2: batas COD maksimal Rp500.000 per pesanan. Nilai yang dipakai dibaca dari `konfigurasi`
 * (`cod.batas_per_pesanan_rp`); angka ini hanya pagar atas (DB juga menolak nilai > 500.000).
 */
export const BATAS_COD_KEPUTUSAN_RP = 500_000;

/** Kunci tabel `konfigurasi` yang dibaca COD. */
export const KUNCI_KONFIG_COD = {
  batasPerPesananRp: "cod.batas_per_pesanan_rp",
} as const;

/**
 * Nilai mentah jsonb → batas rupiah. Kosong / rusak / di luar 1..500.000 → null: COD TIDAK tersedia untuk
 * siapa pun (gagal tertutup), bukan memakai angka bawaan diam-diam.
 */
export function bacaBatasCod(nilai: unknown): number | null {
  if (typeof nilai !== "number" || !Number.isSafeInteger(nilai)) return null;
  if (nilai < 1 || nilai > BATAS_COD_KEPUTUSAN_RP) return null;
  return nilai;
}

/** Status COD satu akun (`status_cod`; akun tanpa baris = TIDAK_LAYAK, hitungan 0). */
export interface StatusCodAkun {
  readonly aktif: boolean;
  readonly mingguLolosBerturut: number;
}

export const STATUS_COD_AWAL: StatusCodAkun = { aktif: false, mingguLolosBerturut: 0 };

/** LAYAK = tampilan `status_cod.aktif` (pembayaran.md §4.3); CHECK DB menjamin aktif ⇒ ≥ 3 minggu. */
export function codLayak(s: StatusCodAkun | null): boolean {
  return s !== null && s.aktif && s.mingguLolosBerturut >= MINGGU_LOLOS_SYARAT_COD;
}

export type JenisPesananCod = "GRUP" | "INDIVIDU";
export type CaraKirimCod = "ANTAR_RUMAH" | "DROP_POINT";

export type KodeTolakCod =
  | "COD_TIDAK_UNTUK_GRUP"
  | "AKUN_DIBEKUKAN"
  | "COD_TIDAK_LAYAK"
  | "COD_HANYA_ANTAR_RUMAH"
  | "COD_BELUM_DIKONFIGURASI"
  | "COD_MELEBIHI_BATAS"
  | "COD_MASIH_ADA_TERBUKA"
  | "NOMINAL_TIDAK_VALID";

/** CD-10: batas pesanan COD terbuka per akun (angka keputusan, bukan konfigurasi panel). */
export const MAKS_COD_TERBUKA_PER_AKUN = 1;

export interface MasukanKelayakanCod {
  readonly jenisPesanan: JenisPesananCod;
  /** Status akun dari DB (bukan klien): AKTIF / DIBEKUKAN / DIHAPUS. Selain AKTIF → ditolak. */
  readonly statusAkun: string;
  readonly statusCod: StatusCodAkun | null;
  /** P-18: total tagihan SEBELUM potongan saldo (K-56 DEFAULT: `invoice.total_rp`). Dari server. */
  readonly totalSebelumSaldoRp: number;
  readonly caraKirim: CaraKirimCod;
  /** Hasil `bacaBatasCod`; null = belum dikonfigurasi → ditolak. */
  readonly batasRp: number | null;
  /**
   * CD-10: jumlah pesanan COD akun ini yang masih TERBUKA (invoice COD `DITERBITKAN`), dibaca di bawah kunci
   * `status_cod` FOR UPDATE saat penerbitan. Bukan bilangan bulat ≥ 0 → ditolak (gagal tertutup).
   */
  readonly jumlahCodTerbuka: number;
}

export type HasilKelayakanCod =
  | { readonly boleh: true; readonly batasRp: number }
  | { readonly boleh: false; readonly kode: KodeTolakCod; readonly batasRp: number | null };

/** Pesan aman untuk pengguna (pembayaran.md §10.2.6: "Bayar di tempat belum tersedia…" + alasan singkat). */
export const PESAN_TOLAK_COD: Readonly<Record<KodeTolakCod, string>> = {
  COD_TIDAK_UNTUK_GRUP:
    "Bayar di tempat belum tersedia untuk pesanan ini: pesanan grup dibayar lewat aplikasi.",
  AKUN_DIBEKUKAN: "Bayar di tempat belum tersedia untuk pesanan ini: akunmu sedang ditinjau.",
  COD_TIDAK_LAYAK: "Bayar di tempat belum tersedia untuk akunmu.",
  COD_HANYA_ANTAR_RUMAH:
    "Bayar di tempat belum tersedia untuk pesanan ini: hanya untuk pesanan diantar ke rumah.",
  COD_BELUM_DIKONFIGURASI: "Bayar di tempat sedang tidak tersedia.",
  COD_MELEBIHI_BATAS:
    "Bayar di tempat belum tersedia untuk pesanan ini: total belanja melebihi batas bayar di tempat.",
  COD_MASIH_ADA_TERBUKA:
    "Bayar di tempat belum tersedia untuk pesanan ini: kamu masih punya pesanan bayar di tempat yang belum selesai. Selesaikan pesanan itu dulu atau pilih bayar online.",
  NOMINAL_TIDAK_VALID: "Bayar di tempat belum tersedia untuk pesanan ini.",
};

/**
 * Guard server COD (pembayaran.md §10.2, §12.4 `COD.cekKelayakan`). Urutan tetap: jenis pesanan → status akun
 * → kelayakan → cara kirim → konfigurasi batas → nominal → pesanan COD terbuka (CD-10). WAJIB dipanggil ulang di dalam transaksi penerbitan
 * dengan data yang dikunci (repo `cekKelayakanCodDalamTx`); hasil cek di FE tidak pernah cukup.
 */
export function cekKelayakanCod(m: MasukanKelayakanCod): HasilKelayakanCod {
  const tolak = (kode: KodeTolakCod): HasilKelayakanCod => ({
    boleh: false,
    kode,
    batasRp: m.batasRp,
  });
  if (m.jenisPesanan !== "INDIVIDU") return tolak("COD_TIDAK_UNTUK_GRUP");
  if (m.statusAkun !== "AKTIF") return tolak("AKUN_DIBEKUKAN");
  if (!codLayak(m.statusCod)) return tolak("COD_TIDAK_LAYAK");
  if (m.caraKirim !== "ANTAR_RUMAH") return tolak("COD_HANYA_ANTAR_RUMAH");
  if (m.batasRp === null || bacaBatasCod(m.batasRp) === null)
    return tolak("COD_BELUM_DIKONFIGURASI");
  const t = m.totalSebelumSaldoRp;
  if (!Number.isSafeInteger(t) || t <= 0) return tolak("NOMINAL_TIDAK_VALID");
  if (t > m.batasRp) return tolak("COD_MELEBIHI_BATAS");
  const n = m.jumlahCodTerbuka;
  if (!Number.isSafeInteger(n) || n < 0 || n >= MAKS_COD_TERBUKA_PER_AKUN) {
    return tolak("COD_MASIH_ADA_TERBUKA");
  }
  return { boleh: true, batasRp: m.batasRp };
}

// ---- Perubahan status (cabut manual sekarang; evaluasi mingguan untuk T-042) ----

export type KodeGalatCod =
  | "TIDAK_ADA_YANG_DICABUT"
  | "ALASAN_WAJIB"
  | "AMBANG_TIDAK_VALID"
  | "HITUNGAN_TIDAK_VALID"
  | "BLOKIR_SAMA";

/** Galat aturan COD; pesan aman ditampilkan ke admin. */
export class GalatCod extends Error {
  constructor(
    readonly kode: KodeGalatCod,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatCod";
  }
}

/** Alasan cabut manual: wajib, 3..500 karakter setelah dipangkas, tanpa karakter kontrol (§10.5.1). */
export function validasiAlasanCabut(alasan: string): string {
  const a = alasan.trim();
  // eslint-disable-next-line no-control-regex
  if (a.length < 3 || a.length > 500 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(a)) {
    throw new GalatCod("ALASAN_WAJIB", "Alasan pencabutan wajib diisi (3–500 karakter).");
  }
  return a;
}

/**
 * Cabut manual (§10.5.2). Yang bisa dicabut: COD aktif ATAU hitungan minggu yang sedang berjalan (mencegah
 * akun yang dicurigai mencapai minggu ke-3). Hasil: nonaktif + hitungan 0 (K-53 DEFAULT SEMENTARA).
 */
export function cabutCodManual(s: StatusCodAkun | null): StatusCodAkun {
  const awal = s ?? STATUS_COD_AWAL;
  if (!awal.aktif && awal.mingguLolosBerturut === 0) {
    throw new GalatCod(
      "TIDAK_ADA_YANG_DICABUT",
      "COD akun ini tidak aktif dan belum punya hitungan minggu lolos. Tidak ada yang dicabut.",
    );
  }
  return { aktif: false, mingguLolosBerturut: 0 };
}

// ---- K-53 blokir COD (T-072; DIPUTUSKAN 24 Des 2026 sementara) ----

/** Status blokir COD satu akun (`status_cod.blokir_cod`, `blokir_diubah_pada`). */
export interface StatusBlokirCod {
  readonly blokirCod: boolean;
  /** Waktu blokir / lepas blokir terakhir; null = belum pernah diblokir. */
  readonly blokirDiubahPada: Date | null;
}

export interface HasilUbahBlokirCod {
  readonly sesudah: StatusCodAkun;
  /** true = COD aktif / hitungan berjalan ikut dicabut (dicatat CABUT_MANUAL, K-53: hitungan direset 0). */
  readonly ikutCabut: boolean;
}

/**
 * Blokir / lepas blokir COD (K-53). Blokir: COD dinonaktifkan dan hitungan direset 0 (bila ada yang berjalan →
 * `ikutCabut`). Lepas blokir: status tidak berubah (akun mulai lagi dari 0 lewat 3 minggu baru; admin tetap tidak
 * bisa memberi COD manual). Blokir yang sudah sama → BLOKIR_SAMA.
 */
export function ubahBlokirCod(
  s: StatusCodAkun | null,
  blokirSekarang: boolean,
  blokir: boolean,
): HasilUbahBlokirCod {
  const awal = s ?? STATUS_COD_AWAL;
  if (blokirSekarang === blokir) {
    throw new GalatCod(
      "BLOKIR_SAMA",
      blokir ? "Akun ini sudah diblokir COD." : "Akun ini tidak sedang diblokir COD.",
    );
  }
  if (!blokir) return { sesudah: awal, ikutCabut: false };
  const ikutCabut = awal.aktif || awal.mingguLolosBerturut > 0;
  return { sesudah: { aktif: false, mingguLolosBerturut: 0 }, ikutCabut };
}

/**
 * Evaluasi mingguan (J-11) untuk akun ber-riwayat blokir: true = minggu lolos TIDAK dihitung (status tetap).
 *   - sedang diblokir → tidak pernah naik / aktif (K-53 "boleh lolos lagi kecuali ditandai blokir COD");
 *   - blokir sudah dilepas, tetapi minggu berakhir sebelum/tepat saat blokir dilepas → minggu itu masih masa
 *     blokir (job yang terlambat tidak boleh menghitungnya).
 * Minggu gagal tetap diproses biasa (hitungan 0 = tidak berubah karena blokir sudah mereset).
 */
export function tahanLolosKarenaBlokir(
  b: StatusBlokirCod,
  akhirMinggu: Date,
  lolos: boolean,
): boolean {
  if (!lolos) return false;
  if (b.blokirCod) return true;
  return b.blokirDiubahPada !== null && akhirMinggu.getTime() <= b.blokirDiubahPada.getTime();
}

export interface HasilEvaluasiMinggu {
  readonly sesudah: StatusCodAkun;
  /** Aktif → nonaktif karena minggu gagal (§10.1.4, WA alasan KPI). */
  readonly dicabutOtomatis: boolean;
  /** Nonaktif → aktif karena minggu lolos ke-3 berturut-turut (§10.1.3, WA "COD tersedia"). */
  readonly diaktifkan: boolean;
}

/** Batas kolom smallint `minggu_lolos_berturut`. */
const MINGGU_MAKS = 32_767;

/**
 * Transisi status satu akun untuk satu minggu (dipakai job T-042; §4.3, §10.1.3–4):
 * lolos → hitungan +1, mencapai 3 → aktif; gagal → hitungan 0 dan aktif dicabut.
 * Setelah cabut manual akun boleh lolos lagi lewat 3 minggu baru (K-53 DEFAULT SEMENTARA).
 */
export function evaluasiMingguCod(s: StatusCodAkun | null, lolos: boolean): HasilEvaluasiMinggu {
  const awal = s ?? STATUS_COD_AWAL;
  if (!Number.isSafeInteger(awal.mingguLolosBerturut) || awal.mingguLolosBerturut < 0) {
    throw new GalatCod("HITUNGAN_TIDAK_VALID", "Hitungan minggu COD tidak valid.");
  }
  if (!lolos) {
    return {
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      dicabutOtomatis: awal.aktif,
      diaktifkan: false,
    };
  }
  if (awal.mingguLolosBerturut >= MINGGU_MAKS) {
    throw new GalatCod("HITUNGAN_TIDAK_VALID", "Hitungan minggu COD melewati batas kolom.");
  }
  const minggu = awal.mingguLolosBerturut + 1;
  const aktif = awal.aktif || minggu >= MINGGU_LOLOS_SYARAT_COD;
  return {
    sesudah: { aktif, mingguLolosBerturut: minggu },
    dicabutOtomatis: false,
    diaktifkan: aktif && !awal.aktif,
  };
}

// ---- Nilai KPI (ambang_kpi_cod) ----

/** Nilai satu versi ambang KPI. Persentase dalam basis poin (9500 = 95,00%) agar tanpa pecahan float. */
export interface NilaiAmbangKpiCod {
  readonly minPesananSelesai: number;
  readonly minSuksesBp: number;
  readonly maksPenolakan: number;
  readonly maksBatalSetelahKirim: number;
}

/**
 * Nilai KPI final = usulan keputusan §2 (keputusan §14 "2"): minimal 2 pesanan selesai per minggu, sukses
 * ≥ 95%, 0 penolakan saat diantar, 0 pembatalan setelah dikirim. Disisipkan migrasi 0021 sebagai versi bawaan;
 * konstanta ini untuk tampilan "usulan" di panel & tes (sumber kebenaran tetap tabel `ambang_kpi_cod`).
 */
export const AMBANG_KPI_COD_KEPUTUSAN: NilaiAmbangKpiCod = {
  minPesananSelesai: 2,
  minSuksesBp: 9_500,
  maksPenolakan: 0,
  maksBatalSetelahKirim: 0,
};

/** Batas sanitasi isian (bukan angka bisnis): mencegah salah ketik ekstrem. */
const HITUNGAN_MAKS = 1_000;
const BP_MAKS = 10_000;

export type IsianAmbangCod = keyof NilaiAmbangKpiCod;

/** Daftar isian yang tidak valid (kosong = sah). Semua wajib bilangan bulat ≥ 0. */
export function galatAmbangKpiCod(n: NilaiAmbangKpiCod): IsianAmbangCod[] {
  const galat: IsianAmbangCod[] = [];
  const cek = (k: IsianAmbangCod, maks: number) => {
    const v = n[k];
    if (!Number.isSafeInteger(v) || v < 0 || v > maks) galat.push(k);
  };
  cek("minPesananSelesai", HITUNGAN_MAKS);
  cek("minSuksesBp", BP_MAKS);
  cek("maksPenolakan", HITUNGAN_MAKS);
  cek("maksBatalSetelahKirim", HITUNGAN_MAKS);
  return galat;
}

/** Basis poin → teks numeric(5,2) untuk SQL ("9500" → "95.00"). */
export function persenDariBp(bp: number): string {
  if (!Number.isSafeInteger(bp) || bp < 0 || bp > BP_MAKS) {
    throw new GalatCod("AMBANG_TIDAK_VALID", "Persentase tidak valid.");
  }
  return `${String(Math.trunc(bp / 100))}.${String(bp % 100).padStart(2, "0")}`;
}

/** Teks numeric(5,2) dari DB → basis poin ("95.00" → 9500). Format lain → null. */
export function bpDariPersen(teks: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(teks.trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
  return bp <= BP_MAKS ? bp : null;
}
