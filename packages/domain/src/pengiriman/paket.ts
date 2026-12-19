// T-040 paket pengiriman per peserta (fungsi murni). Sumber: docs/flow/group-order.md §3 (G12, G13), §4
// (A12: DIPROSES → DIKIRIM / SIAP_DIAMBIL → DITERIMA), docs/flow/ongkir-slot.md §8–§9 (CG-13, O-11),
// docs/spec/T-010-notifikasi-job.md §2.1 (WA-12/13/13c/14, kunci `wa:{template}:paket:{paket_id}:{akun_id}`).
//
// Status paket (PK-02): DIKEMAS = barang sedang disiapkan setelah picking diterima (peserta DIPROSES,
// langkah "Disiapkan" H-11). Transisi HANYA maju; DB menegakkan hal yang sama (trigger 0017).
//
// TIDAK_DIAMBIL (F-28, PK-13): paket yang sudah di drop point (SIAP_DIAMBIL) tetapi tidak diambil. F-28
// menetapkan barang yang sudah dikirim ke drop point "dianggap berhasil diterima": peserta → DITERIMA, paket
// menyimpan fakta operasional TIDAK_DIAMBIL (untuk KPI K-52). TANPA perpindahan uang, TANPA WA (katalog
// T-035 tidak punya template untuk ini), dan wajib TOTP ulang (status akhir yang tidak bisa dibalik).

export const STATUS_PAKET = [
  "DIKEMAS",
  "DIKIRIM",
  "SIAP_DIAMBIL",
  "DITERIMA",
  "TIDAK_DIAMBIL",
] as const;
export type StatusPaket = (typeof STATUS_PAKET)[number];
export type CaraKirimPaket = "ANTAR_RUMAH" | "DROP_POINT";

/** Template WA (kunci katalog T-035) per transisi; null = tanpa WA. */
export type TemplateWaPaket =
  "pesanan_diantar" | "pesanan_siap_diambil" | "pesanan_antar_gagal" | "pesanan_diterima";

export interface TransisiPaket {
  readonly dari: StatusPaket;
  readonly ke: StatusPaket;
  /** Status peserta_grup yang mengikuti paket (A12). */
  readonly pesertaDari: string;
  readonly pesertaKe: string;
  /** null = tanpa WA (TIDAK_DIAMBIL: belum ada template di katalog T-035, PK-13). */
  readonly template: TemplateWaPaket | null;
  /** Transisi wajib TOTP ulang (pola T-039 untuk tindakan akhir yang tidak bisa dibalik). */
  readonly butuhTotp: boolean;
  /**
   * DIKIRIM → SIAP_DIAMBIL pada paket antar rumah = antar gagal (CG-13, DEFAULT O-11): paket dibawa ke drop
   * point zona, WA-13c, tanpa ongkir tambahan & ongkir tidak dikembalikan.
   */
  readonly antarGagal: boolean;
}

export type HasilTransisiPaket =
  | { readonly ok: true; readonly transisi: TransisiPaket }
  | {
      readonly ok: false;
      readonly kode: "STATUS_SAMA" | "TRANSISI_TIDAK_DIIZINKAN" | "STATUS_TIDAK_DIKENAL";
    };

/** Status peserta yang dicerminkan paket (DIKEMAS ↔ peserta DIPROSES). */
export const STATUS_PESERTA_PAKET: Readonly<Record<StatusPaket, string>> = {
  DIKEMAS: "DIPROSES",
  DIKIRIM: "DIKIRIM",
  SIAP_DIAMBIL: "SIAP_DIAMBIL",
  DITERIMA: "DITERIMA",
  // F-28: barang di drop point yang tidak diambil dianggap berhasil diterima.
  TIDAK_DIAMBIL: "DITERIMA",
};

/** Status paket akhir (tahap kirim selesai) untuk G13. */
export const STATUS_PAKET_AKHIR: readonly StatusPaket[] = ["DITERIMA", "TIDAK_DIAMBIL"];

/**
 * Tabel transisi maju per cara kirim:
 * - ANTAR_RUMAH: DIKEMAS → DIKIRIM (WA-12) → DITERIMA (WA-14); DIKIRIM → SIAP_DIAMBIL (antar gagal, WA-13c)
 *   → DITERIMA (WA-14).
 * - DROP_POINT: DIKEMAS → SIAP_DIAMBIL (WA-13) → DITERIMA (WA-14; diserahkan di drop point).
 * - Keduanya: SIAP_DIAMBIL → TIDAK_DIAMBIL (F-28, tanpa WA, TOTP ulang).
 * Tidak ada jalan mundur, tidak ada lompatan DIKEMAS → DITERIMA (bukti serah selalu lewat tahap antar/ambil).
 */
const TABEL: Readonly<
  Record<
    CaraKirimPaket,
    readonly {
      dari: StatusPaket;
      ke: StatusPaket;
      template: TemplateWaPaket | null;
      antarGagal: boolean;
    }[]
  >
> = {
  ANTAR_RUMAH: [
    { dari: "DIKEMAS", ke: "DIKIRIM", template: "pesanan_diantar", antarGagal: false },
    { dari: "DIKIRIM", ke: "DITERIMA", template: "pesanan_diterima", antarGagal: false },
    { dari: "DIKIRIM", ke: "SIAP_DIAMBIL", template: "pesanan_antar_gagal", antarGagal: true },
    { dari: "SIAP_DIAMBIL", ke: "DITERIMA", template: "pesanan_diterima", antarGagal: false },
    { dari: "SIAP_DIAMBIL", ke: "TIDAK_DIAMBIL", template: null, antarGagal: false },
  ],
  DROP_POINT: [
    { dari: "DIKEMAS", ke: "SIAP_DIAMBIL", template: "pesanan_siap_diambil", antarGagal: false },
    { dari: "SIAP_DIAMBIL", ke: "DITERIMA", template: "pesanan_diterima", antarGagal: false },
    { dari: "SIAP_DIAMBIL", ke: "TIDAK_DIAMBIL", template: null, antarGagal: false },
  ],
};

const dikenal = (s: string): s is StatusPaket => (STATUS_PAKET as readonly string[]).includes(s);

/** Transisi status paket yang sah (maju saja) untuk cara kirimnya. */
export function transisiPaket(caraKirim: string, dari: string, ke: string): HasilTransisiPaket {
  if (
    !dikenal(dari) ||
    !dikenal(ke) ||
    (caraKirim !== "ANTAR_RUMAH" && caraKirim !== "DROP_POINT")
  ) {
    return { ok: false, kode: "STATUS_TIDAK_DIKENAL" };
  }
  if (dari === ke) return { ok: false, kode: "STATUS_SAMA" };
  const t = TABEL[caraKirim].find((x) => x.dari === dari && x.ke === ke);
  if (!t) return { ok: false, kode: "TRANSISI_TIDAK_DIIZINKAN" };
  return {
    ok: true,
    transisi: {
      dari,
      ke,
      pesertaDari: STATUS_PESERTA_PAKET[dari],
      pesertaKe: STATUS_PESERTA_PAKET[ke],
      template: t.template,
      butuhTotp: ke === "TIDAK_DIAMBIL",
      antarGagal: t.antarGagal,
    },
  };
}

/** Status tujuan yang boleh dipilih admin dari status sekarang (untuk tombol panel). */
export function statusBerikutPaket(caraKirim: string, dari: string): StatusPaket[] {
  if (caraKirim !== "ANTAR_RUMAH" && caraKirim !== "DROP_POINT") return [];
  return TABEL[caraKirim].filter((t) => t.dari === dari).map((t) => t.ke);
}

/** Kode paket tampilan `{kode_grup}-{nomor}` (ongkir-slot §8); nomor urut bergabung, bukan data pribadi. */
export function kodePaket(kodeGrup: string, nomor: number): string {
  return `${kodeGrup}-${String(nomor)}`;
}

/** Kunci outbox WA per paket per status (T-010 §2.1). */
export function kunciWaPaket(template: TemplateWaPaket, paketId: string, akunId: string): string {
  return `wa:${template}:paket:${paketId.toLowerCase()}:${akunId.toLowerCase()}`;
}

/** WA-12/13c/13/14 kritis? (T-010 §2.1: 12/13/13c kritis, 14 tidak). Sama dengan katalog T-035. */
export function waPaketKritis(template: TemplateWaPaket): boolean {
  return template !== "pesanan_diterima";
}

/**
 * Batas basi WA paket (T-010 §2.1 kolom kedaluwarsa): WA-12 = akhir slot; WA-13/13c/14 = sekarang + 72 jam.
 */
export function kedaluwarsaWaPaket(
  template: TemplateWaPaket,
  akhirSlot: Date,
  sekarang: Date,
): Date {
  if (template === "pesanan_diantar") {
    // Akhir slot sudah lewat (admin mencatat terlambat) → beri jendela kecil agar pesan tetap bisa terkirim.
    return akhirSlot.getTime() > sekarang.getTime()
      ? akhirSlot
      : new Date(sekarang.getTime() + 60 * 60_000);
  }
  return new Date(sekarang.getTime() + 72 * 60 * 60_000);
}

/**
 * G13 (group-order §3.1): grup DIPROSES → SELESAI bila semua paketnya berstatus akhir (DITERIMA, atau
 * TIDAK_DIAMBIL yang menurut F-28 dianggap diterima) dan tidak ada peserta yang
 * masih di tahap kirim (TERKUNCI/DIPROSES/DIKIRIM/SIAP_DIAMBIL). Peserta berstatus akhir lain (DIREFUND,
 * DIKELUARKAN, DANA_DITAHAN, BATAL) tidak menahan grup.
 */
export function grupSelesaiKirim(
  statusPaket: readonly string[],
  statusPeserta: readonly string[],
): boolean {
  if (statusPaket.length === 0) return false;
  if (!statusPaket.every((s) => (STATUS_PAKET_AKHIR as readonly string[]).includes(s)))
    return false;
  const tahapKirim = new Set(["TERKUNCI", "DIPROSES", "DIKIRIM", "SIAP_DIAMBIL"]);
  return !statusPeserta.some((s) => tahapKirim.has(s));
}
