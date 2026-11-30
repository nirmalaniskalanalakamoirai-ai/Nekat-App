// Syarat grup & harga keranjang grup (T-022a). Fungsi murni di atas snapshot katalog (T-025) yang SAMA
// dengan sumber harga kartu/detail (PG-6) dan engine harga T-020 (`jenisHargaBaris`).
//
// - Syarat (engine-harga §5.2, K-17, F-30, K-23): akun berbarang ≥ minAkun ∧ total grup ≥ minimum
//   (konfigurasi). Total K-23 = Σ Harga Belanja Bareng (= Harga Mitra Grosir, K-14; Harga Satuan bila
//   tidak berlaku, K-27/P-21) × qty, termasuk PPN, sebelum diskon, tanpa biaya admin & ongkir.
// - Baris yang satuannya tidak tayang (tanpa harga) tidak dihitung ke akun berbarang maupun total.
// - Harga per baris: syarat terpenuhi → `jenisHargaBaris(…, true)` (Harga Mitra Grosir walau 1 pcs, K-09);
//   belum → `jenisHargaBaris(…, false)` (Harga Satuan / GROSIR_MOQ, K-18) + Harga Belanja Bareng sebagai info.
import { keRupiah, type Rupiah } from "@nekat/shared";
import { jenisHargaBaris } from "../harga/baris.js";
import type { JenisHargaBaris } from "../harga/tipe.js";
import type { InfoSatuanKatalog } from "../katalog/tipe.js";
import {
  galatGrup,
  type KeteranganHarga,
  type KonfigurasiGrup,
  type StatusPengumpulan,
  type StatusSyaratGrup,
} from "./tipe.js";

export type SatuanPerId = ReadonlyMap<string, InfoSatuanKatalog>;

export interface BarisKeranjangGrup {
  readonly akunId: string;
  readonly satuanJualId: string;
  readonly qty: number;
}

function kali(harga: Rupiah, qty: number): Rupiah {
  const v = harga * qty;
  if (!Number.isSafeInteger(v)) throw galatGrup("QTY_TIDAK_VALID");
  return keRupiah(v);
}

function tambah(a: Rupiah, b: Rupiah): Rupiah {
  const v = a + b;
  if (!Number.isSafeInteger(v)) throw galatGrup("QTY_TIDAK_VALID");
  return keRupiah(v);
}

/** Harga dasar total K-23 untuk satu satuan tayang; `null` = tidak tayang (tidak dihitung). */
export function hargaDasarSyarat(info: InfoSatuanKatalog | undefined): Rupiah | null {
  if (!info) return null;
  return info.satuan.harga.hargaBelanjaBareng ?? info.satuan.harga.hargaSatuan;
}

export function hitungSyaratGrup(
  baris: readonly BarisKeranjangGrup[],
  satuan: SatuanPerId,
  k: Pick<KonfigurasiGrup, "minAkun" | "minTotalRp">,
): StatusSyaratGrup {
  const akun = new Set<string>();
  let total = keRupiah(0);
  for (const b of baris) {
    if (b.qty <= 0) continue;
    const h = hargaDasarSyarat(satuan.get(b.satuanJualId));
    if (h === null) continue;
    akun.add(b.akunId);
    total = tambah(total, kali(h, b.qty));
  }
  const akunBerbarang = akun.size;
  const kurangAkun = Math.max(0, k.minAkun - akunBerbarang);
  const kurangRupiah = k.minTotalRp === null ? null : keRupiah(Math.max(0, k.minTotalRp - total));
  return {
    akunBerbarang,
    totalGrup: total,
    kurangAkun,
    kurangRupiah,
    // Minimum belum dikonfigurasi = belum memenuhi (agen tidak mengisi angka K-23).
    terpenuhi: kurangAkun === 0 && kurangRupiah === 0,
    minAkun: k.minAkun,
    minTotal: k.minTotalRp,
  };
}

/** T-004 §4.1: DIBUKA (< minAkun akun berbarang) ⇄ AKTIF (≥ minAkun; "terbuka", F-15). */
export function statusPengumpulan(s: StatusSyaratGrup): StatusPengumpulan {
  return s.akunBerbarang >= s.minAkun ? "AKTIF" : "DIBUKA";
}

export interface HargaBarisGrup {
  /** Harga per satuan jual yang berlaku sekarang (belum mengikat sampai tagihan terbit, K-15). */
  readonly hargaAktif: Rupiah;
  readonly jenisHarga: JenisHargaBaris;
  readonly hargaSatuan: Rupiah;
  /** Harga Belanja Bareng sebagai info, hanya bila syarat BELUM terpenuhi (engine-harga §5.1). */
  readonly hargaGrup: Rupiah | null;
  /** Harga Satuan riil bila > harga aktif (P-17). */
  readonly hargaCoret: Rupiah | null;
  readonly keteranganHarga: KeteranganHarga;
  readonly subtotal: Rupiah;
  /** Perbandingan K-18 (harga sendiri vs harga bila syarat grup terpenuhi). */
  readonly subtotalSendiri: Rupiah;
  readonly subtotalGrup: Rupiah;
}

/** `null` = satuan tidak tayang / tidak bisa dihargai (tidak bisa dibeli). */
export function hargaBarisGrup(
  info: InfoSatuanKatalog | undefined,
  qty: number,
  syaratTerpenuhi: boolean,
): HargaBarisGrup | null {
  if (!info || qty <= 0) return null;
  const aktif = jenisHargaBaris(info.tabel, qty, syaratTerpenuhi);
  const sendiri = jenisHargaBaris(info.tabel, qty, false);
  const grup = jenisHargaBaris(info.tabel, qty, true);
  if (!aktif.ok || !sendiri.ok || !grup.ok) return null;
  const hargaSatuan = info.satuan.harga.hargaSatuan;
  const h = aktif.nilai;
  let keterangan: KeteranganHarga = null;
  if (syaratTerpenuhi) {
    keterangan =
      h.jenis === "GRUP"
        ? "GRUP_BERLAKU"
        : h.info.some(
              (m) => m.kode === "GROSIR_TIDAK_TERSEDIA" || m.kode === "GRUP_TIDAK_DIAKTIFKAN",
            )
          ? "GROSIR_TIDAK_TERSEDIA"
          : null;
  }
  return {
    hargaAktif: h.harga,
    jenisHarga: h.jenis,
    hargaSatuan,
    hargaGrup: syaratTerpenuhi ? null : info.satuan.harga.hargaBelanjaBareng,
    hargaCoret: hargaSatuan > h.harga ? hargaSatuan : null,
    keteranganHarga: keterangan,
    subtotal: kali(h.harga, qty),
    subtotalSendiri: kali(sendiri.nilai.harga, qty),
    subtotalGrup: kali(grup.nilai.harga, qty),
  };
}

export interface RincianBarisGrup {
  readonly satuanJualId: string;
  readonly qty: number;
  readonly info: InfoSatuanKatalog | null;
  readonly harga: HargaBarisGrup | null;
}

export interface RincianKeranjangGrup {
  readonly baris: readonly RincianBarisGrup[];
  /** Σ subtotal baris yang bisa dibeli (harga aktif). */
  readonly total: Rupiah;
  readonly totalSendiri: Rupiah;
  readonly totalGrup: Rupiah;
  /** `totalSendiri − totalGrup` (≥ 0 karena pagar Satuan ≥ Mitra Grosir). */
  readonly hemat: Rupiah;
}

/** Rincian keranjang SATU akun (K-32: hanya milik akun sesi). Urutan masukan dipertahankan. */
export function rincianKeranjangGrup(
  barisSaya: readonly Omit<BarisKeranjangGrup, "akunId">[],
  satuan: SatuanPerId,
  syarat: StatusSyaratGrup,
): RincianKeranjangGrup {
  let total = keRupiah(0);
  let totalSendiri = keRupiah(0);
  let totalGrup = keRupiah(0);
  const baris = barisSaya.map((b): RincianBarisGrup => {
    const info = satuan.get(b.satuanJualId) ?? null;
    const harga = hargaBarisGrup(info ?? undefined, b.qty, syarat.terpenuhi);
    if (harga) {
      total = tambah(total, harga.subtotal);
      totalSendiri = tambah(totalSendiri, harga.subtotalSendiri);
      totalGrup = tambah(totalGrup, harga.subtotalGrup);
    }
    return { satuanJualId: b.satuanJualId, qty: b.qty, info, harga };
  });
  return {
    baris,
    total,
    totalSendiri,
    totalGrup,
    hemat: keRupiah(Math.max(0, totalSendiri - totalGrup)),
  };
}
