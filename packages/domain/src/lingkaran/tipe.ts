// Tipe Lingkaran Belanja (T-075a/T-075b, docs/spec/T-074-lingkaran-belanja.md v0.3). TANPA angka bisnis: batas
// teknis dari env (F2-33) tanpa nilai bawaan di kode; kosong/tidak sah = fitur terkait gagal tertutup.
import type { KeadaanAnggota, SlotTersimpan, TujuanKirim } from "../grup/port.js";
import type { KonfigurasiGrup } from "../grup/tipe.js";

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
  | "NAMA_TIDAK_VALID"
  // T-075b (WF-3, WF-5)
  | "LINGKARAN_KOSONG"
  | "LINGKARAN_BEDA_ZONA"
  | "TIDAK_ADA_SLOT"
  | "BATAS_ULANG_SLOT"
  | "UNDANGAN_TIDAK_DITEMUKAN"
  | "UNDANGAN_SUDAH_DITERIMA";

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
  LINGKARAN_KOSONG: "Belum ada anggota yang bisa diajak. Tunggu anggota menyetujui dulu.",
  LINGKARAN_BEDA_ZONA: "Tujuan kirim ini di zona lain. Lingkaran hanya bisa belanja di zonanya.",
  TIDAK_ADA_SLOT: "Belum ada jadwal kirim yang bisa dipakai. Coba lagi nanti.",
  BATAS_ULANG_SLOT: "Jadwal ini sudah dipakai lingkaran ini. Pilih jadwal lain.",
  UNDANGAN_TIDAK_DITEMUKAN: "Undangan tidak ditemukan.",
  UNDANGAN_SUDAH_DITERIMA: "Kamu sudah ikut grup ini.",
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
  "BUKAN_PEMILIK" | "AKUN_DIBEKUKAN" | "LINGKARAN_KOSONG" | "LINGKARAN_BELUM_SIAP";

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

// ---------- T-075b: Belanja Bareng lagi (WF-3) & undangan (WF-5) ----------

/** Golongan anggota SETUJU saat "Belanja Bareng lagi" (§6.3.1). */
export type GolonganAnggotaUndangan = "DIUNDANG" | "BEDA_ZONA" | "BELUM_BISA";

/**
 * Keluaran untuk pemilik (§5.3, bawaan sampai LB-13): samaran HANYA untuk yang diundang; beda zona & belum bisa
 * hanya jumlah (tanpa nama, tanpa alasan).
 */
export interface RingkasanUndangan {
  readonly diundang: readonly string[];
  readonly bedaZona: number;
  readonly belumBisa: number;
}

/** G1 (§8): keputusan WA undangan. Di T-075 selalu `kirim: false` (log saja, tanpa outbox). */
export type KeputusanWaUndangan =
  { readonly kirim: true } | { readonly kirim: false; readonly alasan: "TEMPLATE_BELUM_DISETUJUI" };

export interface HasilBelanjaLagiRepo {
  readonly hasil: "BARU" | "SUDAH_ADA";
  /** Grup ULANG (host = pemilik). INTERNAL: memuat `barisSemua` → jangan dikirim ke klien. */
  readonly keadaan: KeadaanAnggota;
  readonly undangan: RingkasanUndangan;
  /** Hanya untuk `BARU`: jumlah undangan yang benar-benar ditulis + keputusan G1 (untuk log). */
  readonly wa: { readonly keputusan: KeputusanWaUndangan; readonly jumlah: number } | null;
}

/** Keadaan undangan saat dibaca (§3.4: kedaluwarsa tidak disimpan). */
export type KeadaanUndangan = "BARU" | "DITERIMA" | "KEDALUWARSA" | "BENTROK_SLOT";

export interface UndanganSaya {
  readonly id: string;
  /** null = lingkaran sudah dihapus (tautan SET NULL); undangan tetap bisa dipakai selama grup mengumpulkan. */
  readonly lingkaran: { readonly nama: string; readonly samaranPemilik: string } | null;
  readonly grup: {
    readonly kode: string;
    readonly slot: SlotTersimpan;
    /** `batasGabung` slot grup (jam tutup gabung). */
    readonly jamTutup: Date;
  };
  readonly keadaan: KeadaanUndangan;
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
  /**
   * T-075b WF-3 "Belanja Bareng lagi" (§6.3): SATU transaksi = `lingkaran` FOR UPDATE → idempotensi → slot →
   * inti `buatGrup(tx)` T-022a → `grup_lingkaran(ULANG)` → akun calon penerima FOR SHARE (urut id) →
   * `undangan_grup` (daun). Galat T-022a (`GalatGrup`) diteruskan apa adanya.
   */
  belanjaLagi(m: {
    readonly akunId: string;
    readonly lingkaranId: string;
    readonly tujuan: TujuanKirim;
    readonly slotKirimId: string | null;
    readonly batas: BatasLingkaran;
    readonly konfig: KonfigurasiGrup;
    readonly sekarang: Date;
  }): Promise<HasilBelanjaLagiRepo>;
  /** T-075b: undangan milik akun sesi (TERKIRIM/DITERIMA), terbaru dulu. Tanpa kunci. */
  daftarUndangan(m: {
    readonly akunId: string;
    readonly sekarang: Date;
  }): Promise<readonly UndanganSaya[]>;
  /**
   * T-075b WF-5 tolak: `WHERE id AND akun_id = sesi` (lain → `UNDANGAN_TIDAK_DITEMUKAN`). Sudah diterima → 409;
   * sudah ditolak / dibatalkan / kedaluwarsa → tanpa perubahan (`berubah: false`).
   */
  tolakUndangan(m: {
    readonly akunId: string;
    readonly undanganId: string;
    readonly sekarang: Date;
  }): Promise<{ readonly berubah: boolean }>;
}
