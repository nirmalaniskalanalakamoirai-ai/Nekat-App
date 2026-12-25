// Aturan murni mulai bayar (docs/flow/pembayaran.md §5, §5.1 langkah 2, K-36). Dipanggil repo DI DALAM
// kunci invoice agar status/kedaluwarsa yang dicek sama dengan yang dipakai insert.
import type { TagihanUntukBayar } from "./port.js";

export type KodeGalatBayar =
  | "TAGIHAN_TIDAK_DITEMUKAN"
  | "TAGIHAN_TIDAK_AKTIF"
  | "TAGIHAN_KEDALUWARSA"
  | "SUDAH_LUNAS"
  | "METODE_TIDAK_DIIZINKAN"
  | "KANAL_TIDAK_VALID"
  | "GATEWAY_TIDAK_AKTIF"
  // WH-05 (DIPUTUSKAN 2026-12-24, sementara): pembayaran baru ditolak selama tinjauan nominal terbuka
  // atau sudah ada pembayaran LUNAS_TERLAMBAT untuk tagihan itu.
  | "PEMBAYARAN_DITINJAU"
  | "PEMBAYARAN_TERLAMBAT_ADA"
  // T-065 (konsekuensi T-061, rekomendasi agen): bayar tagihan dengan saldo hanya untuk tagihan yang QR lamanya
  // terbayar terlambat; saldo harus menutup sisa bayar penuh dan nominal yang disetujui pembeli wajib sama.
  | "BAYAR_SALDO_TIDAK_TERSEDIA"
  | "SALDO_KURANG"
  | "TOTAL_BERUBAH"
  | "AKUN_DIBEKUKAN";

/** Galat use case. Pesan aman ditampilkan (tanpa data internal). */
export class GalatBayar extends Error {
  constructor(
    readonly kode: KodeGalatBayar,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatBayar";
  }
}

const METODE_PER_JENIS: Readonly<Record<TagihanUntukBayar["jenis"], readonly ("QRIS" | "VA")[]>> = {
  GRUP: ["QRIS", "VA"],
  // K-57: e-wallet hanya individu — adapter gateway e-wallet (alur redirect + kanal) belum dibangun, jadi
  // sementara QRIS/VA saja. Saat adapter siap, EWALLET ditambahkan di sini untuk INDIVIDU saja.
  INDIVIDU: ["QRIS", "VA"],
};

/** K-36: tagihan grup hanya QRIS/VA. E-wallet (K-57) hanya untuk INDIVIDU, menyusul adapter gateway. */
export function metodeUntukJenis(jenis: TagihanUntukBayar["jenis"]): readonly ("QRIS" | "VA")[] {
  return METODE_PER_JENIS[jenis];
}

/**
 * §5.1.2: invoice DITERBITKAN, `sekarang < kedaluwarsa_pada`, sisa bayar > 0, metode diizinkan untuk jenis
 * tagihan, kanal VA wajib & terdaftar, QRIS tanpa kanal. Kepemilikan dicek repo (bukan milik → 404).
 * Minimum nominal kanal menunggu K-50: penolakan gateway dipetakan ke NOMINAL_DI_BAWAH_MINIMUM (FP-25).
 */
export function cekBolehBayar(
  t: TagihanUntukBayar,
  metode: string,
  kanal: string | null,
  sekarang: Date,
  kanalVaDiizinkan: readonly string[],
): void {
  if (t.status === "LUNAS") throw new GalatBayar("SUDAH_LUNAS", "Tagihan ini sudah lunas.");
  if (t.status !== "DITERBITKAN") {
    throw new GalatBayar("TAGIHAN_TIDAK_AKTIF", "Tagihan ini sudah tidak bisa dibayar.");
  }
  if (sekarang.getTime() >= t.kedaluwarsaPada.getTime()) {
    throw new GalatBayar("TAGIHAN_KEDALUWARSA", "Waktu bayar tagihan ini sudah habis.");
  }
  if (t.sisaBayarRp <= 0) throw new GalatBayar("SUDAH_LUNAS", "Tagihan ini sudah lunas.");
  if (!(metodeUntukJenis(t.jenis) as readonly string[]).includes(metode)) {
    throw new GalatBayar(
      "METODE_TIDAK_DIIZINKAN",
      "Metode bayar ini tidak tersedia untuk tagihan ini.",
    );
  }
  if (metode === "VA") {
    if (kanal === null || !kanalVaDiizinkan.includes(kanal)) {
      throw new GalatBayar("KANAL_TIDAK_VALID", "Pilih bank Virtual Account yang tersedia.");
    }
  } else if (kanal !== null) {
    throw new GalatBayar("KANAL_TIDAK_VALID", "Metode ini tidak memakai pilihan bank.");
  }
}

/** Kondisi tagihan yang dibaca repo DI DALAM kunci invoice (sesudah `cekBolehBayar`). */
export interface KondisiBayarUlang {
  /**
   * Ada pembayaran NOMINAL_TIDAK_COCOK, atau tinjauan NOMINAL_TIDAK_COCOK berstatus TERBUKA untuk salah satu
   * pembayaran tagihan ini (K-58: tagihan menunggu keputusan admin; job TTL juga melewatinya).
   */
  readonly tinjauanNominal: boolean;
  /** Ada pembayaran LUNAS_TERLAMBAT (uangnya sudah dikreditkan ke saldo lewat BAYAR_TERLAMBAT, §6.3). */
  readonly bayarTerlambat: boolean;
  /**
   * Tagihan grup dengan ≥ 1 peserta aktif yang TIDAK lagi MENUNGGU_BAYAR (mis. sudah DIKELUARKAN). Pembayaran
   * baru pasti berakhir LUNAS_TERLAMBAT (§6.2 butuh semua peserta MENUNGGU_BAYAR) — K-47: peserta yang sudah
   * dikeluarkan tidak dihidupkan kembali, jadi jangan buka QR/VA baru.
   */
  readonly pesertaTidakMenunggu: boolean;
}

/** Jalur pelunasan: gateway (QR/VA baru, T-029) atau saldo (T-065, `POST /api/tagihan/:id/bayar-saldo`). */
export type JalurBayar = "GATEWAY" | "SALDO";

/**
 * WH-05 + K-47 (DIPUTUSKAN 2026-12-24, sementara): T-029 menolak pembayaran baru — dan tidak menampilkan ulang
 * instruksi pembayaran hidup — bila tagihan punya tinjauan nominal terbuka atau pembayaran LUNAS_TERLAMBAT,
 * atau pesertanya sudah tidak menunggu bayar. Mencegah pembeli membayar dua kali untuk satu tagihan.
 *
 * T-065 (rekomendasi agen, sementara): jalur `SALDO` TIDAK diblokir oleh pembayaran LUNAS_TERLAMBAT — uang QR
 * lama sudah ada di saldo, jadi melunasi tagihan yang masih aktif dari saldo tidak menarik uang baru dari
 * pembeli. Tinjauan nominal & peserta yang sudah tidak menunggu bayar tetap menolak kedua jalur.
 */
export function cekBolehBayarUlang(k: KondisiBayarUlang, jalur: JalurBayar = "GATEWAY"): void {
  if (k.tinjauanNominal) {
    throw new GalatBayar(
      "PEMBAYARAN_DITINJAU",
      "Pembayaranmu sebelumnya sedang kami periksa. Tunggu kabar dari kami sebelum membayar lagi.",
    );
  }
  if (k.bayarTerlambat && jalur === "GATEWAY") {
    throw new GalatBayar(
      "PEMBAYARAN_TERLAMBAT_ADA",
      "Pembayaranmu sebelumnya sudah masuk ke Poin NEKAT. Lunasi tagihan ini dengan Poin NEKAT, bukan QRIS/VA baru.",
    );
  }
  if (k.pesertaTidakMenunggu) {
    throw new GalatBayar("TAGIHAN_TIDAK_AKTIF", "Tagihan ini sudah tidak bisa dibayar.");
  }
}

/** Kondisi pelunasan dengan saldo, dibaca DI DALAM kunci (T-065). */
export interface KondisiBayarSaldo extends KondisiBayarUlang {
  /** Saldo akun pembayar (dibaca di bawah kunci `akun_saldo`). */
  readonly saldoRp: number;
  readonly statusAkun: string;
  /** Nominal yang dilihat & disetujui pembeli di layar (CK-14: server menegakkan). */
  readonly jumlahDisetujuiRp: number;
}

/**
 * T-065: syarat `bayar-saldo` setelah `cekBolehBayar`-setara (status/kedaluwarsa dicek pemanggil): tinjauan & peserta
 * seperti WH-05 jalur SALDO; hanya tagihan dengan pembayaran LUNAS_TERLAMBAT (kasus T-061 — jalur lain tidak
 * dibuka tanpa keputusan); nominal yang disetujui = sisa bayar; akun AKTIF; saldo menutup penuh (tanpa
 * pelunasan sebagian — sisa bayar pembayaran hidup tidak pernah berubah).
 */
export function cekBolehBayarSaldo(k: KondisiBayarSaldo, sisaBayarRp: number): void {
  cekBolehBayarUlang(k, "SALDO");
  if (!k.bayarTerlambat) {
    throw new GalatBayar(
      "BAYAR_SALDO_TIDAK_TERSEDIA",
      "Tagihan ini dibayar lewat QRIS atau Virtual Account.",
    );
  }
  if (k.jumlahDisetujuiRp !== sisaBayarRp) {
    throw new GalatBayar("TOTAL_BERUBAH", "Nominal tagihan berubah. Muat ulang lalu periksa lagi.");
  }
  if (k.statusAkun !== "AKTIF") {
    throw new GalatBayar(
      "AKUN_DIBEKUKAN",
      "Akunmu sedang dibekukan. Hubungi admin NEKAT untuk bantuan.",
    );
  }
  if (k.saldoRp < sisaBayarRp) {
    throw new GalatBayar(
      "SALDO_KURANG",
      "Poin NEKAT kamu tidak cukup untuk melunasi tagihan ini. Hubungi CS bila butuh bantuan.",
    );
  }
}

/** §4.2: kunci idempotensi per upaya, `n` dihitung di dalam kunci invoice. */
export function kunciBayar(invoiceId: string, n: number): string {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError("urutan upaya bayar tidak valid");
  return `bayar:${invoiceId}:${String(n)}`;
}

/** Keterangan ke gateway tanpa PII (hanya nomor tagihan). */
export function keteranganTagihan(nomor: string): string {
  return `Tagihan NEKAT ${nomor}`.slice(0, 100);
}
