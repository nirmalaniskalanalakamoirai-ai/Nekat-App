// Logika murni halaman detail produk H-03 `/p/:slug` (T-028). Dipisah dari DetailProduk.tsx agar bisa
// diuji tanpa DOM. TIDAK menghitung harga: harga selalu lewat `tampilanSatuan` (PG-6), sama dengan
// kartu. Grup = keranjang campur (G-01): tidak ada "harga grup 6+/12+" per produk (T-008 §0).
import { GalatApi } from "../api/klien";
import { POLA_KODE_GRUP } from "../grup/kode";
import { KODE_SATUAN, labelSatuan } from "../harga/format";
import { linkPersetujuan } from "../legal/tujuan";
import { linkMasuk } from "../masuk/tujuan";
import { TEKS } from "../teks/id";
import type { DetailProdukApi, SatuanKartu } from "./api";

/**
 * T-064 (DP-01): rute `/p/:slug` menerima slug produk (kanonis, `produk.slug`) ATAU id produk (UUID, link
 * lama). Keduanya dikirim apa adanya ke API (menerima dua bentuk). Bentuk lain → null: halaman "tidak
 * ditemukan" TANPA memanggil API.
 */
const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POLA_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function kunciProdukDariSlug(slug: string | undefined): string | null {
  if (slug === undefined) return null;
  const t = slug.trim().toLowerCase();
  if (POLA_UUID.test(t)) return t;
  return t.length <= 100 && POLA_SLUG.test(t) ? t : null;
}

/** Path detail: slug bila ada (URL terbaca manusia), selain itu id. */
export function pathDetail(
  p: { readonly id: string; readonly slug: string | null } | string,
): string {
  const kunci = typeof p === "string" ? p : (p.slug ?? p.id);
  return `/p/${encodeURIComponent(kunci)}`;
}

/**
 * URL kanonis (T-064 DP-01): dibuka lewat id / slug beda huruf → ganti (replace) ke `/p/{slug}`. null =
 * sudah kanonis atau produk belum punya slug.
 */
export function pathKanonis(
  slugUrl: string | undefined,
  d: { readonly slug: string | null },
): string | null {
  if (d.slug === null || slugUrl === d.slug) return null;
  return pathDetail(d.slug);
}

// ---------------------------------------------------------------------------------------------------
// Pilih satuan (T-008 §2)
// ---------------------------------------------------------------------------------------------------

export interface OpsiSatuan {
  readonly satuan: SatuanKartu;
  /** Label opsi: "1 pcs", "Dus (isi 24)", + " · {varian}" bila produk punya > 1 varian bernama. */
  readonly label: string;
  /** Opsi radio nonaktif (U-07: satuan ini habis). "Sedang dicek" tetap bisa dipilih (beli nonaktif). */
  readonly nonaktif: boolean;
}

const urutanKode = (k: SatuanKartu["kode"]) => KODE_SATUAN.indexOf(k);

function kapital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Opsi satuan urut tetap kecil → besar (TC-UI-20; klien tidak percaya urutan respons), per varian
 * sesuai urutan respons. Server sudah membuang satuan tanpa harga / pecahan (K-01, K-28).
 */
export function opsiSatuan(d: DetailProdukApi): OpsiSatuan[] {
  const urutVarian: (string | null)[] = [];
  for (const s of d.satuan) {
    const v = d.namaVarian[s.id] ?? null;
    if (!urutVarian.includes(v)) urutVarian.push(v);
  }
  const banyakVarian = urutVarian.length > 1;
  return d.satuan
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      const va = urutVarian.indexOf(d.namaVarian[a.s.id] ?? null);
      const vb = urutVarian.indexOf(d.namaVarian[b.s.id] ?? null);
      return va - vb || urutanKode(a.s.kode) - urutanKode(b.s.kode) || a.i - b.i;
    })
    .map(({ s }) => {
      const v = d.namaVarian[s.id] ?? null;
      const dasar = kapital(labelSatuan(s));
      return {
        satuan: s,
        label: banyakVarian && v !== null ? `${dasar} · ${v}` : dasar,
        nonaktif: s.statusStok === "HABIS",
      };
    });
}

/**
 * Satuan bawaan (DP-03): satuan KARTU (`satuanUtamaId`) APA ADANYA, juga bila statusnya HABIS, agar
 * harga & satuan pertama di detail = kartu (PG-6). Server sudah memilihnya: satuan pertama yang
 * tersedia, atau satuan pertama bila tidak ada yang tersedia (domain `katalog/susun.ts`); klien tidak
 * memilih ulang. Cadangan HANYA bila `satuanUtamaId` tidak dikirim / tidak ada di daftar: satuan
 * terkecil yang tidak habis (T-008 §2.3), lalu opsi pertama.
 */
export function satuanAwal(opsi: readonly OpsiSatuan[], utamaId: string | null): string | null {
  const utama = opsi.find((o) => o.satuan.id === utamaId);
  if (utama) return utama.satuan.id;
  return (opsi.find((o) => !o.nonaktif) ?? opsi[0])?.satuan.id ?? null;
}

export interface Terpilih {
  readonly id: string | null;
  /** Pilihan pengguna habis setelah data diperbarui → diganti otomatis (T-008 §2.4, diumumkan). */
  readonly diganti: { readonly dari: string; readonly ke: string } | null;
}

/** Satuan yang berlaku: pilihan pengguna bila masih ada & tidak habis; selain itu bawaan. */
export function satuanTerpilih(
  opsi: readonly OpsiSatuan[],
  pilihan: string | null,
  utamaId: string | null,
): Terpilih {
  const bawaan = satuanAwal(opsi, utamaId);
  if (pilihan === null) return { id: bawaan, diganti: null };
  const o = opsi.find((x) => x.satuan.id === pilihan);
  if (o && !o.nonaktif) return { id: pilihan, diganti: null };
  const ke = opsi.find((x) => x.satuan.id === bawaan);
  return {
    id: bawaan,
    diganti:
      o && ke && !ke.nonaktif && ke.satuan.id !== o.satuan.id
        ? { dari: o.label, ke: ke.label }
        : null,
  };
}

// ---------------------------------------------------------------------------------------------------
// Keadaan halaman
// ---------------------------------------------------------------------------------------------------

export type KeadaanHalaman =
  | { readonly jenis: "DATA" }
  | { readonly jenis: "MEMUAT" }
  | { readonly jenis: "TIDAK_DITEMUKAN" }
  /** Offline tanpa data tersimpan (query TanStack dijeda, bukan galat). */
  | { readonly jenis: "OFFLINE" }
  | { readonly jenis: "TERLALU_SERING"; readonly tungguDetik: number | null }
  | { readonly jenis: "SIBUK"; readonly pesan: string; readonly tungguDetik: number | null }
  | { readonly jenis: "ZONA" }
  | { readonly jenis: "GALAT"; readonly pesan: string };

export interface MasukanKeadaan {
  readonly idValid: boolean;
  readonly adaData: boolean;
  readonly isPending: boolean;
  readonly fetchStatus: "fetching" | "paused" | "idle";
  readonly error: unknown;
}

export function putuskanKeadaan(m: MasukanKeadaan): KeadaanHalaman {
  if (!m.idValid) return { jenis: "TIDAK_DITEMUKAN" };
  // Data lama tetap ditampilkan walau muat ulang gagal (offline → harga disembunyikan oleh komponen).
  if (m.adaData) return { jenis: "DATA" };
  const e = m.error;
  if (e instanceof GalatApi) {
    if (e.status === 404 || e.status === 400) {
      return e.kode === "ZONA_TIDAK_DIKENAL" ? { jenis: "ZONA" } : { jenis: "TIDAK_DITEMUKAN" };
    }
    if (e.status === 429) return { jenis: "TERLALU_SERING", tungguDetik: e.tungguDetik };
    if (e.status === 503) {
      // Pesan server katalog (KATALOG_TIDAK_TERSEDIA/BELUM_SIAP) sudah aman untuk pembeli.
      return { jenis: "SIBUK", pesan: e.message, tungguDetik: e.tungguDetik };
    }
    return { jenis: "GALAT", pesan: TEKS.gagalMuat };
  }
  if (e !== null && e !== undefined) return { jenis: "GALAT", pesan: TEKS.gagalMuat };
  if (m.isPending && m.fetchStatus === "paused") return { jenis: "OFFLINE" };
  return { jenis: "MEMUAT" };
}

/** Ulang otomatis TanStack: tidak untuk 400/404/429 (sia-sia / memperparah), maks 1× lainnya. */
export function bolehUlang(n: number, err: unknown): boolean {
  if (err instanceof GalatApi && [400, 404, 429].includes(err.status)) return false;
  return n < 1;
}

// ---------------------------------------------------------------------------------------------------
// Aksi beli & Belanja Bareng
// ---------------------------------------------------------------------------------------------------

export interface MasukanAksi {
  readonly satuan: SatuanKartu | null;
  readonly online: boolean;
  /** Zona belum dipilih → keranjang (per zona) belum bisa diisi. */
  readonly adaZona: boolean;
}

export type AlasanNonaktif = "OFFLINE" | "ZONA" | "HABIS" | "DICEK" | null;

/**
 * Alasan stok satuan terpilih tidak bisa dibeli (null = bisa). Paragraf alasan di halaman dirender
 * dari nilai ini (bukan dari alasan tombol), sehingga setiap `aria-describedby` yang merujuknya selalu
 * menunjuk elemen yang ada.
 */
export function alasanStok(satuan: SatuanKartu | null): "HABIS" | "DICEK" | null {
  if (satuan === null || satuan.statusStok === "HABIS") return "HABIS";
  // IG-02: "sedang dicek" tetap bisa dibeli (`tersedia` true); "DICEK" hanya bila server menolak.
  return satuan.tersedia ? null : "DICEK";
}

/**
 * Teks alasan stok di bawah pemilih satuan (U-07): label K-20 "Stok habis, segera distok" HANYA bila semua
 * satuan habis; satu satuan habis saja → "Stok habis". null = tidak ada paragraf.
 */
export function teksAlasanStok(
  alasan: "HABIS" | "DICEK" | null,
  semuaHabis: boolean,
): string | null {
  if (alasan === null) return null;
  if (alasan === "DICEK") return TEKS.stokDicek;
  return semuaHabis ? TEKS.stokHabis : TEKS.satuanHabis;
}

/** Alasan tombol beli nonaktif, urut prioritas: offline → zona → stok (sama dengan kartu). */
export function alasanBeliNonaktif(m: MasukanAksi): AlasanNonaktif {
  if (!m.online) return "OFFLINE";
  if (!m.adaZona) return "ZONA";
  return alasanStok(m.satuan);
}

/** Label stok produk (K-20 / IG-02) atau null bila tersedia. */
export function labelStokProduk(d: DetailProdukApi): string | null {
  if (d.statusStok === "TERSEDIA") return null;
  return d.labelStok ?? (d.statusStok === "HABIS" ? TEKS.stokHabis : TEKS.stokDicek);
}

export type StatusMasuk = "MASUK" | "BELUM_MASUK" | "BELUM_TAHU";

export interface MasukanBelanjaBareng {
  readonly online: boolean;
  /** Satuan terpilih bisa dibeli (K-20: stok habis tidak bisa masuk grup). */
  readonly bisaDibeli: boolean;
  readonly masuk: StatusMasuk;
  /**
   * Hasil `ambilStatusPersetujuan` (T-017): status, atau "BELUM_MASUK" bila sesi tidak ada (→ layar
   * masuk, BUKAN lolos gerbang). null = belum dimuat / gagal dimuat (server tetap menolak gabung tanpa
   * persetujuan, 403 BELUM_SETUJU_SK).
   */
  readonly persetujuan:
    | {
        readonly perluSetuju: boolean;
        readonly dokumen: readonly { readonly versiBerlaku: string | null }[];
      }
    | "BELUM_MASUK"
    | null;
  /** Status persetujuan sedang dimuat (tombol menunggu, agar gerbang S&K tidak terlewati). */
  readonly persetujuanMemuat: boolean;
  /** Asal untuk kembali setelah masuk / setuju (path halaman ini). */
  readonly asal: string;
}

export type LangkahBelanjaBareng =
  | { readonly jenis: "NONAKTIF"; readonly alasan: "OFFLINE" | "HABIS" | "MEMUAT" }
  | { readonly jenis: "MASUK"; readonly ke: string }
  | { readonly jenis: "SETUJU_SK"; readonly ke: string }
  /** Buka lembar Belanja Bareng (grupmu / tempel link grup). */
  | { readonly jenis: "LEMBAR" };

/**
 * Tombol "Belanja Bareng" (backlog: "Ikut grup", cek S&K). Urutan gerbang: offline → stok → masuk →
 * S&K (aturan `arahSetelahMasuk` T-017: dokumen belum dimuat di server → tidak diarahkan ke H-08).
 */
export function langkahBelanjaBareng(m: MasukanBelanjaBareng): LangkahBelanjaBareng {
  if (!m.online) return { jenis: "NONAKTIF", alasan: "OFFLINE" };
  if (!m.bisaDibeli) return { jenis: "NONAKTIF", alasan: "HABIS" };
  if (m.masuk === "BELUM_TAHU") return { jenis: "NONAKTIF", alasan: "MEMUAT" };
  if (m.masuk === "BELUM_MASUK" || m.persetujuan === "BELUM_MASUK") {
    return { jenis: "MASUK", ke: linkMasuk(m.asal) };
  }
  if (m.persetujuanMemuat) return { jenis: "NONAKTIF", alasan: "MEMUAT" };
  const p = m.persetujuan;
  if (p?.perluSetuju && p.dokumen.every((d) => d.versiBerlaku !== null)) {
    return { jenis: "SETUJU_SK", ke: linkPersetujuan(m.asal) };
  }
  return { jenis: "LEMBAR" };
}

/**
 * Kode grup dari teks yang ditempel pengguna: link `…/g/KODE[?ref=…]` atau kode 6 huruf saja. Huruf
 * kecil/spasi dinormalkan. Selain itu null ("Link grup tidak dikenali"). Domain tidak diperiksa: yang
 * dipakai hanya kode, dan navigasi tetap di aplikasi ini (`/g/KODE`), jadi tidak ada open redirect.
 */
export function kodeDariTempelan(teks: string): string | null {
  const t = teks.trim();
  if (t === "" || t.length > 300) return null;
  const m = /(?:^|\/)g\/([A-Za-z0-9]{6})(?:[/?#]|$)/.exec(t);
  const calon = (m?.[1] ?? t).toUpperCase();
  return POLA_KODE_GRUP.test(calon) ? calon : null;
}
