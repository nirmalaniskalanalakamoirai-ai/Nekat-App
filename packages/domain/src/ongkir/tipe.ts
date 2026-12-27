// T-031 kalkulator ongkir & pemilihan armada: tipe & kode galat (docs/flow/ongkir-slot.md §3–§4, §10.1).
// Keputusan §4: ongkir = tarif dasar armada + (berat kg × tarif/kg) + (jarak km × tarif/km); armada
// terkecil yang cukup; ambil di drop point = ongkir 0. SEMUA angka (tarif, kapasitas) dari panel admin /
// adapter, tidak ada nilai bawaan di kode (keputusan §4 & §6).

/**
 * Konfigurasi satu armada seperti tersimpan (panel admin / adapter). `null` = field kosong = belum
 * diatur. Armada aktif dengan field kosong membuat ongkir TIDAK bisa dihitung (gagal tertutup, ONG-03).
 */
export interface KonfigArmada {
  readonly kode: string;
  readonly aktif: boolean;
  /** Gram. NULL = belum diisi. */
  readonly kapasitasGram: number | null;
  /** null = belum ada versi tarif sama sekali. */
  readonly tarif: {
    readonly dasarRp: number | null;
    readonly perKgRp: number | null;
    readonly perKmRp: number | null;
  } | null;
}

/** Tarif lengkap (sudah divalidasi: integer aman ≥ 0). */
export interface TarifArmada {
  readonly dasarRp: number;
  readonly perKgRp: number;
  readonly perKmRp: number;
}

/** Armada yang boleh dipilih: aktif, kapasitas & tarif lengkap. */
export interface KandidatArmada {
  readonly kode: string;
  readonly kapasitasGram: number;
  readonly tarif: TarifArmada;
}

export type KodeGalatOngkir =
  /** Tidak ada armada aktif (CG-03). */
  | "ARMADA_KOSONG"
  /** Armada aktif tetapi tarif/kapasitas belum lengkap (CG-02): gagal tertutup, tanpa angka bawaan. */
  | "ONGKIR_TIDAK_TERSEDIA"
  /** Angka tersimpan tidak valid (negatif / pecahan / melewati batas aman). */
  | "TARIF_TIDAK_VALID"
  /** Satu unit barang lebih berat dari armada terbesar (CG-04, §4.3). */
  | "ARMADA_TIDAK_CUKUP"
  /** Berat 0 = belum diisi (CG-08). */
  | "BERAT_BELUM_DIISI"
  /** Masukan di luar batas teknis (bukan aturan bisnis). */
  | "INPUT_TIDAK_VALID"
  /** Hasil melewati bilangan bulat aman (tidak mungkin ditagihkan). */
  | "ONGKIR_TERLALU_BESAR"
  /** bagiOngkir: penerima sisa bukan peserta antar rumah. */
  | "PENERIMA_SISA_TIDAK_VALID"
  /** AL-02: ongkir minimum zona belum diisi pemilik → antar rumah zona itu tidak tersedia (gagal tertutup). */
  | "ONGKIR_MINIMUM_KOSONG";

export const PESAN_GALAT_ONGKIR: Readonly<Record<KodeGalatOngkir, string>> = {
  ARMADA_KOSONG: "Antar ke rumah belum tersedia. Ambil sendiri di drop point.",
  ONGKIR_TIDAK_TERSEDIA: "Antar ke rumah belum tersedia. Ambil sendiri di drop point.",
  TARIF_TIDAK_VALID: "Antar ke rumah belum tersedia. Ambil sendiri di drop point.",
  ARMADA_TIDAK_CUKUP:
    "Ada barang yang terlalu berat untuk diantar. Pilih ambil sendiri di drop point.",
  BERAT_BELUM_DIISI:
    "Berat sebagian barang belum diisi, jadi ongkir belum bisa dihitung. Pilih ambil sendiri di drop point.",
  INPUT_TIDAK_VALID: "Permintaan tidak valid.",
  ONGKIR_TERLALU_BESAR: "Pesanan terlalu besar untuk dihitung ongkirnya. Hubungi admin NEKAT.",
  PENERIMA_SISA_TIDAK_VALID: "Pembagian ongkir tidak valid.",
  ONGKIR_MINIMUM_KOSONG: "Antar ke rumah belum tersedia di zona ini. Ambil sendiri di drop point.",
};

/** Satu kelompok unit armada sejenis dengan muatan sama (§4.3: n × armada terbesar + sisa). */
export interface MuatanArmada {
  readonly armadaKode: string;
  readonly jumlahUnit: number;
  readonly beratGramPerUnit: number;
  readonly ongkirRpPerUnit: number;
  /** Sisa pecahan < Rp1 per unit, dalam per-seribu rupiah (O-01: dibuang, dicatat). */
  readonly sisaPecahanPer1000PerUnit: number;
}

export type HasilOngkir =
  | {
      readonly ok: true;
      readonly caraKirim: "ANTAR_RUMAH";
      readonly ongkirRp: number;
      readonly beratGram: number;
      readonly jarakMeter: number;
      /** Urut: unit penuh armada terbesar dulu, lalu unit sisa. */
      readonly muatan: readonly MuatanArmada[];
      /** Σ sisa pecahan semua unit (per-seribu rupiah) — ditanggung NEKAT (O-01), untuk dicatat. */
      readonly sisaPecahanPer1000: bigint;
    }
  | {
      readonly ok: true;
      readonly caraKirim: "DROP_POINT";
      readonly ongkirRp: 0;
      readonly muatan: readonly [];
    }
  | { readonly ok: false; readonly kode: KodeGalatOngkir };

export type MasukanOngkir =
  | { readonly caraKirim: "DROP_POINT" }
  | {
      readonly caraKirim: "ANTAR_RUMAH";
      /** Σ berat × qty, gram, integer. */
      readonly beratGram: number;
      /** Berat satu unit satuan jual terberat (gram); tidak bisa dibelah antar armada (§4.3). */
      readonly beratUnitTerberatGram: number;
      /** Meter, integer ≥ 0 (dari port SumberJarak). */
      readonly jarakMeter: number;
      readonly armada: readonly KonfigArmada[];
    };
