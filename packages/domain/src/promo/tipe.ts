// Tipe aturan diskon & gratis ongkir (T-032). Spesifikasi: docs/spec/T-032-diskon-gratis-ongkir.md,
// engine-harga §4 (PG-3), §6; keputusan #4, P-07, K-16, P-13, P-15, K-21, K-28, P-20, P-27, U-09.
//
// SEMUA angka bisnis (nilai diskon, kuota, minimal belanja, subsidi, batas bawah β) diisi admin.
// Domain tidak punya nilai bawaan: β kosong = promo tidak diterapkan (gagal tertutup).
import type { Rupiah } from "@nekat/shared";
import type { LevelHarga, Rasional } from "../harga/tipe.js";

export const JENIS_DISKON = ["PERSEN", "NOMINAL"] as const;
export type JenisDiskon = (typeof JENIS_DISKON)[number];

/**
 * Cakupan aturan diskon (sama dengan CHECK `diskon_cakupan` T-004 §3.13). `level` aturan adalah
 * filter tambahan yang boleh dipasang pada cakupan apa pun; `LEVEL` = semua barang untuk level itu.
 */
export const CAKUPAN_DISKON = ["SEMUA", "PRODUK", "KATEGORI", "LEVEL", "ZONA"] as const;
export type CakupanDiskon = (typeof CAKUPAN_DISKON)[number];

export const SUBSIDI_ONGKIR = ["PENUH", "MAKS"] as const;
export type JenisSubsidiOngkir = (typeof SUBSIDI_ONGKIR)[number];

/** Aturan diskon tersimpan (`aturan_diskon`). Nilai mentah: domain yang memvalidasi. */
export interface AturanDiskon {
  readonly id: string;
  readonly nama: string;
  /** Label chip promo di kartu (U-09). null → label umum. */
  readonly labelTampil: string | null;
  readonly jenis: JenisDiskon;
  /** PERSEN: basis poin (1 bp = 0,01 %), 1..9999. null = belum diisi. */
  readonly nilaiBp: number | null;
  /** NOMINAL: rupiah penuh > 0. null = belum diisi. */
  readonly nilaiRp: number | null;
  readonly cakupanJenis: CakupanDiskon;
  /** id produk / kategori / zona sesuai `cakupanJenis`; kosong untuk SEMUA & LEVEL. */
  readonly cakupanIds: readonly string[];
  /** Level member (DS-03); null = semua level. */
  readonly level: LevelHarga | null;
  /** Minimal belanja barang dalam cakupan, sebelum diskon (DS-02). null = tanpa minimal. */
  readonly minimalBelanjaRp: number | null;
  /** Berlaku `berlakuMulai ≤ sekarang < berlakuSampai`. */
  readonly berlakuMulai: Date;
  readonly berlakuSampai: Date;
  /** null = tanpa kuota. */
  readonly kuota: number | null;
  /** Reservasi hidup (DIRESERVASI + TERPAKAI). */
  readonly terpakai: number;
  /** null = tanpa batas per akun. */
  readonly maksPerAkun: number | null;
  readonly aktif: boolean;
}

/** Aturan gratis ongkir tersimpan (`aturan_gratis_ongkir`). */
export interface AturanGratisOngkir {
  readonly id: string;
  readonly nama: string;
  /** Dihitung SESUDAH diskon (P-13). null = tanpa minimal. */
  readonly minimalBelanjaRp: number | null;
  /** null = semua zona. */
  readonly zonaId: string | null;
  readonly level: LevelHarga | null;
  readonly berlakuMulai: Date;
  readonly berlakuSampai: Date;
  readonly subsidiJenis: JenisSubsidiOngkir;
  /** Wajib untuk MAKS; null untuk PENUH. */
  readonly subsidiMaksRp: number | null;
  readonly kuota: number | null;
  readonly terpakai: number;
  readonly maksPerAkun: number | null;
  readonly aktif: boolean;
}

/** Konfigurasi promo (kunci `konfigurasi`), tanpa nilai bawaan. */
export interface KonfigurasiPromo {
  /**
   * K-16: batas bawah margin promo dari MODAL, basis poin (harga bersih ≥ modal × (1 + β/10000)).
   * null = belum diatur pemilik → tidak ada diskon/gratis ongkir yang diterapkan (gagal tertutup).
   */
  readonly batasBawahBp: number | null;
}

/** Batas TEKNIS isian (pagar salah ketik & overflow), BUKAN angka bisnis. */
export const BATAS_TEKNIS_PROMO = {
  /** β ≤ 1.000.000 bp (10.000 %). */
  batasBawahBpMaks: 1_000_000,
  nominalRpMaks: 1_000_000_000_000,
  kuotaMaks: 100_000_000,
  idCakupanMaks: 500,
  namaMaks: 100,
  labelMaks: 40,
} as const;

/** Konteks pembeli saat evaluasi (server; klien tidak pernah mengirim). */
export interface KonteksPromo {
  readonly sekarang: Date;
  /** Zona grup/pesanan; null = tidak diketahui (aturan ZONA tidak berlaku). */
  readonly zonaId: string | null;
  /** Level member akun (DS-03, `levelDariJenisPelanggan`). */
  readonly levelAkun: LevelHarga;
  /**
   * Reservasi hidup akun ini per id aturan (untuk `maksPerAkun`). Hanya pemeriksaan awal: penegak
   * terakhir adalah reservasi DB (`PortKuotaPromo`).
   */
  readonly pemakaianAkun?: ReadonlyMap<string, number>;
}

/**
 * Satu baris barang dalam tagihan (server mengisi dari snapshot invoice K-15; nilai klien diabaikan).
 * `hargaRp` = harga dibayar per satuan jual (D, termasuk PPN); `modalRp` = modal snapshot (Mi).
 */
export interface BarisPromo {
  readonly idBaris: string;
  readonly idSatuanJual: string;
  readonly idProduk: string;
  /** Kategori produk + induknya (aturan KATEGORI cocok dengan salah satunya). */
  readonly kategoriIds: readonly string[];
  readonly hargaRp: number;
  readonly qty: number;
  readonly modalRp: number;
  /** Faktor PPN φ baris (1/1 bila bebas PPN). Pagar memakai nilai TANPA PPN (K-28). */
  readonly phi: Rasional;
}

export type AlasanTidakBerlaku =
  | "NONAKTIF"
  | "DI_LUAR_PERIODE"
  | "LEVEL_TIDAK_COCOK"
  | "ZONA_TIDAK_COCOK"
  | "KUOTA_HABIS"
  | "BATAS_PER_AKUN_TERCAPAI"
  | "NILAI_TIDAK_VALID"
  | "TIDAK_ADA_BARANG_DALAM_CAKUPAN"
  | "MINIMAL_BELANJA_BELUM_TERCAPAI"
  | "POTONGAN_NOL"
  | "TERBLOKIR_PAGAR_MODAL"
  | "BATAS_PROMO_BELUM_DIATUR"
  | "TIDAK_ADA_ONGKIR";

export type KodePeringatanPromo =
  | "PROMO_DIBATASI"
  | "PROMO_TERBLOKIR"
  | "BATAS_PROMO_BELUM_DIATUR"
  | "GRATIS_ONGKIR_TIDAK_MEMENUHI_SYARAT";

/** Untuk admin (log/antrean). Tanpa nominal modal/harga (sama dengan pesan engine harga). */
export interface PeringatanPromo {
  readonly kode: KodePeringatanPromo;
  readonly aturanId: string | null;
  readonly idSatuanJual: string | null;
  readonly pesan: string;
}

export interface KandidatPromo {
  readonly aturanId: string;
  readonly status: "DIPAKAI" | "KALAH" | "TIDAK_BERLAKU" | "TIDAK_MEMENUHI_SYARAT";
  readonly alasan: AlasanTidakBerlaku | null;
  /** Potongan/subsidi setelah pagar (0 bila tidak berlaku). */
  readonly nilaiRp: Rupiah;
}

export interface BarisHasilDiskon {
  readonly idBaris: string;
  /** Bagian potongan untuk baris ini (alokasi K-21, setelah pagar). */
  readonly potonganRp: Rupiah;
  /** true bila bagian baris dikurangi oleh pagar PG-3 (PROMO_DIBATASI). */
  readonly dibatasiPagar: boolean;
}

export interface HasilDiskon {
  /** P-15: paling banyak SATU aturan. */
  readonly aturanId: string | null;
  readonly subtotalRp: Rupiah;
  readonly totalPotonganRp: Rupiah;
  /** Sama urutan & panjang dengan masukan. */
  readonly baris: readonly BarisHasilDiskon[];
  readonly kandidat: readonly KandidatPromo[];
  readonly peringatanAdmin: readonly PeringatanPromo[];
}

export type JalanKeluarGratisOngkir = "AMBIL_DI_DROP_POINT" | "BAYAR_ONGKIR_NORMAL";

export interface AlasanGratisOngkir {
  readonly kode: AlasanTidakBerlaku;
  /** Baris yang gagal pagar (TERBLOKIR_PAGAR_MODAL), selain itu null. */
  readonly idBaris: string | null;
  /** Pesan untuk pembeli (P-27), tanpa angka modal. */
  readonly pesan: string;
}

export interface HasilGratisOngkir {
  readonly status: "BERLAKU" | "TIDAK_BERLAKU" | "TIDAK_MEMENUHI_SYARAT";
  readonly aturanId: string | null;
  readonly ongkirRp: Rupiah;
  readonly subsidiRp: Rupiah;
  /** ongkir − subsidi. */
  readonly totalOngkirRp: Rupiah;
  /** Alokasi subsidi per baris (P-20), urutan = masukan. */
  readonly baris: readonly { readonly idBaris: string; readonly subsidiRp: Rupiah }[];
  /** P-27: alasan "tidak memenuhi syarat" (kosong bila BERLAKU / TIDAK_BERLAKU). */
  readonly alasan: readonly AlasanGratisOngkir[];
  readonly jalanKeluar: readonly JalanKeluarGratisOngkir[];
  readonly kandidat: readonly KandidatPromo[];
  readonly peringatanAdmin: readonly PeringatanPromo[];
}
