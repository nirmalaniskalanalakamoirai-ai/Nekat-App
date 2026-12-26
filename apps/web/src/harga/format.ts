// Format tampilan harga & satuan (T-008 §0 R9, §1.3). TIDAK menghitung harga: hanya mengubah angka
// integer dari server menjadi teks. Tanpa pembulatan, tanpa singkatan ("rb", "jt"), tanpa spasi.
import { isRupiah } from "@nekat/shared";

const FORMAT_ID = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

/**
 * "Rp12.345". `null` bila nilai bukan rupiah valid (bukan integer aman ≥ 0): pemanggil tidak boleh
 * menampilkan harga sama sekali (lebih baik kosong daripada angka keliru).
 */
export function formatRupiah(nilai: unknown): string | null {
  if (!isRupiah(nilai)) return null;
  return `Rp${FORMAT_ID.format(nilai)}`;
}

/** Kode satuan jual P-03, urutan tetap kecil → besar (T-008 R7). */
export const KODE_SATUAN = ["PCS_1", "PCS_3", "LUSIN", "DUS", "KOLI"] as const;
export type KodeSatuan = (typeof KODE_SATUAN)[number];

export function isKodeSatuan(x: unknown): x is KodeSatuan {
  return typeof x === "string" && (KODE_SATUAN as readonly string[]).includes(x);
}

export interface Satuan {
  readonly kode: KodeSatuan;
  readonly isi: number;
}

/** Label satuan (T-008 §1.3): "1 pcs", "3 pcs", "lusin (isi 12)", "dus (isi 24)", "koli (isi 6)". */
export function labelSatuan(s: Satuan): string {
  switch (s.kode) {
    case "PCS_1":
      return "1 pcs";
    case "PCS_3":
      return "3 pcs";
    case "LUSIN":
      return `lusin (isi ${s.isi})`;
    case "DUS":
      return `dus (isi ${s.isi})`;
    case "KOLI":
      return `koli (isi ${s.isi})`;
  }
}

/** Satuan pendek untuk "/pcs", "Tambah 1 pcs …" (T-008 §1.3). */
export function satuanPendek(kode: KodeSatuan): string {
  switch (kode) {
    case "PCS_1":
      return "pcs";
    case "PCS_3":
      return "3 pcs";
    case "LUSIN":
      return "lusin";
    case "DUS":
      return "dus";
    case "KOLI":
      return "koli";
  }
}

/**
 * Keterangan harga per satuan, turunan SERVER (T-008 §1.3, §7 butir 6). Katalog (T-064, KP-01) mengirimnya
 * per sesi: null = konteks KATALOG; rute grup (T-022a) mengirim per baris.
 */
export type KeteranganHarga = "GRUP_BERLAKU" | "GROSIR_TIDAK_TERSEDIA" | null;

export interface HargaKatalog {
  /** Harga Satuan (termasuk PPN) dari server. */
  readonly hargaSatuan: number;
  /** K-38 "Harga Belanja Bareng"; null = tidak berlaku untuk satuan ini (K-27). */
  readonly hargaBelanjaBareng: number | null;
  /**
   * T-064 (KP-01): konteks harga SESI dari server (kartu = detail). Tidak ada / tidak sah → konteks
   * KATALOG. `keteranganHarga` null = KATALOG.
   */
  readonly sesi?: HargaSesi | null;
}

/** T-064 (KP-01): harga per sesi dari server (sudah divalidasi klien katalog). */
export interface HargaSesi {
  readonly hargaAktif: number;
  readonly hargaCoret: number | null;
  readonly keteranganHarga: KeteranganHarga;
}

/**
 * Masukan blok `Harga` (bagian tampilan dari `TampilanHarga` engine-harga §7). SEMUA angka dari server;
 * klien hanya memilih teks, tidak menghitung (R13). Promo TIDAK termasuk (selalu elemen terpisah).
 */
export interface TampilanHargaKartu {
  /** Harga yang dibayar untuk satuan ini di konteks ini (integer rupiah). */
  readonly hargaAktif: number;
  /** P-17: harga satuan riil; tampil dicoret hanya bila > hargaAktif (R3). */
  readonly hargaCoret: number | null;
  /** K-38: info "Harga Belanja Bareng" (katalog / grup belum terpenuhi). */
  readonly hargaGrup: number | null;
  readonly keterangan: KeteranganHarga;
}

/**
 * PG-6: SATU-SATUNYA jalan dari harga katalog (T-025) ke tampilan harga. Dipakai kartu, detail (T-028),
 * dan baris keranjang sehingga satuan yang sama selalu menghasilkan teks identik. Konteks KATALOG:
 * harga aktif = Harga Satuan, tanpa coret (R3), Harga Belanja Bareng sebagai chip info.
 */
export function tampilanDariKatalog(h: HargaKatalog): TampilanHargaKartu {
  return {
    hargaAktif: h.hargaSatuan,
    hargaCoret: null,
    hargaGrup: h.hargaBelanjaBareng,
    keterangan: null,
  };
}

export interface TeksHarga {
  /** "Rp2.222" dicoret (P-17) atau null. */
  readonly coret: string | null;
  /** Label kecil "Harga Belanja Bareng" di atas angka (keterangan GRUP_BERLAKU) atau null. */
  readonly labelGrup: string | null;
  /** "Rp12.345" */
  readonly aktif: string;
  /** "/pcs" */
  readonly perSatuan: string;
  /** "Harga Belanja Bareng Rp11.111" atau null bila tidak berlaku / tidak valid. */
  readonly chipGrup: string | null;
  /** Nominal chip saja ("Rp11.111"), untuk tata letak dua baris terkendali (label / nominal). */
  readonly nominalGrup: string | null;
  /** K-27: "Tidak dapat Harga Belanja Bareng" atau null. */
  readonly catatan: string | null;
  /** Satu kalimat utuh untuk pembaca layar (T-008 §1.9): dibaca tepat sekali. */
  readonly kalimat: string;
}

export const TEKS_HARGA = {
  belanjaBareng: "Harga Belanja Bareng",
  tidakDapatGrup: "Tidak dapat Harga Belanja Bareng",
  srCoret: "Harga satuan",
} as const;

/**
 * Teks blok `Harga` (T-008 §1.4 aturan 1–7). `null` bila harga aktif tidak valid → harga tidak
 * ditampilkan sama sekali (R5: lebih baik kosong daripada angka keliru).
 */
export function teksHarga(t: TampilanHargaKartu, kode: KodeSatuan): TeksHarga | null {
  const aktif = formatRupiah(t.hargaAktif);
  if (aktif === null) return null;
  const pendek = satuanPendek(kode);
  const k = t.keterangan;
  // R3/P-17: coret hanya harga yang benar-benar lebih tinggi; K-27 tidak pernah memakai coret.
  const coret =
    k !== "GROSIR_TIDAK_TERSEDIA" && t.hargaCoret !== null && t.hargaCoret > t.hargaAktif
      ? formatRupiah(t.hargaCoret)
      : null;
  const labelGrup = k === "GRUP_BERLAKU" ? TEKS_HARGA.belanjaBareng : null;
  // Aturan 4: chip info hanya di konteks tanpa keterangan (katalog / grup belum terpenuhi).
  const nominalGrup = k === null && t.hargaGrup !== null ? formatRupiah(t.hargaGrup) : null;
  const chipGrup = nominalGrup === null ? null : `${TEKS_HARGA.belanjaBareng} ${nominalGrup}`;
  const catatan = k === "GROSIR_TIDAK_TERSEDIA" ? TEKS_HARGA.tidakDapatGrup : null;

  const bagian = [
    coret === null
      ? `${aktif} per ${pendek}`
      : `${TEKS_HARGA.srCoret} ${coret}, sekarang ${aktif} per ${pendek}`,
  ];
  if (labelGrup !== null) bagian.push(labelGrup);
  if (chipGrup !== null) bagian.push(chipGrup);
  if (catatan !== null) bagian.push(catatan);
  return {
    coret,
    labelGrup,
    aktif,
    perSatuan: `/${pendek}`,
    chipGrup,
    nominalGrup,
    catatan,
    kalimat: `${bagian.join(", ")}.`,
  };
}

/**
 * T-064 (KP-01): tampilan harga konteks SESI (kartu & detail). `GRUP_BERLAKU` → harga grup + coret harga
 * satuan; `GROSIR_TIDAK_TERSEDIA` → harga satuan + catatan K-27. Selain itu = konteks KATALOG. Klien
 * tidak menghitung: angka dipakai apa adanya dari server (sudah divalidasi di `keSatuan`).
 */
export function tampilanSesiKatalog(h: HargaKatalog): TampilanHargaKartu {
  const x = h.sesi;
  if (!x?.keteranganHarga) return tampilanDariKatalog(h);
  return {
    hargaAktif: x.hargaAktif,
    hargaCoret: x.keteranganHarga === "GRUP_BERLAKU" ? x.hargaCoret : null,
    hargaGrup: null,
    keterangan: x.keteranganHarga,
  };
}

/** Konteks KATALOG (tanpa grup): `teksHarga(tampilanDariKatalog(h))`. */
export function teksHargaKatalog(harga: HargaKatalog, kode: KodeSatuan): TeksHarga | null {
  return teksHarga(tampilanDariKatalog(harga), kode);
}
