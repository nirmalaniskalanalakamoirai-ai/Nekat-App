// T-038 import CSV produk: rencana impor (fungsi murni) — validasi per baris memakai domain YANG SAMA dengan panel
// produk T-036 (`cekProduk`, `tentukanIsiSatuan`) dan panel harga T-037 (`terapkanUbahHarga`, `nilaiPanelHarga`,
// `galatSimpanHarga`, peringatan/perubahan tayang/dampak promo). Tidak ada aturan harga baru di sini.
//
// - Baris dikelompokkan per PRODUK. Pagar harga (≥ modal, urutan level P-22, kemasan P-14) dinilai atas keadaan
//   akhir seluruh produk, jadi satu galat di kelompok → SEMUA baris produk itu tidak diterapkan (IC-03). Baris
//   produk lain tetap diterapkan (engine-harga §8.2, TC-HE-44).
// - Sel kosong = nilai tersimpan TIDAK berubah (P-11); produk/satuan baru dengan harga kosong = tidak tayang.
//   `HAPUS` = kosongkan. Tidak ada salin otomatis antar level/satuan (AH-11) dan tidak ada angka bawaan.
// - Hasil per baris: BARU / UBAH / TETAP / GALAT + alasan; `tanda` deterministik (tanpa id acak) dipakai untuk
//   memastikan konfirmasi menerapkan PERSIS yang dilihat admin di pratinjau.
import { LABEL_LEVEL } from "../harga/pesan.js";
import { LEVEL_HARGA, type KonfigurasiHarga, type LevelHarga } from "../harga/tipe.js";
import type { AturanDiskon } from "../promo/tipe.js";
import {
  dampakPromoBaru,
  dampakPromoHarga,
  galatSimpanHarga,
  isianSatuan,
  nilaiPanelHarga,
  perubahanTayang,
  peringatanHarga,
  snapshotLogHarga,
  terapkanUbahHarga,
  type DataHargaProduk,
  type GalatIsianHarga,
  type HasilPanelHarga,
  type IsianSelAdmin,
  type KategoriHargaMentah,
  type SatuanHargaMentah,
  type SkuHargaMentah,
  type UbahSatuanHarga,
} from "./harga.js";
import {
  KOLOM_BUTUH_IZIN_HARGA,
  KOLOM_HARGA,
  type BarisImpor,
  type GalatBarisImpor,
  type KolomImpor,
} from "./impor-csv.js";
import {
  cekProduk,
  kategoriTerlarangAdmin,
  PESAN_GALAT_PRODUK,
  tentukanIsiSatuan,
  type KategoriUntukProduk,
  type TinjauanKategoriProduk,
} from "./katalog.js";

// ---------------------------------------------------------------------------------------------------
// Konteks (dibaca repo) & hasil
// ---------------------------------------------------------------------------------------------------

export interface KategoriImpor {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
  readonly aktif: boolean;
  readonly induk: {
    readonly id: string;
    readonly kode: string;
    readonly nama: string;
    readonly aktif: boolean;
    readonly berinduk: boolean;
  } | null;
}

export interface SkuAdaImpor {
  readonly skuId: string;
  readonly produkId: string;
}

export interface KonteksRencanaImpor {
  readonly sumber: "local" | "gudang";
  readonly konfigurasiHarga: KonfigurasiHarga;
  readonly sekarang: Date;
  /** Pemegang `harga.ubah`: boleh mengisi kolom modal/harga/MOQ/bebas PPN. */
  readonly bolehUbahHarga: boolean;
  /**
   * Pemegang `produk.ubah`: boleh mengisi kolom produk/satuan (nama, kategori, isi, berat, aktif) — membuat atau
   * mengubah produk lewat impor tunduk pada izin yang sama dengan panel produk T-036 (IC-08).
   */
  readonly bolehUbahProduk: boolean;
  readonly kategori: readonly KategoriImpor[];
  /** Kunci SKU (lihat `kunciSkuImpor`) → SKU yang sudah ada. */
  readonly skuAda: ReadonlyMap<string, SkuAdaImpor>;
  /** Data harga lengkap semua produk yang disentuh berkas (per id produk). */
  readonly produkAda: ReadonlyMap<string, DataHargaProduk>;
  /** Berat tersimpan per satuan jual (gram). */
  readonly beratSatuan: ReadonlyMap<string, number>;
  readonly promo: {
    readonly aturan: readonly AturanDiskon[];
    readonly batasBawahBp: number | null;
  };
  /** Pembuat id entitas baru (uuid). Id TIDAK masuk `tanda`. */
  readonly buatId: () => string;
}

export type AksiBarisImpor = "BARU" | "UBAH" | "TETAP" | "GALAT";

export interface PeringatanBarisImpor {
  readonly kode: string;
  readonly pesan: string;
}

/** Nilai sebelum → sesudah satu kolom (teks tampilan, tanpa pembulatan). Untuk pratinjau, tidak masuk tanda. */
export interface PerubahanKolomImpor {
  readonly kolom: KolomImpor;
  readonly sebelum: string | null;
  readonly sesudah: string | null;
}

export interface HasilBarisImpor {
  readonly nomor: number;
  readonly skuSumber: string | null;
  readonly kodeSatuan: string | null;
  readonly nama: string | null;
  readonly aksi: AksiBarisImpor;
  readonly produkBaru: boolean;
  /** Status tayang setelah impor (null bila GALAT). */
  readonly tayang: boolean | null;
  readonly alasanTidakTayang: readonly string[];
  readonly kolomBerubah: readonly KolomImpor[];
  /** Nilai sebelum → sesudah untuk `kolomBerubah` (kolom harga hanya boleh ditampilkan ke pemegang harga.ubah). */
  readonly perubahan: readonly PerubahanKolomImpor[];
  readonly galat: readonly GalatBarisImpor[];
  readonly peringatan: readonly PeringatanBarisImpor[];
  /** Id entitas (terisi bila tidak GALAT). Untuk log; tidak masuk tanda. */
  readonly produkId: string | null;
  readonly skuId: string | null;
  readonly satuanJualId: string | null;
}

export interface UbahProdukImpor {
  readonly nama?: string;
  readonly kategoriId?: string;
  readonly aktif?: boolean;
  readonly tinjauanKategori?: TinjauanKategoriProduk;
}

export interface RencanaProdukImpor {
  readonly produkId: string;
  readonly baru: boolean;
  /** Produk baru: nilai lengkap. */
  readonly produkBaru: {
    readonly nama: string;
    readonly kategoriId: string;
    readonly aktif: boolean;
    readonly tinjauanKategori: TinjauanKategoriProduk;
  } | null;
  /** Produk lama: hanya field yang berubah (null = tidak ada). */
  readonly ubahProduk: UbahProdukImpor | null;
  /** Kata mencurigakan di nama → antrean tinjauan KATEGORI (sama dengan T-036). */
  readonly kataMencurigakan: readonly string[];
  readonly skuBaru: readonly { readonly id: string; readonly kodeSku: string }[];
  readonly satuanBaru: readonly {
    readonly id: string;
    readonly skuId: string;
    readonly jenis: string;
    readonly isiSatuanDasar: number;
    readonly beratGram: number;
  }[];
  readonly ubahBerat: readonly { readonly satuanJualId: string; readonly beratGram: number }[];
  /** Keadaan harga sebelum (satuan baru sudah disisipkan kosong) & sesudah. */
  readonly sebelum: DataHargaProduk;
  readonly sesudah: DataHargaProduk;
  readonly hargaBerubah: boolean;
  /** Status tayang & kode alasan per satuan jual (ditulis ke `satuan_jual`, sama dengan T-037). */
  readonly tayang: ReadonlyMap<
    string,
    { readonly tayang: boolean; readonly alasan: readonly string[] }
  >;
  readonly nomorBaris: readonly number[];
}

export interface RencanaImpor {
  readonly baris: readonly HasilBarisImpor[];
  readonly produk: readonly RencanaProdukImpor[];
  readonly ringkas: {
    readonly total: number;
    readonly baru: number;
    readonly ubah: number;
    readonly tetap: number;
    readonly galat: number;
  };
  /** Tanda deterministik hasil pratinjau (bandingkan pratinjau vs konfirmasi). */
  readonly tanda: string;
}

// ---------------------------------------------------------------------------------------------------
// Bantuan
// ---------------------------------------------------------------------------------------------------

/** Kunci pencarian SKU: mode lokal = `sku.kode_sku` (huruf besar, sama dengan panel); Gudang = id sumber apa adanya. */
export function kunciSkuImpor(skuSumber: string, sumber: "local" | "gudang"): string {
  return sumber === "local" ? skuSumber.toUpperCase() : skuSumber;
}

function normTeks(t: string): string {
  return t.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function slug(t: string): string {
  return normTeks(t)
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function cocokKategori(k: { kode: string; nama: string }, teks: string): boolean {
  return k.kode === slug(teks) || k.kode === normTeks(teks) || normTeks(k.nama) === normTeks(teks);
}

type HasilKategori =
  | { readonly ok: true; readonly k: KategoriImpor }
  | { readonly ok: false; readonly kode: string; readonly pesan: string };

/** Cocokkan teks kategori + subkategori (kode atau nama) ke kategori tersimpan. Teks terlarang → ditolak. */
export function cariKategoriImpor(
  daftar: readonly KategoriImpor[],
  kategori: string,
  subkategori: string,
): HasilKategori {
  const kandidat = daftar.filter(
    (k) => k.induk !== null && cocokKategori(k, subkategori) && cocokKategori(k.induk, kategori),
  );
  const terlarangTeks =
    kategoriTerlarangAdmin(slug(kategori)) || kategoriTerlarangAdmin(slug(subkategori));
  if (kandidat.length !== 1) {
    if (terlarangTeks) {
      return {
        ok: false,
        kode: "KATEGORI_TERLARANG",
        pesan: PESAN_GALAT_PRODUK.KATEGORI_TERLARANG,
      };
    }
    return {
      ok: false,
      kode: kandidat.length === 0 ? "KATEGORI_TIDAK_ADA" : "KATEGORI_AMBIGU",
      pesan:
        kandidat.length === 0
          ? "Kategori/subkategori tidak ditemukan. Pakai kode atau nama kategori yang ada di panel."
          : "Nama kategori cocok dengan lebih dari satu subkategori. Pakai kode kategori.",
    };
  }
  const k = kandidat[0];
  if (!k) return { ok: false, kode: "KATEGORI_TIDAK_ADA", pesan: "Kategori tidak ditemukan." };
  return { ok: true, k };
}

function keKategoriProduk(k: KategoriImpor): KategoriUntukProduk {
  return {
    id: k.id,
    kode: k.kode,
    aktif: k.aktif,
    induk: k.induk && { kode: k.induk.kode, aktif: k.induk.aktif },
  };
}

function keKategoriHarga(k: KategoriImpor): KategoriHargaMentah {
  return {
    id: k.id,
    kode: k.kode,
    aktif: k.aktif,
    induk: k.induk && {
      id: k.induk.id,
      kode: k.induk.kode,
      aktif: k.induk.aktif,
      berinduk: k.induk.berinduk,
    },
  };
}

function kolomGalatHarga(g: GalatIsianHarga): KolomImpor | null {
  if (g.bidang === "sel" && g.level !== null) return KOLOM_HARGA[g.level];
  if (g.bidang === "modal" || g.bidang === "timpaan") return "modal";
  if (g.bidang === "moq") return "moq_grosir";
  return null;
}

function samaIsian(a: IsianSelAdmin | null, b: IsianSelAdmin | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Maksimal nomor baris yang disebut dalam satu pesan (CWE-770: pesan tidak tumbuh kuadratik). */
export const MAKS_NOMOR_DI_PESAN = 10;

/** "2, 3, 4" atau "2, 3, … 11 dan 4.990 lainnya". */
export function daftarNomorBaris(nomor: readonly number[]): string {
  const awal = nomor.slice(0, MAKS_NOMOR_DI_PESAN).join(", ");
  const sisa = nomor.length - MAKS_NOMOR_DI_PESAN;
  return sisa > 0 ? `${awal} dan ${sisa.toLocaleString("id-ID")} lainnya` : awal;
}

/** Kolom produk/satuan (butuh `produk.ubah`). */
export const KOLOM_BUTUH_IZIN_PRODUK: readonly KolomImpor[] = [
  "nama",
  "kategori",
  "subkategori",
  "isi",
  "berat_gram",
  "aktif",
];

function teksIsian(x: IsianSelAdmin | null): string | null {
  if (x === null) return null;
  return x.mode === "PERSEN"
    ? `${x.persen.replace(".", ",")}%`
    : `Rp${x.rupiah.toLocaleString("id-ID")}`;
}
const teksRp = (n: number | null) => (n === null ? null : `Rp${n.toLocaleString("id-ID")}`);

// ---------------------------------------------------------------------------------------------------
// Rencana
// ---------------------------------------------------------------------------------------------------

interface BarisKelompok {
  readonly b: BarisImpor;
  readonly kunci: string;
  readonly ada: SkuAdaImpor | null;
}

/**
 * Susun rencana impor dari baris terurai + konteks DB. Murni (deterministik kecuali `buatId`). Dipanggil sekali
 * saat pratinjau dan sekali lagi DI DALAM transaksi konfirmasi atas data segar.
 */
export function rencanakanImpor(
  daftar: readonly BarisImpor[],
  k: KonteksRencanaImpor,
): RencanaImpor {
  const galatBaris = new Map<number, GalatBarisImpor[]>();
  const tambahGalat = (nomor: number, g: GalatBarisImpor) => {
    const a = galatBaris.get(nomor);
    if (a) a.push(g);
    else galatBaris.set(nomor, [g]);
  };
  for (const b of daftar) for (const g of b.galat) tambahGalat(b.nomor, g);

  // Duplikat (sku_sumber, kode_satuan): semua salinan ditolak (engine-harga §8.2).
  const hitungKunci = new Map<string, number[]>();
  for (const b of daftar) {
    if (b.skuSumber === null || b.kodeSatuan === null) continue;
    const kk = `${kunciSkuImpor(b.skuSumber, k.sumber)}|${b.kodeSatuan}`;
    hitungKunci.set(kk, [...(hitungKunci.get(kk) ?? []), b.nomor]);
  }
  for (const nomor of hitungKunci.values()) {
    if (nomor.length < 2) continue;
    for (const n of nomor) {
      tambahGalat(n, {
        kolom: "sku_sumber",
        kode: "BARIS_GANDA",
        pesan: `Ganda (sku_sumber + kode_satuan) di baris ${daftarNomorBaris(nomor)}; semua ditolak.`,
      });
    }
  }

  // Galat per baris yang tidak butuh kelompok: izin harga, timpaan vs mode, SKU baru di mode Gudang.
  const kelompok = new Map<string, BarisKelompok[]>();
  for (const b of daftar) {
    if (!k.bolehUbahHarga) {
      const kolomHarga = b.terisi.filter((c) => KOLOM_BUTUH_IZIN_HARGA.includes(c));
      if (kolomHarga.length > 0) {
        tambahGalat(b.nomor, {
          kolom: kolomHarga[0] ?? null,
          kode: "IZIN_HARGA_DIPERLUKAN",
          pesan: `Kolom ${kolomHarga.join(", ")} butuh izin harga.ubah. Kosongkan kolom itu atau minta admin harga.`,
        });
      }
    }
    if (!k.bolehUbahProduk) {
      const kolomProduk = b.terisi.filter((c) => KOLOM_BUTUH_IZIN_PRODUK.includes(c));
      if (kolomProduk.length > 0) {
        tambahGalat(b.nomor, {
          kolom: kolomProduk[0] ?? null,
          kode: "IZIN_PRODUK_DIPERLUKAN",
          pesan: `Kolom ${kolomProduk.join(", ")} butuh izin produk.ubah. Kosongkan kolom itu atau minta admin produk.`,
        });
      }
    }
    const adaTimpaan = b.alasanTimpaan !== null || b.kedaluwarsaTimpaan !== null;
    if (k.sumber === "local" && adaTimpaan) {
      tambahGalat(b.nomor, {
        kolom: "alasan_timpaan",
        kode: "TIMPAAN_HANYA_GUDANG",
        pesan:
          "Mode lokal: isi kolom modal saja. Timpaan modal hanya untuk sumber stok Gudang (P-25).",
      });
    }
    if (k.sumber === "gudang") {
      if (b.modal.jenis === "NILAI" && b.alasanTimpaan === null) {
        tambahGalat(b.nomor, {
          kolom: "alasan_timpaan",
          kode: "ALASAN_TIMPAAN_WAJIB",
          pesan:
            "Sumber stok = Gudang: modal di CSV menjadi timpaan modal dan wajib diberi alasan_timpaan (P-25).",
        });
      }
      if (b.modal.jenis !== "NILAI" && adaTimpaan) {
        tambahGalat(b.nomor, {
          kolom: "alasan_timpaan",
          kode: "TIMPAAN_TANPA_MODAL",
          pesan: "alasan_timpaan/kedaluwarsa_timpaan hanya diisi bersama kolom modal.",
        });
      }
    }
    // IC-03: dikelompokkan berdasarkan sku_sumber saja — baris dengan kode_satuan kosong/tidak sah (sudah bergalat)
    // tetap masuk kelompok produknya sehingga seluruh produk tidak diterapkan.
    if (b.skuSumber === null) continue;
    const kunci = kunciSkuImpor(b.skuSumber, k.sumber);
    const ada = k.skuAda.get(kunci) ?? null;
    if (!ada && k.sumber !== "local") {
      tambahGalat(b.nomor, {
        kolom: "sku_sumber",
        kode: "SKU_DARI_GUDANG",
        pesan:
          "Sumber stok = Gudang: SKU baru harus berasal dari Gudang. sku_sumber ini belum ada di NEKAT.",
      });
    }
    // IC-03: baris bergalat TETAP dikelompokkan, agar produknya ikut tidak diterapkan.
    const kunciProduk = ada ? ada.produkId : `baru:${kunci}`;
    kelompok.set(kunciProduk, [...(kelompok.get(kunciProduk) ?? []), { b, kunci, ada }]);
  }

  const hasilPer = new Map<number, HasilBarisImpor>();
  const rencanaProduk: RencanaProdukImpor[] = [];
  const kosongHasil = (b: BarisImpor): HasilBarisImpor => ({
    nomor: b.nomor,
    skuSumber: b.skuSumber,
    kodeSatuan: b.kodeSatuan,
    nama: b.nama,
    aksi: "GALAT",
    produkBaru: false,
    tayang: null,
    alasanTidakTayang: [],
    kolomBerubah: [],
    perubahan: [],
    galat: galatBaris.get(b.nomor) ?? [],
    peringatan: [],
    produkId: null,
    skuId: null,
    satuanJualId: null,
  });

  for (const anggota of kelompok.values()) {
    const bergalat = anggota.filter(({ b }) => galatBaris.has(b.nomor)).map(({ b }) => b.nomor);
    const r: ReturnType<typeof rencanakanProduk> =
      bergalat.length > 0
        ? { ok: false, galat: new Map(bergalat.map((n) => [n, galatBaris.get(n) ?? []])) }
        : rencanakanProduk(anggota, k);
    if (r.ok) {
      for (const h of r.baris) hasilPer.set(h.nomor, h);
      if (r.rencana) rencanaProduk.push(r.rencana);
    } else {
      const nomorGalat = [...r.galat.keys()].sort((a, b) => a - b);
      const idLama = anggota[0]?.ada?.produkId;
      const namaLama = idLama ? (k.produkAda.get(idLama)?.produk.nama ?? null) : null;
      for (const { b } of anggota) {
        const sendiri = r.galat.get(b.nomor);
        hasilPer.set(b.nomor, {
          ...kosongHasil(b),
          nama: b.nama ?? namaLama,
          galat:
            sendiri && sendiri.length > 0
              ? sendiri
              : [
                  {
                    kolom: null,
                    kode: "BARIS_LAIN_GALAT",
                    pesan: `Produk yang sama bermasalah di baris ${daftarNomorBaris(nomorGalat)}; semua baris produk ini tidak diterapkan.`,
                  },
                ],
        });
      }
    }
  }

  const baris = daftar.map((b) => hasilPer.get(b.nomor) ?? kosongHasil(b));
  const ringkas = {
    total: baris.length,
    baru: baris.filter((x) => x.aksi === "BARU").length,
    ubah: baris.filter((x) => x.aksi === "UBAH").length,
    tetap: baris.filter((x) => x.aksi === "TETAP").length,
    galat: baris.filter((x) => x.aksi === "GALAT").length,
  };
  return { baris, produk: rencanaProduk, ringkas, tanda: tandaRencana(baris) };
}

/** Tanda deterministik: aksi, galat, peringatan, kolom berubah, tayang per baris (tanpa id/nominal). */
export function tandaRencana(baris: readonly HasilBarisImpor[]): string {
  return baris
    .map((x) =>
      [
        String(x.nomor),
        x.aksi,
        x.galat.map((g) => `${g.kolom ?? ""}:${g.kode}`).join(","),
        x.peringatan.map((p) => p.kode).join(","),
        x.kolomBerubah.join(","),
        x.tayang === null ? "-" : x.tayang ? "1" : "0",
      ].join("|"),
    )
    .join("\n");
}

type HasilKelompok =
  | {
      readonly ok: true;
      readonly baris: HasilBarisImpor[];
      readonly rencana: RencanaProdukImpor | null;
    }
  | { readonly ok: false; readonly galat: Map<number, GalatBarisImpor[]> };

function rencanakanProduk(
  anggota: readonly BarisKelompok[],
  k: KonteksRencanaImpor,
): HasilKelompok {
  const galat = new Map<number, GalatBarisImpor[]>();
  const g = (nomor: number, x: GalatBarisImpor) => {
    galat.set(nomor, [...(galat.get(nomor) ?? []), x]);
  };
  const semua = (x: GalatBarisImpor) => {
    for (const { b } of anggota) g(b.nomor, x);
  };
  const gagal = (): HasilKelompok => ({ ok: false, galat });

  // Nilai tingkat produk harus konsisten antar baris produk yang sama.
  function unik<T>(ambil: (b: BarisImpor) => T | null, kolom: KolomImpor): T | null {
    const nilai = anggota.map(({ b }) => ambil(b)).filter((v): v is T => v !== null);
    const beda = [...new Set(nilai.map((v) => JSON.stringify(v)))];
    if (beda.length > 1) {
      for (const { b } of anggota) {
        if (ambil(b) !== null) {
          g(b.nomor, {
            kolom,
            kode: "KONFLIK_ANTAR_BARIS",
            pesan: `Isian ${kolom} berbeda antar baris produk yang sama.`,
          });
        }
      }
      return null;
    }
    return nilai[0] ?? null;
  }
  const nama = unik((b) => b.nama, "nama");
  const katTeks = unik((b) => b.kategori, "kategori");
  const subTeks = unik((b) => b.subkategori, "subkategori");
  const bebasPpn = unik((b) => b.bebasPpn, "bebas_ppn");
  const aktifBaru = unik((b) => b.aktif, "aktif");
  if (galat.size > 0) return gagal();

  const lama = anggota[0]?.ada ? (k.produkAda.get(anggota[0].ada.produkId) ?? null) : null;
  const baru = lama === null;
  if (!baru && anggota.some(({ ada }) => ada === null)) {
    // Tidak terjadi (kunci kelompok = produkId), dijaga agar rencana tidak pernah salah produk.
    semua({ kolom: null, kode: "INTERNAL", pesan: "Kelompok produk tidak konsisten." });
    return gagal();
  }
  if (!baru && anggota.some(({ ada }) => ada && !k.produkAda.has(ada.produkId))) {
    semua({ kolom: null, kode: "PRODUK_TIDAK_ADA", pesan: "Produk SKU ini tidak ditemukan." });
    return gagal();
  }

  // Kategori
  let kategoriBaru: KategoriImpor | null = null;
  if (katTeks !== null || subTeks !== null) {
    if (katTeks === null || subTeks === null) {
      semua({
        kolom: katTeks === null ? "kategori" : "subkategori",
        kode: "KATEGORI_TIDAK_LENGKAP",
        pesan: "Isi kategori DAN subkategori bersamaan.",
      });
      return gagal();
    }
    const hk = cariKategoriImpor(k.kategori, katTeks, subTeks);
    if (!hk.ok) {
      semua({ kolom: "subkategori", kode: hk.kode, pesan: hk.pesan });
      return gagal();
    }
    kategoriBaru = hk.k;
  }
  if (baru) {
    if (nama === null)
      semua({ kolom: "nama", kode: "WAJIB_DIISI", pesan: "Produk baru: nama wajib diisi." });
    if (kategoriBaru === null) {
      semua({
        kolom: "kategori",
        kode: "WAJIB_DIISI",
        pesan: "Produk baru: kategori dan subkategori wajib diisi.",
      });
    }
    if (galat.size > 0) return gagal();
  }

  // Aturan produk T-036 (P-24 kategori terlarang, subkategori aktif, kata mencurigakan di nama).
  let tinjauan: TinjauanKategoriProduk = lama
    ? (lama.produk.tinjauanKategori as TinjauanKategoriProduk)
    : "TIDAK_PERLU";
  let kataMencurigakan: readonly string[] = [];
  const namaAkhir = nama ?? lama?.produk.nama ?? "";
  const kategoriBerubah = kategoriBaru !== null && kategoriBaru.id !== lama?.kategori.id;
  const namaBerubah = nama !== null && nama !== lama?.produk.nama;
  const aktifAkhir = aktifBaru ?? lama?.produk.aktif ?? true;
  const mengaktifkan = lama !== null && aktifAkhir && !lama.produk.aktif;
  if (baru || namaBerubah || kategoriBerubah || mengaktifkan) {
    const kat: KategoriUntukProduk | null = kategoriBaru
      ? keKategoriProduk(kategoriBaru)
      : lama
        ? {
            id: lama.kategori.id,
            kode: lama.kategori.kode,
            aktif: lama.kategori.aktif,
            induk: lama.kategori.induk && {
              kode: lama.kategori.induk.kode,
              aktif: lama.kategori.induk.aktif,
            },
          }
        : null;
    const hp = cekProduk({
      nama: namaAkhir,
      kategori: kat,
      ...(lama
        ? {
            sebelum: { nama: lama.produk.nama, tinjauanKategori: tinjauan },
            periksaKategori: kategoriBerubah || mengaktifkan,
          }
        : {}),
    });
    if (!hp.ok) {
      semua({ kolom: "subkategori", kode: hp.galat, pesan: PESAN_GALAT_PRODUK[hp.galat] });
      return gagal();
    }
    tinjauan = hp.tinjauanKategori;
    kataMencurigakan = hp.kataMencurigakan;
  }

  // Dasar: produk lama, atau produk baru kosong (agen tidak mengisi angka).
  const produkId = lama?.produk.id ?? k.buatId();
  const dasarKategori = lama ? lama.kategori : kategoriBaru ? keKategoriHarga(kategoriBaru) : null;
  if (dasarKategori === null) return gagal(); // tidak terjadi: produk baru tanpa kategori sudah ditolak
  const skuMutable: { k: SkuHargaMentah; satuan: SatuanHargaMentah[] }[] = (lama?.sku ?? []).map(
    (x) => ({ k: x, satuan: [...x.satuan] }),
  );
  const skuBaru: { id: string; kodeSku: string }[] = [];
  const satuanBaru: RencanaProdukImpor["satuanBaru"][number][] = [];
  const ubahBerat: { satuanJualId: string; beratGram: number }[] = [];
  const satuanBaris = new Map<number, { skuId: string; s: SatuanHargaMentah; baru: boolean }>();
  const beratLama = (id: string) => k.beratSatuan.get(id) ?? null;

  for (const { b, kunci, ada } of anggota) {
    let sk = ada ? skuMutable.find((x) => x.k.id === ada.skuId) : undefined;
    if (!sk) {
      const sudah = skuBaru.find((x) => x.kodeSku === kunci);
      sk = sudah ? skuMutable.find((x) => x.k.id === sudah.id) : undefined;
    }
    if (!sk) {
      const id = k.buatId();
      skuBaru.push({ id, kodeSku: kunci });
      sk = { k: { id, kodeSku: kunci, namaVarian: null, aktif: true, satuan: [] }, satuan: [] };
      skuMutable.push(sk);
    }
    const jenis = b.kodeSatuan ?? "";
    let s = sk.satuan.find((x) => x.jenis === jenis);
    if (!s) {
      const isi = tentukanIsiSatuan(b.kodeSatuan ?? "PCS_1", b.isi);
      if (!isi.ok) g(b.nomor, { kolom: "isi", kode: "ISI_TIDAK_VALID", pesan: isi.pesan });
      if (b.beratGram === null) {
        g(b.nomor, {
          kolom: "berat_gram",
          kode: "WAJIB_DIISI",
          pesan: "Satuan jual baru: berat_gram wajib diisi.",
        });
      }
      if (!isi.ok || b.beratGram === null) continue;
      s = {
        id: k.buatId(),
        jenis,
        isiSatuanDasar: isi.isi,
        moqMitraGrosir: null,
        bolehGrup: true,
        harga: [],
        modal: { modalRp: null, sumber: null, dataPada: null },
        timpaan: null,
      };
      sk.satuan.push(s);
      satuanBaru.push({
        id: s.id,
        skuId: sk.k.id,
        jenis,
        isiSatuanDasar: isi.isi,
        beratGram: b.beratGram,
      });
      satuanBaris.set(b.nomor, { skuId: sk.k.id, s, baru: true });
      continue;
    }
    if (b.isi !== null && b.isi !== s.isiSatuanDasar) {
      g(b.nomor, {
        kolom: "isi",
        kode: "ISI_TIDAK_BISA_DIUBAH",
        pesan:
          "Isi satuan jual yang sudah ada tidak diubah lewat impor. Kosongkan kolom isi atau ubah di panel produk.",
      });
      continue;
    }
    if (b.beratGram !== null && b.beratGram !== beratLama(s.id)) {
      ubahBerat.push({ satuanJualId: s.id, beratGram: b.beratGram });
    }
    satuanBaris.set(b.nomor, { skuId: sk.k.id, s, baru: false });
  }
  if (galat.size > 0) return gagal();

  const sebelum: DataHargaProduk = {
    produk: lama
      ? lama.produk
      : {
          id: produkId,
          nama: namaAkhir,
          aktif: aktifAkhir,
          bebasPpn: false,
          tinjauanKategori: tinjauan,
        },
    kategori: dasarKategori,
    sku: skuMutable.map((x) => ({ ...x.k, satuan: x.satuan })),
  };

  // Isian harga: KOSONG = nilai tersimpan, HAPUS = null, NILAI = isian (tanpa salin antar level/satuan).
  const ubahSatuan: UbahSatuanHarga[] = [];
  for (const { b } of anggota) {
    const p = satuanBaris.get(b.nomor);
    if (!p) continue;
    const tersimpan = isianSatuan(p.s);
    const sel = {} as Record<LevelHarga, IsianSelAdmin | null>;
    for (const level of LEVEL_HARGA) {
      const h = b.harga[level];
      sel[level] = h.jenis === "KOSONG" ? tersimpan[level] : h.jenis === "HAPUS" ? null : h.nilai;
    }
    const moq =
      b.moqGrosir.jenis === "KOSONG"
        ? p.s.moqMitraGrosir
        : b.moqGrosir.jenis === "HAPUS"
          ? null
          : b.moqGrosir.nilai;
    let u: UbahSatuanHarga = { id: p.s.id, sel, moqMitraGrosir: moq, bolehGrup: p.s.bolehGrup };
    if (k.sumber === "local") {
      if (b.modal.jenis === "HAPUS") u = { ...u, modalRp: null };
      if (b.modal.jenis === "NILAI") u = { ...u, modalRp: b.modal.nilai };
    } else {
      if (b.modal.jenis === "HAPUS" && p.s.timpaan) u = { ...u, timpaan: null };
      if (b.modal.jenis === "NILAI") {
        u = {
          ...u,
          timpaan: {
            modalRp: b.modal.nilai,
            catatan: b.alasanTimpaan ?? "",
            kedaluwarsaPada: b.kedaluwarsaTimpaan,
          },
        };
      }
    }
    ubahSatuan.push(u);
  }

  const t = terapkanUbahHarga(
    sebelum,
    { bebasPpn: bebasPpn ?? undefined, satuan: ubahSatuan },
    k.sumber,
  );
  const barisSatuan = (id: string | null): number[] =>
    anggota
      .filter(({ b }) => id !== null && satuanBaris.get(b.nomor)?.s.id === id)
      .map(({ b }) => b.nomor);
  const petakanGalat = (daftar: readonly GalatIsianHarga[], h: HasilPanelHarga | null) => {
    const label = new Map(
      (h?.sku ?? []).flatMap((x) =>
        x.satuan.map((s) => [s.id, `${x.namaVarian ?? x.kodeSku} · ${s.label}`] as const),
      ),
    );
    for (const x of daftar) {
      const nomor = barisSatuan(x.satuanJualId);
      const item = { kolom: kolomGalatHarga(x), kode: x.kode, pesan: x.pesan };
      if (nomor.length > 0) for (const n of nomor) g(n, item);
      else {
        const lbl = x.satuanJualId ? label.get(x.satuanJualId) : undefined;
        semua({
          ...item,
          kolom: null,
          pesan: `${lbl ? `Satuan lain produk ini (${lbl})` : "Produk ini"}: ${x.pesan}`,
        });
      }
    }
  };
  if (!t.ok) {
    petakanGalat(t.galat, null);
    return gagal();
  }
  const sesudah: DataHargaProduk = {
    produk: {
      ...t.data.produk,
      nama: namaAkhir,
      aktif: aktifAkhir,
      tinjauanKategori: tinjauan,
    },
    kategori: kategoriBaru ? keKategoriHarga(kategoriBaru) : t.data.kategori,
    sku: t.data.sku,
  };

  const hargaBerubah =
    satuanBaru.length > 0 ||
    JSON.stringify(snapshotLogHarga(sebelum)) !== JSON.stringify(snapshotLogHarga(t.data));
  const hSebelum = nilaiPanelHarga(sebelum, k.konfigurasiHarga, k.sekarang);
  const hSesudah = nilaiPanelHarga(sesudah, k.konfigurasiHarga, k.sekarang);
  if (hargaBerubah) {
    petakanGalat(galatSimpanHarga(hSesudah), hSesudah);
    if (galat.size > 0) return gagal();
  }

  // Peringatan (sama dengan panel T-037): peringatan engine BARU, perubahan tayang, dampak promo baru.
  const peringatanPer = new Map<number, PeringatanBarisImpor[]>();
  const tambahP = (id: string | null, p: PeringatanBarisImpor) => {
    const nomor = barisSatuan(id);
    for (const n of nomor.length > 0 ? nomor : anggota.map(({ b }) => b.nomor)) {
      const a = peringatanPer.get(n) ?? [];
      if (!a.some((x) => x.kode === p.kode && x.pesan === p.pesan)) a.push(p);
      peringatanPer.set(n, a);
    }
  };
  const pLama = new Set(
    peringatanHarga(hSebelum).konfirmasi.map(
      (x) => `${x.satuanJualId ?? ""}|${x.level ?? ""}|${x.kode}`,
    ),
  );
  for (const p of peringatanHarga(hSesudah).konfirmasi) {
    if (!pLama.has(`${p.satuanJualId ?? ""}|${p.level ?? ""}|${p.kode}`)) {
      tambahP(p.satuanJualId, { kode: p.kode, pesan: p.pesan });
    }
  }
  const pk = { batasBawahBp: k.promo.batasBawahBp };
  for (const d of dampakPromoBaru(
    dampakPromoHarga(hSebelum, k.promo.aturan, pk, k.konfigurasiHarga),
    dampakPromoHarga(hSesudah, k.promo.aturan, pk, k.konfigurasiHarga),
  )) {
    tambahP(d.satuanJualId, {
      kode: `PROMO_${d.status}`,
      pesan: `Diskon "${d.namaAturan}" akan ${d.status === "TERBLOKIR" ? "terblokir" : "dibatasi"} pagar batas bawah untuk ${LABEL_LEVEL[d.level]}.`,
    });
  }
  if (kataMencurigakan.length > 0) {
    for (const { b } of anggota) {
      const a = peringatanPer.get(b.nomor) ?? [];
      a.push({
        kode: "PERLU_TINJAUAN_KATEGORI",
        pesan:
          "Nama mirip barang terlarang: produk masuk antrean tinjauan dan tidak tayang sampai ditinjau.",
      });
      peringatanPer.set(b.nomor, a);
    }
  }
  const lamaTayang = new Map(perubahanTayang(hSebelum, hSesudah).map((x) => [x.satuanJualId, x]));

  // Hasil per baris
  const tayangPer = new Map(
    hSesudah.sku.flatMap((x) =>
      x.satuan.map((s) => [
        s.id,
        {
          tayang: s.tayang,
          alasan: [...s.alasanLuar, ...s.tabel.alasanTidakTayang.map((m) => m.kode)],
        },
      ]),
    ),
  );
  const sesudahPer = new Map(sesudah.sku.flatMap((x) => x.satuan.map((s) => [s.id, s])));
  const sebelumPer = new Map(sebelum.sku.flatMap((x) => x.satuan.map((s) => [s.id, s])));
  const ubahProduk: { -readonly [K in keyof UbahProdukImpor]: UbahProdukImpor[K] } = {};
  if (lama) {
    if (namaBerubah) ubahProduk.nama = namaAkhir;
    const idKategoriBaru = kategoriBaru?.id ?? null;
    if (kategoriBerubah && idKategoriBaru !== null) ubahProduk.kategoriId = idKategoriBaru;
    if (aktifAkhir !== lama.produk.aktif) ubahProduk.aktif = aktifAkhir;
    if (tinjauan !== lama.produk.tinjauanKategori) ubahProduk.tinjauanKategori = tinjauan;
  }
  const bebasPpnBerubah = bebasPpn !== null && bebasPpn !== sebelum.produk.bebasPpn;

  const baris: HasilBarisImpor[] = anggota.map(({ b }) => {
    const p = satuanBaris.get(b.nomor);
    const id = p?.s.id ?? null;
    const sb = id ? sebelumPer.get(id) : undefined;
    const ss = id ? sesudahPer.get(id) : undefined;
    const berubah: KolomImpor[] = [];
    const perubahan: PerubahanKolomImpor[] = [];
    const catat = (kolom: KolomImpor, sebelum: string | null, sesudah: string | null) => {
      berubah.push(kolom);
      perubahan.push({ kolom, sebelum, sesudah });
    };
    const yaTidak = (v: boolean) => (v ? "ya" : "tidak");
    if (sb && ss) {
      const a = isianSatuan(sb);
      const c = isianSatuan(ss);
      for (const level of LEVEL_HARGA) {
        if (!samaIsian(a[level], c[level])) {
          catat(KOLOM_HARGA[level], teksIsian(a[level]), teksIsian(c[level]));
        }
      }
      if (sb.moqMitraGrosir !== ss.moqMitraGrosir) {
        catat(
          "moq_grosir",
          sb.moqMitraGrosir === null ? null : String(sb.moqMitraGrosir),
          ss.moqMitraGrosir === null ? null : String(ss.moqMitraGrosir),
        );
      }
      if (
        sb.modal.modalRp !== ss.modal.modalRp ||
        sb.modal.sumber !== ss.modal.sumber ||
        JSON.stringify(sb.timpaan) !== JSON.stringify(ss.timpaan)
      ) {
        catat(
          "modal",
          teksRp(sb.timpaan?.modalRp ?? sb.modal.modalRp),
          teksRp(ss.timpaan?.modalRp ?? ss.modal.modalRp),
        );
      }
    }
    const bb = id ? ubahBerat.find((x) => x.satuanJualId === id) : undefined;
    if (id && bb) {
      const l = k.beratSatuan.get(id);
      catat("berat_gram", l === undefined ? null : String(l), String(bb.beratGram));
    }
    if (lama && b.nama !== null && namaBerubah) catat("nama", lama.produk.nama, namaAkhir);
    if (lama && b.kategori !== null && kategoriBerubah) {
      catat("kategori", lama.kategori.kode, kategoriBaru?.kode ?? null);
    }
    if (lama && b.bebasPpn !== null && bebasPpnBerubah) {
      catat("bebas_ppn", yaTidak(sebelum.produk.bebasPpn), yaTidak(!sebelum.produk.bebasPpn));
    }
    if (b.aktif !== null && lama && aktifAkhir !== lama.produk.aktif) {
      catat("aktif", yaTidak(lama.produk.aktif), yaTidak(aktifAkhir));
    }
    const t2 = id ? tayangPer.get(id) : undefined;
    const peringatan = [...(peringatanPer.get(b.nomor) ?? [])];
    const lt = id ? lamaTayang.get(id) : undefined;
    if (lt && !p?.baru) {
      peringatan.push({
        kode: lt.ke ? "MULAI_TAYANG" : "BERHENTI_TAYANG",
        pesan: lt.ke
          ? "Satuan ini akan mulai tayang di katalog."
          : "Satuan ini akan berhenti tayang.",
      });
    }
    return {
      nomor: b.nomor,
      skuSumber: b.skuSumber,
      kodeSatuan: b.kodeSatuan,
      nama: b.nama ?? namaAkhir,
      aksi: p?.baru ? "BARU" : berubah.length > 0 ? "UBAH" : "TETAP",
      produkBaru: baru,
      tayang: t2?.tayang ?? false,
      alasanTidakTayang: t2?.tayang ? [] : (t2?.alasan ?? []),
      kolomBerubah: berubah,
      perubahan,
      galat: [],
      peringatan,
      produkId,
      skuId: p?.skuId ?? null,
      satuanJualId: id,
    };
  });

  const adaUbahProduk = Object.keys(ubahProduk).length > 0;
  const adaPerubahan =
    baru ||
    adaUbahProduk ||
    skuBaru.length > 0 ||
    satuanBaru.length > 0 ||
    ubahBerat.length > 0 ||
    hargaBerubah;
  return {
    ok: true,
    baris,
    rencana: adaPerubahan
      ? {
          produkId,
          baru,
          produkBaru: baru
            ? {
                nama: namaAkhir,
                kategoriId: dasarKategori.id,
                aktif: aktifAkhir,
                tinjauanKategori: tinjauan,
              }
            : null,
          ubahProduk: adaUbahProduk ? ubahProduk : null,
          kataMencurigakan,
          skuBaru,
          satuanBaru,
          ubahBerat,
          sebelum,
          sesudah,
          hargaBerubah,
          tayang: tayangPer,
          nomorBaris: anggota.map(({ b }) => b.nomor),
        }
      : null,
  };
}
