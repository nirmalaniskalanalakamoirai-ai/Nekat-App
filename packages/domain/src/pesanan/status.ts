// Status pesanan pembeli (T-035, T-007 H-11). Fungsi murni: dari status mentah grup/peserta/tagihan → kode
// status tampilan, kelompok tab, dan garis waktu. Status di aplikasi = sumber kebenaran (T-010 prinsip 1).
import type { KelompokPesanan, KodeStatusPesanan, LangkahPesanan } from "@nekat/shared";

export interface MasukanStatusPesanan {
  readonly statusGrup: string;
  readonly statusPeserta: string;
  readonly caraKirim: string | null;
  /** Status tagihan aktif peserta (null = belum ada tagihan). */
  readonly statusTagihan: string | null;
  readonly sayaPembayar: boolean;
  /**
   * BS-02: peserta A8 — semua baris BARANG tagihan aktifnya dikunci cut-off dengan 0 unit teralokasi (status
   * peserta DIREFUND/DANA_DITAHAN, grup tetap jalan). Dihitung repo dari `baris_invoice.qty_teralokasi`.
   */
  readonly tidakKebagianStok?: boolean;
  readonly waktu: {
    readonly grupDibuat: Date;
    readonly tagihanTerbit: Date | null;
    readonly lunas: Date | null;
    readonly berhenti: Date | null;
  };
}

export interface HasilStatusPesanan {
  readonly status: KodeStatusPesanan;
  readonly kelompok: KelompokPesanan;
  readonly langkah: readonly LangkahPesanan[];
}

const STATUS_BERHENTI: ReadonlySet<KodeStatusPesanan> = new Set([
  "DIKELUARKAN",
  "BATAL",
  "TIDAK_DITERIMA",
  "TIDAK_KEBAGIAN_STOK",
]);

/** Prioritas: status peserta akhir → status grup akhir → tahap pengiriman → tahap grup. */
export function kodeStatusPesanan(m: MasukanStatusPesanan): KodeStatusPesanan {
  const p = m.statusPeserta;
  const g = m.statusGrup;
  if (p === "DIKELUARKAN") return "DIKELUARKAN";
  // BS-02: A8 saat grup tetap jalan → "Tidak kebagian stok", bukan "Grup batal".
  if (m.tidakKebagianStok === true && g !== "BATAL" && (p === "DIREFUND" || p === "DANA_DITAHAN")) {
    return "TIDAK_KEBAGIAN_STOK";
  }
  if (p === "BATAL" || p === "DIREFUND" || g === "BATAL") return "BATAL";
  if (p === "DITERIMA" || g === "SELESAI") return "DITERIMA";
  if (p === "DITOLAK" || p === "TIDAK_DIAMBIL") return "TIDAK_DITERIMA";
  if (p === "DIKIRIM") return "DIKIRIM";
  if (p === "SIAP_DIAMBIL") return "SIAP_DIAMBIL";
  if (g === "GAGAL") return "GRUP_GAGAL";
  if (g === "DITAHAN") return "DIPERIKSA";
  if (
    g === "HARGA_TERKUNCI" ||
    g === "DIPROSES" ||
    g === "LANJUT_SATUAN" ||
    p === "TERKUNCI" ||
    p === "DIPROSES"
  ) {
    return "DIKUNCI";
  }
  if (p === "LUNAS" || p === "DANA_DITAHAN" || m.statusTagihan === "LUNAS") return "LUNAS";
  if (m.statusTagihan === "DITERBITKAN") return m.sayaPembayar ? "MENUNGGU_BAYAR" : "MENUNGGU_HOST";
  return "MENGUMPULKAN";
}

export function kelompokPesanan(s: KodeStatusPesanan): KelompokPesanan {
  if (s === "DIKELUARKAN" || s === "BATAL" || s === "TIDAK_KEBAGIAN_STOK") return "BATAL";
  if (s === "DITERIMA" || s === "TIDAK_DITERIMA") return "SELESAI";
  return "BERJALAN";
}

/** Indeks langkah terakhir yang sudah selesai pada jalur normal (T-007 H-11 garis waktu). */
const SELESAI_SAMPAI: Record<KodeStatusPesanan, number> = {
  MENGUMPULKAN: 0,
  MENUNGGU_BAYAR: 1,
  MENUNGGU_HOST: 1,
  LUNAS: 2,
  DIPERIKSA: 2,
  GRUP_GAGAL: 0,
  DIKUNCI: 3,
  DIKIRIM: 4,
  SIAP_DIAMBIL: 4,
  DITERIMA: 6,
  TIDAK_DITERIMA: 5,
  DIKELUARKAN: 0,
  BATAL: 0,
  // Cut-off sudah berjalan (grup dikunci) sebelum peserta berhenti.
  TIDAK_KEBAGIAN_STOK: 3,
};

/**
 * Garis waktu: Grup dibuat → Tagihan terbit → Dibayar → Grup dikunci → Disiapkan → Diantar/Siap diambil →
 * Diterima. Waktu hanya untuk langkah yang tercatat (status kirim menunggu T-039). Status berhenti →
 * langkah yang sudah dicapai + satu langkah `BERHENTI`.
 */
export function langkahPesanan(
  m: MasukanStatusPesanan,
  status: KodeStatusPesanan,
): LangkahPesanan[] {
  const iso = (t: Date | null) => (t === null ? null : t.toISOString());
  const antar = m.caraKirim === "DROP_POINT" ? "SIAP_DIAMBIL" : "DIANTAR";
  const jalur: { kode: LangkahPesanan["kode"]; waktu: string | null }[] = [
    { kode: "GRUP_DIBUAT", waktu: iso(m.waktu.grupDibuat) },
    { kode: "TAGIHAN_TERBIT", waktu: iso(m.waktu.tagihanTerbit) },
    { kode: "DIBAYAR", waktu: iso(m.waktu.lunas) },
    { kode: "DIKUNCI", waktu: null },
    { kode: "DISIAPKAN", waktu: null },
    { kode: antar, waktu: null },
    { kode: "DITERIMA", waktu: null },
  ];
  if (STATUS_BERHENTI.has(status)) {
    // Langkah yang benar-benar tercapai: dari waktu yang tercatat (tagihan terbit / dibayar).
    let sampai = SELESAI_SAMPAI[status];
    if (m.waktu.lunas !== null) sampai = Math.max(sampai, 2);
    else if (m.waktu.tagihanTerbit !== null) sampai = Math.max(sampai, 1);
    const tercapai = jalur.slice(0, sampai + 1).map((l) => ({ ...l, keadaan: "selesai" as const }));
    return [...tercapai, { kode: "BERHENTI", waktu: iso(m.waktu.berhenti), keadaan: "berhenti" }];
  }
  const s = SELESAI_SAMPAI[status];
  return jalur.map((l, i) => ({
    ...l,
    keadaan: i <= s ? "selesai" : i === s + 1 ? "aktif" : "belum",
  }));
}

export function statusPesanan(m: MasukanStatusPesanan): HasilStatusPesanan {
  const status = kodeStatusPesanan(m);
  return { status, kelompok: kelompokPesanan(status), langkah: langkahPesanan(m, status) };
}
