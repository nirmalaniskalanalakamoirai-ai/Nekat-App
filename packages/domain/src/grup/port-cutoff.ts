// Port job cut-off J-05 (T-023). Diimplementasi @nekat/db (repo) dan apps/worker (stok & harga).
import type { Rasional } from "../harga/tipe.js";
import type {
  AlasanDitahanCutoff,
  EksternalCutoff,
  HargaCutoffSatuan,
  KebutuhanStok,
  KeputusanCutoff,
} from "./cutoff.js";

export interface SlotJatuhTempo {
  readonly id: string;
  readonly cutOffPada: Date;
}

export interface GrupDiSlot {
  readonly id: string;
  readonly gudangId: string;
}

/** Hasil satu transaksi cut-off untuk satu grup. */
export type HasilTerapkanCutoff =
  | { readonly jenis: "DILEWATI" | "MENUNGGU_TAGIHAN" }
  /** Data luar yang diberikan tidak lagi mencakup kebutuhan (data berubah sejak dibaca): ulangi. */
  | { readonly jenis: "BUTUH_EKSTERNAL" }
  | { readonly jenis: "BATAL_TANPA_TAGIHAN" }
  | {
      readonly jenis: "BATAL_KURANG_AKUN_LUNAS";
      /** Σ REFUND yang ditulis transaksi ini (duplikat tidak dihitung). */
      readonly refundRp: number;
      readonly danaDitahan: number;
    }
  | { readonly jenis: "DITAHAN"; readonly alasan: AlasanDitahanCutoff }
  | {
      readonly jenis: "HARGA_TERKUNCI";
      readonly selisihRp: number;
      readonly refundRp: number;
      readonly picking: boolean;
    };

export interface MasukanTerapkanCutoff {
  readonly grupId: string;
  /** Data luar yang diambil di luar transaksi; undefined = belum diambil. */
  readonly eksternal?: EksternalCutoff;
  readonly sekarang: Date;
}

export interface RepoCutoff {
  /** Slot DIBUKA dengan `cut_off_pada ≤ sekarang` dan `job_run(cutoff:{slot})` belum SELESAI. */
  slotJatuhTempo(sekarang: Date, batas: number): Promise<SlotJatuhTempo[]>;
  /**
   * Ambil / ambil alih lease `job_run(kunci)`: berhasil bila belum ada, lease habis, atau milik
   * `pemegang` sendiri, dan statusnya bukan SELESAI. Perpanjang = panggil lagi (heartbeat).
   */
  ambilLease(kunci: string, pemegang: string, sekarang: Date, leaseMs: number): Promise<boolean>;
  /** Grup di slot yang statusnya masih ditangani cut-off (urut id). */
  daftarGrup(slotId: string, batas: number): Promise<GrupDiSlot[]>;
  /** Evaluasi tanpa kunci (snapshot baca) untuk menentukan data luar yang perlu diambil. */
  evaluasi(grupId: string, sekarang: Date): Promise<KeputusanCutoff>;
  /** SATU transaksi berkunci: baca ulang, evaluasi ulang dengan data luar, terapkan. */
  terapkan(m: MasukanTerapkanCutoff): Promise<HasilTerapkanCutoff>;
  /**
   * Tutup slot (DITUTUP) + `job_run` SELESAI dalam satu transaksi, hanya bila lease masih dipegang dan
   * tidak ada grup slot itu yang masih ditangani cut-off. false = belum boleh ditutup.
   */
  tutupSlot(slotId: string, kunci: string, pemegang: string, sekarang: Date): Promise<boolean>;
  /**
   * Klaim stok grup LAIN di gudang yang sama (satuan dasar, per SKU): reservasi AKTIF grup yang
   * belum cut-off + reservasi TERPAKAI grup HARGA_TERKUNCI yang belum dipicking (CO-06).
   */
  klaimStokGrupLain(
    grupId: string,
    gudangId: string,
    skuIds: readonly string[],
  ): Promise<Map<string, number>>;
}

/** Konfirmasi stok riil cabang (InventorySource) untuk kebutuhan grup; null = gagal setelah retry. */
export type PortStokCutoff = (m: {
  readonly grupId: string;
  readonly gudangId: string;
  readonly kebutuhan: readonly KebutuhanStok[];
}) => Promise<ReadonlyMap<string, number> | null>;

/** Harga cut-off (engine harga, modal terkini) per satuan jual; `harga` null = gagal. */
export type PortHargaCutoff = (m: {
  readonly gudangId: string;
  readonly satuanJualIds: readonly string[];
  readonly sekarang: Date;
}) => Promise<{
  readonly harga: ReadonlyMap<string, HargaCutoffSatuan> | null;
  readonly ppnFaktor: Rasional | null;
}>;
