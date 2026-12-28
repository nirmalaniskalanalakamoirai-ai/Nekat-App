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

export interface LeaseCutoff {
  /** Kursor putaran sebelumnya (`job_run.cursor`). */
  readonly cursor: string | null;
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
      /** CO-05/L-02: jumlah peserta yang kredit cut-off-nya ditahan (akun tidak AKTIF). */
      readonly danaDitahan: number;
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
  ambilLease(
    kunci: string,
    pemegang: string,
    sekarang: Date,
    leaseMs: number,
  ): Promise<LeaseCutoff | null>;
  /** Simpan kursor putaran (id grup terakhir; null = mulai dari awal). Hanya oleh pemegang lease. */
  simpanCursor(kunci: string, pemegang: string, cursor: string | null): Promise<void>;
  /**
   * Grup di slot yang statusnya masih ditangani cut-off, urut id, dengan id > `setelahId` (kursor) agar
   * grup macet di depan tidak membuat grup lain kelaparan (audit T-023 butir 3).
   */
  daftarGrup(slotId: string, batas: number, setelahId?: string | null): Promise<GrupDiSlot[]>;
  /** Evaluasi tanpa kunci (snapshot baca) untuk menentukan data luar yang perlu diambil. */
  evaluasi(grupId: string, sekarang: Date): Promise<KeputusanCutoff>;
  /**
   * SATU transaksi berkunci: baca ulang, evaluasi ulang dengan data luar, terapkan. Galat nominal
   * (angka di luar batas aman, mis. `total_rp` invoice) → DITAHAN `DATA_TIDAK_KONSISTEN` + tinjauan.
   */
  terapkan(m: MasukanTerapkanCutoff): Promise<HasilTerapkanCutoff>;
  /**
   * Catat percobaan gagal grup (galat berulang / stok sementara / harga sementara tidak tersedia). Setelah
   * `batas` percobaan BERTURUT-TURUT berjenis sama, grup TAGIHAN_TERBIT → DITAHAN (`alasan`) + tinjauan.
   * Alasan: STOK_SEMENTARA → STOK_TIDAK_TERKONFIRMASI; HARGA_SEMENTARA → HARGA_TIDAK_TERSEDIA (tinjauan
   * `penyebab: HARGA_SEMENTARA_BERULANG`, T-055); GALAT → DATA_TIDAK_KONSISTEN. Mengembalikan hasilnya.
   */
  catatPercobaanGagal(m: {
    readonly grupId: string;
    readonly jenis: "GALAT" | "STOK_SEMENTARA" | "HARGA_SEMENTARA";
    readonly kelas: string;
    readonly batas: number;
    readonly sekarang: Date;
  }): Promise<{ readonly percobaan: number; readonly ditahan: AlasanDitahanCutoff | null }>;
  /** Reset hitungan percobaan gagal berturut-turut (dipanggil saat ada kemajuan). */
  resetPercobaanGagal(grupId: string): Promise<void>;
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
  /**
   * T-066 (INVENTORY_SOURCE=local): `stok_lokasi.tersedia` DAN klaim grup lain (rumus `klaimStokGrupLain`)
   * dibaca dalam SATU pernyataan (satu snapshot). Picking yang commit di antaranya mengurangi `tersedia` dan
   * menghapus klaim sekaligus; membaca keduanya terpisah bisa melihat `tersedia` lama tanpa klaim → alokasi
   * berlebih. SKU tanpa baris stok tidak ada di peta (= 0).
   */
  stokLokalDanKlaim(
    grupId: string,
    gudangId: string,
    skuIds: readonly string[],
  ): Promise<Map<string, { readonly tersedia: number; readonly klaim: number }>>;
}

/**
 * Konfirmasi stok riil cabang (InventorySource) untuk kebutuhan grup. `null` = gagal permanen (DITAHAN);
 * `"SEMENTARA"` = sumber tidak terjangkau / data basi → dicoba putaran berikutnya (T-009 §4).
 */
export type PortStokCutoff = (m: {
  readonly grupId: string;
  readonly gudangId: string;
  readonly kebutuhan: readonly KebutuhanStok[];
  readonly cutOffPada: Date;
  readonly sekarang: Date;
}) => Promise<ReadonlyMap<string, number> | null | "SEMENTARA">;

/**
 * Harga cut-off (engine harga, modal terkini) per satuan jual. `harga` null = gagal tertutup (harga memang
 * tidak tersedia / konfigurasi tidak sah → DITAHAN HARGA_TIDAK_TERSEDIA); `"SEMENTARA"` = galat sementara
 * sumber (DB sibuk/putus, T-055) → dicoba putaran berikutnya, tidak pernah dipakai sebagai keputusan harga.
 */
export type PortHargaCutoff = (m: {
  readonly gudangId: string;
  readonly satuanJualIds: readonly string[];
  readonly sekarang: Date;
}) => Promise<{
  readonly harga: ReadonlyMap<string, HargaCutoffSatuan> | null | "SEMENTARA";
  /** Kode galat sementara (SQLSTATE / kode jaringan, tanpa data) bila `harga` = "SEMENTARA"; untuk log/alert. */
  readonly galat?: string;
  readonly ppnFaktor: Rasional | null;
}>;
