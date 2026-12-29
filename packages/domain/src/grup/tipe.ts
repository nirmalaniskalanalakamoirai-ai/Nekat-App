// Tipe engine group order inti (T-022a). Spesifikasi: docs/flow/group-order.md v0.6 + keputusan.md
// (G-01 grup per keranjang campur produk, K-09/K-14 harga grup = Harga Mitra Grosir, K-17 akun berbarang,
// K-18 total < minimum → harga satuan, K-22 terkunci setelah tagihan, K-23 dasar total, K-32 privasi,
// K-33 host keluar, F-15 "terbuka", F-19 zona lain). Status mengikuti skema DB T-013b (`STATUS_GRUP`).
//
// TANPA angka harga/margin/minimum belanja: minimum total grup (K-23) dibaca dari konfigurasi
// (`grup.minimum_belanja_rp`); kosong = syarat total TIDAK pernah terpenuhi (harga satuan).
import type { Rupiah } from "@nekat/shared";

/** Sama dengan `STATUS_GRUP` di `@nekat/db` (skema grup.ts). */
export const STATUS_GRUP = [
  "DIBUKA",
  "AKTIF",
  "TAGIHAN_TERBIT",
  "CUT_OFF",
  "DITAHAN",
  "HARGA_TERKUNCI",
  "LANJUT_SATUAN",
  "GAGAL",
  "BATAL",
  "DIPROSES",
  "SELESAI",
] as const;
export type StatusGrup = (typeof STATUS_GRUP)[number];

/**
 * Tahap pengumpulan (sebelum tagihan terbit, K-22): anggota boleh gabung, keluar, dan mengubah barang.
 * `DIBUKA` = < minAkun akun berbarang; `AKTIF` = ≥ minAkun akun berbarang (istilah UI "terbuka", F-15).
 */
export const STATUS_PENGUMPULAN = ["DIBUKA", "AKTIF"] as const satisfies readonly StatusGrup[];
export type StatusPengumpulan = (typeof STATUS_PENGUMPULAN)[number];

/** Grup yang sudah selesai riwayatnya: tidak lagi "memakai" slot akun (U-03). */
export const STATUS_GRUP_AKHIR = [
  "BATAL",
  "GAGAL",
  "SELESAI",
] as const satisfies readonly StatusGrup[];

export type StatusSlot = "DIBUKA" | "DITUTUP" | "DIBATALKAN";

/** Keputusan §3: minimal 3 akun berbeda. Konfigurasi `grup.min_akun` boleh menaikkan, tidak menurunkan. */
export const MIN_AKUN_KEPUTUSAN = 3;

/**
 * Batas teknis qty per baris (BUKAN aturan bisnis; F-06 tidak membatasi qty per akun): mencegah angka
 * absurd dari salah ketik/penyalahgunaan. Total tetap dihitung BigInt + jenuh, jadi batas ini bukan
 * satu-satunya pengaman overflow. Batas bisnis per baris/akun bila diperlukan: keputusan terbuka (GR).
 */
export const QTY_MAKS_TEKNIS = 1_000_000;

/** Batas teknis jumlah baris per keranjang grup (pencegah penyalahgunaan; bukan batas qty F-06). */
export const MAKS_BARIS_KERANJANG = 200;

export interface KonfigurasiGrup {
  /** `grup.min_akun` (snapshot ke `grup.min_akun` saat dibuat). ≥ 3. */
  readonly minAkun: number;
  /** `grup.minimum_belanja_rp` (K-23, F-30). `null` = belum diisi → syarat total tidak terpenuhi. */
  readonly minTotalRp: Rupiah | null;
  /** `invoice.ttl_menit` (F-26). `null` = belum diisi → hanya dicek cut-off > sekarang. */
  readonly ttlMenit: number | null;
  /** `slot.min_menit_grup_baru` (ongkir-slot §5.2). `null` = tidak dipakai. */
  readonly minMenitGrupBaru: number | null;
}

/**
 * StatusSyaratGrup (engine-harga §7) + konteks konfigurasi. `kurangRupiah` `null` bila minimum total
 * belum dikonfigurasi (UI tidak boleh menampilkan angka buatan).
 */
export interface StatusSyaratGrup {
  readonly akunBerbarang: number;
  /** Jenuh di `Number.MAX_SAFE_INTEGER` bila jumlah sebenarnya lebih besar (lihat `totalJenuh`). */
  readonly totalGrup: Rupiah;
  /** true = total sebenarnya melewati batas aman; dianggap ≥ minimum (tidak melempar galat). */
  readonly totalJenuh: boolean;
  readonly terpenuhi: boolean;
  readonly kurangAkun: number;
  readonly kurangRupiah: Rupiah | null;
  readonly minAkun: number;
  readonly minTotal: Rupiah | null;
}

export type KodeGalatGrup =
  | "GRUP_TIDAK_DITEMUKAN"
  | "SLOT_TIDAK_DITEMUKAN"
  | "SLOT_DITUTUP"
  | "SLOT_TERLALU_DEKAT_CUTOFF"
  | "TUJUAN_TIDAK_VALID"
  | "LUAR_ZONA"
  | "ZONA_BERBEDA"
  | "BELUM_SETUJU_SK"
  | "AKUN_DIBEKUKAN"
  | "SUDAH_ANGGOTA"
  | "SUDAH_PUNYA_GRUP_DI_SLOT"
  | "GRUP_TUTUP"
  | "PRODUK_TIDAK_TAYANG"
  | "STOK_TIDAK_TERSEDIA"
  | "QTY_TIDAK_VALID"
  | "KERANJANG_PENUH"
  | "KONFIGURASI_TIDAK_VALID"
  | "KODE_GAGAL_DIBUAT"
  // T-071 AL-02: ongkir minimum zona belum diisi → antar rumah zona itu tidak tersedia.
  | "ANTAR_RUMAH_TIDAK_TERSEDIA"
  // O-09 (T-068): host memindah slot sebelum tagihan terbit.
  | "BUKAN_HOST"
  | "SLOT_SAMA"
  | "SLOT_TUJUAN_TIDAK_VALID"
  | "BATAS_PINDAH_SLOT"
  | "SLOT_PENUH"
  | "ANGGOTA_PUNYA_GRUP_DI_SLOT"
  // T-071 BS-04: pindah ke slot berkapasitas dengan barang yang beratnya belum diisi.
  | "BERAT_BELUM_DIISI"
  // T-069 (K-39/A-04): isi grup dibekukan setelah batas terbit tagihan (J-04 yang memproses).
  | "MELEWATI_BATAS_CHECKOUT"
  // T-069 (K-11/CO-01): pilihan "lanjut harga satuan / batal" belum dibuka atau tidak berlaku untuk peserta ini.
  | "PILIHAN_GAGAL_TIDAK_TERSEDIA"
  // T-078a (K2, MG-02): gudang pemenuhan / penerima zona nonaktif → tidak menerima pesanan baru.
  | "GUDANG_NONAKTIF";

/** Galat use case grup. Pesan aman ditampilkan (Bahasa Indonesia, tanpa data internal). */
export class GalatGrup extends Error {
  constructor(
    readonly kode: KodeGalatGrup,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatGrup";
  }
}

export const PESAN_GALAT_GRUP: Readonly<Record<KodeGalatGrup, string>> = {
  GRUP_TIDAK_DITEMUKAN: "Link grup tidak ditemukan.",
  SLOT_TIDAK_DITEMUKAN: "Jadwal kirim tidak ditemukan.",
  SLOT_DITUTUP: "Jadwal kirim ini sudah ditutup. Pilih jadwal lain.",
  SLOT_TERLALU_DEKAT_CUTOFF: "Jadwal kirim ini sudah terlalu dekat waktu tutup. Pilih jadwal lain.",
  TUJUAN_TIDAK_VALID: "Alamat atau drop point tidak valid.",
  LUAR_ZONA: "Maaf, NEKAT belum melayani lokasimu.",
  ZONA_BERBEDA: "Grup ini untuk zona lain. Buat grup di zonamu.",
  BELUM_SETUJU_SK: "Setujui Syarat & Ketentuan dan Kebijakan Privasi terbaru dulu.",
  AKUN_DIBEKUKAN: "Akun tidak dapat ikut grup, hubungi CS.",
  SUDAH_ANGGOTA: "Kamu sudah ikut grup ini.",
  SUDAH_PUNYA_GRUP_DI_SLOT: "Kamu sudah punya grup di jadwal ini.",
  GRUP_TUTUP: "Grup ini sudah ditutup atau tagihannya sudah terbit.",
  PRODUK_TIDAK_TAYANG: "Produk ini sedang tidak dijual.",
  STOK_TIDAK_TERSEDIA: "Stok barang ini sedang tidak tersedia.",
  QTY_TIDAK_VALID: "Jumlah barang tidak valid.",
  KERANJANG_PENUH: "Keranjang grup sudah penuh. Hapus barang lain dulu.",
  KONFIGURASI_TIDAK_VALID: "Grup sedang tidak bisa dipakai. Coba lagi nanti.",
  KODE_GAGAL_DIBUAT: "Grup gagal dibuat. Coba lagi.",
  ANTAR_RUMAH_TIDAK_TERSEDIA:
    "Antar ke rumah belum tersedia di zona ini. Pilih ambil sendiri di drop point.",
  BUKAN_HOST: "Hanya host yang bisa memindah jadwal kirim grup.",
  SLOT_SAMA: "Grup sudah di jadwal ini. Pilih jadwal lain.",
  SLOT_TUJUAN_TIDAK_VALID: "Jadwal kirim tujuan tidak ditemukan. Pilih jadwal lain.",
  BATAS_PINDAH_SLOT:
    "Jadwal kirim grup ini sudah terlalu sering dipindah. Coba lagi besok atau hubungi CS.",
  SLOT_PENUH: "Jadwal kirim itu sudah penuh. Pilih jadwal lain.",
  ANGGOTA_PUNYA_GRUP_DI_SLOT:
    "Ada anggota yang sudah punya grup lain di jadwal itu. Pilih jadwal lain.",
  BERAT_BELUM_DIISI:
    "Berat beberapa barang belum tercatat, jadi grup belum bisa dipindah ke jadwal yang muatannya dibatasi. Pilih jadwal lain atau hapus barang itu.",
  MELEWATI_BATAS_CHECKOUT:
    "Batas waktu checkout grup ini sudah lewat. Tagihan sedang diproses otomatis.",
  PILIHAN_GAGAL_TIDAK_TERSEDIA: "Pilihan ini belum tersedia untuk pesananmu.",
  GUDANG_NONAKTIF: "Gudang untuk pesanan ini sedang tidak menerima pesanan baru.",
};

export function galatGrup(kode: KodeGalatGrup): GalatGrup {
  return new GalatGrup(kode, PESAN_GALAT_GRUP[kode]);
}

/** T-008 §7 butir 6: turunan server per satuan, agar UI tidak menebak dari syarat. */
export type KeteranganHarga = "GRUP_BERLAKU" | "GROSIR_TIDAK_TERSEDIA" | null;
