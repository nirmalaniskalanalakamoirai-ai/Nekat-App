// Tipe penyusunan tagihan grup (T-033b checkout backend). Spesifikasi: docs/spec/T-033b-checkout-tagihan.md,
// docs/flow/group-order.md B-05, docs/flow/pembayaran.md §4.1 I1/I2, §5.6, §9; keputusan K-15/P-08/P-19
// (snapshot harga saat tagihan terbit), K-17/K-37 (gabungan), K-22 (Siap + Terbitkan), K-23 (dasar
// total), K-25 (ongkir di tagihan, host → satu ongkir, sendiri → dibagi), K-26 (biaya admin per akun),
// G-04 (PPN dari konfigurasi), P-13/P-15/P-20 (promo T-032).
//
// TANPA angka bisnis: harga & modal dari engine harga (snapshot katalog yang sama dengan kartu, PG-6),
// biaya admin / minimum total / TTL / β dari konfigurasi (kosong = tidak ditagih / gagal tertutup).
import type { Rupiah } from "@nekat/shared";
import type { StatusSyaratGrup } from "../grup/tipe.js";
import type { SatuanPerId } from "../grup/keranjang.js";
import type { JenisHargaBaris, KonfigurasiHarga, LevelHarga, Rasional } from "../harga/tipe.js";
import type {
  AlasanGratisOngkir,
  AturanDiskon,
  AturanGratisOngkir,
  JalanKeluarGratisOngkir,
  KonfigurasiPromo,
  PeringatanPromo,
} from "../promo/tipe.js";

/** G-07/K-17: host memilih cara bayar saat tagihan terbit. */
export const CARA_BAYAR = ["SENDIRI", "HOST"] as const;
export type CaraBayar = (typeof CARA_BAYAR)[number];

export type CaraKirimCheckout = "ANTAR_RUMAH" | "DROP_POINT";

/** Satu peserta hidup (akun AKTIF) seperti dibaca server; klien tidak mengirim apa pun di sini. */
export interface PesertaCheckout {
  readonly pesertaId: string;
  readonly akunId: string;
  readonly peran: "HOST" | "ANGGOTA";
  readonly bergabungPada: Date;
  /** DS-03 (`levelDariJenisPelanggan`). null = jenis pelanggan tak dikenal → promo tidak diterapkan. */
  readonly levelAkun: LevelHarga | null;
  /** null = belum memilih (K-25: wajib dipilih sebelum terbit). */
  readonly caraKirim: CaraKirimCheckout | null;
  /** `alamat_id` / `drop_point_id` (ikut sidik: ongkir bergantung alamat). */
  readonly tujuanId: string | null;
  /** K-22: `keranjang.siap_pada IS NOT NULL`. */
  readonly siap: boolean;
  /** CK-03: pilihan "Pakai Poin NEKAT" anggota saat menekan Siap (mode SENDIRI). */
  readonly pakaiSaldo: boolean;
  /**
   * CK-11 (probe P11): total tagihan perkiraan yang DISETUJUI anggota saat menekan Siap. Saldo anggota hanya
   * didebit saat terbit bila total tagihannya ≤ nilai ini. null = belum siap / tidak bisa dihitung.
   */
  readonly totalDisetujuiRp: number | null;
  readonly baris: readonly { readonly satuanJualId: string; readonly qty: number }[];
}

export interface KonfigurasiCheckout {
  /** `grup.minimum_belanja_rp` (K-23). null = syarat total tidak terpenuhi (harga satuan, K-18). */
  readonly minTotalRp: Rupiah | null;
  /** `biaya_admin.per_akun_per_grup` (K-06/K-26). null = tidak ditagih (A-09). */
  readonly biayaAdminRp: Rupiah | null;
  /** Konfigurasi engine harga yang SAMA dengan katalog (φ PPN G-04, versi harga). */
  readonly harga: KonfigurasiHarga;
  /** β K-16 (kosong = promo tidak diterapkan, DS-06). */
  readonly promo: KonfigurasiPromo;
  /**
   * P-10 (B-05.3): data modal lebih tua dari batas ini (menit) → penerbitan ditahan ("stok sedang dicek").
   * null = tidak dicek (sumber `local`: modal manual tidak pernah basi, T-009 §6).
   */
  readonly batasUsiaModalMenit: number | null;
}

export interface PromoCheckout {
  readonly diskon: readonly AturanDiskon[];
  readonly gratisOngkir: readonly AturanGratisOngkir[];
  /** Reservasi hidup per akun → per aturan (pemeriksaan awal `maksPerAkun`; penegak akhir = DB). */
  readonly pemakaianAkun: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /**
   * Pasangan `${akunId}:${aturanId}` yang reservasinya GAGAL pada percobaan sebelumnya (T-032 §5a.2):
   * tagihan dihitung ulang tanpa aturan itu untuk akun itu.
   */
  readonly dikecualikan: ReadonlySet<string>;
}

export interface MasukanSusunTagihan {
  readonly grup: {
    readonly id: string;
    readonly zonaId: string;
    readonly minAkun: number;
    readonly hostAkunId: string;
  };
  /** Peserta hidup dengan akun AKTIF (akun dibekukan tidak dihitung, B-13.2). */
  readonly peserta: readonly PesertaCheckout[];
  /** Snapshot katalog gudang grup (INTERNAL: memuat modal). */
  readonly satuan: SatuanPerId;
  readonly konfig: KonfigurasiCheckout;
  readonly promo: PromoCheckout;
  /** Ongkir grup O-03 dari kalkulator T-031 (0 bila tidak ada peserta antar rumah berbarang). */
  readonly ongkirGrupRp: number;
  readonly sekarang: Date;
  /**
   * T-069 (K-11 / CO-01): grup gagal (< minAkun) yang dilanjutkan dengan HARGA SATUAN untuk anggota yang memilih
   * "lanjut harga satuan". `KURANG_AKUN` tidak dilempar dan harga grup tidak pernah berlaku. Hanya terbit otomatis.
   */
  readonly hargaSatuanPaksa?: boolean;
}

/** Snapshot satu baris BARANG (K-15). INTERNAL: memuat modal & versi kanonik — jangan ke klien. */
export interface BarisBarangRencana {
  /** Unik per peserta (= satuanJualId; satu baris keranjang per satuan). */
  readonly idBaris: string;
  readonly satuanJualId: string;
  readonly produkId: string;
  readonly skuId: string;
  readonly isiSatuanDasar: number;
  readonly namaSnapshot: string;
  readonly qty: number;
  readonly jenisHarga: JenisHargaBaris;
  /** Level sel yang dibayar: GRUP/GROSIR_MOQ → MITRA_GROSIR, SATUAN → SATUAN (dipakai cut-off). */
  readonly levelHarga: "SATUAN" | "MITRA_GROSIR";
  /** D: harga dibayar per satuan jual (termasuk PPN). */
  readonly hargaRp: Rupiah;
  /** Mi: modal snapshot per satuan jual. */
  readonly modalRp: Rupiah;
  readonly bebasPpn: boolean;
  /** φ baris (1/1 bila bebas PPN). */
  readonly phi: Rasional;
  /** D × q. */
  readonly nilaiRp: Rupiah;
  /** P: bagian diskon baris (K-21, setelah pagar PG-3). */
  readonly potonganRp: Rupiah;
  /** S: bagian subsidi gratis ongkir baris (P-20). */
  readonly subsidiOngkirRp: Rupiah;
  /** JSON kanonik versi harga (di-HMAC lapisan aplikasi sebelum disimpan). */
  readonly kanonikVersi: string;
}

/** G-04/K-28: rincian PPN. Angka rincian sub-rupiah menunggu konsultan pajak (CK-06). */
export type StatusPpn = "BEBAS_PPN" | "MENUNGGU_KONSULTAN";

export interface HasilGratisOngkirRencana {
  readonly status: "BERLAKU" | "TIDAK_BERLAKU" | "TIDAK_MEMENUHI_SYARAT";
  readonly aturanId: string | null;
  /** P-27: alasan untuk pembeli (tanpa angka modal). */
  readonly alasan: readonly AlasanGratisOngkir[];
  readonly jalanKeluar: readonly JalanKeluarGratisOngkir[];
}

/** Bagian satu peserta berbarang. Mode SENDIRI = isi satu tagihan; HOST = satu bagian tagihan gabungan. */
export interface RincianPeserta {
  readonly pesertaId: string;
  readonly akunId: string;
  readonly peran: "HOST" | "ANGGOTA";
  readonly caraKirim: CaraKirimCheckout;
  readonly baris: readonly BarisBarangRencana[];
  readonly subtotalBarangRp: Rupiah;
  readonly potonganRp: Rupiah;
  readonly biayaAdminRp: Rupiah;
  readonly ongkirRp: Rupiah;
  readonly subsidiOngkirRp: Rupiah;
  /** subtotal − potongan + biaya admin + ongkir − subsidi (CHECK `invoice_total_konsisten`). */
  readonly totalRp: Rupiah;
  readonly diskonAturanId: string | null;
  readonly gratisOngkir: HasilGratisOngkirRencana;
  readonly statusPpn: StatusPpn;
  /** Untuk log/antrean admin (PROMO_DIBATASI dsb.), tanpa angka modal. */
  readonly peringatanAdmin: readonly PeringatanPromo[];
}

export interface RingkasanUang {
  readonly subtotalBarangRp: Rupiah;
  readonly potonganRp: Rupiah;
  readonly biayaAdminRp: Rupiah;
  readonly ongkirRp: Rupiah;
  readonly subsidiOngkirRp: Rupiah;
  readonly totalRp: Rupiah;
}

export interface RencanaTagihan {
  readonly syarat: StatusSyaratGrup;
  /** K-18: GRUP bila syarat terpenuhi, selain itu SATUAN (baris MOQ tetap GROSIR_MOQ, P-05). */
  readonly jenisHargaGrup: "GRUP" | "SATUAN";
  /** Peserta berbarang, urut pesertaId. */
  readonly peserta: readonly RincianPeserta[];
  /** Peserta hidup tanpa barang (tidak ditagih; tetap AKTIF, dibatalkan cut-off). */
  readonly tanpaBarang: readonly string[];
  readonly ongkir: {
    readonly grupRp: Rupiah;
    /** Penerima sisa pembagian (K-44 / O-04, DIPUTUSKAN 24 Des 2026 sementara); null bila tidak ada peserta antar rumah. */
    readonly penerimaSisaPesertaId: string | null;
  };
  /** Σ semua peserta = isi tagihan gabungan (K-17/K-37). */
  readonly gabungan: RingkasanUang;
}

export type KodeGalatCheckout =
  | "BUKAN_HOST"
  | "GRUP_TUTUP"
  | "SLOT_DITUTUP"
  | "MELEWATI_BATAS_TERBIT"
  | "KONFIGURASI_BELUM_SIAP"
  | "KURANG_AKUN"
  | "ANGGOTA_BELUM_SIAP"
  | "TUJUAN_BELUM_DIPILIH"
  | "PRODUK_TIDAK_TAYANG"
  | "STOK_KURANG"
  | "STOK_SEDANG_DICEK"
  | "ONGKIR_TIDAK_TERSEDIA"
  | "NOMINAL_TIDAK_VALID"
  | "DI_BAWAH_MODAL"
  | "CHECKOUT_BERUBAH"
  | "TAGIHAN_SUDAH_TERBIT"
  | "SALDO_TIDAK_BISA_DIPAKAI"
  // T-051 pesanan individu.
  | "PESANAN_TIDAK_VALID"
  | "SLOT_TIDAK_TERSEDIA"
  | "KUNCI_DIPAKAI"
  | "COD_LUNAS_DENGAN_SALDO"
  // T-060 (CD-06): kapasitas slot kirim penuh.
  | "SLOT_PENUH"
  // T-071 (BS-04): barang tanpa berat tidak boleh masuk slot berkapasitas.
  | "BERAT_BELUM_DIISI"
  // T-078a (K2, MG-02): gudang pemenuhan / penerima zona nonaktif → tidak menerima pesanan baru.
  | "GUDANG_NONAKTIF";

export const PESAN_GALAT_CHECKOUT: Readonly<Record<KodeGalatCheckout, string>> = {
  BUKAN_HOST: "Hanya host yang bisa menerbitkan tagihan grup.",
  GRUP_TUTUP: "Grup ini sudah ditutup atau tagihannya sudah terbit.",
  SLOT_DITUTUP: "Jadwal kirim grup ini sudah ditutup.",
  MELEWATI_BATAS_TERBIT: "Batas waktu menerbitkan tagihan untuk jadwal kirim ini sudah lewat.",
  KONFIGURASI_BELUM_SIAP: "Checkout belum bisa dipakai. Coba lagi nanti.",
  KURANG_AKUN: "Belum cukup anggota yang menambah barang.",
  ANGGOTA_BELUM_SIAP: "Masih ada anggota yang belum menekan Siap.",
  TUJUAN_BELUM_DIPILIH: "Masih ada anggota yang belum memilih cara kirim.",
  PRODUK_TIDAK_TAYANG:
    "Ada barang di keranjang grup yang sedang tidak dijual. Minta anggota menghapusnya.",
  STOK_KURANG: "Stok beberapa barang tidak cukup. Sesuaikan keranjang lalu coba lagi.",
  STOK_SEDANG_DICEK: "Stok sedang dicek, coba lagi sebentar.",
  ONGKIR_TIDAK_TERSEDIA:
    "Ongkir antar ke rumah belum bisa dihitung. Anggota yang diantar bisa memilih ambil di drop point.",
  NOMINAL_TIDAK_VALID: "Pesanan terlalu besar untuk dihitung. Kurangi jumlah barang.",
  DI_BAWAH_MODAL: "Harga barang tidak bisa diproses saat ini. Hubungi admin NEKAT.",
  CHECKOUT_BERUBAH: "Isi grup baru saja berubah. Muat ulang lalu coba lagi.",
  TAGIHAN_SUDAH_TERBIT: "Tagihan grup ini sudah terbit.",
  SALDO_TIDAK_BISA_DIPAKAI: "Poin NEKAT tidak bisa dipakai untuk akun ini.",
  PESANAN_TIDAK_VALID: "Isi pesanan tidak valid. Periksa barang dan jumlahnya.",
  SLOT_TIDAK_TERSEDIA: "Jadwal kirim ini tidak tersedia untuk alamat tujuanmu. Pilih jadwal lain.",
  KUNCI_DIPAKAI: "Permintaan ini sudah dipakai untuk pesanan lain. Muat ulang lalu coba lagi.",
  COD_LUNAS_DENGAN_SALDO:
    "Saldo NEKAT-mu cukup untuk membayar penuh. Pilih bayar online atau pakai saldo, bukan bayar di tempat.",
  SLOT_PENUH:
    "Jadwal kirim grup ini sudah penuh. Minta admin NEKAT memindahkan grup ke jadwal lain, atau kurangi barang.",
  BERAT_BELUM_DIISI:
    "Berat beberapa barang belum tercatat, jadi belum bisa dikirim di jadwal kirim ini (muatannya dibatasi). Hapus barang itu dari keranjang atau minta admin NEKAT melengkapi beratnya.",
  GUDANG_NONAKTIF: "Gudang untuk pesanan ini sedang tidak menerima pesanan baru.",
};

/** Galat use case checkout. `rincian` aman ditampilkan (id satuan jual / jumlah, tanpa data akun lain). */
export class GalatCheckout extends Error {
  constructor(
    readonly kode: KodeGalatCheckout,
    readonly rincian: {
      readonly satuanJualIds?: readonly string[];
      readonly jumlah?: number;
      readonly kodeOngkir?: string;
      /** CHECKOUT_BERUBAH karena total berbeda dari yang dilihat/disetujui: total hitungan server terbaru. */
      readonly totalTerbaruRp?: number;
    } = {},
  ) {
    super(PESAN_GALAT_CHECKOUT[kode]);
    this.name = "GalatCheckout";
  }
}

export type HasilSusunTagihan =
  | { readonly ok: true; readonly rencana: RencanaTagihan }
  | { readonly ok: false; readonly galat: GalatCheckout };
