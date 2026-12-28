// Cut-off grup (T-023, job J-05). Fungsi murni: evaluasi status grup saat cut-off, alokasi stok FIFO,
// harga final & kredit (selisih + refund) dengan aritmetika BigInt. Tanpa I/O, tanpa jam sistem.
//
// Sumber wajib: docs/flow/group-order.md §3 (G3/G4/G5/G6/G9), §4 (A6–A8), §6 (prosedur job), B-09;
// docs/spec/engine-harga.md §4 (PG-1, PG-4, PG-7, PG-8, ≥ₚ), §5.4–§5.5 (rumus); docs/flow/pembayaran.md
// §8 (refund & selisih → saldo); docs/spec/T-010-notifikasi-job.md J-05 (WA 07/07b/11, 08/08b, 09);
// keputusan K-09/K-12/K-14/K-15/K-22/K-23/K-24, P-19/P-23, F-02, F-09, G-01, K-11, K-26, K-29.
//
// Prinsip (CLAUDE.md + spes T-022a §1):
// - Semua keputusan dihitung dari BARIS yang dibaca DI DALAM kunci (repo), bukan dari kolom cache grup
//   (`total_belanja_rp` bisa jenuh). Semua penjumlahan uang memakai BigInt; hasil di luar batas
//   bilangan bulat aman → DITAHAN `DATA_TIDAK_KONSISTEN` (gagal tertutup, tidak pernah dipotong diam-diam).
// - Harga final tidak pernah naik (P-19, PG-7: F ≤ D) dan tidak pernah di bawah modal (PG-1: F >ₚ Mc;
//   PG-4/PG-8: nilai bersih ≥ₚ modal). Pagar gagal → DITAHAN (P-09, P-26), bukan menjual di bawah modal.
// - Kredit dibatasi agar nilai bersih ≥ modal (P-23); bagian yang ditahan dilaporkan (`ditahanPagarRp`).
// - Tidak ada angka harga/margin/minimum di sini: semua nilai datang dari data (snapshot tagihan, harga
//   cut-off dari engine harga) dan konfigurasi.
import type { Rasional } from "../harga/tipe.js";

const MAKS_AMAN = BigInt(Number.MAX_SAFE_INTEGER);

/** Alasan grup DITAHAN di cut-off (`grup.alasan_status`). */
export const ALASAN_DITAHAN_CUTOFF = [
  /**
   * Peserta lunas / pembayar tidak AKTIF saat cut-off. SEJAK T-070 (CO-05, DIPUTUSKAN 2026-12-24 sementara) cut-off
   * TIDAK lagi menahan seluruh grup karena ini: harga dikunci per peserta, kredit peserta berakun tidak aktif
   * ditahan (`dana_ditahan`). Kode tetap dikenal untuk grup lama yang sudah DITAHAN dengan alasan ini (G7/G8).
   */
  "AKUN_TIDAK_AKTIF",
  /** InventorySource gagal/konflik setelah retry (H14, M-03). */
  "STOK_TIDAK_TERKONFIRMASI",
  /** Modal/harga cut-off tidak tersedia atau kedaluwarsa (P-10, M-08). */
  "HARGA_TIDAK_TERSEDIA",
  /** Produk kena PPN tetapi faktor PPN belum dikonfigurasi (G-04, K-46). */
  "PPN_BELUM_DIKONFIGURASI",
  /** PG-1/PG-4 gagal: modal cut-off melewati harga dibayar / nilai bersih < modal (P-09, P-26). */
  "DI_BAWAH_MODAL",
  /** Data tagihan tidak konsisten (status, jumlah per invoice, angka di luar batas aman). */
  "DATA_TIDAK_KONSISTEN",
] as const;
export type AlasanDitahanCutoff = (typeof ALASAN_DITAHAN_CUTOFF)[number];

/** Alasan grup BATAL di cut-off (`grup.alasan_status`). */
export type AlasanBatalCutoff = "TAGIHAN_TIDAK_TERBIT" | "KURANG_AKUN_LUNAS";

// ---- Masukan (dibaca repo DI DALAM kunci) ----

export interface InvoiceCutoff {
  readonly id: string;
  /** `invoice.status` mentah. */
  readonly status: string;
  readonly pembayarAkunId: string;
  readonly totalRp: number;
  /** `paid_at` Xendit / waktu debit saldo (F-11). Dasar FIFO alokasi (F-09). */
  readonly lunasPada: Date | null;
  /** Σ REFUND + REFUND_ONGKIR + SELISIH_HARGA yang SUDAH ada di ledger untuk invoice ini. */
  readonly sudahKembaliRp: number;
}

export interface PesertaCutoff {
  readonly id: string;
  readonly akunId: string;
  /** `peserta_grup.status` mentah. */
  readonly status: string;
  /** Invoice aktif peserta (`invoice_peserta.aktif`); null = tidak ditagih. */
  readonly invoiceId: string | null;
  readonly caraKirim: string | null;
  readonly dropPointId: string | null;
  /** Punya barang di keranjang grup (penerima WA grup batal tanpa tagihan). */
  readonly berbarang: boolean;
}

export interface BarisCutoff {
  readonly id: string;
  readonly invoiceId: string;
  readonly pesertaId: string;
  /** `baris_invoice.jenis` mentah (BARANG, BIAYA_ADMIN, ONGKIR, SUBSIDI_ONGKIR, DISKON, …). */
  readonly jenis: string;
  readonly satuanJualId: string | null;
  readonly skuId: string | null;
  readonly isiSatuanDasar: number | null;
  readonly qty: number;
  readonly levelHarga: string | null;
  /** D: harga dibayar per satuan jual (snapshot tagihan, K-15). */
  readonly hargaDibayarRp: number | null;
  /** P: alokasi diskon total ke baris (K-21). */
  readonly potonganBarisRp: number;
  /** S: alokasi subsidi ongkir ke baris (P-20). */
  readonly subsidiOngkirBarisRp: number;
  readonly bebasPpn: boolean | null;
  /** Nilai baris (negatif untuk DISKON/SUBSIDI_ONGKIR). */
  readonly nilaiRp: number;
  readonly dibatalkan: boolean;
}

export interface DataGrupCutoff {
  readonly grupId: string;
  readonly status: string;
  readonly minAkun: number;
  /**
   * T-069 (K-11 / CO-01): grup gagal yang dilanjutkan dengan harga satuan untuk anggota "lanjut harga satuan".
   * G4 (akun lunas < minAkun) tidak berlaku; grup hanya batal bila TIDAK ada akun lunas. Harga final tetap
   * level SATUAN (level baris tagihan), F = min(D, harga cut-off) tidak pernah naik.
   */
  readonly lanjutSatuan?: boolean;
  readonly tagihanDiterbitkan: boolean;
  readonly invoice: readonly InvoiceCutoff[];
  /** SEMUA peserta grup (termasuk status akhir). */
  readonly peserta: readonly PesertaCutoff[];
  /** Semua baris invoice grup (semua jenis, termasuk yang dibatalkan). */
  readonly baris: readonly BarisCutoff[];
  /** Akun berstatus AKTIF di antara akun peserta & pembayar (dibaca di bawah `akun` FOR SHARE). */
  readonly akunAktif: ReadonlySet<string>;
}

/** Harga cut-off satu satuan jual dari engine harga dengan modal terkini (engine-harga §5.4). */
export interface HargaCutoffSatuan {
  /** Mc: modal terkini (data ≤ batas umur, P-10). null = tidak tersedia / tidak tayang. */
  readonly modalRp: number | null;
  /** Harga sel VALID per level (`SATUAN`, `MITRA_GROSIR`, …); null/absen = sel tidak valid. */
  readonly hargaPerLevel: Readonly<Partial<Record<string, number | null>>>;
}

/**
 * Data luar (diambil DI LUAR transaksi). `null` pada `stok`/`harga` = sumber gagal setelah retry
 * → DITAHAN. Peta yang tidak memuat SKU/satuan yang dibutuhkan = permintaan tidak lengkap → evaluasi
 * meminta data lagi (bukan DITAHAN).
 */
export interface EksternalCutoff {
  /** Stok tersedia untuk grup ini per `skuId` (satuan dasar, sudah dikurangi klaim grup lain). */
  readonly stok: ReadonlyMap<string, number> | null;
  /** Per `satuanJualId`; WAJIB berisi entri untuk setiap satuan yang diminta (tidak tayang = modal null). */
  readonly harga: ReadonlyMap<string, HargaCutoffSatuan> | null;
  /** φ PPN konfigurasi (G-04). null = belum dikonfigurasi. */
  readonly ppnFaktor: Rasional | null;
}

// ---- Keluaran ----

export interface KebutuhanStok {
  readonly skuId: string;
  /** Σ qty × isi (satuan dasar) baris BARANG peserta lunas. */
  readonly qtySatuanDasar: number;
}

export interface RefundGrupBatal {
  readonly pesertaId: string;
  readonly akunId: string;
  readonly invoiceId: string;
  readonly pembayarAkunId: string;
  /** Seluruh dana yang dibayar untuk peserta ini (barang, biaya admin K-26, ongkir K-25), > 0. */
  readonly jumlahRp: number;
}

export type TemplateWaCutoff =
  | "grup_batal_dana"
  | "grup_batal"
  | "grup_ditahan"
  | "grup_dikunci"
  | "grup_dikunci_poin"
  | "alokasi_parsial";

/** Satu WA per akun per grup per peristiwa (kunci `wa:{kunci}:grup:{grup_id}:{akun_id}`). */
export interface PesanCutoff {
  readonly akunId: string;
  readonly template: TemplateWaCutoff;
  /** Poin/Rupiah untuk penerima (07b/11/08); 0 bila tidak relevan. */
  readonly nominalRp: number;
}

export interface BarisFinal {
  readonly id: string;
  readonly pesertaId: string;
  readonly invoiceId: string;
  readonly skuId: string;
  readonly qtyPesan: number;
  /** a (F-09, unit utuh). */
  readonly qtyTeralokasi: number;
  /** Mc; null hanya bila a = 0 dan harga cut-off tidak tersedia (tidak dibutuhkan). */
  readonly modalCutoffRp: number | null;
  /** F = min(D, H_c); null bila a = 0. */
  readonly hargaFinalRp: number | null;
  /** T' (kewajiban barang bersih setelah kredit dibatasi, P-23); null bila Mc tidak diketahui. */
  readonly nilaiBersihFinalRp: number | null;
  /** Bagian kredit dari penurunan harga untuk unit teralokasi (masuk entri `selisih:` peserta). */
  readonly selisihRp: number;
  /** Nilai bersih unit tidak teralokasi (entri `refund:{baris}:ALOKASI:…`). */
  readonly refundAlokasiRp: number;
  /** T' − T: kredit yang ditahan pagar modal (P-23, "biaya admin (penyesuaian pagar modal)"). */
  readonly ditahanPagarRp: number;
  /** Harga cut-off tidak valid → F = D (engine-harga §5.4: peringatan admin). */
  readonly hargaCutoffTidakValid: boolean;
}

export interface PesertaFinal {
  readonly id: string;
  readonly akunId: string;
  readonly invoiceId: string;
  readonly pembayarAkunId: string;
  /** Akun peserta atau pembayar tidak AKTIF (DIBEKUKAN/DIHAPUS) saat cut-off (CO-05, F-10, L-02). */
  readonly akunTidakAktif: boolean;
  /**
   * CO-05: akun tidak aktif DAN ada kredit → SEMUA kredit cut-off peserta ini ditahan (tanpa entri ledger), dicatat
   * per sumber (`kredit_tertahan`) + tinjauan DANA_DITAHAN. Barang yang teralokasi tetap dikirim (F-10 default).
   */
  readonly danaDitahan: boolean;
  /** Σ kredit yang ditahan (= selisih + refund alokasi + refund ongkir + biaya admin A8) bila `danaDitahan`. */
  readonly kreditTertahanRp: number;
  /** Σ selisih baris → satu entri `selisih:{grup_id}:{peserta_id}` (0 = tanpa entri). */
  readonly selisihRp: number;
  /** Σ refund alokasi baris (entri per baris). */
  readonly refundAlokasiRp: number;
  /** A8 (semua baris a = 0): ongkir bersih peserta dikembalikan (`refund_ongkir:`), 0 bila tidak ada. */
  readonly refundOngkirRp: number;
  /**
   * A8: biaya admin peserta (BIAYA_ADMIN + BIAYA_ADMIN_PAGAR) yang ikut dikembalikan (CO-04, DIPUTUSKAN
   * 2026-12-24 sementara; kunci `refund:{peserta}:BIAYA_ADMIN_A8:{grup}`). 0 bila bukan A8.
   */
  readonly refundBiayaAdminRp: number;
  /** A8 dengan dana ditahan → DANA_DITAHAN (dilepas admin → DIREFUND, F-10/A11). */
  readonly statusBaru: "TERKUNCI" | "DIREFUND" | "DANA_DITAHAN";
  readonly adaTakTeralokasi: boolean;
}

export interface BarisPicking {
  readonly pesertaId: string;
  readonly skuId: string;
  /** Satuan dasar (IG-04). */
  readonly qty: number;
  readonly caraKirim: string | null;
  readonly dropPointId: string | null;
}

/** Alasan penanggungan ongkir yang dicatat cut-off (ongkir-slot §2.1, O-13, PK-14). */
export type AlasanPenanggunganCutoff = "PESERTA_DIKELUARKAN" | "ALOKASI_PARSIAL" | "GRATIS_ONGKIR";

/**
 * Ongkir yang ditanggung NEKAT untuk grup yang harganya dikunci (O-13: TIDAK menahan grup; dicatat untuk laporan
 * harian LH-03). Satu baris per (alasan, peserta); kunci `tanggung:{grup_id}:{alasan}:{peserta_id}`.
 * - PESERTA_DIKELUARKAN: bagian ongkir (baris ONGKIR bruto) peserta yang tagihannya tidak lunas (K-12) — tidak
 *   dibebankan ke anggota lain (P-19).
 * - ALOKASI_PARSIAL: A8 (semua barang peserta tidak teralokasi) → bagian ongkirnya (bruto) tidak terpakai/kembali.
 * - GRATIS_ONGKIR: subsidi gratis ongkir (P-20) peserta yang barangnya dikirim.
 */
export interface PenanggunganOngkirCutoff {
  readonly alasan: AlasanPenanggunganCutoff;
  readonly pesertaId: string;
  readonly nilaiRp: number;
}

/** `tanggung:{grup_id}:{alasan}:{peserta_id atau -}` (ongkir-slot §2.1). */
export function kunciPenanggunganOngkir(
  grupId: string,
  alasan: string,
  pesertaId: string | null,
): string {
  return `tanggung:${uuid(grupId)}:${alasan}:${pesertaId === null ? "-" : uuid(pesertaId)}`;
}

export interface HasilKunciHarga {
  readonly akunLunas: number;
  /** Σ D × q baris BARANG peserta lunas (K-23 dasar; BigInt, laporan saja — K-24). */
  readonly totalLunasRp: bigint;
  readonly baris: readonly BarisFinal[];
  readonly peserta: readonly PesertaFinal[];
  readonly picking: readonly BarisPicking[];
  readonly pesan: readonly PesanCutoff[];
  /** Σ unit teralokasi > 0 → outbox `picking:{grup_id}` (G12). */
  readonly totalTeralokasi: number;
  /** O-13/PK-14: penanggungan ongkir NEKAT (nilai > 0 saja), urut (alasan, peserta). */
  readonly penanggunganOngkir: readonly PenanggunganOngkirCutoff[];
}

export type KeputusanCutoff =
  /** Status grup bukan tahap yang ditangani cut-off (sudah diproses / akhir). */
  | { readonly jenis: "DILEWATI"; readonly status: string }
  /** Masih ada tagihan DITERBITKAN / peserta MENUNGGU_BAYAR: tunggu J-01 (T-010 J-05). */
  | { readonly jenis: "MENUNGGU_TAGIHAN" }
  /** Data luar (stok/harga) belum diambil atau tidak mencakup kebutuhan: ambil lalu evaluasi ulang. */
  | {
      readonly jenis: "BUTUH_EKSTERNAL";
      readonly kebutuhanStok: readonly KebutuhanStok[];
      readonly satuanJualIds: readonly string[];
    }
  /** G9: grup belum menerbitkan tagihan saat cut-off → BATAL tanpa dana (K-11 default, K-39). */
  | {
      readonly jenis: "BATAL_TANPA_TAGIHAN";
      readonly pesertaDibatalkan: readonly string[];
      readonly pesan: readonly PesanCutoff[];
    }
  /** G4: akun lunas < minAkun → BATAL + REFUND seluruh dana ke pembayar (K-12, K-26, F-29). */
  | {
      readonly jenis: "BATAL_KURANG_AKUN_LUNAS";
      readonly akunLunas: number;
      readonly refund: readonly RefundGrupBatal[];
      /** Peserta hidup non-lunas (tanpa dana) → BATAL. */
      readonly pesertaDibatalkan: readonly string[];
      readonly pesanTanpaDana: readonly PesanCutoff[];
    }
  /** G6: tidak ada kredit/refund/picking; admin memutuskan. */
  | {
      readonly jenis: "DITAHAN";
      readonly alasan: AlasanDitahanCutoff;
      readonly pesan: readonly PesanCutoff[];
    }
  /** G5: harga final dikunci. */
  | { readonly jenis: "KUNCI_HARGA"; readonly hasil: HasilKunciHarga };

// ---- Status ----

/** Tahap pengumpulan: tagihan belum terbit (K-22). */
const STATUS_PENGUMPULAN: readonly string[] = ["DIBUKA", "AKTIF"];
/** Status grup yang ditangani cut-off. */
export const STATUS_GRUP_CUTOFF: readonly string[] = [...STATUS_PENGUMPULAN, "TAGIHAN_TERBIT"];
/** Status grup yang membuat slot belum boleh ditutup. */
export const STATUS_GRUP_BELUM_SELESAI_CUTOFF: readonly string[] = [
  ...STATUS_GRUP_CUTOFF,
  "CUT_OFF",
];
/** Peserta yang tidak lagi hidup (sama dengan `STATUS_PESERTA_NONAKTIF` skema). */
const STATUS_PESERTA_NONAKTIF: readonly string[] = ["DIKELUARKAN", "BATAL", "DIREFUND"];
/** Invoice berstatus akhir tanpa lunas (dana sudah/akan kembali lewat SALDO_BALIK, J-01). */
const STATUS_INVOICE_AKHIR_TANPA_LUNAS: readonly string[] = [
  "KEDALUWARSA",
  "DIBATALKAN",
  "DIGANTI",
];
/** Status peserta yang sah di tahap TAGIHAN_TERBIT setelah semua tagihan final. */
const STATUS_PESERTA_SAH_SETELAH_TAGIHAN: readonly string[] = [
  "AKTIF",
  "LUNAS",
  "DANA_DITAHAN",
  ...STATUS_PESERTA_NONAKTIF,
];

// ---- Aritmetika ----

class GalatAngka extends Error {}

const big = (n: number): bigint => {
  if (!Number.isSafeInteger(n)) throw new GalatAngka("bukan bilangan bulat aman");
  return BigInt(n);
};

function keAman(b: bigint): number {
  if (b < 0n || b > MAKS_AMAN) throw new GalatAngka("di luar batas aman");
  return Number(b);
}

/** φ sah: bilangan bulat aman positif, φ ≥ 1 (harga tampil termasuk PPN). */
function faktorSah(f: Rasional | null): { pemb: bigint; pen: bigint } | null {
  if (
    f === null ||
    !Number.isSafeInteger(f.pembilang) ||
    !Number.isSafeInteger(f.penyebut) ||
    f.penyebut <= 0 ||
    f.pembilang < f.penyebut
  ) {
    return null;
  }
  return { pemb: BigInt(f.pembilang), pen: BigInt(f.penyebut) };
}

const SATU = { pemb: 1n, pen: 1n };

// ---- Kunci idempotensi & identitas ----

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuid(nilai: string): string {
  const v = nilai.toLowerCase();
  if (!POLA_UUID.test(v)) throw new Error("ID harus UUID");
  return v;
}

/** `cutoff:{slot_id}` — kunci `job_run` DAN `jobCutoffId` ledger (identitas stabil, pembayaran.md §8.2). */
export function kunciJobCutoff(slotId: string): string {
  return `cutoff:${uuid(slotId)}`;
}

/**
 * Kunci WA grup (T-010 §2.1): `wa:{kunci}:grup:{grup_id}:{akun_id}`. 07/07b/11 berbagi `grup_dikunci`,
 * 08/08b berbagi `grup_batal` → mustahil dua pesan untuk satu akun & peristiwa.
 */
export function kunciWaCutoff(template: TemplateWaCutoff, grupId: string, akunId: string): string {
  const kunci =
    template === "grup_batal_dana" || template === "grup_batal"
      ? "grup_batal"
      : template === "grup_ditahan"
        ? "grup_ditahan"
        : "grup_dikunci";
  return `wa:${kunci}:grup:${uuid(grupId)}:${uuid(akunId)}`;
}

/** `picking:{grup_id}:v1` (T-009 §5). Satu permintaan picking per grup per cut-off. */
export function kunciPickingCutoff(grupId: string): string {
  return `picking:${uuid(grupId)}:v1`;
}

/** Batas jumlah SKU berbeda per grup yang bisa dikodekan di versi kunci konfirmasi. */
export const MAKS_SKU_KONFIRMASI = 999;
/** Putaran (menit sejak cut-off) maksimum yang muat di versi kunci (regex T-009 `v[1-9]\d{0,8}`). */
const MAKS_PUTARAN_KONFIRMASI = 999_999;

/**
 * Putaran konfirmasi stok = menit sejak cut-off. Satu putaran J-05 (cron tiap menit) memakai kunci yang
 * sama (dua worker serentak → satu konfirmasi), putaran berikutnya memakai kunci BARU sehingga stok
 * dikonfirmasi ulang — hasil lama yang tersimpan di penyimpan idempotensi tidak pernah dipakai ulang
 * setelah stok/klaim grup lain berubah (audit T-023 butir 4, skenario A/B).
 */
export function putaranKonfirmasi(cutOffPada: Date, sekarang: Date): number {
  const m = Math.floor((sekarang.getTime() - cutOffPada.getTime()) / 60_000);
  return Math.min(Math.max(m, 0), MAKS_PUTARAN_KONFIRMASI);
}

/**
 * `konfirmasi:{grup_id}:v{n}` per SKU (kontrak T-009 hanya satu segmen grup, CO-07):
 * n = putaran × 1000 + urutan SKU terurut (mulai 1).
 */
export function kunciKonfirmasiStokCutoff(
  grupId: string,
  kebutuhan: readonly KebutuhanStok[],
  skuId: string,
  putaran = 0,
): string {
  const urut = [...new Set(kebutuhan.map((k) => k.skuId))].sort();
  const i = urut.indexOf(skuId);
  if (i < 0 || i >= MAKS_SKU_KONFIRMASI) throw new Error("SKU tidak ada / melebihi batas kunci");
  if (!Number.isSafeInteger(putaran) || putaran < 0 || putaran > MAKS_PUTARAN_KONFIRMASI) {
    throw new Error("Putaran konfirmasi tidak valid");
  }
  return `konfirmasi:${uuid(grupId)}:v${String(putaran * 1000 + i + 1)}`;
}

// ---- Evaluasi ----

function pesertaHidup(p: PesertaCutoff): boolean {
  return !STATUS_PESERTA_NONAKTIF.includes(p.status);
}

function urutId<T extends { readonly id: string }>(xs: readonly T[]): T[] {
  return [...xs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function unik(xs: readonly string[]): string[] {
  return [...new Set(xs)].sort();
}

/**
 * Evaluasi satu grup saat cut-off dari data yang dibaca DI DALAM kunci.
 * `eksternal` undefined = belum ada data luar (pemanggil pertama, di luar transaksi).
 */
export function evaluasiCutoff(d: DataGrupCutoff, eksternal?: EksternalCutoff): KeputusanCutoff {
  try {
    return evaluasi(d, eksternal);
  } catch (e) {
    if (e instanceof GalatAngka) return ditahan(d, "DATA_TIDAK_KONSISTEN", []);
    throw e;
  }
}

function ditahan(
  d: DataGrupCutoff,
  alasan: AlasanDitahanCutoff,
  lunas: readonly PesertaCutoff[],
): KeputusanCutoff {
  // WA-09 ke anggota lunas & pembayarnya (T-010 §2.1).
  const inv = new Map(d.invoice.map((i) => [i.id, i]));
  const akun = new Set<string>();
  for (const p of lunas) {
    akun.add(p.akunId);
    const pembayar = p.invoiceId ? inv.get(p.invoiceId)?.pembayarAkunId : undefined;
    if (pembayar) akun.add(pembayar);
  }
  return {
    jenis: "DITAHAN",
    alasan,
    pesan: unik([...akun]).map((akunId) => ({ akunId, template: "grup_ditahan", nominalRp: 0 })),
  };
}

function evaluasi(d: DataGrupCutoff, eksternal?: EksternalCutoff): KeputusanCutoff {
  if (STATUS_PENGUMPULAN.includes(d.status) && !d.tagihanDiterbitkan) {
    // G9 (K-11 default "dibatalkan", K-39): pilihan "lanjut harga satuan" hanya bisa sebelum batas
    // terbit (perlu tagihan baru, A-04) — setelah cut-off tidak ada tagihan yang boleh terbit (CO-01).
    const hidup = urutId(d.peserta.filter(pesertaHidup));
    return {
      jenis: "BATAL_TANPA_TAGIHAN",
      pesertaDibatalkan: hidup.map((p) => p.id),
      pesan: unik(hidup.filter((p) => p.berbarang).map((p) => p.akunId)).map((akunId) => ({
        akunId,
        template: "grup_batal",
        nominalRp: 0,
      })),
    };
  }
  if (d.status !== "TAGIHAN_TERBIT" || !d.tagihanDiterbitkan) {
    return { jenis: "DILEWATI", status: d.status };
  }

  // Tunggu J-01: tagihan yang masih terbuka diselesaikan dulu (lunas / kedaluwarsa → DIKELUARKAN).
  if (d.invoice.some((i) => i.status === "DITERBITKAN")) return { jenis: "MENUNGGU_TAGIHAN" };
  if (d.peserta.some((p) => p.status === "MENUNGGU_BAYAR")) return { jenis: "MENUNGGU_TAGIHAN" };

  const inv = new Map(d.invoice.map((i) => [i.id, i]));
  for (const i of d.invoice) {
    if (i.status !== "LUNAS" && !STATUS_INVOICE_AKHIR_TANPA_LUNAS.includes(i.status)) {
      return ditahan(d, "DATA_TIDAK_KONSISTEN", []);
    }
    big(i.totalRp);
    big(i.sudahKembaliRp);
  }

  const lunas: PesertaCutoff[] = [];
  for (const p of urutId(d.peserta)) {
    if (!STATUS_PESERTA_SAH_SETELAH_TAGIHAN.includes(p.status)) {
      return ditahan(d, "DATA_TIDAK_KONSISTEN", []);
    }
    if (p.status !== "LUNAS") continue;
    const i = p.invoiceId ? inv.get(p.invoiceId) : undefined;
    if (i?.status !== "LUNAS" || i.lunasPada === null) {
      return ditahan(d, "DATA_TIDAK_KONSISTEN", []);
    }
    lunas.push(p);
  }

  // K-17/K-12: akun berbeda yang lunas, hanya akun AKTIF yang dihitung (B-13.2).
  const akunLunas = new Set(lunas.filter((p) => d.akunAktif.has(p.akunId)).map((p) => p.akunId))
    .size;
  if (akunLunas < (d.lanjutSatuan === true ? 1 : d.minAkun)) {
    return batalKurangAkunLunas(d, lunas, akunLunas);
  }

  // CO-05 (DIPUTUSKAN 2026-12-24 sementara): akun peserta lunas / pembayar tidak AKTIF TIDAK menahan grup. Harga
  // dikunci per peserta; kredit peserta itu ditahan (`danaDitahan`) dan barangnya tetap dikirim (F-10, B-13.3).
  return kunciHarga(d, lunas, akunLunas, eksternal);
}

// ---- G4: batal karena akun lunas < minAkun ----

function batalKurangAkunLunas(
  d: DataGrupCutoff,
  lunas: readonly PesertaCutoff[],
  akunLunas: number,
): KeputusanCutoff {
  const r = rencanaBatalBerdana(d, lunas);
  if (r === null) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
  return { jenis: "BATAL_KURANG_AKUN_LUNAS", akunLunas, ...r };
}

/** Rencana grup batal dengan dana (G4/G8): refund per peserta lunas + peserta tanpa dana. */
interface RencanaBatalBerdana {
  readonly refund: readonly RefundGrupBatal[];
  readonly pesertaDibatalkan: readonly string[];
  readonly pesanTanpaDana: readonly PesanCutoff[];
}

/**
 * Hitung refund grup batal (A6, K-26, K-45) dari baris yang dibaca di dalam kunci. `null` = data tidak
 * konsisten (Σ per invoice ≠ dana tersisa, invoice LUNAS tanpa pemilik, nilai negatif): pemanggil TIDAK
 * menebak pembagian. Dipakai G4 (cut-off/J-01) dan G8 (admin / batas tahan F-13, T-039): satu aturan uang.
 */
function rencanaBatalBerdana(
  d: DataGrupCutoff,
  lunas: readonly PesertaCutoff[],
): RencanaBatalBerdana | null {
  const inv = new Map(d.invoice.map((i) => [i.id, i]));
  // Dana per peserta = Σ nilai baris yang belum dibatalkan (barang, diskon, biaya admin K-26, ongkir
  // K-25, subsidi). Per invoice LUNAS: Σ peserta WAJIB = total − yang sudah kembali; selain itu data
  // tidak konsisten (mis. baris K-29 dengan potongan) → DITAHAN, bukan menebak pembagian.
  const invoiceAktif = new Map(lunas.map((p) => [p.id, p.invoiceId]));
  const perPeserta = new Map<string, bigint>();
  for (const b of d.baris) {
    // Hanya baris invoice AKTIF peserta (baris invoice DIGANTI sudah dibatalkan & disalin, K-17).
    if (b.dibatalkan || invoiceAktif.get(b.pesertaId) !== b.invoiceId) continue;
    perPeserta.set(b.pesertaId, (perPeserta.get(b.pesertaId) ?? 0n) + big(b.nilaiRp));
  }
  const perInvoice = new Map<string, bigint>();
  for (const p of lunas) {
    const id = p.invoiceId ?? "";
    perInvoice.set(id, (perInvoice.get(id) ?? 0n) + (perPeserta.get(p.id) ?? 0n));
  }
  for (const [id, jumlah] of perInvoice) {
    const i = inv.get(id);
    if (!i || jumlah !== big(i.totalRp) - big(i.sudahKembaliRp)) return null;
  }
  // Invoice LUNAS yang tidak punya peserta LUNAS = dana tanpa pemilik di grup ini → tidak menebak.
  // Kecuali invoice yang SEMUA pesertanya DANA_DITAHAN (B-13.2, TC-GO-48): dananya sudah ditahan untuk
  // keputusan admin (F-10, `kredit_tertahan_rp`), bukan dana tanpa pemilik.
  const pesertaPerInvoice = new Map<string, PesertaCutoff[]>();
  for (const p of d.peserta) {
    if (p.invoiceId === null) continue;
    pesertaPerInvoice.set(p.invoiceId, [...(pesertaPerInvoice.get(p.invoiceId) ?? []), p]);
  }
  for (const i of d.invoice) {
    const ps = pesertaPerInvoice.get(i.id) ?? [];
    if (ps.length > 0 && ps.every((p) => p.status === "DANA_DITAHAN")) continue;
    if (i.status === "LUNAS" && !perInvoice.has(i.id) && i.totalRp - i.sudahKembaliRp !== 0) {
      return null;
    }
  }

  const refund: RefundGrupBatal[] = [];
  for (const p of lunas) {
    const jumlah = perPeserta.get(p.id) ?? 0n;
    if (jumlah < 0n) return null;
    const i = inv.get(p.invoiceId ?? "");
    if (!i) return null;
    refund.push({
      pesertaId: p.id,
      akunId: p.akunId,
      invoiceId: i.id,
      pembayarAkunId: i.pembayarAkunId,
      jumlahRp: keAman(jumlah),
    });
  }
  const pembayar = new Set(refund.filter((r) => r.jumlahRp > 0).map((r) => r.pembayarAkunId));
  const pesertaBerbarang = new Set(
    d.baris.filter((b) => b.jenis === "BARANG").map((b) => b.pesertaId),
  );
  const tanpaDana = unik(
    d.peserta
      .filter((p) => (pesertaHidup(p) || p.status === "DIKELUARKAN") && !pembayar.has(p.akunId))
      .filter((p) => p.berbarang || pesertaBerbarang.has(p.id))
      .map((p) => p.akunId),
  );
  return {
    refund,
    pesertaDibatalkan: urutId(d.peserta.filter((p) => p.status === "AKTIF")).map((p) => p.id),
    pesanTanpaDana: tanpaDana.map((akunId) => ({ akunId, template: "grup_batal", nominalRp: 0 })),
  };
}

// ---- T-039: jalan keluar grup DITAHAN (G7 lepas tahanan, G8 batal oleh admin / batas tahan F-13) ----

/**
 * G7 (group-order §3): admin "Lanjutkan" → guard G5 dijalankan ULANG atas data terkoreksi (modal/stok/
 * akun terkini). Grup DITAHAN berada di tahap yang sama dengan TAGIHAN_TERBIT (keputusan cut-off
 * ditangguhkan), jadi aturannya PERSIS `evaluasiCutoff`; tidak ada override di bawah modal (TC-GO-27).
 * Pemanggil hanya menerapkan `KUNCI_HARGA`; hasil lain = grup tetap DITAHAN (T-039 §3.1).
 */
export function evaluasiLepasTahan(
  d: DataGrupCutoff,
  eksternal?: EksternalCutoff,
): KeputusanCutoff {
  if (d.status !== "DITAHAN") return { jenis: "DILEWATI", status: d.status };
  return evaluasiCutoff({ ...d, status: "TAGIHAN_TERBIT" }, eksternal);
}

/** Hasil rencana G8 (batal grup DITAHAN dengan dana kembali ke saldo pembayar). */
export type KeputusanBatalDitahan =
  | { readonly jenis: "DILEWATI"; readonly status: string }
  /** Data tagihan/ledger tidak konsisten: TIDAK ada uang yang bergerak, admin memeriksa. */
  | { readonly jenis: "DATA_TIDAK_KONSISTEN" }
  | ({ readonly jenis: "BATAL"; readonly akunLunas: number } & RencanaBatalBerdana);

/**
 * G8: grup DITAHAN → BATAL, semua peserta LUNAS → refund seluruh bagiannya ke pembayar (A6; ongkir &
 * biaya admin ikut kembali K-25/K-26, CG-14 "refund penuh termasuk ongkir"), peserta AKTIF → BATAL.
 * Aturan uang SAMA dengan G4 (`rencanaBatalBerdana`): kunci ledger `refund:{peserta}:GRUP_BATAL:{grup}`.
 */
export function evaluasiBatalDitahan(d: DataGrupCutoff): KeputusanBatalDitahan {
  if (d.status !== "DITAHAN") return { jenis: "DILEWATI", status: d.status };
  // DITAHAN hanya lahir dari tahap TAGIHAN_TERBIT; tanpa tagihan = data rusak (bukan "bukan DITAHAN").
  if (!d.tagihanDiterbitkan) return { jenis: "DATA_TIDAK_KONSISTEN" };
  try {
    // Grup DITAHAN hanya lahir setelah semua tagihan final (cut-off menunggu J-01); tagihan terbuka /
    // peserta MENUNGGU_BAYAR / status tak dikenal = data tidak konsisten.
    if (d.invoice.some((i) => i.status === "DITERBITKAN")) return { jenis: "DATA_TIDAK_KONSISTEN" };
    const inv = new Map(d.invoice.map((i) => [i.id, i]));
    for (const i of d.invoice) {
      if (i.status !== "LUNAS" && !STATUS_INVOICE_AKHIR_TANPA_LUNAS.includes(i.status)) {
        return { jenis: "DATA_TIDAK_KONSISTEN" };
      }
      big(i.totalRp);
      big(i.sudahKembaliRp);
    }
    const lunas: PesertaCutoff[] = [];
    for (const p of urutId(d.peserta)) {
      if (!STATUS_PESERTA_SAH_SETELAH_TAGIHAN.includes(p.status)) {
        return { jenis: "DATA_TIDAK_KONSISTEN" };
      }
      if (p.status !== "LUNAS") continue;
      const i = p.invoiceId ? inv.get(p.invoiceId) : undefined;
      if (i?.status !== "LUNAS" || i.lunasPada === null) return { jenis: "DATA_TIDAK_KONSISTEN" };
      lunas.push(p);
    }
    const r = rencanaBatalBerdana(d, lunas);
    if (r === null) return { jenis: "DATA_TIDAK_KONSISTEN" };
    const akunLunas = new Set(lunas.map((p) => p.akunId)).size;
    return { jenis: "BATAL", akunLunas, ...r };
  } catch (e) {
    if (e instanceof GalatAngka) return { jenis: "DATA_TIDAK_KONSISTEN" };
    throw e;
  }
}

// ---- G5: kunci harga ----

/** Baris BARANG milik peserta lunas yang belum dibatalkan, urut FIFO `lunas_pada` (F-09). */
function barisBarangFifo(d: DataGrupCutoff, lunas: readonly PesertaCutoff[]): BarisCutoff[] | null {
  const idLunas = new Set(lunas.map((p) => p.id));
  const waktu = new Map<string, number>();
  const inv = new Map(d.invoice.map((i) => [i.id, i]));
  for (const p of lunas) waktu.set(p.id, inv.get(p.invoiceId ?? "")?.lunasPada?.getTime() ?? 0);
  const hasil: BarisCutoff[] = [];
  for (const b of d.baris) {
    if (b.jenis !== "BARANG" || b.dibatalkan || !idLunas.has(b.pesertaId)) continue;
    const peserta = lunas.find((p) => p.id === b.pesertaId);
    if (
      b.invoiceId !== peserta?.invoiceId ||
      b.satuanJualId === null ||
      b.skuId === null ||
      b.isiSatuanDasar === null ||
      !Number.isSafeInteger(b.isiSatuanDasar) ||
      b.isiSatuanDasar <= 0 ||
      !Number.isSafeInteger(b.qty) ||
      b.qty <= 0 ||
      b.hargaDibayarRp === null ||
      b.levelHarga === null
    ) {
      return null;
    }
    hasil.push(b);
  }
  return hasil.sort((x, y) => {
    const w = (waktu.get(x.pesertaId) ?? 0) - (waktu.get(y.pesertaId) ?? 0);
    if (w !== 0) return w;
    if (x.pesertaId !== y.pesertaId) return x.pesertaId < y.pesertaId ? -1 : 1;
    return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  });
}

/** Kebutuhan stok per SKU (satuan dasar), terurut SKU. */
function kebutuhanStok(baris: readonly BarisCutoff[]): KebutuhanStok[] {
  const per = new Map<string, bigint>();
  for (const b of baris) {
    const sku = b.skuId ?? "";
    per.set(sku, (per.get(sku) ?? 0n) + big(b.qty) * big(b.isiSatuanDasar ?? 0));
  }
  return [...per.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([skuId, q]) => ({ skuId, qtySatuanDasar: keAman(q) }));
}

/**
 * Alokasi FIFO unit utuh (F-09, B-09): per SKU, baris diproses urut `lunas_pada` paling awal;
 * `a = min(q, ⌊sisa / isi⌋)`. Mengembalikan qty teralokasi per baris (satuan jual).
 */
export function alokasiFifo(
  baris: readonly Pick<BarisCutoff, "id" | "skuId" | "qty" | "isiSatuanDasar">[],
  stok: ReadonlyMap<string, number>,
): Map<string, number> {
  const sisa = new Map<string, bigint>();
  for (const [sku, n] of stok) sisa.set(sku, n > 0 && Number.isSafeInteger(n) ? BigInt(n) : 0n);
  const hasil = new Map<string, number>();
  for (const b of baris) {
    const sku = b.skuId ?? "";
    const isi = big(b.isiSatuanDasar ?? 0);
    const ada = sisa.get(sku) ?? 0n;
    const bisa = isi > 0n ? ada / isi : 0n;
    const a = bisa < big(b.qty) ? bisa : big(b.qty);
    sisa.set(sku, ada - a * isi);
    hasil.set(b.id, Number(a));
  }
  return hasil;
}

const bagiAtas = (x: bigint, y: bigint): bigint => (x + y - 1n) / y;

function kunciHarga(
  d: DataGrupCutoff,
  lunas: readonly PesertaCutoff[],
  akunLunas: number,
  eksternal: EksternalCutoff | undefined,
): KeputusanCutoff {
  const fifo = barisBarangFifo(d, lunas);
  if (fifo === null) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
  const kebutuhan = kebutuhanStok(fifo);
  const satuanIds = unik(fifo.map((b) => b.satuanJualId ?? ""));

  if (eksternal === undefined) {
    return { jenis: "BUTUH_EKSTERNAL", kebutuhanStok: kebutuhan, satuanJualIds: satuanIds };
  }
  if (eksternal.stok === null) return ditahan(d, "STOK_TIDAK_TERKONFIRMASI", lunas);
  const stok = eksternal.stok;
  if (kebutuhan.some((k) => !stok.has(k.skuId))) {
    return { jenis: "BUTUH_EKSTERNAL", kebutuhanStok: kebutuhan, satuanJualIds: satuanIds };
  }
  const alokasi = alokasiFifo(fifo, stok);

  // Harga cut-off hanya dibutuhkan baris dengan a > 0 (a = 0 tidak pernah DITAHAN, engine-harga §5.5).
  const butuhHarga = fifo.some((b) => (alokasi.get(b.id) ?? 0) > 0);
  if (butuhHarga && eksternal.harga === null) return ditahan(d, "HARGA_TIDAK_TERSEDIA", lunas);
  const harga = eksternal.harga ?? new Map<string, HargaCutoffSatuan>();
  if (eksternal.harga !== null && satuanIds.some((s) => !harga.has(s))) {
    return { jenis: "BUTUH_EKSTERNAL", kebutuhanStok: kebutuhan, satuanJualIds: satuanIds };
  }
  const ppn = faktorSah(eksternal.ppnFaktor);
  const inv = new Map(d.invoice.map((i) => [i.id, i]));

  const barisFinal: BarisFinal[] = [];
  for (const b of fifo) {
    const a = big(alokasi.get(b.id) ?? 0);
    const q = big(b.qty);
    const D = big(b.hargaDibayarRp ?? 0);
    const P = big(b.potonganBarisRp);
    const S = big(b.subsidiOngkirBarisRp);
    const B = D * q - P;
    if (P < 0n || S < 0n || B < 0n) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
    const h = harga.get(b.satuanJualId ?? "");
    const mc = h?.modalRp;
    const mcSah = mc !== null && mc !== undefined && Number.isSafeInteger(mc) && mc > 0;

    if (a === 0n) {
      // a = 0: F = null, T' = 0, K = B (refund stok penuh) — tidak pernah DITAHAN.
      barisFinal.push({
        id: b.id,
        pesertaId: b.pesertaId,
        invoiceId: b.invoiceId,
        skuId: b.skuId ?? "",
        qtyPesan: b.qty,
        qtyTeralokasi: 0,
        modalCutoffRp: mcSah ? mc : null,
        hargaFinalRp: null,
        nilaiBersihFinalRp: mcSah ? 0 : null,
        selisihRp: 0,
        refundAlokasiRp: keAman(B),
        ditahanPagarRp: 0,
        hargaCutoffTidakValid: false,
      });
      continue;
    }

    if (!mcSah) return ditahan(d, "HARGA_TIDAK_TERSEDIA", lunas);
    const Mc = big(mc);
    const phi = b.bebasPpn === true ? SATU : ppn;
    if (b.bebasPpn === null) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
    if (phi === null) return ditahan(d, "PPN_BELUM_DIKONFIGURASI", lunas);

    const hcMentah = h?.hargaPerLevel[b.levelHarga ?? ""];
    const hcSah =
      hcMentah !== null && hcMentah !== undefined && Number.isSafeInteger(hcMentah) && hcMentah > 0;
    // F = min(D, H_c): tidak pernah naik (PG-7, P-19). H_c tidak valid → F = D + peringatan.
    const F = hcSah && big(hcMentah) < D ? big(hcMentah) : D;
    // PG-1: F >ₚ Mc (margin 0 dilarang, P-16).
    if (!(F * phi.pen > Mc * phi.pemb)) return ditahan(d, "DI_BAWAH_MODAL", lunas);

    const Pa = (P * a) / q; // bagiBawah (engine-harga §3.6 DEFAULT)
    const Sa = S; // a > 0: subsidi baris tetap berlaku (CHECK baris_bersih_final_tidak_di_bawah_modal)
    // PG-4: (D × a − P_a − S_a) ≥ₚ Mc × a.
    if (!((D * a - Pa - Sa) * phi.pen >= Mc * a * phi.pemb)) {
      return ditahan(d, "DI_BAWAH_MODAL", lunas);
    }
    const T = F * a - Pa;
    // L = bilangan bulat terkecil dengan (L − S_a) ≥ₚ Mc × a (P-23, PG-8).
    const L = Sa + bagiAtas(Mc * a * phi.pemb, phi.pen);
    const Tp = T > L ? T : L;
    const dibayarTeralokasi = D * a - Pa;
    const selisih = dibayarTeralokasi - Tp;
    const refund = B - dibayarTeralokasi;
    if (selisih < 0n || refund < 0n) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
    barisFinal.push({
      id: b.id,
      pesertaId: b.pesertaId,
      invoiceId: b.invoiceId,
      skuId: b.skuId ?? "",
      qtyPesan: b.qty,
      qtyTeralokasi: Number(a),
      modalCutoffRp: keAman(Mc),
      hargaFinalRp: keAman(F),
      nilaiBersihFinalRp: keAman(Tp),
      selisihRp: keAman(selisih),
      refundAlokasiRp: keAman(refund),
      ditahanPagarRp: keAman(Tp - T),
      hargaCutoffTidakValid: !hcSah,
    });
  }

  // Per peserta: selisih (satu entri), refund alokasi (per baris), A8 (semua a = 0).
  const pesertaFinal: PesertaFinal[] = [];
  const penanggungan: PenanggunganOngkirCutoff[] = [];
  const perInvoiceKredit = new Map<string, bigint>();
  /** Σ nilai baris jenis tertentu milik peserta di invoice tertentu (tidak dibatalkan). */
  const jumlahJenis = (pesertaId: string, invoiceId: string, jenis: readonly string[]) => {
    let n = 0n;
    for (const b of d.baris) {
      if (b.pesertaId !== pesertaId || b.invoiceId !== invoiceId || b.dibatalkan) continue;
      if (jenis.includes(b.jenis)) n += big(b.nilaiRp);
    }
    return n;
  };
  for (const p of lunas) {
    const milik = barisFinal.filter((b) => b.pesertaId === p.id);
    const i = inv.get(p.invoiceId ?? "");
    if (!i) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
    const selisih = milik.reduce((s, b) => s + big(b.selisihRp), 0n);
    const refund = milik.reduce((s, b) => s + big(b.refundAlokasiRp), 0n);
    const teralokasi = milik.reduce((s, b) => s + b.qtyTeralokasi, 0);
    const a8 = milik.length > 0 && teralokasi === 0;
    let ongkir = 0n;
    let admin = 0n;
    if (a8) {
      for (const b of d.baris) {
        if (b.pesertaId !== p.id || b.dibatalkan || b.invoiceId !== i.id) continue;
        if (b.jenis === "ONGKIR" || b.jenis === "SUBSIDI_ONGKIR") ongkir += big(b.nilaiRp);
        if (b.jenis === "BIAYA_ADMIN" || b.jenis === "BIAYA_ADMIN_PAGAR") admin += big(b.nilaiRp);
      }
      if (ongkir < 0n || admin < 0n) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
    }
    const kreditTotal = selisih + refund + ongkir + admin;
    perInvoiceKredit.set(i.id, (perInvoiceKredit.get(i.id) ?? 0n) + kreditTotal);
    // CO-05 / L-02: akun peserta atau pembayar tidak AKTIF (dibaca di bawah `akun` FOR SHARE) → kredit ditahan.
    const akunTidakAktif = !d.akunAktif.has(p.akunId) || !d.akunAktif.has(i.pembayarAkunId);
    const danaDitahan = akunTidakAktif && kreditTotal > 0n;
    pesertaFinal.push({
      id: p.id,
      akunId: p.akunId,
      invoiceId: i.id,
      pembayarAkunId: i.pembayarAkunId,
      akunTidakAktif,
      danaDitahan,
      kreditTertahanRp: danaDitahan ? keAman(kreditTotal) : 0,
      selisihRp: keAman(selisih),
      refundAlokasiRp: keAman(refund),
      refundOngkirRp: keAman(ongkir),
      refundBiayaAdminRp: keAman(admin),
      statusBaru: a8 ? (danaDitahan ? "DANA_DITAHAN" : "DIREFUND") : "TERKUNCI",
      adaTakTeralokasi: milik.some((b) => b.qtyTeralokasi < b.qtyPesan),
    });
    // O-13/PK-14: penanggungan ongkir (bruto) — A8 → ALOKASI_PARSIAL; dikirim → subsidi GRATIS_ONGKIR.
    if (a8) {
      const bruto = jumlahJenis(p.id, i.id, ["ONGKIR"]);
      if (bruto > 0n) {
        penanggungan.push({ alasan: "ALOKASI_PARSIAL", pesertaId: p.id, nilaiRp: keAman(bruto) });
      }
    } else {
      const subsidi = -jumlahJenis(p.id, i.id, ["SUBSIDI_ONGKIR"]);
      if (subsidi < 0n) return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
      if (subsidi > 0n) {
        penanggungan.push({ alasan: "GRATIS_ONGKIR", pesertaId: p.id, nilaiRp: keAman(subsidi) });
      }
    }
  }
  // PESERTA_DIKELUARKAN (K-12, P-19): bagian ongkir peserta yang tagihannya berakhir tanpa lunas.
  for (const p of urutId(d.peserta)) {
    if (p.status !== "DIKELUARKAN" || p.invoiceId === null) continue;
    const i = inv.get(p.invoiceId);
    if (!i || i.status === "LUNAS" || i.status === "DIGANTI") continue;
    const bruto = jumlahJenis(p.id, i.id, ["ONGKIR"]);
    if (bruto > 0n) {
      penanggungan.push({ alasan: "PESERTA_DIKELUARKAN", pesertaId: p.id, nilaiRp: keAman(bruto) });
    }
  }
  penanggungan.sort((x, y) =>
    x.alasan !== y.alasan
      ? x.alasan < y.alasan
        ? -1
        : 1
      : x.pesertaId < y.pesertaId
        ? -1
        : x.pesertaId > y.pesertaId
          ? 1
          : 0,
  );
  // Pagar dana per invoice (sama dengan ledger T-021): Σ kredit + yang sudah kembali ≤ total.
  for (const [id, k] of perInvoiceKredit) {
    const i = inv.get(id);
    if (!i || k + big(i.sudahKembaliRp) > big(i.totalRp)) {
      return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
    }
  }

  // Picking: satuan dasar per (peserta, SKU), hanya unit teralokasi.
  const pickingPer = new Map<string, BarisPicking>();
  let totalTeralokasi = 0;
  for (const b of barisFinal) {
    if (b.qtyTeralokasi === 0) continue;
    totalTeralokasi += b.qtyTeralokasi;
    const asal = fifo.find((x) => x.id === b.id);
    const p = lunas.find((x) => x.id === b.pesertaId);
    // Cara kirim wajib dipilih sebelum tagihan terbit (K-25); tanpa itu picking tidak bisa dibuat.
    if (p?.caraKirim !== "ANTAR_RUMAH" && p?.caraKirim !== "DROP_POINT") {
      return ditahan(d, "DATA_TIDAK_KONSISTEN", lunas);
    }
    const qty = big(b.qtyTeralokasi) * big(asal?.isiSatuanDasar ?? 0);
    const k = `${b.pesertaId}|${b.skuId}`;
    const lama = pickingPer.get(k);
    pickingPer.set(k, {
      pesertaId: b.pesertaId,
      skuId: b.skuId,
      qty: keAman(big(lama?.qty ?? 0) + qty),
      caraKirim: p.caraKirim,
      dropPointId: p.dropPointId,
    });
  }
  const picking = [...pickingPer.values()].sort((x, y) =>
    x.pesertaId !== y.pesertaId
      ? x.pesertaId < y.pesertaId
        ? -1
        : 1
      : x.skuId < y.skuId
        ? -1
        : x.skuId > y.skuId
          ? 1
          : 0,
  );

  // WA tepat satu per akun (T-010 §2.1): pembayar dengan unit tak teralokasi → WA-11; pembayar dengan
  // kredit selisih → WA-07b; selain itu (termasuk anggota non-pembayar) → WA-07. Akun tidak AKTIF tidak menerima
  // WA (T-010 §2.1 catatan terakhir); kredit yang DITAHAN (CO-05) tidak disebut sebagai Poin masuk.
  const perAkun = new Map<string, { kredit: bigint; parsial: boolean }>();
  for (const p of pesertaFinal) {
    if (d.akunAktif.has(p.pembayarAkunId)) {
      const pb = perAkun.get(p.pembayarAkunId) ?? { kredit: 0n, parsial: false };
      if (!p.danaDitahan) {
        pb.kredit +=
          big(p.selisihRp) +
          big(p.refundAlokasiRp) +
          big(p.refundOngkirRp) +
          big(p.refundBiayaAdminRp);
      }
      // T-070 review 1: WA-11 vs WA-07 ditentukan alokasi, bukan penahanan dana (peserta A8 yang kreditnya
      // ditahan tidak boleh menerima "harga dikunci, pesanan disiapkan").
      pb.parsial ||= p.adaTakTeralokasi;
      perAkun.set(p.pembayarAkunId, pb);
    }
    if (d.akunAktif.has(p.akunId) && !perAkun.has(p.akunId)) {
      perAkun.set(p.akunId, { kredit: 0n, parsial: false });
    }
  }
  const pesan: PesanCutoff[] = unik([...perAkun.keys()]).map((akunId) => {
    const x = perAkun.get(akunId) ?? { kredit: 0n, parsial: false };
    const template: TemplateWaCutoff = x.parsial
      ? "alokasi_parsial"
      : x.kredit > 0n
        ? "grup_dikunci_poin"
        : "grup_dikunci";
    return { akunId, template, nominalRp: keAman(x.kredit) };
  });

  const totalLunasRp = fifo.reduce((s, b) => s + big(b.hargaDibayarRp ?? 0) * big(b.qty), 0n);
  return {
    jenis: "KUNCI_HARGA",
    hasil: {
      akunLunas,
      totalLunasRp,
      baris: barisFinal,
      peserta: pesertaFinal,
      picking,
      pesan,
      totalTeralokasi,
      penanggunganOngkir: penanggungan,
    },
  };
}

// ---- Lease job_run (ADR §3.3 butir 1, T-010 §4.1) ----

/** Lease `job_run(cutoff:{slot_id})` bawaan; diperpanjang (heartbeat) setelah tiap grup. */
export const LEASE_CUTOFF_MS = 5 * 60_000;

/** Batas jumlah grup per slot per putaran (sisanya diambil putaran berikutnya). */
export const MAKS_GRUP_PER_PUTARAN = 500;
