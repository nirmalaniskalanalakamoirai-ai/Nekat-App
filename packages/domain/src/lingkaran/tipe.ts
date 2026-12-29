// Tipe Lingkaran Belanja (T-075a, docs/spec/T-074-lingkaran-belanja.md v0.3). TANPA angka bisnis: batas teknis
// dari env (F2-33) tanpa nilai bawaan di kode; kosong/tidak sah = fitur terkait gagal tertutup.

/** `anggota_lingkaran.status`: tidak ada status "diundang/keluar" (keluar = baris dihapus, §3.2). */
export const STATUS_ANGGOTA_LINGKARAN = ["SETUJU", "DITOLAK"] as const;
export type StatusAnggotaLingkaran = (typeof STATUS_ANGGOTA_LINGKARAN)[number];

/** Label tampilan asal persetujuan. Server TIDAK memercayainya untuk syarat tawaran (§7.1). */
export const SUMBER_PERSETUJUAN_LINGKARAN = [
  "HALAMAN_GRUP",
  "STATUS_PESANAN",
  "PENGATURAN",
] as const;
export type SumberPersetujuanLingkaran = (typeof SUMBER_PERSETUJUAN_LINGKARAN)[number];

export const ASAL_GRUP_LINGKARAN = ["SIMPAN", "ULANG"] as const;
export const STATUS_UNDANGAN_GRUP = ["TERKIRIM", "DITERIMA", "DITOLAK", "DIBATALKAN"] as const;

/** Grup "berhasil": boleh disimpan sebagai lingkaran (§5.1) & sumber tawaran (§5.2). */
export const STATUS_GRUP_BERHASIL = ["HARGA_TERKUNCI", "DIPROSES", "SELESAI"] as const;

/** Peserta dengan status ini TIDAK ditawari lingkaran (§5.2). */
export const STATUS_PESERTA_TANPA_TAWARAN = [
  "DIKELUARKAN",
  "BATAL",
  "DIREFUND",
  "DANA_DITAHAN",
] as const;

/** Batas teknis panjang nama lingkaran (PRD A-1, pola `akun.nama_panggilan`; bukan angka bisnis). */
export const PANJANG_NAMA_LINGKARAN = { min: 1, maks: 40 } as const;

/** Kunci konfigurasi (tabel `konfigurasi`, owner). TIDAK disisipkan migrasi: kosong = gagal tertutup. */
export const KUNCI_KONFIG_LINGKARAN = {
  fitur: "fitur.lingkaran",
  kebijakanPrivasiVersiMin: "lingkaran.kebijakan_privasi_versi_min",
  templateUndanganDisetujui: "wa.template.lingkaran_undangan_disetujui",
} as const;

/** Variabel env batas teknis (F2-33, DIPUTUSKAN: env). Diisi Joseph saat deploy. */
export const ENV_BATAS_LINGKARAN = {
  maksAnggota: "LINGKARAN_MAKS_ANGGOTA",
  maksPerAkun: "LINGKARAN_MAKS_PER_AKUN",
  maksUlangPerSlot: "LINGKARAN_MAKS_ULANG_PER_SLOT",
} as const;

/** `null` = kosong / tidak sah → bagian fitur yang memakainya gagal tertutup (503 `LINGKARAN_BELUM_SIAP`). */
export interface BatasLingkaran {
  readonly maksAnggota: number | null;
  readonly maksPerAkun: number | null;
  readonly maksUlangPerSlot: number | null;
}

export type KodeGalatLingkaran =
  | "FITUR_NONAKTIF"
  | "LINGKARAN_TIDAK_DITEMUKAN"
  | "GRUP_TIDAK_DITEMUKAN"
  | "LINGKARAN_BELUM_SIAP"
  | "LINGKARAN_SIBUK"
  | "BUKAN_HOST"
  | "BUKAN_PEMILIK"
  | "AKUN_DIBEKUKAN"
  | "BELUM_SETUJU_SK"
  | "GRUP_BELUM_BERHASIL"
  | "GRUP_SUDAH_TERTAUT"
  | "BATAS_LINGKARAN_AKUN"
  | "PERLU_SETUJU_KEBIJAKAN_BARU"
  | "LINGKARAN_PENUH"
  | "PEMILIK_TIDAK_BISA_GABUNG"
  | "NAMA_TIDAK_VALID";

/** Galat use case lingkaran. Pesan aman ditampilkan (Bahasa Indonesia, tanpa data internal). */
export class GalatLingkaran extends Error {
  constructor(
    readonly kode: KodeGalatLingkaran,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatLingkaran";
  }
}

export const PESAN_GALAT_LINGKARAN: Readonly<Record<KodeGalatLingkaran, string>> = {
  FITUR_NONAKTIF: "Fitur ini belum tersedia.",
  LINGKARAN_TIDAK_DITEMUKAN: "Lingkaran tidak ditemukan.",
  GRUP_TIDAK_DITEMUKAN: "Link grup tidak ditemukan.",
  LINGKARAN_BELUM_SIAP: "Lingkaran Belanja belum tersedia. Coba lagi nanti.",
  LINGKARAN_SIBUK: "Sedang ramai, coba lagi.",
  BUKAN_HOST: "Hanya pembuat grup yang bisa menyimpan grup ini.",
  BUKAN_PEMILIK: "Hanya pemilik lingkaran yang bisa melakukan ini.",
  AKUN_DIBEKUKAN: "Akunmu sedang dibekukan, hubungi CS.",
  BELUM_SETUJU_SK: "Setujui Syarat & Ketentuan dan Kebijakan Privasi terbaru dulu.",
  GRUP_BELUM_BERHASIL: "Grup ini belum berhasil, jadi belum bisa disimpan.",
  GRUP_SUDAH_TERTAUT: "Grup ini sudah tersimpan di lingkaran lain.",
  BATAS_LINGKARAN_AKUN: "Kamu sudah mencapai batas jumlah lingkaran.",
  PERLU_SETUJU_KEBIJAKAN_BARU: "Setujui Kebijakan Privasi terbaru dulu.",
  LINGKARAN_PENUH: "Lingkaran ini sudah penuh.",
  PEMILIK_TIDAK_BISA_GABUNG: "Kamu pemilik lingkaran ini.",
  NAMA_TIDAK_VALID: "Nama lingkaran belum sesuai. Pakai 1–40 huruf tanpa link atau nomor.",
};

export const galatLingkaran = (kode: KodeGalatLingkaran): GalatLingkaran =>
  new GalatLingkaran(kode, PESAN_GALAT_LINGKARAN[kode]);

/** Peran akun sesi terhadap satu lingkaran (hasil predikat akses §7.2). */
export type PeranLingkaran = "PEMILIK" | "ANGGOTA" | "CALON";

export interface RingkasanLingkaran {
  readonly id: string;
  /** Nama tampilan (nama tersimpan atau nama bawaan dari samaran pemilik saat ini). */
  readonly nama: string;
  readonly samaranPemilik: string;
  readonly jumlahAnggota: number;
  readonly peranSaya: PeranLingkaran;
}

export interface DaftarLingkaranSaya {
  readonly dimiliki: readonly RingkasanLingkaran[];
  readonly anggota: readonly RingkasanLingkaran[];
  /** Pernah ditolak akun sesi (A-5): tampilan calon. */
  readonly ditolak: readonly RingkasanLingkaran[];
}

export type AlasanTidakBisaBelanjaLagi =
  | "BUKAN_PEMILIK"
  | "AKUN_DIBEKUKAN"
  | "LINGKARAN_KOSONG"
  | "LINGKARAN_BELUM_SIAP"
  /** "Belanja Bareng lagi" dibangun T-075b. */
  | "BELUM_TERSEDIA";

export type DetailLingkaran =
  | {
      readonly jenis: "PENUH";
      readonly id: string;
      readonly nama: string;
      readonly peranSaya: "PEMILIK" | "ANGGOTA";
      readonly samaranPemilik: string;
      /** Samaran anggota SETUJU, urut acak per permintaan (bukan urut gabung). */
      readonly anggota: readonly string[];
      readonly jumlahAnggota: number;
      readonly bisaBelanjaLagi: boolean;
      readonly alasanTidakBisa: AlasanTidakBisaBelanjaLagi | null;
    }
  | {
      /** Tawaran atau DITOLAK: tanpa daftar anggota (§5.3). */
      readonly jenis: "CALON";
      readonly id: string;
      readonly nama: string;
      readonly samaranPemilik: string;
      readonly jumlahAnggota: number;
    };

export interface HasilSimpanLingkaran {
  readonly hasil: "DIBUAT" | "SUDAH_ADA";
  readonly lingkaran: RingkasanLingkaran;
}

export interface HasilPersetujuanLingkaran {
  readonly statusSaya: StatusAnggotaLingkaran;
  readonly jumlahAnggota: number;
  /** Hasil untuk log aplikasi (tanpa id akun). */
  readonly hasil: "SETUJU" | "SETUJU_SUDAH" | "DITOLAK" | "DITOLAK_SUDAH" | "KELUAR_DITOLAK";
}

export interface HasilKeluarLingkaran {
  readonly keluar: true;
  readonly pemilikDipindah: boolean;
  readonly lingkaranDihapus: boolean;
}

/** Port repo lingkaran (implementasi PostgreSQL di `@nekat/db`). `akunId` SELALU dari sesi. */
export interface RepoLingkaran {
  /** Flag `fitur.lingkaran` (konfigurasi). Hanya jsonb `true` yang menyalakan; lain = mati. */
  fiturAktif(): Promise<boolean>;
  daftar(akunId: string): Promise<DaftarLingkaranSaya>;
  tawaran(akunId: string): Promise<readonly RingkasanLingkaran[]>;
  /** null = tidak ada ATAU tidak berhak (404 identik, §7.2). */
  detail(
    akunId: string,
    lingkaranId: string,
    batas: BatasLingkaran,
  ): Promise<DetailLingkaran | null>;
  simpan(m: {
    readonly akunId: string;
    readonly kodeGrup: string;
    readonly nama: string | null;
    readonly batas: BatasLingkaran;
    readonly sekarang: Date;
  }): Promise<HasilSimpanLingkaran>;
  ubahNama(m: {
    readonly akunId: string;
    readonly lingkaranId: string;
    readonly nama: string | null;
  }): Promise<RingkasanLingkaran>;
  persetujuan(m: {
    readonly akunId: string;
    readonly lingkaranId: string;
    readonly setuju: boolean;
    readonly sumber: SumberPersetujuanLingkaran;
    readonly batas: BatasLingkaran;
    readonly sekarang: Date;
  }): Promise<HasilPersetujuanLingkaran>;
  keluar(m: {
    readonly akunId: string;
    readonly lingkaranId: string;
    readonly sekarang: Date;
  }): Promise<HasilKeluarLingkaran>;
}
