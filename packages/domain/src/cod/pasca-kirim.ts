// T-063 pesanan individu setelah terbit: jadwal ulang antar COD (IND-04), barang kembali (IND-05/PK-04), slot
// batal berisi pesanan individu (IND-08), selisih tunai COD (AC-02). Fungsi murni, tanpa DB.
// Keputusan yang mengikat (keputusan.md §17, DIPUTUSKAN 24 Des 2026 SEMENTARA; dapat diubah Randy/Joseph):
//   IND-04  paket COD yang gagal antar boleh kembali ke DIKEMAS dan dijadwalkan ke slot lain oleh admin.
//   CD-09   `cod.maks_jadwal_ulang` kosong → TIDAK ada jadwal ulang otomatis; gagal antar = keputusan admin.
//   IND-05  barang kembali setelah COD ditolak/batal pasca-picking: paket KEMBALI + retur stok.
//   PK-04   tidak ada tombol "DITOLAK" baru di menu pengiriman; penolakan tetap lewat menu COD (§10.3).
//   IND-08  slot batal (F-21) berisi pesanan individu → pesanan batal + dana kembali ke saldo pembayar.
//   AC-02   selisih tunai COD dicatat sebagai piutang/kerugian dengan persetujuan owner; tanpa itu jumlah tunai
//           wajib = sisa bayar. Bukan harga: tidak ada tagihan tambahan ke pembeli (P-19).
// Angka bisnis TIDAK ada di sini.

export type KodeGalatPascaKirim =
  | "BUKAN_COD"
  | "TIDAK_TERBUKA"
  | "TANPA_PAKET"
  | "PAKET_TIDAK_BISA_DIJADWAL_ULANG"
  | "BELUM_ADA_GAGAL_ANTAR"
  | "SLOT_TUJUAN_SAMA"
  | "SLOT_TUJUAN_BEDA_ZONA"
  | "SLOT_TUJUAN_TIDAK_BERLAKU"
  | "SLOT_TUJUAN_SUDAH_LEWAT"
  | "SLOT_TUJUAN_TIDAK_SESUDAH"
  | "BUKAN_PESANAN_INDIVIDU"
  | "PESANAN_BELUM_BATAL"
  | "PAKET_TIDAK_BISA_DIRETUR"
  | "JUMLAH_TIDAK_SELISIH"
  | "JENIS_SELISIH_TIDAK_DIKENAL"
  | "ADA_KONFIRMASI"
  | "ADA_SELISIH"
  | "TIDAK_ADA_SELISIH"
  | "ADMIN_SAMA"
  | "KONFLIK";

/** Galat tindakan pasca-kirim; pesan aman ditampilkan ke admin. */
export class GalatPascaKirim extends Error {
  constructor(
    readonly kode: KodeGalatPascaKirim,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatPascaKirim";
  }
}

// ---------- IND-04 jadwal ulang antar COD ----------

export interface SlotJadwalUlang {
  readonly id: string;
  readonly zonaId: string;
  /** DIBUKA / DITUTUP / DIBATALKAN. */
  readonly status: string;
  /** Awal slot (tanggal + mulai WIB) sebagai instan. */
  readonly mulaiPada: Date;
}

export interface MasukanJadwalUlang {
  readonly metodeBayar: string;
  readonly statusInvoice: string;
  /** IND-08: pesanan sudah ditandai batal (slot batal). */
  readonly dibatalkan: boolean;
  readonly paket: {
    readonly status: string;
    readonly caraKirim: string;
    readonly antarGagal: boolean;
  } | null;
  readonly jumlahGagalAntar: number;
  readonly jumlahJadwalUlang: number;
  readonly slotAsal: SlotJadwalUlang;
  readonly slotTujuan: SlotJadwalUlang;
  readonly sekarang: Date;
}

/** Status slot tujuan yang boleh menerima paket jadwal ulang (belum batal; cut-off boleh sudah lewat). */
const STATUS_SLOT_TUJUAN: readonly string[] = ["DIBUKA", "DITUTUP"];

/**
 * IND-04: syarat jadwal ulang paket COD. Hanya COD DITERBITKAN (tunai belum diterima) dengan paket antar rumah
 * DIKEMAS/DIKIRIM (belum antar gagal → drop point, O-11 tidak berlaku untuk COD), ada gagal antar yang belum
 * dijadwalkan ulang, dan slot tujuan di zona yang sama, belum batal, belum dimulai, dan sesudah slot asal.
 * null = boleh. Cek yang sama diulang DB (trigger `jadwal_ulang_antar_jaga`).
 */
export function cekJadwalUlangCod(m: MasukanJadwalUlang): KodeGalatPascaKirim | null {
  if (m.metodeBayar !== "COD") return "BUKAN_COD";
  if (m.statusInvoice !== "DITERBITKAN" || m.dibatalkan) return "TIDAK_TERBUKA";
  if (!m.paket) return "TANPA_PAKET";
  if (
    m.paket.caraKirim !== "ANTAR_RUMAH" ||
    m.paket.antarGagal ||
    (m.paket.status !== "DIKEMAS" && m.paket.status !== "DIKIRIM")
  ) {
    return "PAKET_TIDAK_BISA_DIJADWAL_ULANG";
  }
  if (m.jumlahJadwalUlang >= m.jumlahGagalAntar) return "BELUM_ADA_GAGAL_ANTAR";
  if (m.slotTujuan.id === m.slotAsal.id) return "SLOT_TUJUAN_SAMA";
  if (m.slotTujuan.zonaId !== m.slotAsal.zonaId) return "SLOT_TUJUAN_BEDA_ZONA";
  if (!STATUS_SLOT_TUJUAN.includes(m.slotTujuan.status)) return "SLOT_TUJUAN_TIDAK_BERLAKU";
  if (m.slotTujuan.mulaiPada.getTime() <= m.sekarang.getTime()) return "SLOT_TUJUAN_SUDAH_LEWAT";
  if (m.slotTujuan.mulaiPada.getTime() <= m.slotAsal.mulaiPada.getTime()) {
    return "SLOT_TUJUAN_TIDAK_SESUDAH";
  }
  return null;
}

export const PESAN_JADWAL_ULANG: Readonly<Partial<Record<KodeGalatPascaKirim, string>>> = {
  BUKAN_COD: "Jadwal ulang hanya untuk pesanan bayar di tempat.",
  TIDAK_TERBUKA: "Pesanan ini sudah lunas atau dibatalkan. Muat ulang lalu periksa lagi.",
  TANPA_PAKET:
    "Pesanan ini belum dipaketkan (belum dipicking); tidak ada yang perlu dijadwalkan ulang.",
  PAKET_TIDAK_BISA_DIJADWAL_ULANG:
    "Paket ini tidak sedang dikemas/diantar ke rumah, jadi tidak bisa dijadwalkan ulang.",
  BELUM_ADA_GAGAL_ANTAR:
    "Catat gagal antar lebih dulu. Jadwal ulang hanya setelah gagal antar yang belum dijadwalkan ulang.",
  SLOT_TUJUAN_SAMA: "Slot baru harus berbeda dari slot sekarang.",
  SLOT_TUJUAN_BEDA_ZONA: "Slot baru harus di zona yang sama.",
  SLOT_TUJUAN_TIDAK_BERLAKU: "Slot baru sudah dibatalkan.",
  SLOT_TUJUAN_SUDAH_LEWAT: "Slot baru sudah dimulai atau lewat.",
  SLOT_TUJUAN_TIDAK_SESUDAH: "Slot baru harus sesudah slot sekarang.",
};

// ---------- IND-05 barang kembali (retur) ----------

export type SumberStokRetur = "LOKAL" | "GUDANG";

/**
 * Sumber stok retur dari konfigurasi InventorySource (`INVENTORY_SOURCE`): `local` → LOKAL, selain itu GUDANG.
 * Hanya label untuk catatan retur & tinjauan RETUR_STOK: stok TIDAK diubah otomatis di mode mana pun (review
 * T-063 putaran 1) — mode lokal belum mengurangi `stok_lokasi.tersedia` saat picking sehingga penambahan saat retur
 * menggandakan stok; port `InventorySource` belum punya kontrak retur (T-009, I-01). Admin menghitung ulang stok
 * lewat panel stok (lokal, tercatat log_admin) atau sistem Gudang.
 */
export function sumberStokRetur(sumberInventori: string): SumberStokRetur {
  return sumberInventori === "local" ? "LOKAL" : "GUDANG";
}

/** IND-05: paket pesanan individu yang sudah DIBATALKAN dan belum diterima (DIKEMAS/DIKIRIM) boleh diretur. */
export function cekReturPaket(m: {
  readonly jenisPesanan: string;
  readonly statusInvoice: string;
  readonly statusPaket: string | null;
}): KodeGalatPascaKirim | null {
  if (m.jenisPesanan !== "INDIVIDU") return "BUKAN_PESANAN_INDIVIDU";
  if (m.statusInvoice !== "DIBATALKAN") return "PESANAN_BELUM_BATAL";
  if (m.statusPaket === null) return "TANPA_PAKET";
  if (m.statusPaket !== "DIKEMAS" && m.statusPaket !== "DIKIRIM") return "PAKET_TIDAK_BISA_DIRETUR";
  return null;
}

export const PESAN_RETUR: Readonly<Partial<Record<KodeGalatPascaKirim, string>>> = {
  BUKAN_PESANAN_INDIVIDU: "Retur barang hanya untuk pesanan individu.",
  PESANAN_BELUM_BATAL:
    "Pesanan ini belum dibatalkan. Catat penolakan / gagal antar di menu COD lebih dulu.",
  TANPA_PAKET: "Pesanan ini belum dipaketkan; stoknya sudah dilepas saat dibatalkan.",
  PAKET_TIDAK_BISA_DIRETUR: "Paket ini sudah kembali atau sudah diterima pembeli.",
};

// ---------- IND-08 slot batal berisi pesanan individu ----------

export type HalanganBatalSlotIndividu =
  | "ADA_PESANAN_INDIVIDU_DIPROSES"
  | "ADA_KONFIRMASI_TUNAI"
  | "ADA_TINJAUAN_PEMBAYARAN"
  | "COD_LUNAS_TANPA_PAKET";

export type AksiBatalSlotIndividu =
  /** DITERBITKAN (COD / Xendit belum bayar) → DIBATALKAN + SALDO_BALIK + lepas reservasi (+ tutup tagihan Xendit). */
  | { readonly jenis: "BATALKAN" }
  /** Xendit LUNAS → tetap LUNAS (K-45), REFUND dana tersisa ke saldo pembayar, pesanan ditandai batal. */
  | { readonly jenis: "REFUND" }
  /** Sudah final tanpa dana tertahan (KEDALUWARSA/DIBATALKAN/…) atau sudah ditandai batal. */
  | { readonly jenis: "LEWATI" }
  | { readonly jenis: "HALANGAN"; readonly kode: HalanganBatalSlotIndividu };

/**
 * IND-08: tindakan untuk satu pesanan individu di slot yang dibatalkan (dibaca di dalam kunci). Pesanan yang
 * sudah dipaketkan (picking diterima) tidak diatur di sini — sama dengan grup DIPROSES di F-21 — sehingga
 * seluruh pembatalan slot ditolak dan admin menyelesaikannya lewat menu COD/pengiriman lebih dulu.
 */
export function aksiBatalSlotIndividu(m: {
  readonly metodeBayar: string;
  readonly statusInvoice: string;
  readonly dibatalkan: boolean;
  readonly adaPaket: boolean;
  readonly adaKonfirmasiAtauSelisihHidup: boolean;
  readonly adaPembayaranTinjauan: boolean;
}): AksiBatalSlotIndividu {
  if (m.dibatalkan) return { jenis: "LEWATI" };
  if (m.statusInvoice !== "DITERBITKAN" && m.statusInvoice !== "LUNAS") return { jenis: "LEWATI" };
  if (m.adaPaket) return { jenis: "HALANGAN", kode: "ADA_PESANAN_INDIVIDU_DIPROSES" };
  if (m.metodeBayar === "COD") {
    if (m.statusInvoice === "LUNAS") return { jenis: "HALANGAN", kode: "COD_LUNAS_TANPA_PAKET" };
    if (m.adaKonfirmasiAtauSelisihHidup) return { jenis: "HALANGAN", kode: "ADA_KONFIRMASI_TUNAI" };
    return { jenis: "BATALKAN" };
  }
  if (m.adaPembayaranTinjauan) return { jenis: "HALANGAN", kode: "ADA_TINJAUAN_PEMBAYARAN" };
  return m.statusInvoice === "LUNAS" ? { jenis: "REFUND" } : { jenis: "BATALKAN" };
}

export const PESAN_HALANGAN_BATAL_SLOT_INDIVIDU: Readonly<
  Record<HalanganBatalSlotIndividu, string>
> = {
  ADA_PESANAN_INDIVIDU_DIPROSES:
    "Ada pesanan individu di slot ini yang sudah dipaketkan. Selesaikan dulu lewat menu COD/pengiriman.",
  ADA_KONFIRMASI_TUNAI:
    "Ada pesanan COD di slot ini dengan catatan tunai yang menunggu persetujuan. Putuskan dulu.",
  ADA_TINJAUAN_PEMBAYARAN:
    "Ada pesanan individu di slot ini dengan pembayaran yang sedang ditinjau. Selesaikan tinjauan dulu.",
  COD_LUNAS_TANPA_PAKET:
    "Ada pesanan COD lunas tanpa paket di slot ini (data tidak wajar). Laporkan ke tim teknis.",
};

/**
 * IND-08 nominal REFUND pesanan individu Xendit LUNAS: dana tersisa = total invoice (termasuk saldo yang dipakai,
 * pembayaran.md §8.1.3) dikurangi yang sudah kembali (REFUND/SELISIH sebelumnya). 0 = tidak ada entri.
 */
export function nominalRefundSlotBatalIndividu(totalRp: number, sudahKembaliRp: number): number {
  if (
    !Number.isSafeInteger(totalRp) ||
    !Number.isSafeInteger(sudahKembaliRp) ||
    sudahKembaliRp < 0
  ) {
    throw new RangeError("nominal tidak valid");
  }
  return Math.max(0, totalRp - sudahKembaliRp);
}

// ---------- AC-02 selisih tunai COD ----------

export const JENIS_SELISIH_TUNAI = ["PIUTANG", "KERUGIAN"] as const;
export type JenisSelisihTunai = (typeof JENIS_SELISIH_TUNAI)[number];

/**
 * AC-02: selisih hanya bila tunai diterima KURANG dari sisa bayar (0 ≤ diterima < sisa). Sama dengan sisa →
 * jalur konfirmasi tunai biasa; lebih → ditolak (kelebihan tunai bukan alur yang diputuskan).
 */
export function cekSelisihTunai(jumlahDiterimaRp: number, sisaBayarRp: number): number {
  if (
    !Number.isSafeInteger(jumlahDiterimaRp) ||
    !Number.isSafeInteger(sisaBayarRp) ||
    jumlahDiterimaRp < 0 ||
    sisaBayarRp <= 0 ||
    jumlahDiterimaRp >= sisaBayarRp
  ) {
    throw new GalatPascaKirim(
      "JUMLAH_TIDAK_SELISIH",
      'Selisih tunai hanya untuk tunai yang diterima KURANG dari sisa bayar. Jumlah sama dengan sisa bayar dicatat lewat "Tunai diterima".',
    );
  }
  return sisaBayarRp - jumlahDiterimaRp;
}

export function validasiJenisSelisih(v: string): JenisSelisihTunai {
  if ((JENIS_SELISIH_TUNAI as readonly string[]).includes(v)) return v as JenisSelisihTunai;
  throw new GalatPascaKirim("JENIS_SELISIH_TIDAK_DIKENAL", "Jenis selisih tidak dikenal.");
}
