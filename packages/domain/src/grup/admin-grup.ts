// Aturan murni panel admin grup & pesanan (T-039). Spesifikasi: docs/spec/T-039-admin-grup-pesanan.md.
// TIDAK ada aturan uang baru di sini: refund/kunci harga memakai `evaluasiBatalDitahan` /
// `evaluasiLepasTahan` (cutoff.ts) yang berbagi aturan dengan cut-off T-023.

/** WIB = UTC+7 tetap (Indonesia tanpa DST). */
const WIB_MS = 7 * 3_600_000;

/** Status grup yang dipindah ke slot pengganti saat slot dibatalkan (F-21: SETELAH harga dikunci). */
export const STATUS_GRUP_PINDAH_SLOT: readonly string[] = ["HARGA_TERKUNCI"];
/** Status grup yang sudah selesai / batal: tinggal di slot asal, tidak disentuh. */
export const STATUS_GRUP_TIDAK_DISENTUH_SLOT: readonly string[] = ["BATAL", "GAGAL", "SELESAI"];

/**
 * Alasan slot TIDAK boleh dibatalkan lewat T-039 (dokumen belum menetapkan perlakuannya):
 * - `SLOT_BELUM_CUTOFF`: masih ada grup sebelum harga dikunci (O-10 terbuka; F-21 hanya mengatur sesudahnya).
 * - `ADA_GRUP_DITAHAN`: grup DITAHAN harus diselesaikan dulu (G7/G8), F-21 tidak mengaturnya.
 * - `ADA_GRUP_DIPROSES`: picking/pengiriman sudah berjalan (T-040), di luar F-21.
 * - `ADA_GRUP_STATUS_LAIN`: status yang belum ditulis kode mana pun (CUT_OFF, LANJUT_SATUAN; CO-02) atau tak
 *   dikenal — perlakuan F-21 belum ditetapkan.
 */
export type HalanganBatalSlot =
  "SLOT_BELUM_CUTOFF" | "ADA_GRUP_DITAHAN" | "ADA_GRUP_DIPROSES" | "ADA_GRUP_STATUS_LAIN";

/** Status pengumpulan / tagihan terbit: harga belum dikunci (O-10). */
const STATUS_SEBELUM_KUNCI: readonly string[] = ["DIBUKA", "AKTIF", "TAGIHAN_TERBIT"];

/** Halangan batal slot dari status grup-grup di slot (dibaca di dalam kunci). null = boleh. */
export function halanganBatalSlot(statusGrup: readonly string[]): HalanganBatalSlot | null {
  for (const s of statusGrup) {
    if (STATUS_GRUP_PINDAH_SLOT.includes(s) || STATUS_GRUP_TIDAK_DISENTUH_SLOT.includes(s))
      continue;
    if (s === "DITAHAN") return "ADA_GRUP_DITAHAN";
    if (s === "DIPROSES") return "ADA_GRUP_DIPROSES";
    if (STATUS_SEBELUM_KUNCI.includes(s)) return "SLOT_BELUM_CUTOFF";
    return "ADA_GRUP_STATUS_LAIN";
  }
  return null;
}

export interface SlotUntukPindah {
  readonly id: string;
  readonly zonaId: string;
  readonly status: string;
  /** Awal slot (tanggal + mulai WIB) sebagai instan. */
  readonly mulaiPada: Date;
  /**
   * `slot_kirim.cut_off_pada` (BT-02). Wajib untuk slot TUJUAN; slot asal boleh tanpa (tidak diperiksa).
   */
  readonly cutOffPada?: Date;
}

export type HalanganSlotTujuan =
  | "SLOT_TUJUAN_SAMA"
  | "SLOT_TUJUAN_BEDA_ZONA"
  | "SLOT_TUJUAN_TIDAK_DIBUKA"
  | "SLOT_TUJUAN_SUDAH_LEWAT"
  | "SLOT_TUJUAN_LEWAT_CUTOFF";

/**
 * ongkir-slot §5.4 langkah 1–2: slot pengganti di zona sama, DIBUKA, dan belum dimulai.
 * BT-02 (DIPUTUSKAN 2026-12-26 sementara): cut-off slot pengganti juga belum lewat, agar anggota masih
 * punya jendela minta batal sebelum slot pengganti diproses. Cut-off tidak diketahui → ditolak (gagal tertutup).
 */
export function cekSlotTujuan(
  asal: SlotUntukPindah,
  tujuan: SlotUntukPindah,
  sekarang: Date,
): HalanganSlotTujuan | null {
  if (asal.id === tujuan.id) return "SLOT_TUJUAN_SAMA";
  if (asal.zonaId !== tujuan.zonaId) return "SLOT_TUJUAN_BEDA_ZONA";
  if (tujuan.status !== "DIBUKA") return "SLOT_TUJUAN_TIDAK_DIBUKA";
  if (tujuan.mulaiPada.getTime() <= sekarang.getTime()) return "SLOT_TUJUAN_SUDAH_LEWAT";
  const cutOff = tujuan.cutOffPada?.getTime();
  if (cutOff === undefined || !Number.isFinite(cutOff) || cutOff <= sekarang.getTime()) {
    return "SLOT_TUJUAN_LEWAT_CUTOFF";
  }
  return null;
}

/**
 * Awal slot WIB → instan. `tanggal` = "YYYY-MM-DD", `mulai` = "HH:MM" (atau "HH:MM:SS").
 * null bila format tidak sah.
 */
export function awalSlotWib(tanggal: string, mulai: string): Date | null {
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(tanggal);
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(mulai);
  if (!t || !m) return null;
  const utc = Date.UTC(
    Number(t[1]),
    Number(t[2]) - 1,
    Number(t[3]),
    Number(m[1]),
    Number(m[2]),
    Number(m[3] ?? 0),
  );
  return Number.isFinite(utc) ? new Date(utc - WIB_MS) : null;
}

/**
 * Batas tahan F-13 (T-010 J-10): grup DITAHAN dibatalkan + refund saat `sekarang ≥ awal slot −
 * menit_siap_picking`. `menit_siap_picking` kosong → batas = awal slot (DEFAULT T-010, panel menandai).
 */
export function batasTahanGrup(mulaiSlot: Date, menitSiapPicking: number | null): Date {
  const menit =
    menitSiapPicking !== null && Number.isSafeInteger(menitSiapPicking) && menitSiapPicking > 0
      ? menitSiapPicking
      : 0;
  return new Date(mulaiSlot.getTime() - menit * 60_000);
}

/**
 * Nomor HP tersamar untuk admin ber-izin `pii.lihat`: 4 digit setelah +62 dan 3 digit terakhir terlihat,
 * sisanya bintang (data minimum UU PDP; nomor penuh tidak pernah dikirim T-039, lihat AG-06).
 */
export function samarkanHp(e164: string | null): string | null {
  if (e164 === null || !/^\+62[0-9]{8,13}$/.test(e164)) return null;
  const isi = e164.slice(3);
  return `+62${isi.slice(0, 3)}${"*".repeat(isi.length - 6)}${isi.slice(-3)}`;
}

/** Label peserta tanpa PII: "Anggota 1" … urut bergabung; host diberi tanda. */
export function labelPeserta(urutan: number, host: boolean): string {
  return host ? `Host (Anggota ${String(urutan)})` : `Anggota ${String(urutan)}`;
}

// Sel/baris CSV aman (CWE-1236) dipindah ke @nekat/shared (T-038) agar dipakai juga oleh web; tetap diekspor dari
// sini untuk pemanggil lama.
export { barisCsv, selCsv } from "@nekat/shared";

/** Kolom ekspor ringkas pesanan: TANPA nama/HP/alamat/akun (AG-07). */
export const KOLOM_EKSPOR_PESANAN = [
  "nomor_tagihan",
  "kode_grup",
  "status_tagihan",
  "status_grup",
  "zona",
  "tanggal_slot",
  "jam_slot",
  "jumlah_peserta",
  "total_rp",
  "saldo_dipakai_rp",
  "diterbitkan_pada",
  "lunas_pada",
] as const;

/** Batas baris ekspor sekali unduh (teknis, bukan angka bisnis). */
export const MAKS_BARIS_EKSPOR = 5_000;

export type TindakanTinjauan =
  | "LEPAS_TAHAN"
  | "BATALKAN_GRUP"
  | "TUTUP_CATATAN"
  // T-065 (TT-04/AG-02/AG-03, DIPUTUSKAN 2026-12-24 sementara): tindakan uang four-eyes.
  | "TUTUP_TAGIHAN"
  | "LEPAS_DANA";

/**
 * Tindakan admin yang DIIZINKAN dokumen per jenis tinjauan (T-039 §4). Jenis lain hanya bisa dilihat;
 * `menunggu` menyebut keputusan terbuka yang menahannya (tidak ada aturan uang yang dikarang).
 */
export function tindakanTinjauan(
  jenis: string,
  statusTinjauan: string,
  statusGrup: string | null,
): { readonly tindakan: readonly TindakanTinjauan[]; readonly menunggu: string | null } {
  if (statusTinjauan !== "TERBUKA") return { tindakan: [], menunggu: null };
  switch (jenis) {
    case "GRUP_DITAHAN":
      // G7/G8 (group-order §3). Grup sudah tidak DITAHAN (mis. batas tahan J-10) → catatan boleh ditutup.
      return statusGrup === "DITAHAN"
        ? { tindakan: ["LEPAS_TAHAN", "BATALKAN_GRUP"], menunggu: null }
        : { tindakan: ["TUTUP_CATATAN"], menunggu: null };
    case "PEMBAYARAN_YATIM":
      // Pemilik dana harus dicari dulu dari bukti Xendit (K-58); belum ada tindakan panel.
      return { tindakan: [], menunggu: "K-58 (pembayaran yatim: pemilik dicari manual)" };
    case "NOMINAL_TIDAK_COCOK":
      // T-065: entitas pembayaran → tutup tagihan four-eyes. Entitas lain (data lama) hanya dilihat.
      return { tindakan: ["TUTUP_TAGIHAN"], menunggu: null };
    case "DANA_DITAHAN":
      return { tindakan: ["LEPAS_DANA"], menunggu: null };
    case "INVOICE_FINAL_BELUM_LUNAS":
      return { tindakan: [], menunggu: "TT-08 (AG-02)" };
    default:
      // Tinjauan katalog/stok/picking: ditangani panel masing-masing (T-036c/T-040).
      return { tindakan: [], menunggu: "panel terkait (bukan T-039)" };
  }
}
