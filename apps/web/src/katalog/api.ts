// Klien API katalog pembeli (apps/api/src/katalog/rute.ts, T-025). Tipe di sini mengikuti skema
// respons NYATA API; tidak ada field karangan. T-064: `slug` (DP-01) dan harga per sesi
// `hargaAktif`/`hargaCoret`/`keteranganHarga` (KP-01) sudah dikirim API. Field T-008 lain yang belum ada
// (foto.alt, teksStatus, promoPerProduk, stok TERBATAS/sisa) sengaja TIDAK dipakai.
//
// T-027/T-028: `promo` di API main masih selalu `null`; PR #52 (T-032) mengirim bentuk promo
// engine-harga §7 TANPA nominal (`{ label, berlakuSampai }`, U-09 DEFAULT "label saja"). Kartu dan
// detail menerima keduanya; bentuk lain → null (tidak tampil).
//
// Respons divalidasi ringan di klien: kartu yang tidak lolos (mis. harga bukan integer, kode satuan
// di luar P-03) DIBUANG dan dicatat tanpa data pribadi (T-008 R5, TC-UI-09, TC-UI-28).
import { isRupiah, STATUS_STOK_TAMPIL, type StatusStok } from "@nekat/shared";
import { minta } from "../api/klien";
import {
  isKodeSatuan,
  tampilanDariKatalog,
  tampilanSesiKatalog,
  type HargaKatalog,
  type HargaSesi,
  type KodeSatuan,
  type TampilanHargaKartu,
} from "../harga/format";

/** Batas API (rute.ts): q 2–100 karakter, perHalaman ≤ 50. */
export const PANJANG_CARI_MIN = 2;
export const PANJANG_CARI_MAKS = 100;
export const PER_HALAMAN = 20;

export interface RingkasKategori {
  readonly kode: string;
  readonly nama: string;
}

export interface SatuanKartu {
  readonly id: string;
  readonly kode: KodeSatuan;
  readonly isi: number;
  readonly harga: HargaKatalog;
  /** K-20: false = tombol beli nonaktif (HABIS). IG-02: "sedang dicek" tetap true (tagihan ditahan). */
  readonly tersedia: boolean;
  readonly statusStok: StatusStok;
  readonly labelStok: string | null;
}

/** Promo terpisah dari harga (CLAUDE.md, PG-6). Tanpa nominal (U-09 DEFAULT). */
export interface PromoKartu {
  readonly label: string;
  /** ISO-8601 dengan offset; null = tanpa batas tanggal. */
  readonly berlakuSampai: string | null;
}

/** Panjang maksimum label promo yang ditampilkan (kartu sempit); lebih panjang → promo dibuang. */
export const PANJANG_LABEL_PROMO_MAKS = 60;

export interface KartuProdukApi {
  readonly id: string;
  /** T-064 (DP-01): slug URL; null = pakai id. */
  readonly slug: string | null;
  readonly nama: string;
  readonly gambarUrl: string | null;
  readonly kategori: RingkasKategori;
  readonly subkategori: RingkasKategori | null;
  readonly satuan: SatuanKartu;
  readonly jumlahPilihanSatuan: number;
  readonly tersedia: boolean;
  readonly statusStok: StatusStok;
  readonly labelStok: string | null;
  /** null = tanpa promo (main kini selalu null; PR #52 bisa mengirim). Promo terpisah dari harga. */
  readonly promo: PromoKartu | null;
}

export interface HalamanProduk {
  readonly produk: readonly KartuProdukApi[];
  readonly halaman: number;
  readonly perHalaman: number;
  readonly total: number;
  readonly totalHalaman: number;
}

export interface KategoriApi {
  readonly kode: string;
  readonly nama: string;
  readonly jumlahProduk: number;
  readonly subkategori: readonly { kode: string; nama: string; jumlahProduk: number }[];
}

export interface DetailProdukApi {
  readonly id: string;
  /** T-064 (DP-01): slug URL kanonis; null = pakai id. */
  readonly slug: string | null;
  readonly nama: string;
  readonly gambarUrl: string | null;
  readonly tersedia: boolean;
  readonly statusStok: StatusStok;
  readonly labelStok: string | null;
  /** Semua satuan jual tayang, urutan respons (varian demi varian). */
  readonly satuan: readonly SatuanKartu[];
  /** T-028: deskripsi teks biasa (bukan HTML); null bila kosong. */
  readonly deskripsi: string | null;
  /** T-028: kategori untuk tautan kembali; null bila tidak dikirim / tidak valid. */
  readonly kategori: RingkasKategori | null;
  /**
   * T-028: id satuan yang tampil di KARTU (server `satuanUtamaId`). Pilihan bawaan detail = satuan ini,
   * agar harga pertama yang terlihat di detail sama dengan kartu (PG-6). null bila tidak dikirim.
   */
  readonly satuanUtamaId: string | null;
  /** T-028: nama varian SKU per id satuan (null = varian tanpa nama). */
  readonly namaVarian: Readonly<Record<string, string | null>>;
  /** T-028: promo terpisah dari harga (PR #52 / T-032); null = tanpa promo atau bentuk tidak dikenal. */
  readonly promo: PromoKartu | null;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isStrAtauNull = (x: unknown): x is string | null => x === null || typeof x === "string";
const isBulatPositif = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) > 0;
const isStatus = (x: unknown): x is StatusStok =>
  isStr(x) && (STATUS_STOK_TAMPIL as readonly string[]).includes(x);

function laporBuang(alasan: string, id: unknown) {
  // Tanpa PII: hanya ID produk/satuan & alasan.
  console.error(`katalog: data dibuang (${alasan})`, { id: isStr(id) ? id : null });
}

/** Promo dari respons; bentuk tidak dikenal / tidak valid → null (tidak ditampilkan). */
export function kePromo(x: unknown): PromoKartu | null {
  if (!isObj(x)) return null;
  const label = isStr(x["label"]) ? x["label"].trim() : "";
  const sampai = x["berlakuSampai"] ?? null;
  if (label === "" || label.length > PANJANG_LABEL_PROMO_MAKS) return null;
  if (sampai !== null && !(isStr(sampai) && !Number.isNaN(Date.parse(sampai)))) return null;
  return { label, berlakuSampai: sampai };
}

/**
 * PG-6: satu-satunya jalan dari satuan katalog ke tampilan harga kartu & detail (T-028). Kartu dan detail
 * memanggil fungsi ini dengan satuan yang sama → teks harga identik. T-064 (KP-01): memakai konteks harga
 * SESI dari server (harga grup bila tepat satu grup berjalan yang syaratnya terpenuhi).
 */
export function tampilanSatuan(s: SatuanKartu): TampilanHargaKartu {
  return tampilanSesiKatalog(s.harga);
}

/**
 * Konteks KATALOG apa adanya (harga satuan + chip Belanja Bareng), untuk keranjang biasa (H-04, beli
 * sendiri): barang di sana dibayar harga satuan, bukan harga grup.
 */
export function tampilanSatuanKatalog(s: SatuanKartu): TampilanHargaKartu {
  return tampilanDariKatalog(s.harga);
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const keSlug = (x: unknown): string | null =>
  typeof x === "string" && x.length <= 100 && SLUG.test(x) ? x : null;

const KETERANGAN = ["GRUP_BERLAKU", "GROSIR_TIDAK_TERSEDIA"] as const;

/**
 * Harga sesi (KP-01) dari respons. Tidak sah (angka bukan rupiah, harga aktif > harga satuan, coret ≤
 * aktif, keterangan tak dikenal) → null = konteks KATALOG (tidak pernah menampilkan angka yang ragu).
 */
function keHargaSesi(h: Obj): HargaSesi | null {
  const k = h["keteranganHarga"];
  if (k === undefined || k === null) return null;
  if (!(KETERANGAN as readonly unknown[]).includes(k)) return null;
  const aktif = h["hargaAktif"];
  const coret = h["hargaCoret"] ?? null;
  const satuan = h["hargaSatuan"];
  if (!isRupiah(aktif) || !isRupiah(satuan) || aktif > satuan) return null;
  if (coret !== null && !(isRupiah(coret) && coret > aktif)) return null;
  return {
    hargaAktif: aktif,
    hargaCoret: coret,
    keteranganHarga: k as (typeof KETERANGAN)[number],
  };
}

function keRingkas(x: unknown): RingkasKategori | null {
  return isObj(x) && isStr(x["kode"]) && isStr(x["nama"])
    ? { kode: x["kode"], nama: x["nama"] }
    : null;
}

/** Satuan jual dari respons; null bila tidak valid (harga tidak valid = tidak tayang). */
export function keSatuan(x: unknown): SatuanKartu | null {
  if (!isObj(x) || !isStr(x["id"])) return null;
  const harga = x["harga"];
  if (!isKodeSatuan(x["kode"])) {
    laporBuang("kode satuan di luar P-03", x["id"]);
    return null;
  }
  if (
    !isObj(harga) ||
    !isRupiah(harga["hargaSatuan"]) ||
    !(harga["hargaBelanjaBareng"] === null || isRupiah(harga["hargaBelanjaBareng"]))
  ) {
    laporBuang("harga tidak valid", x["id"]);
    return null;
  }
  if (
    !isBulatPositif(x["isi"]) ||
    typeof x["tersedia"] !== "boolean" ||
    !isStatus(x["statusStok"]) ||
    !isStrAtauNull(x["labelStok"])
  ) {
    laporBuang("satuan tidak valid", x["id"]);
    return null;
  }
  // Pertahanan: HABIS tidak pernah bisa dibeli, apa pun nilai `tersedia` (K-20). IG-02: "sedang dicek"
  // boleh masuk keranjang (tagihan ditahan sampai stok terkonfirmasi).
  const tersedia = x["tersedia"] && x["statusStok"] !== "HABIS";
  return {
    id: x["id"],
    kode: x["kode"],
    isi: x["isi"],
    harga: {
      hargaSatuan: harga["hargaSatuan"],
      hargaBelanjaBareng: harga["hargaBelanjaBareng"],
      sesi: keHargaSesi(harga),
    },
    tersedia,
    statusStok: x["statusStok"],
    labelStok: x["labelStok"],
  };
}

export function keKartu(x: unknown): KartuProdukApi | null {
  if (!isObj(x)) return null;
  const kategori = keRingkas(x["kategori"]);
  const sub = x["subkategori"] === null ? null : keRingkas(x["subkategori"]);
  const satuan = keSatuan(x["satuan"]);
  if (
    !isStr(x["id"]) ||
    !isStr(x["nama"]) ||
    !isStrAtauNull(x["gambarUrl"]) ||
    kategori === null ||
    (x["subkategori"] !== null && sub === null) ||
    satuan === null ||
    !isBulatPositif(x["jumlahPilihanSatuan"]) ||
    typeof x["tersedia"] !== "boolean" ||
    !isStatus(x["statusStok"]) ||
    !isStrAtauNull(x["labelStok"])
  ) {
    if (satuan !== null) laporBuang("kartu tidak valid", x["id"]);
    return null;
  }
  return {
    id: x["id"],
    slug: keSlug(x["slug"]),
    nama: x["nama"],
    gambarUrl: x["gambarUrl"],
    kategori,
    subkategori: sub,
    satuan,
    jumlahPilihanSatuan: x["jumlahPilihanSatuan"],
    tersedia: x["tersedia"] && x["statusStok"] !== "HABIS",
    statusStok: x["statusStok"],
    labelStok: x["labelStok"],
    promo: kePromo(x["promo"]),
  };
}

function keHalaman(x: unknown): HalamanProduk {
  if (!isObj(x) || !Array.isArray(x["produk"])) throw new Error("respons katalog tidak valid");
  const angka = (k: string) => (Number.isSafeInteger(x[k]) ? (x[k] as number) : 0);
  return {
    produk: x["produk"].map(keKartu).filter((k): k is KartuProdukApi => k !== null),
    halaman: angka("halaman"),
    perHalaman: angka("perHalaman"),
    total: angka("total"),
    totalHalaman: angka("totalHalaman"),
  };
}

function keKategori(x: unknown): KategoriApi[] {
  if (!isObj(x) || !Array.isArray(x["kategori"])) throw new Error("respons kategori tidak valid");
  const hasil: KategoriApi[] = [];
  for (const k of x["kategori"] as unknown[]) {
    if (
      !isObj(k) ||
      !isStr(k["kode"]) ||
      !isStr(k["nama"]) ||
      !Number.isSafeInteger(k["jumlahProduk"])
    )
      continue;
    const sub = Array.isArray(k["subkategori"]) ? (k["subkategori"] as unknown[]) : [];
    hasil.push({
      kode: k["kode"],
      nama: k["nama"],
      jumlahProduk: k["jumlahProduk"] as number,
      subkategori: sub.flatMap((s) =>
        isObj(s) && isStr(s["kode"]) && isStr(s["nama"]) && Number.isSafeInteger(s["jumlahProduk"])
          ? [{ kode: s["kode"], nama: s["nama"], jumlahProduk: s["jumlahProduk"] as number }]
          : [],
      ),
    });
  }
  return hasil;
}

export function keDetail(x: unknown): DetailProdukApi {
  if (
    !isObj(x) ||
    !isStr(x["id"]) ||
    !isStr(x["nama"]) ||
    !Array.isArray(x["varian"]) ||
    !isStatus(x["statusStok"])
  )
    throw new Error("respons detail tidak valid");
  const satuan: SatuanKartu[] = [];
  const namaVarian: Record<string, string | null> = {};
  const lihat = new Set<string>();
  for (const v of x["varian"] as unknown[]) {
    if (!isObj(v) || !Array.isArray(v["satuan"])) continue;
    const nama = isStr(v["nama"]) && v["nama"].trim() !== "" ? v["nama"].trim() : null;
    for (const s of v["satuan"] as unknown[]) {
      const hasil = keSatuan(s);
      // id ganda (data rusak) → hanya entri pertama, agar pilihan radio tidak bentrok.
      if (!hasil || lihat.has(hasil.id)) continue;
      lihat.add(hasil.id);
      satuan.push(hasil);
      namaVarian[hasil.id] = nama;
    }
  }
  const deskripsi = isStr(x["deskripsi"]) && x["deskripsi"].trim() !== "" ? x["deskripsi"] : null;
  return {
    id: x["id"],
    slug: keSlug(x["slug"]),
    nama: x["nama"],
    gambarUrl: isStr(x["gambarUrl"]) ? x["gambarUrl"] : null,
    tersedia: x["tersedia"] === true && x["statusStok"] !== "HABIS",
    statusStok: x["statusStok"],
    labelStok: isStr(x["labelStok"]) ? x["labelStok"] : null,
    satuan,
    deskripsi,
    kategori: keRingkas(x["kategori"]),
    satuanUtamaId: isStr(x["satuanUtamaId"]) ? x["satuanUtamaId"] : null,
    namaVarian,
    promo: kePromo(x["promo"]),
  };
}

function qs(param: Record<string, string | number | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(param)) if (v !== undefined && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

export async function ambilKategori(zona: string | undefined, signal?: AbortSignal) {
  return keKategori(
    await minta<unknown>(`/api/katalog/kategori${qs({ zona })}`, signal ? { signal } : undefined),
  );
}

export interface SaringanProduk {
  readonly zona: string | undefined;
  readonly kategori: string | undefined;
  readonly subkategori: string | undefined;
  readonly q: string | undefined;
}

export async function ambilProduk(s: SaringanProduk, halaman: number, signal?: AbortSignal) {
  const url = `/api/katalog/produk${qs({
    zona: s.zona,
    kategori: s.kategori,
    subkategori: s.subkategori,
    q: s.q,
    halaman,
    perHalaman: PER_HALAMAN,
  })}`;
  return keHalaman(await minta<unknown>(url, signal ? { signal } : undefined));
}

/**
 * Kunci cache detail produk; SAMA dengan keranjang (H-04) agar data tidak diambil dua kali. `id` = id
 * produk ATAU slug (T-064 DP-01; API menerima keduanya).
 */
export function kunciDetail(id: string, zona: string | undefined) {
  return ["katalog", "detail", id, zona ?? null] as const;
}

/** Awalan semua query katalog (harga per sesi KP-01 → disegarkan saat sesi/grup berubah). */
export const KUNCI_KATALOG = ["katalog"] as const;

export async function ambilDetail(id: string, zona: string | undefined, signal?: AbortSignal) {
  const url = `/api/katalog/produk/${encodeURIComponent(id)}${qs({ zona })}`;
  return keDetail(await minta<unknown>(url, signal ? { signal } : undefined));
}

/** Kata kunci yang dikirim ke API: dipangkas, ≤ 100 karakter; < 2 karakter = tidak mencari. */
export function normalisasiCari(q: string): string | undefined {
  const t = q.trim().replace(/\s+/g, " ").slice(0, PANJANG_CARI_MAKS).trim();
  return t.length >= PANJANG_CARI_MIN ? t : undefined;
}
