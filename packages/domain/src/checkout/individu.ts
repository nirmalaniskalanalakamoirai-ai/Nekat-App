// Pesanan individu "Beli sendiri" (F-27, T-051). Fungsi murni, deterministik, waktu sebagai argumen.
// Spesifikasi: docs/flow/pembayaran.md §3.5 (urutan kunci pesanan individu), §4.1 I1/I2, §9, §10.2;
// keputusan F-27 (harga satuan di luar grup), K-31 (COD hanya individu), K-57 (skema), K-59 (COD antar rumah),
// P-18 (batas COD vs total sebelum saldo).
//
// Harga: engine T-020 yang SAMA dengan kartu produk (`snapshotBaris` T-033b dengan syarat grup TIDAK terpenuhi)
// → SATUAN, atau GROSIR_MOQ bila qty ≥ MOQ Mitra Grosir (P-05). Sel SATUAN tidak valid/kosong → satuan tidak
// tayang → PRODUK_TIDAK_TAYANG (gagal tertutup: produk tidak bisa dibeli sendiri). Tidak ada harga/margin yang
// diisi di sini; tidak ada baris di bawah modal (PG-1 tanpa PPN + CHECK DB).
// Belum diputuskan → TIDAK diterapkan (gagal tertutup, dicatat sebagai keputusan terbuka di laporan T-051):
//   - promo (diskon / gratis ongkir) untuk pesanan individu: tidak diterapkan;
//   - biaya admin pesanan individu: tidak ditagih (`biaya_admin.per_akun_per_grup` khusus grup, K-06/K-26).
import { keRupiah, type Rupiah } from "@nekat/shared";
import type { SatuanPerId } from "../grup/keranjang.js";
import { cekLantaiBaris, snapshotBaris, type KonteksSnapshotBaris } from "./susun.js";
import { GalatCheckout, type BarisBarangRencana, type StatusPpn } from "./tipe.js";

const MAKS = BigInt(Number.MAX_SAFE_INTEGER);

/** Batas teknis isi satu pesanan (bukan angka bisnis): mencegah permintaan raksasa. */
export const MAKS_BARIS_PESANAN_INDIVIDU = 50;
export const MAKS_QTY_BARIS_INDIVIDU = 9_999;

export type CaraKirimIndividu = "ANTAR_RUMAH" | "DROP_POINT";
/** K-57: cara pelunasan invoice. XENDIT = QRIS/VA (e-wallet menyusul), COD = tunai saat diterima. */
export type MetodeBayarIndividu = "XENDIT" | "COD";

export interface BarisPermintaanIndividu {
  readonly satuanJualId: string;
  readonly qty: number;
}

export interface MasukanSusunIndividu {
  readonly baris: readonly BarisPermintaanIndividu[];
  /** Snapshot katalog gudang zona tujuan (INTERNAL: memuat modal). */
  readonly satuan: SatuanPerId;
  readonly konfig: KonteksSnapshotBaris["konfig"];
  readonly caraKirim: CaraKirimIndividu;
  /** Ongkir satu kiriman dari kalkulator T-031 (0 untuk drop point). */
  readonly ongkirRp: number;
  readonly sekarang: Date;
}

export interface RencanaIndividu {
  readonly baris: readonly BarisBarangRencana[];
  readonly subtotalBarangRp: Rupiah;
  readonly potonganRp: Rupiah;
  readonly biayaAdminRp: Rupiah;
  readonly ongkirRp: Rupiah;
  readonly subsidiOngkirRp: Rupiah;
  /** subtotal − potongan + biaya admin + ongkir − subsidi (CHECK `invoice_total_konsisten`). */
  readonly totalRp: Rupiah;
  readonly statusPpn: StatusPpn;
}

export type HasilSusunIndividu =
  | { readonly ok: true; readonly rencana: RencanaIndividu }
  | { readonly ok: false; readonly galat: GalatCheckout };

const banding = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rp(v: bigint): Rupiah {
  if (v < 0n || v > MAKS) throw new GalatCheckout("NOMINAL_TIDAK_VALID");
  return keRupiah(Number(v));
}

/** Baris permintaan sah: 1..50 baris, qty bulat 1..9999, satuan unik. Urut satuanJualId (deterministik). */
export function normalkanBarisIndividu(
  baris: readonly BarisPermintaanIndividu[],
): BarisPermintaanIndividu[] {
  if (baris.length === 0 || baris.length > MAKS_BARIS_PESANAN_INDIVIDU) {
    throw new GalatCheckout("PESANAN_TIDAK_VALID");
  }
  const lihat = new Set<string>();
  for (const b of baris) {
    if (!Number.isSafeInteger(b.qty) || b.qty < 1 || b.qty > MAKS_QTY_BARIS_INDIVIDU) {
      throw new GalatCheckout("PESANAN_TIDAK_VALID");
    }
    if (lihat.has(b.satuanJualId)) throw new GalatCheckout("PESANAN_TIDAK_VALID");
    lihat.add(b.satuanJualId);
  }
  return [...baris]
    .map((b) => ({ satuanJualId: b.satuanJualId, qty: b.qty }))
    .sort((a, b) => banding(a.satuanJualId, b.satuanJualId));
}

function susun(m: MasukanSusunIndividu): RencanaIndividu {
  const baris = normalkanBarisIndividu(m.baris);
  const tidakTayang = baris.filter((b) => !m.satuan.has(b.satuanJualId)).map((b) => b.satuanJualId);
  if (tidakTayang.length > 0) {
    throw new GalatCheckout("PRODUK_TIDAK_TAYANG", { satuanJualIds: tidakTayang });
  }
  if (!Number.isSafeInteger(m.ongkirRp) || m.ongkirRp < 0) {
    throw new GalatCheckout("NOMINAL_TIDAK_VALID");
  }
  if (m.caraKirim === "DROP_POINT" && m.ongkirRp !== 0) {
    throw new GalatCheckout("NOMINAL_TIDAK_VALID");
  }
  const ctx: KonteksSnapshotBaris = { konfig: m.konfig, sekarang: m.sekarang };
  const hasil: BarisBarangRencana[] = baris.map((b) => {
    const dasar = snapshotBaris(m.satuan.get(b.satuanJualId), b.satuanJualId, b.qty, false, ctx);
    const lengkap = { ...dasar, potonganRp: keRupiah(0), subsidiOngkirRp: keRupiah(0) };
    // Tanpa promo: lantai modal tetap diperiksa (pertahanan berlapis, β tidak relevan).
    cekLantaiBaris(lengkap, null);
    return lengkap;
  });
  const subtotal = hasil.reduce((s, b) => s + BigInt(b.nilaiRp), 0n);
  const ongkir = BigInt(m.ongkirRp);
  return {
    baris: hasil,
    subtotalBarangRp: rp(subtotal),
    potonganRp: keRupiah(0),
    biayaAdminRp: keRupiah(0),
    ongkirRp: rp(ongkir),
    subsidiOngkirRp: keRupiah(0),
    totalRp: rp(subtotal + ongkir),
    statusPpn: hasil.every((b) => b.bebasPpn) ? "BEBAS_PPN" : "MENUNGGU_KONSULTAN",
  };
}

/** Susun rencana tagihan pesanan individu. Dipakai SAMA oleh pratinjau dan penerbitan (data dibaca ulang). */
export function susunTagihanIndividu(m: MasukanSusunIndividu): HasilSusunIndividu {
  try {
    return { ok: true, rencana: susun(m) };
  } catch (e) {
    if (e instanceof GalatCheckout) return { ok: false, galat: e };
    throw e;
  }
}

export interface MasukanCekSlotIndividu {
  readonly metode: MetodeBayarIndividu;
  readonly statusSlot: string;
  readonly cutOffPada: Date;
  readonly zonaSlotId: string;
  /** Zona tujuan (alamat / drop point) dari DB; null = zona tidak aktif. */
  readonly zonaTujuanId: string | null;
  /** `invoice.ttl_menit` (TT-02). Wajib untuk XENDIT; null → gagal tertutup. Tidak dipakai COD. */
  readonly ttlMenit: number | null;
  readonly sekarang: Date;
}

/**
 * Guard slot & zona (dicek di dalam kunci `slot_kirim` FOR SHARE oleh repo):
 * - zona tujuan aktif dan sama dengan zona slot;
 * - slot DIBUKA;
 * - XENDIT: `sekarang + TTL ≤ cut-off` (A-04, sama dengan grup: tagihan harus bisa lunas sebelum picking);
 * - COD: `sekarang < cut-off` (tidak ada TTL; barang dibayar saat diterima).
 */
export function cekSlotIndividu(m: MasukanCekSlotIndividu): void {
  if (m.zonaTujuanId === null || m.zonaTujuanId !== m.zonaSlotId) {
    throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
  }
  if (m.statusSlot !== "DIBUKA") throw new GalatCheckout("SLOT_DITUTUP");
  if (m.metode === "XENDIT") {
    if (m.ttlMenit === null || !Number.isSafeInteger(m.ttlMenit) || m.ttlMenit <= 0) {
      throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
    }
    if (m.sekarang.getTime() + m.ttlMenit * 60_000 > m.cutOffPada.getTime()) {
      throw new GalatCheckout("MELEWATI_BATAS_TERBIT");
    }
  } else if (m.sekarang.getTime() >= m.cutOffPada.getTime()) {
    throw new GalatCheckout("MELEWATI_BATAS_TERBIT");
  }
}

export type TujuanIndividu =
  | { readonly jenis: "ALAMAT"; readonly alamatId: string }
  | { readonly jenis: "DROP_POINT"; readonly dropPointId: string }
  /** LG-01: web hanya mengenal kode drop point dari GET /api/zona. */
  | { readonly jenis: "DROP_POINT"; readonly dropPointKode: string };

export interface PermintaanPesananIndividu {
  readonly baris: readonly BarisPermintaanIndividu[];
  readonly tujuan: TujuanIndividu;
  readonly slotId: string;
  readonly metode: MetodeBayarIndividu;
  readonly pakaiSaldo: boolean;
}

/**
 * Sidik isi permintaan (kunci idempotensi klien dipakai ulang dengan isi berbeda → KUNCI_DIPAKAI, bukan
 * pesanan kedua). Tidak memuat nominal: nominal selalu dihitung server.
 */
export function sidikPermintaanIndividu(p: PermintaanPesananIndividu): string {
  const baris = [...p.baris]
    .map((b) => [b.satuanJualId, b.qty] as const)
    .sort((a, b) => banding(a[0], b[0]));
  const t = p.tujuan;
  const tujuan =
    t.jenis === "ALAMAT"
      ? ["A", t.alamatId]
      : "dropPointId" in t
        ? ["D", t.dropPointId]
        : ["K", t.dropPointKode];
  return JSON.stringify([baris, tujuan, p.slotId, p.metode, p.pakaiSaldo]);
}

/** Kunci outbox event `CodDiterbitkan` (pembayaran.md §10.2.5, §12.4). */
export const kunciCodDiterbitkan = (invoiceId: string) => `cod-terbit:${invoiceId}`;

/** `log_audit.jenis` penerbitan pesanan individu. */
export const JENIS_AUDIT_TERBIT_INDIVIDU = "PESANAN_INDIVIDU_TERBIT";
