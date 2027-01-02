// T-052c pesanan individu ("Beli sendiri", T-051) → pemenuhan pasca cut-off (T-040). Fungsi murni.
// Sumber: docs/flow/pembayaran.md §10.2.5 (CodDiterbitkan → "pesanan boleh masuk picking"; pesanan Xendit baru
// boleh picking setelah LUNAS), §12.4; docs/spec/T-040-picking-daftar-antar.md; T-009 §2 (PermintaanPicking).
//
// SATU jalur "pesanan individu siap diproses": COD terbit (event `cod-terbit:{invoice}`) dan Xendit LUNAS
// (webhook / saldo menutup penuh) sama-sama berakhir di outbox PICKING `picking:{invoice_id}:v1` yang dikirim
// job T-019 yang sama dengan picking grup, lalu G12-individu (paket DIKEMAS) di transaksi penandaan TERKIRIM.
//
// Kontrak Gudang (T-009 v0.4) hanya mengenal `grupId` + `anggotaId`. Pesanan individu dikirim sebagai "grup
// beranggota satu": `grupId` = `anggotaId` = invoice_id (UUID, tanpa PII, tanpa field `pesananId`). Penamaan
// field di kontrak Gudang untuk pesanan individu = keputusan terbuka (lihat laporan T-052c).
import { permintaanPickingSchema, type PermintaanPicking } from "@nekat/shared";

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuid(nilai: string): string {
  const v = nilai.toLowerCase();
  if (!POLA_UUID.test(v)) throw new Error("ID harus UUID");
  return v;
}

/** `picking:{invoice_id}:v1` — satu permintaan picking per pesanan individu (deterministik, idempoten). */
export function kunciPickingIndividu(invoiceId: string): string {
  return `picking:${uuid(invoiceId)}:v1`;
}

export type KeputusanSiapIndividu =
  /** Boleh masuk picking sekarang. */
  | "SIAP"
  /** Belum: tagihan Xendit masih menunggu bayar. */
  | "TUNGGU"
  /** Tidak akan pernah masuk picking (batal / kedaluwarsa / bukan pesanan individu). */
  | "LEWATI";

/**
 * Kapan pesanan individu boleh diproses (picking + paket). pembayaran.md §10.2.5: COD boleh begitu terbit
 * (DITERBITKAN, dibayar tunai saat diantar); Xendit hanya setelah LUNAS. COD LUNAS (tunai sudah dikonfirmasi)
 * tetap SIAP agar penandaan picking yang tertinggal tidak menghilangkan paket. TEMPO/LUNAS (T-087) → SIAP.
 */
/**
 * Tabel kebenaran SATU predikat "invoice siap diproses" (T-087, Temuan K-4): metode → status yang boleh masuk
 * picking/paket. Fungsi SQL `invoice_siap_diproses(metode, status)` (migrasi 0040) wajib identik; dijaga tes
 * paritas TMP-I-21. TEMPO (T-086): tagihan tempo diproses seperti pesanan lunas sejak terbit.
 */
export const SIAP_DIPROSES: Readonly<Record<"COD" | "XENDIT" | "TEMPO", readonly string[]>> = {
  COD: ["DITERBITKAN", "LUNAS"],
  XENDIT: ["LUNAS"],
  TEMPO: ["TEMPO", "LUNAS"],
};

/** Predikat murni padanan `invoice_siap_diproses` SQL (tanpa penanda batal pesanan). */
export function invoiceSiapDiproses(metodeBayar: string, statusInvoice: string): boolean {
  if (metodeBayar !== "COD" && metodeBayar !== "XENDIT" && metodeBayar !== "TEMPO") return false;
  return SIAP_DIPROSES[metodeBayar].includes(statusInvoice);
}

export function keputusanSiapIndividu(o: {
  readonly jenisPesanan: string;
  readonly metodeBayar: string;
  readonly statusInvoice: string;
  /** T-063 IND-08: pesanan ditandai batal (slot batal; Xendit LUNAS tetap LUNAS tetapi dananya kembali). */
  readonly dibatalkan?: boolean;
}): KeputusanSiapIndividu {
  if (o.jenisPesanan !== "INDIVIDU" || o.dibatalkan === true) return "LEWATI";
  if (o.metodeBayar === "COD") {
    return o.statusInvoice === "DITERBITKAN" || o.statusInvoice === "LUNAS" ? "SIAP" : "LEWATI";
  }
  if (o.metodeBayar === "XENDIT") {
    if (o.statusInvoice === "LUNAS") return "SIAP";
    return o.statusInvoice === "DITERBITKAN" ? "TUNGGU" : "LEWATI";
  }
  if (o.metodeBayar === "TEMPO") {
    // T-087 (K-4): tagihan tempo terbit langsung berstatus TEMPO dan diproses seperti pesanan lunas.
    return invoiceSiapDiproses("TEMPO", o.statusInvoice) ? "SIAP" : "LEWATI";
  }
  return "LEWATI";
}

/**
 * Permintaan picking individu ikut gelombang pasca cut-off slotnya (T-040): tidak dikirim sebelum
 * `cut_off_pada` slot; pesanan yang lunas setelah cut-off dikirim segera.
 */
export function kirimSetelahPickingIndividu(cutOffSlot: Date, sekarang: Date): Date {
  return new Date(Math.max(cutOffSlot.getTime(), sekarang.getTime()));
}

export interface MasukanPickingIndividu {
  readonly invoiceId: string;
  readonly gudangId: string;
  readonly slot: { readonly tanggal: string; readonly mulai: string; readonly selesai: string };
  readonly caraKirim: "ANTAR_RUMAH" | "DROP_POINT";
  readonly dropPointId: string | null;
  /** Baris BARANG aktif: qty satuan dasar per baris (IG-04). SKU sama dijumlahkan. */
  readonly baris: readonly { readonly skuId: string; readonly qtySatuanDasar: number }[];
}

/**
 * Susun PermintaanPicking individu (TANPA PII, skema ketat T-009 §2). null = tidak ada unit untuk dipicking
 * (semua baris batal) → pesanan tidak masuk picking.
 */
export function susunPickingIndividu(m: MasukanPickingIndividu): PermintaanPicking | null {
  const per = new Map<string, number>();
  for (const b of m.baris) {
    if (!Number.isSafeInteger(b.qtySatuanDasar) || b.qtySatuanDasar < 0) {
      throw new Error("qty satuan dasar tidak sah");
    }
    if (b.qtySatuanDasar === 0) continue;
    per.set(b.skuId, (per.get(b.skuId) ?? 0) + b.qtySatuanDasar);
  }
  if (per.size === 0) return null;
  const id = uuid(m.invoiceId);
  return permintaanPickingSchema.parse({
    grupId: id,
    lokasiId: m.gudangId,
    kunciIdempotensi: kunciPickingIndividu(id),
    slotKirim: { tanggal: m.slot.tanggal, mulai: m.slot.mulai, selesai: m.slot.selesai },
    baris: [...per.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([skuId, qty]) => ({
        anggotaId: id,
        skuId,
        qty,
        caraKirim: m.caraKirim,
        dropPointId: m.caraKirim === "DROP_POINT" ? m.dropPointId : null,
      })),
  });
}

/**
 * Tanda "bayar tunai Rp X" di daftar antar (pembayaran.md §10.2–§10.3): hanya pesanan COD yang tunainya belum
 * dikonfirmasi (DITERBITKAN) dan masih ada sisa bayar. Hanya jumlah (tanpa rincian saldo/total) — cukup untuk
 * kurir menagih. Selain itu null.
 */
export function bayarTunaiDaftarAntar(o: {
  readonly metodeBayar: string | null;
  readonly statusInvoice: string | null;
  readonly sisaBayarRp: number | null;
}): number | null {
  if (o.metodeBayar !== "COD" || o.statusInvoice !== "DITERBITKAN") return null;
  if (o.sisaBayarRp === null || !Number.isSafeInteger(o.sisaBayarRp) || o.sisaBayarRp <= 0) {
    return null;
  }
  return o.sisaBayarRp;
}

/** Teks tanda COD untuk lembar kurir, mis. "Bayar tunai Rp125.000" (titik ribuan, tanpa pembulatan). */
export function teksBayarTunai(rp: number): string {
  const s = String(rp).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `Bayar tunai Rp${s}`;
}

/**
 * Paket individu boleh diubah status kirimnya oleh admin? (lapis repo, setara syarat "grup DIPROSES" pada
 * paket grup). Pesanan dibatalkan (COD ditolak / gagal antar melewati batas) → tidak.
 */
export function paketIndividuBolehDiubah(o: {
  readonly metodeBayar: string;
  readonly statusInvoice: string;
  /** T-063 IND-08: pesanan ditandai batal karena slot batal (Xendit LUNAS tetap LUNAS). */
  readonly dibatalkan?: boolean;
}): boolean {
  return keputusanSiapIndividu({ jenisPesanan: "INDIVIDU", ...o }) === "SIAP";
}

/**
 * Batas galat berulang (TEKNIS, bukan angka bisnis) sebelum satu pesanan individu berhenti dicoba setiap menit
 * dan masuk antrean tinjauan admin (pil racun: event / invoice yang selalu gagal tidak berputar selamanya).
 */
export const MAKS_GALAT_SIAP_INDIVIDU = 10;

/**
 * Alasan "dilewati" yang butuh tinjauan admin: data rusak (pesanan/slot hilang, tanpa barang) atau slot antar
 * sudah lewat (backfill / tertinggal). Dilewati karena status invoice (`STATUS_*`: batal, kedaluwarsa) = wajar.
 */
export function perluTinjauanSiapIndividu(alasan: string): boolean {
  return !alasan.startsWith("STATUS_");
}
