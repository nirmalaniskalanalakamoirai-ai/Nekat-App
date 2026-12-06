// Port penyimpanan grup (T-022a). Implementasi PostgreSQL di @nekat/db (`buatRepoGrup`).
// Semua mutasi = SATU transaksi dengan urutan kunci pembayaran.md §3.5 butir 5: grup (FOR UPDATE) →
// slot_kirim (FOR SHARE) → [stok SKU] → kunci advisory (akun × slot, U-03) → peserta (FOR UPDATE / insert)
// → akun (FOR SHARE). Transaksi yang mengubah slot mengunci grup-grup slot itu lebih dulu (urut id) atau
// tidak memegang kunci slot saat mengunci grup.
// Tidak ada HTTP keluar di dalam transaksi; harga dari snapshot katalog yang disiapkan pemanggil.
import type { BarisKeranjangGrup, SatuanPerId } from "./keranjang.js";
import type { KonfigurasiGrup } from "./tipe.js";

/** Tujuan kirim akun sesi; zona diturunkan server dari sini (group-order §8.1). Bentuk yang disimpan. */
export type TujuanKirim =
  | { readonly jenis: "ALAMAT"; readonly alamatId: string }
  | { readonly jenis: "DROP_POINT"; readonly dropPointId: string };

/**
 * Tujuan dari klien (T-024b, LG-01). Selain bentuk id, web boleh mengirim KODE drop point (dari
 * GET /api/zona). Kode dipetakan repo ke id HANYA di dalam zona grup/slot yang dituju; kode tak dikenal,
 * nonaktif, atau milik zona lain → TUJUAN_TIDAK_VALID (sama dengan id tidak sah). Repo menjalankan
 * semua cek yang tidak bergantung tujuan (slot, akun, S&K, keanggotaan) LEBIH DULU, supaya urutan galat
 * tidak membedakan kode zona grup dari kode zona lain. Sisa selisih yang diterima: lihat LG-07.
 * Tidak ada drop point bawaan: kode wajib dipilih pengguna.
 */
export type TujuanMasukan =
  TujuanKirim | { readonly jenis: "DROP_POINT_KODE"; readonly dropPointKode: string };

export interface GrupTersimpan {
  readonly id: string;
  readonly kode: string;
  readonly status: string;
  readonly tagihanDiterbitkanPada: Date | null;
  /** Snapshot `grup.min_akun` saat dibuat. */
  readonly minAkun: number;
  readonly gudangId: string;
  readonly zonaId: string;
}

export interface SlotTersimpan {
  readonly id: string;
  /** WIB, `YYYY-MM-DD`. */
  readonly tanggal: string;
  /** WIB, `HH:MM:SS`. */
  readonly mulai: string;
  readonly selesai: string;
  readonly cutOffPada: Date;
  readonly status: string;
}

export interface AnggotaTersimpan {
  readonly pesertaId: string;
  readonly peran: "HOST" | "ANGGOTA";
  /** Sudah disamarkan (tanpa nama lengkap/HP/alamat, K-32). */
  readonly samaran: string;
  readonly saya: boolean;
  readonly bergabungPada: Date;
}

export interface KeadaanAnggota {
  readonly jenis: "ANGGOTA";
  readonly grup: GrupTersimpan;
  readonly slot: SlotTersimpan;
  readonly saya: { readonly pesertaId: string; readonly peran: "HOST" | "ANGGOTA" };
  readonly anggota: readonly AnggotaTersimpan[];
  /**
   * INTERNAL: baris semua anggota hidup (akun tidak dibekukan) untuk hitung syarat. Memuat `akunId`
   * anggota lain → JANGAN dikirim ke klien (K-32).
   */
  readonly barisSemua: readonly BarisKeranjangGrup[];
  /** Baris milik akun sesi saja, urut waktu tambah. */
  readonly barisSaya: readonly { readonly satuanJualId: string; readonly qty: number }[];
}

export interface KeadaanBukanAnggota {
  readonly jenis: "BUKAN_ANGGOTA";
  readonly grup: GrupTersimpan;
  readonly slot: SlotTersimpan;
  readonly barisSemua: readonly BarisKeranjangGrup[];
}

export type KeadaanGrup = KeadaanAnggota | KeadaanBukanAnggota;

export interface HasilKeluar {
  /** K-33: host keluar → peran pindah ke anggota paling awal. */
  readonly hostDipindah: boolean;
  /** Host keluar tanpa anggota lain → grup BATAL (tanpa dana; belum ada tagihan). */
  readonly grupBatal: boolean;
}

export interface RepoGrup {
  konfigurasi(): Promise<KonfigurasiGrup>;
  /** Tanpa kunci; untuk memilih snapshot katalog gudang grup sebelum transaksi. */
  cariGrup(kode: string): Promise<{ readonly id: string; readonly gudangId: string } | null>;
  buatGrup(m: {
    readonly akunId: string;
    readonly slotKirimId: string;
    readonly tujuan: TujuanMasukan;
    readonly sekarang: Date;
    readonly konfig: KonfigurasiGrup;
  }): Promise<KeadaanAnggota>;
  gabung(m: {
    readonly akunId: string;
    readonly kode: string;
    readonly tujuan: TujuanMasukan;
    readonly sekarang: Date;
    readonly konfig: KonfigurasiGrup;
    readonly satuan: SatuanPerId;
  }): Promise<KeadaanAnggota>;
  /** PUT qty absolut (idempoten); `qty = 0` = hapus. */
  ubahItem(m: {
    readonly akunId: string;
    readonly kode: string;
    readonly satuanJualId: string;
    readonly qty: number;
    readonly sekarang: Date;
    readonly konfig: KonfigurasiGrup;
    readonly satuan: SatuanPerId;
  }): Promise<KeadaanAnggota>;
  keluar(m: {
    readonly akunId: string;
    readonly kode: string;
    readonly sekarang: Date;
    readonly konfig: KonfigurasiGrup;
    readonly satuan: SatuanPerId;
  }): Promise<HasilKeluar>;
  /** Tanpa kunci. `null` = kode tidak ada. */
  baca(m: { readonly akunId: string; readonly kode: string }): Promise<KeadaanGrup | null>;
}
