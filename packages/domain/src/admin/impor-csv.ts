// T-038 import CSV produk: pembaca berkas & pengurai baris (fungsi murni). docs/spec/T-038-import-csv.md.
//
// Keamanan pembacaan (T-003 "netralisasi CSV", CWE-1236, CWE-400):
// - Batas ukuran berkas, jumlah baris, dan panjang sel; berkas WAJIB UTF-8 sah (BOM boleh, dibuang); NUL = biner.
// - Pemisah `,` atau `;` dideteksi dari baris judul; kutip RFC 4180 (`""` = kutip di dalam sel). Kutip rusak →
//   SELURUH berkas ditolak (struktur tidak bisa dipercaya), bukan ditebak.
// - Injeksi formula DITOLAK saat membaca (bukan dinetralisasi diam-diam): sel yang setelah spasi awal (termasuk
//   spasi lebar penuh/NBSP) diawali `= + - @` atau versi lebar penuh `＝ ＋ － ＠`, atau diawali tab/CR → galat
//   `SEL_FORMULA` pada baris itu. Pengecualian sempit: angka negatif polos di kolom angka/harga dilaporkan sebagai
//   galat angka (mis. `MARGIN_NEGATIF`), tetap ditolak.
// - Agen tidak mengisi angka: sel kosong = KOSONG (tidak mengubah nilai tersimpan, P-11; produk baru = kosong →
//   tidak tayang). Token `HAPUS` = kosongkan nilai tersimpan. Tidak ada nilai bawaan untuk harga/modal/MOQ.
import { buatMasalah } from "../harga/pesan.js";
import { LEVEL_HARGA, type LevelHarga } from "../harga/tipe.js";
import { normalisasiPersen, type IsianSelAdmin } from "./harga.js";
import { JENIS_SATUAN_JUAL_ADMIN, type JenisSatuanJualAdmin } from "./katalog.js";

// Domain dikompilasi tanpa lib DOM; TextDecoder (WHATWG Encoding) tersedia global di Node ≥ 11 & peramban.
declare const TextDecoder: new (
  label: "utf-8",
  opsi: { readonly fatal: boolean; readonly ignoreBOM: boolean },
) => { decode(b: Uint8Array): string };

/** Batas keamanan pembacaan (bukan angka bisnis). Pilot: 3 berkas × 1.000 produk (keputusan #1). */
export const BATAS_IMPOR = {
  /** Ukuran berkas mentah maksimal (byte). */
  maksByte: 2 * 1024 * 1024,
  /** Baris data maksimal (tanpa baris judul). */
  maksBaris: 5_000,
  /** Panjang satu sel maksimal (karakter). */
  maksPanjangSel: 1_000,
} as const;

/** Kolom CSV (engine-harga §8.2). Satu baris = satu satuan jual. */
export const KOLOM_IMPOR = [
  "sku_sumber",
  "kode_satuan",
  "nama",
  "kategori",
  "subkategori",
  "isi",
  "berat_gram",
  "modal",
  "alasan_timpaan",
  "kedaluwarsa_timpaan",
  "harga_individu",
  "harga_mitra_grosir",
  "moq_grosir",
  "harga_franchise",
  "bebas_ppn",
  "aktif",
] as const;
export type KolomImpor = (typeof KOLOM_IMPOR)[number];

/** Kolom yang WAJIB ada di baris judul. Kolom lain boleh tidak ada (= kosong untuk semua baris). */
export const KOLOM_WAJIB_JUDUL: readonly KolomImpor[] = ["sku_sumber", "kode_satuan"];

/** Kolom harga per level (Harga Satuan = "harga_individu", K-14). */
export const KOLOM_HARGA: Readonly<Record<LevelHarga, KolomImpor>> = {
  SATUAN: "harga_individu",
  MITRA_GROSIR: "harga_mitra_grosir",
  FRANCHISE: "harga_franchise",
};

/** Token sel untuk MENGOSONGKAN nilai tersimpan (engine-harga §8.2). */
export const TOKEN_HAPUS = "HAPUS";

/** Awalan `sku_sumber` baris contoh di template: selalu ditolak agar contoh tidak ikut terimpor. */
export const AWALAN_CONTOH = "CONTOH-";

// ---------------------------------------------------------------------------------------------------
// Galat
// ---------------------------------------------------------------------------------------------------

export type KodeGalatBerkas =
  | "BERKAS_KOSONG"
  | "BERKAS_TERLALU_BESAR"
  | "BERKAS_BUKAN_UTF8"
  | "BERKAS_BINER"
  | "KUTIP_TIDAK_SAH"
  | "KUTIP_TIDAK_DITUTUP"
  | "PEMISAH_TIDAK_DIKENALI"
  | "JUDUL_TIDAK_DIKENAL"
  | "JUDUL_GANDA"
  | "JUDUL_WAJIB_KOSONG"
  | "BARIS_TERLALU_BANYAK"
  | "TANPA_BARIS_DATA";

export interface GalatBerkasImpor {
  readonly kode: KodeGalatBerkas;
  readonly pesan: string;
  /** Nomor baris fisik di berkas (1 = baris judul), bila relevan. */
  readonly baris: number | null;
}

/** Galat satu baris data. `kolom` null = galat baris secara umum. Pesan tanpa nominal. */
export interface GalatBarisCsv<K extends string> {
  readonly kolom: K | null;
  readonly kode: string;
  readonly pesan: string;
}
export type GalatBarisImpor = GalatBarisCsv<KolomImpor>;

// ---------------------------------------------------------------------------------------------------
// Pembaca berkas (RFC 4180)
// ---------------------------------------------------------------------------------------------------

export interface BarisMentahCsv<K extends string> {
  /** Nomor baris fisik awal rekaman di berkas (1 = baris judul). */
  readonly nomor: number;
  /** Nilai sel per kolom (sudah di-trim). Kolom yang tidak ada di judul = tidak ada. */
  readonly sel: Readonly<Partial<Record<K, string>>>;
  /** Galat struktural/keamanan (jumlah kolom, formula, kontrol, panjang). */
  readonly galat: readonly GalatBarisCsv<K>[];
}
export type BarisMentahImpor = BarisMentahCsv<KolomImpor>;

export type HasilBacaBerkasCsv<K extends string> =
  | {
      readonly ok: true;
      readonly pemisah: "," | ";";
      readonly adaBom: boolean;
      readonly kolom: readonly K[];
      readonly baris: readonly BarisMentahCsv<K>[];
    }
  | { readonly ok: false; readonly galat: readonly GalatBerkasImpor[] };
export type HasilBacaBerkas = HasilBacaBerkasCsv<KolomImpor>;

/**
 * Spesifikasi kolom satu jenis impor CSV. Pembacaan aman (batas berkas, UTF-8, kutip, formula, kontrol) SAMA untuk
 * semua jenis impor (T-038 §2.1; T-079 impor stok memakai fungsi ini, tidak menyalin).
 */
export interface SpekBerkasCsv<K extends string> {
  readonly kolom: readonly K[];
  /** Kolom yang WAJIB ada di baris judul. */
  readonly kolomWajib: readonly K[];
  /** Kolom angka: angka negatif polos dilaporkan sebagai galat angka (bukan `SEL_FORMULA`). */
  readonly kolomAngka: ReadonlySet<K>;
}

function galatBerkas(
  kode: KodeGalatBerkas,
  pesan: string,
  baris: number | null = null,
): { readonly ok: false; readonly galat: GalatBerkasImpor[] } {
  return { ok: false, galat: [{ kode, pesan, baris }] };
}

interface Rekaman {
  readonly nomor: number;
  readonly sel: string[];
}

type HasilUrai =
  | { readonly ok: true; readonly rekaman: Rekaman[] }
  | { readonly ok: false; readonly galat: GalatBerkasImpor[] };

/** Tebak pemisah dari baris judul (di luar kutip): yang lebih banyak antara `,` dan `;`. */
export function deteksiPemisah(teks: string): "," | ";" | null {
  let koma = 0;
  let titikKoma = 0;
  let dalamKutip = false;
  for (const c of teks) {
    if (c === '"') dalamKutip = !dalamKutip;
    else if (!dalamKutip && (c === "\n" || c === "\r")) break;
    else if (!dalamKutip && c === ",") koma++;
    else if (!dalamKutip && c === ";") titikKoma++;
  }
  if (koma === titikKoma) return null;
  return koma > titikKoma ? "," : ";";
}

/**
 * Urai CSV RFC 4180 secara KETAT: sel berkutip boleh memuat pemisah/baris baru/`""`; kutip di tengah sel tak
 * berkutip, atau karakter setelah kutip penutup selain pemisah/akhir baris → `KUTIP_TIDAK_SAH`. Akhir baris
 * CRLF/LF/CR. Berhenti lebih awal bila jumlah rekaman melewati `maksRekaman`.
 */
export function uraiCsv(teks: string, pemisah: "," | ";", maksRekaman: number): HasilUrai {
  const rekaman: Rekaman[] = [];
  let sel: string[] = [];
  let isi = "";
  let baris = 1;
  let awalRekaman = 1;
  let i = 0;
  const n = teks.length;
  let selesaiSel = false; // baru saja menutup kutip
  let berkutip = false;
  let adaIsiRekaman = false;

  const akhiriRekaman = () => {
    sel.push(isi);
    // Rekaman yang semua selnya kosong (mis. `,,,` dari spreadsheet) tidak dihitung ke batas baris: tanpa ini
    // baris data sungguhan di ujung berkas bisa terpotong diam-diam oleh baris kosong.
    // Sel berkutip kosong (`""`) juga dianggap kosong.
    if (sel.some((x) => x.trim() !== "")) rekaman.push({ nomor: awalRekaman, sel });
    sel = [];
    isi = "";
    selesaiSel = false;
    adaIsiRekaman = false;
  };

  while (i < n) {
    const c = teks[i] ?? "";
    if (berkutip) {
      if (c === '"') {
        if (teks[i + 1] === '"') {
          isi += '"';
          i += 2;
          continue;
        }
        berkutip = false;
        selesaiSel = true;
        i++;
        continue;
      }
      if (c === "\n" || (c === "\r" && teks[i + 1] !== "\n")) baris++;
      isi += c;
      i++;
      continue;
    }
    if (c === pemisah) {
      sel.push(isi);
      isi = "";
      selesaiSel = false;
      adaIsiRekaman = true;
      i++;
      continue;
    }
    if (c === "\r" || c === "\n") {
      const lompat = c === "\r" && teks[i + 1] === "\n" ? 2 : 1;
      if (adaIsiRekaman || isi.length > 0 || sel.length > 0 || selesaiSel) {
        akhiriRekaman();
        if (rekaman.length > maksRekaman) return { ok: true, rekaman };
      }
      i += lompat;
      baris++;
      awalRekaman = baris;
      continue;
    }
    if (selesaiSel) {
      return {
        ok: false,
        galat: [
          {
            kode: "KUTIP_TIDAK_SAH",
            pesan:
              "Ada teks setelah tanda kutip penutup. Sel berkutip harus langsung diikuti pemisah.",
            baris,
          },
        ],
      };
    }
    if (c === '"') {
      if (isi.length > 0) {
        return {
          ok: false,
          galat: [
            {
              kode: "KUTIP_TIDAK_SAH",
              pesan:
                'Tanda kutip (") di tengah sel. Kutip seluruh sel dan gandakan kutip di dalamnya.',
              baris,
            },
          ],
        };
      }
      berkutip = true;
      adaIsiRekaman = true;
      i++;
      continue;
    }
    isi += c;
    adaIsiRekaman = true;
    i++;
  }
  if (berkutip) {
    return {
      ok: false,
      galat: [
        {
          kode: "KUTIP_TIDAK_DITUTUP",
          pesan: "Tanda kutip tidak ditutup sampai akhir berkas.",
          baris: awalRekaman,
        },
      ],
    };
  }
  if (adaIsiRekaman || isi.length > 0 || sel.length > 0 || selesaiSel) akhiriRekaman();
  return { ok: true, rekaman };
}

const AWAL_FORMULA = /^[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/;

/** true bila sel akan dievaluasi sebagai formula oleh spreadsheet (CWE-1236). */
export function selBerformula(mentah: string): boolean {
  if (/^[\t\r]/.test(mentah)) return true;
  return AWAL_FORMULA.test(mentah.trim());
}

/** Angka negatif polos di kolom angka/harga (mis. `-10%`, `-Rp1.000`): dilaporkan sebagai galat angka. */
const NEGATIF_POLOS = /^[-\uFF0D]\s*(?:rp\s?)?[\d.,]+\s*%?$/i;
const KOLOM_ANGKA: ReadonlySet<KolomImpor> = new Set<KolomImpor>([
  "isi",
  "berat_gram",
  "modal",
  "moq_grosir",
  "harga_individu",
  "harga_mitra_grosir",
  "harga_franchise",
]);

/** Spesifikasi berkas impor produk (T-038). */
export const SPEK_BERKAS_IMPOR_PRODUK: SpekBerkasCsv<KolomImpor> = {
  kolom: KOLOM_IMPOR,
  kolomWajib: KOLOM_WAJIB_JUDUL,
  kolomAngka: KOLOM_ANGKA,
};

/**
 * Karakter kontrol C0/DEL, pemisah baris/paragraf Unicode (U+2028/U+2029), dan karakter kontrol arah teks
 * (bidi: U+061C, U+200E/F, U+202A–U+202E, U+2066–U+2069) — bisa memalsukan tampilan nama di panel/katalog.
 */
const POLA_ARAH_TEKS = /[\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
function adaKontrol(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const k = v.charCodeAt(i);
    if (k < 32 || k === 127) return true;
  }
  return POLA_ARAH_TEKS.test(v);
}

/** Normalisasi judul kolom: trim, huruf kecil, spasi/strip → garis bawah. */
function normalisasiJudul(j: string): string {
  return j
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Baca berkas CSV impor produk dari byte mentah. Galat berkas (fatal) vs galat baris (dilaporkan per baris).
 * Baris kosong (semua sel kosong) dilewati.
 */
export function bacaBerkasImpor(bytes: Uint8Array): HasilBacaBerkas {
  return bacaBerkasCsv(bytes, SPEK_BERKAS_IMPOR_PRODUK);
}

/** Pembaca aman bersama untuk semua jenis impor CSV (produk T-038, stok T-079). */
export function bacaBerkasCsv<K extends string>(
  bytes: Uint8Array,
  spek: SpekBerkasCsv<K>,
): HasilBacaBerkasCsv<K> {
  if (bytes.length === 0) return galatBerkas("BERKAS_KOSONG", "Berkas kosong.");
  if (bytes.length > BATAS_IMPOR.maksByte) {
    return galatBerkas(
      "BERKAS_TERLALU_BESAR",
      `Berkas melebihi ${String(BATAS_IMPOR.maksByte / 1024 / 1024)} MB. Pecah menjadi beberapa berkas.`,
    );
  }
  if (bytes.includes(0)) {
    return galatBerkas("BERKAS_BINER", "Berkas berisi data biner (bukan CSV teks).");
  }
  let teks: string;
  try {
    teks = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return galatBerkas(
      "BERKAS_BUKAN_UTF8",
      "Berkas bukan UTF-8. Simpan ulang sebagai “CSV UTF-8” dari spreadsheet.",
    );
  }
  const adaBom = teks.startsWith("\uFEFF");
  if (adaBom) teks = teks.slice(1);
  if (teks.trim().length === 0) return galatBerkas("BERKAS_KOSONG", "Berkas kosong.");

  const pemisah = deteksiPemisah(teks);
  if (pemisah === null) {
    return galatBerkas(
      "PEMISAH_TIDAK_DIKENALI",
      "Pemisah kolom tidak dikenali. Pakai koma (,) atau titik koma (;) dan template resmi.",
      1,
    );
  }
  const u = uraiCsv(teks, pemisah, BATAS_IMPOR.maksBaris + 1);
  if (!u.ok) return { ok: false, galat: u.galat };
  const [judul, ...data] = u.rekaman;
  if (!judul) return galatBerkas("BERKAS_KOSONG", "Berkas kosong.");

  // Judul
  const galatJudul: GalatBerkasImpor[] = [];
  const kolom: (K | null)[] = [];
  const dilihat = new Set<string>();
  const dikenal: readonly string[] = spek.kolom;
  for (const mentah of judul.sel) {
    const j = normalisasiJudul(mentah);
    if (j === "") {
      kolom.push(null); // kolom tanpa judul (mis. pemisah berlebih di akhir) diabaikan bila selnya kosong
      continue;
    }
    if (!dikenal.includes(j)) {
      galatJudul.push({
        kode: "JUDUL_TIDAK_DIKENAL",
        pesan: `Kolom "${j.slice(0, 40)}" tidak dikenal. Pakai nama kolom dari template.`,
        baris: 1,
      });
      kolom.push(null);
      continue;
    }
    if (dilihat.has(j)) {
      galatJudul.push({ kode: "JUDUL_GANDA", pesan: `Kolom "${j}" muncul dua kali.`, baris: 1 });
    }
    dilihat.add(j);
    kolom.push(j as K);
  }
  for (const w of spek.kolomWajib) {
    if (!dilihat.has(w)) {
      galatJudul.push({
        kode: "JUDUL_WAJIB_KOSONG",
        pesan: `Kolom wajib "${w}" tidak ada di baris judul.`,
        baris: 1,
      });
    }
  }
  if (galatJudul.length > 0) return { ok: false, galat: galatJudul };

  const isiData = data.filter((r) => r.sel.some((s) => s.trim() !== ""));
  if (isiData.length === 0) {
    return galatBerkas("TANPA_BARIS_DATA", "Berkas hanya berisi baris judul.");
  }
  if (isiData.length > BATAS_IMPOR.maksBaris) {
    return galatBerkas(
      "BARIS_TERLALU_BANYAK",
      `Maksimal ${String(BATAS_IMPOR.maksBaris)} baris data per berkas. Pecah menjadi beberapa berkas.`,
    );
  }

  const kolomSah = kolom.filter((k): k is K => k !== null);
  const baris: BarisMentahCsv<K>[] = isiData.map((r) => {
    const galat: GalatBarisCsv<K>[] = [];
    const sel: Partial<Record<K, string>> = {};
    if (r.sel.length !== judul.sel.length) {
      // Sel berlebih yang kosong di akhir ditoleransi (ekspor spreadsheet), selain itu galat.
      const lebihIsi = r.sel.slice(judul.sel.length).some((s) => s.trim() !== "");
      if (r.sel.length < judul.sel.length || lebihIsi) {
        galat.push({
          kolom: null,
          kode: "JUMLAH_KOLOM_SALAH",
          pesan: `Baris ini punya ${String(r.sel.length)} kolom, judul punya ${String(judul.sel.length)}.`,
        });
      }
    }
    r.sel.forEach((mentah, idx) => {
      const k = kolom[idx];
      if (k === undefined) return;
      if (k === null) {
        if (mentah.trim() !== "") {
          galat.push({
            kolom: null,
            kode: "SEL_TANPA_KOLOM",
            pesan: "Ada isian di kolom yang tidak dikenal/tanpa judul.",
          });
        }
        return;
      }
      if (mentah.length > BATAS_IMPOR.maksPanjangSel) {
        galat.push({
          kolom: k,
          kode: "SEL_TERLALU_PANJANG",
          pesan: `Isian lebih dari ${String(BATAS_IMPOR.maksPanjangSel)} karakter.`,
        });
        return;
      }
      if (selBerformula(mentah) && !(spek.kolomAngka.has(k) && NEGATIF_POLOS.test(mentah.trim()))) {
        galat.push({
          kolom: k,
          kode: "SEL_FORMULA",
          pesan:
            "Isian diawali = + - @ (rumus spreadsheet). Ditolak demi keamanan; hapus tanda itu di awal sel.",
        });
        return;
      }
      const v = mentah.trim();
      // Diperiksa pada nilai MENTAH: trim() JS membuang U+2028/U+2029 di tepi sel tanpa jejak.
      if (adaKontrol(v) || /[\u2028\u2029]/.test(mentah)) {
        galat.push({
          kolom: k,
          kode: "SEL_KARAKTER_KONTROL",
          pesan: "Isian memuat karakter kontrol, baris baru, atau karakter arah teks (bidi).",
        });
        return;
      }
      sel[k] = v;
    });
    return { nomor: r.nomor, sel, galat };
  });
  return { ok: true, pemisah, adaBom, kolom: kolomSah, baris };
}

// ---------------------------------------------------------------------------------------------------
// Pengurai nilai per kolom
// ---------------------------------------------------------------------------------------------------

/** Isian kolom yang boleh dikosongkan: KOSONG (tidak berubah), HAPUS (kosongkan), atau NILAI. */
export type IsianImpor<T> =
  | { readonly jenis: "KOSONG" }
  | { readonly jenis: "HAPUS" }
  | { readonly jenis: "NILAI"; readonly nilai: T };

const KOSONG = { jenis: "KOSONG" } as const;
const HAPUS = { jenis: "HAPUS" } as const;

export interface BarisImpor {
  readonly nomor: number;
  readonly skuSumber: string | null;
  readonly kodeSatuan: JenisSatuanJualAdmin | null;
  readonly nama: string | null;
  readonly kategori: string | null;
  readonly subkategori: string | null;
  readonly isi: number | null;
  readonly beratGram: number | null;
  readonly modal: IsianImpor<number>;
  readonly alasanTimpaan: string | null;
  readonly kedaluwarsaTimpaan: string | null;
  readonly harga: Readonly<Record<LevelHarga, IsianImpor<IsianSelAdmin>>>;
  readonly moqGrosir: IsianImpor<number>;
  readonly bebasPpn: boolean | null;
  readonly aktif: boolean | null;
  /** Kolom yang terisi (bukan kosong) — untuk pemeriksaan izin & laporan. */
  readonly terisi: readonly KolomImpor[];
  readonly galat: readonly GalatBarisImpor[];
}

/** Kolom yang mengubah harga/modal (butuh izin `harga.ubah` selain `produk.impor`). */
export const KOLOM_BUTUH_IZIN_HARGA: readonly KolomImpor[] = [
  "modal",
  "alasan_timpaan",
  "kedaluwarsa_timpaan",
  "harga_individu",
  "harga_mitra_grosir",
  "moq_grosir",
  "harga_franchise",
  "bebas_ppn",
];

const POLA_SKU = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BATAS_ISI_BERAT = 1_000_000;

type HasilNilai<T> = { ok: true; nilai: T } | { ok: false; kode: string; pesan: string };

/**
 * Sel harga: `12,5%` / `12.5%` = persen (maks 2 desimal, P-01); `Rp1.500` / `Rp 1500` = rupiah (pemisah ribuan
 * titik opsional, koma ditolak: tanpa pembulatan H6); angka polos → `FORMAT_HARGA`; minus → `MARGIN_NEGATIF`.
 */
export function uraiSelHarga(teks: string, level: LevelHarga): HasilNilai<IsianSelAdmin> {
  const v = teks.trim();
  if (/^[-\uFF0D]/.test(v)) {
    return {
      ok: false,
      kode: "MARGIN_NEGATIF",
      pesan: buatMasalah("MARGIN_NEGATIF", { level }).pesan,
    };
  }
  if (v.endsWith("%")) {
    const p = normalisasiPersen(v.slice(0, -1).trim());
    if (p === null) {
      return {
        ok: false,
        kode: "FORMAT_PERSEN",
        pesan: buatMasalah("FORMAT_PERSEN", { level }).pesan,
      };
    }
    return { ok: true, nilai: { mode: "PERSEN", persen: p.replace(".", ",") } };
  }
  const m = /^rp\s?(\d{1,3}(?:\.\d{3})+|\d+)$/i.exec(v);
  if (!m) {
    return {
      ok: false,
      kode: "FORMAT_HARGA",
      pesan: `${buatMasalah("FORMAT_HARGA", { level }).pesan} Tulis persen dengan % (mis. 12,5%) atau rupiah dengan Rp (mis. Rp1.500).`,
    };
  }
  const n = Number((m[1] ?? "").replace(/\./g, ""));
  if (!Number.isSafeInteger(n)) {
    return { ok: false, kode: "ANGKA_OVERFLOW", pesan: buatMasalah("ANGKA_OVERFLOW").pesan };
  }
  if (n <= 0) {
    return { ok: false, kode: "FORMAT_HARGA", pesan: "Harga rupiah harus lebih dari Rp0." };
  }
  return { ok: true, nilai: { mode: "RUPIAH", rupiah: n } };
}

/** Modal per satuan jual (K-01): rupiah bulat > 0, `Rp` & pemisah ribuan titik opsional. Pecahan → ditolak. */
export function uraiModal(teks: string): HasilNilai<number> {
  const v = teks.trim();
  if (/^[-\uFF0D]/.test(v)) {
    return { ok: false, kode: "MODAL_TIDAK_VALID", pesan: buatMasalah("MODAL_TIDAK_VALID").pesan };
  }
  const m = /^(?:rp\s?)?(\d{1,3}(?:\.\d{3})+|\d+)(,\d+)?$/i.exec(v);
  if (!m) {
    return {
      ok: false,
      kode: "FORMAT_MODAL",
      pesan: "Format modal tidak valid. Tulis rupiah bulat, mis. 15000 atau Rp15.000.",
    };
  }
  if (m[2] !== undefined) {
    return { ok: false, kode: "MODAL_PECAHAN", pesan: buatMasalah("MODAL_PECAHAN").pesan };
  }
  const n = Number((m[1] ?? "").replace(/\./g, ""));
  if (!Number.isSafeInteger(n)) {
    return { ok: false, kode: "ANGKA_OVERFLOW", pesan: buatMasalah("ANGKA_OVERFLOW").pesan };
  }
  if (n <= 0) {
    return { ok: false, kode: "MODAL_TIDAK_VALID", pesan: buatMasalah("MODAL_TIDAK_VALID").pesan };
  }
  return { ok: true, nilai: n };
}

function uraiBulat(teks: string, min: number, maks: number, label: string): HasilNilai<number> {
  if (!/^\d+$/.test(teks)) {
    return {
      ok: false,
      kode: "FORMAT_ANGKA",
      pesan: `${label} wajib bilangan bulat tanpa titik/koma.`,
    };
  }
  const n = Number(teks);
  if (!Number.isSafeInteger(n) || n < min || n > maks) {
    return {
      ok: false,
      kode: "FORMAT_ANGKA",
      pesan: `${label} wajib bilangan bulat ${String(min)}–${String(maks)}.`,
    };
  }
  return { ok: true, nilai: n };
}

function uraiYaTidak(teks: string): boolean | null {
  const v = teks.toLowerCase();
  if (v === "ya") return true;
  if (v === "tidak") return false;
  return null;
}

/** Tanggal kalender sah YYYY-MM-DD. */
function tanggalSah(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Urai satu baris mentah menjadi isian bertipe + galat per kolom (tanpa konteks DB). */
export function uraiBarisImpor(b: BarisMentahImpor): BarisImpor {
  const galat: GalatBarisImpor[] = [...b.galat];
  const s = b.sel;
  const g = (kolom: KolomImpor, kode: string, pesan: string) => {
    galat.push({ kolom, kode, pesan });
  };
  const terisi = (Object.keys(s) as KolomImpor[]).filter((k) => (s[k] ?? "") !== "");
  const teks = (k: KolomImpor): string | null => {
    const v = s[k];
    return v === undefined || v === "" ? null : v;
  };
  const tolakHapus = (k: KolomImpor): string | null => {
    const v = teks(k);
    if (v !== null && v.toUpperCase() === TOKEN_HAPUS) {
      g(k, "HAPUS_TIDAK_BOLEH", "Kolom ini tidak bisa dikosongkan dengan HAPUS.");
      return null;
    }
    return v;
  };

  // Kunci
  let skuSumber = tolakHapus("sku_sumber");
  if (skuSumber === null) {
    if (!galat.some((x) => x.kolom === "sku_sumber"))
      g("sku_sumber", "WAJIB_DIISI", "sku_sumber wajib diisi.");
  } else if (skuSumber.length > 64 || !POLA_SKU.test(skuSumber)) {
    g(
      "sku_sumber",
      "FORMAT_SKU",
      "sku_sumber hanya huruf, angka, titik, garis bawah, strip (maks 64), diawali huruf/angka.",
    );
    skuSumber = null;
  } else if (skuSumber.toUpperCase().startsWith(AWALAN_CONTOH)) {
    g("sku_sumber", "BARIS_CONTOH", "Baris contoh dari template. Hapus baris ini sebelum impor.");
  }
  let kodeSatuan: JenisSatuanJualAdmin | null = null;
  const ks = tolakHapus("kode_satuan");
  if (ks === null) {
    if (!galat.some((x) => x.kolom === "kode_satuan"))
      g("kode_satuan", "WAJIB_DIISI", "kode_satuan wajib diisi.");
  } else {
    const j = JENIS_SATUAN_JUAL_ADMIN.find((x) => x === ks.toUpperCase());
    if (j) kodeSatuan = j;
    else
      g(
        "kode_satuan",
        "SATUAN_TIDAK_VALID",
        `kode_satuan wajib salah satu: ${JENIS_SATUAN_JUAL_ADMIN.join(", ")}.`,
      );
  }

  // Produk
  const nama = tolakHapus("nama");
  if (nama !== null && nama.length > 200)
    g("nama", "NAMA_TERLALU_PANJANG", "Nama maksimal 200 karakter.");
  const kategori = tolakHapus("kategori");
  const subkategori = tolakHapus("subkategori");
  for (const [k, v] of [
    ["kategori", kategori],
    ["subkategori", subkategori],
  ] as const) {
    if (v !== null && v.length > 100) g(k, "TEKS_TERLALU_PANJANG", "Maksimal 100 karakter.");
  }

  // Satuan
  let isi: number | null = null;
  const ti = tolakHapus("isi");
  if (ti !== null) {
    const h = uraiBulat(ti, 1, BATAS_ISI_BERAT, "Isi");
    if (h.ok) isi = h.nilai;
    else g("isi", h.kode, h.pesan);
  }
  let beratGram: number | null = null;
  const tb = tolakHapus("berat_gram");
  if (tb !== null) {
    const h = uraiBulat(tb, 1, BATAS_ISI_BERAT, "Berat (gram)");
    if (h.ok) beratGram = h.nilai;
    else g("berat_gram", h.kode, h.pesan);
  }

  // Modal & timpaan
  let modal: IsianImpor<number> = KOSONG;
  const tm = teks("modal");
  if (tm !== null) {
    if (tm.toUpperCase() === TOKEN_HAPUS) modal = HAPUS;
    else {
      const h = uraiModal(tm);
      if (h.ok) modal = { jenis: "NILAI", nilai: h.nilai };
      else g("modal", h.kode, h.pesan);
    }
  }
  const alasanTimpaan = tolakHapus("alasan_timpaan");
  if (alasanTimpaan !== null && (alasanTimpaan.length < 3 || alasanTimpaan.length > 500)) {
    g("alasan_timpaan", "ALASAN_TIDAK_VALID", "Alasan timpaan 3–500 karakter.");
  }
  const kedaluwarsaTimpaan = tolakHapus("kedaluwarsa_timpaan");
  if (kedaluwarsaTimpaan !== null && !tanggalSah(kedaluwarsaTimpaan)) {
    g(
      "kedaluwarsa_timpaan",
      "FORMAT_TANGGAL",
      "Tanggal wajib format TTTT-BB-HH (mis. 2027-01-31).",
    );
  }

  // Harga per level
  const harga = {} as Record<LevelHarga, IsianImpor<IsianSelAdmin>>;
  for (const level of LEVEL_HARGA) {
    const k = KOLOM_HARGA[level];
    const v = teks(k);
    if (v === null) harga[level] = KOSONG;
    else if (v.toUpperCase() === TOKEN_HAPUS) harga[level] = HAPUS;
    else {
      const h = uraiSelHarga(v, level);
      if (h.ok) harga[level] = { jenis: "NILAI", nilai: h.nilai };
      else {
        harga[level] = KOSONG;
        g(k, h.kode, h.pesan);
      }
    }
  }

  let moqGrosir: IsianImpor<number> = KOSONG;
  const tq = teks("moq_grosir");
  if (tq !== null) {
    if (tq.toUpperCase() === TOKEN_HAPUS) moqGrosir = HAPUS;
    else {
      const h = uraiBulat(tq, 1, BATAS_ISI_BERAT, "MOQ grosir");
      if (h.ok) moqGrosir = { jenis: "NILAI", nilai: h.nilai };
      else g("moq_grosir", h.kode, h.pesan);
    }
  }

  const yaTidak = (k: KolomImpor): boolean | null => {
    const v = tolakHapus(k);
    if (v === null) return null;
    const h = uraiYaTidak(v);
    if (h === null) g(k, "FORMAT_YA_TIDAK", "Isi dengan ya atau tidak.");
    return h;
  };
  const bebasPpn = yaTidak("bebas_ppn");
  const aktif = yaTidak("aktif");

  return {
    nomor: b.nomor,
    skuSumber,
    kodeSatuan,
    nama,
    kategori,
    subkategori,
    isi,
    beratGram,
    modal,
    alasanTimpaan,
    kedaluwarsaTimpaan,
    harga,
    moqGrosir,
    bebasPpn,
    aktif,
    terisi,
    galat,
  };
}

// ---------------------------------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------------------------------

/**
 * Template CSV (UTF-8 + BOM agar Excel membaca huruf dengan benar, akhir baris CRLF). Baris contoh FIKTIF:
 * `sku_sumber` berawalan `CONTOH-` (selalu ditolak saat impor), modal/harga/MOQ KOSONG (agen tidak mengisi
 * angka bisnis, keputusan #6). Kategori memakai kode seed T-013.
 */
export function templateCsvImpor(pemisah: "," | ";" = ","): string {
  const contoh: readonly (readonly string[])[] = [
    [
      "CONTOH-001",
      "PCS_1",
      "Contoh Gula Pasir 1 kg",
      "sembako",
      "gula",
      "1",
      "1000",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "tidak",
      "ya",
    ],
    [
      "CONTOH-001",
      "DUS",
      "Contoh Gula Pasir 1 kg",
      "sembako",
      "gula",
      "20",
      "20500",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "tidak",
      "ya",
    ],
    [
      "CONTOH-002",
      "LUSIN",
      "Contoh Teh Celup isi 25",
      "minuman",
      "teh-kopi",
      "",
      "600",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ],
  ];
  const baris = [KOLOM_IMPOR.join(pemisah), ...contoh.map((r) => r.join(pemisah))];
  return `\uFEFF${baris.join("\r\n")}\r\n`;
}
