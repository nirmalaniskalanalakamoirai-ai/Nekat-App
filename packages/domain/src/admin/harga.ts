// T-037 panel admin "Harga & Margin" (fungsi murni). docs/spec/T-037-admin-harga.md.
//
// Aturan wajib (CLAUDE.md, keputusan.md §6/§11–§15):
// - Agen TIDAK mengisi angka: semua sel, MOQ, modal, timpaan KOSONG sampai admin mengisi. Kosong = belum
//   diisi → satuan jual tidak tayang (PG-5). Tidak ada salin otomatis antar level/satuan.
// - Harga = modal + margin (persen atau rupiah, P-01), tidak pernah ≤ modal (P-16, K-41), tanpa
//   pembulatan (H6, K-28: persen yang menghasilkan pecahan → ditolak, saran "isi harga Rupiah").
// - Pagar KETAT antar level (P-22): Satuan ≥ Mitra Grosir ≥ Franchise; pagar kemasan (P-14).
// - Pratinjau memakai engine T-020 (`hitungHargaProduk`) + konversi sel (`selDariBarisHarga`) + harga tampil
//   (`tampilanHargaKatalog`) yang SAMA dengan katalog, sehingga pratinjau = kartu = detail (PG-6).
// - Promo tidak pernah menembus β (PG-3 membatasi saat tagihan); panel hanya MEMPERINGATKAN bila harga baru
//   membuat aturan diskon aktif dibatasi/terblokir.
import type { Rupiah } from "@nekat/shared";
import { hitungHargaProduk, normalisasiKodeKategori } from "../harga/hitung.js";
import { buatMasalah, LABEL_LEVEL, labelSatuan } from "../harga/pesan.js";
import {
  BP_PER_SATU,
  LEVEL_HARGA,
  type InputSatuanJual,
  type KodeMasalah,
  type KonfigurasiHarga,
  type LevelHarga,
  type Masalah,
  type Rasional,
  type StatusTayang,
  type TabelHarga,
} from "../harga/tipe.js";
import { kodeKategoriTerlarang } from "../inventori.js";
import {
  keTinjauan,
  persenKeBp,
  selDariBarisHarga,
  tampilanHargaKatalog,
} from "../katalog/susun.js";
import type { BarisHargaLevelKatalog, TampilanHargaKatalog } from "../katalog/tipe.js";
import { barisDalamCakupan } from "../promo/evaluasi.js";
import { statusDampakSatu, type StatusDampak } from "../promo/dampak.js";
import { batasBawahValid } from "../promo/pagar.js";
import type { AturanDiskon, KonfigurasiPromo } from "../promo/tipe.js";

// ---------------------------------------------------------------------------------------------------
// Data mentah (dibaca repo) & isian admin
// ---------------------------------------------------------------------------------------------------

export type SumberModalAdmin = "MANUAL" | "GUDANG";

export interface TimpaanModalAdmin {
  readonly modalRp: number;
  readonly catatan: string;
  /** Tanggal pengingat (YYYY-MM-DD, K-03); null = tanpa tanggal. */
  readonly kedaluwarsaPada: string | null;
}

export interface SatuanHargaMentah {
  readonly id: string;
  readonly jenis: string;
  readonly isiSatuanDasar: number;
  readonly moqMitraGrosir: number | null;
  readonly bolehGrup: boolean;
  /** Baris `harga_level` apa adanya (bentuk sama dengan katalog). */
  readonly harga: readonly BarisHargaLevelKatalog[];
  /** `modal_satuan_jual` (snapshot lokal/Gudang). modalRp null = kosong. */
  readonly modal: {
    readonly modalRp: number | null;
    readonly sumber: SumberModalAdmin | null;
    readonly dataPada: Date | null;
  };
  /** Timpaan modal aktif (P-25/K-03); null = tidak ada. */
  readonly timpaan: TimpaanModalAdmin | null;
}

export interface SkuHargaMentah {
  readonly id: string;
  readonly kodeSku: string;
  readonly namaVarian: string | null;
  readonly aktif: boolean;
  readonly satuan: readonly SatuanHargaMentah[];
}

export interface KategoriHargaMentah {
  readonly id: string;
  readonly kode: string;
  readonly aktif: boolean;
  readonly induk: {
    readonly id: string;
    readonly kode: string;
    readonly aktif: boolean;
    readonly berinduk: boolean;
  } | null;
}

export interface DataHargaProduk {
  readonly produk: {
    readonly id: string;
    readonly nama: string;
    readonly aktif: boolean;
    readonly bebasPpn: boolean;
    readonly tinjauanKategori: string;
  };
  readonly kategori: KategoriHargaMentah;
  readonly sku: readonly SkuHargaMentah[];
}

/** Isian satu sel dari panel: persen (teks, maks 2 desimal) atau rupiah bulat. null = kosong. */
export type IsianSelAdmin =
  | { readonly mode: "PERSEN"; readonly persen: string }
  | { readonly mode: "RUPIAH"; readonly rupiah: number };

export interface UbahSatuanHarga {
  readonly id: string;
  /** Lengkap: ketiga level. null = kosong (baris `harga_level` dihapus). */
  readonly sel: Readonly<Record<LevelHarga, IsianSelAdmin | null>>;
  readonly moqMitraGrosir: number | null;
  readonly bolehGrup: boolean;
  /** HANYA mode lokal (K-01 modal manual per satuan jual). undefined = tidak diubah; null = dikosongkan. */
  readonly modalRp?: number | null | undefined;
  /** HANYA mode Gudang (P-25). undefined = tidak diubah; null = cabut timpaan aktif. */
  readonly timpaan?: TimpaanModalAdmin | null | undefined;
}

export interface UbahHargaProduk {
  /** G-04: undefined = tidak diubah. */
  readonly bebasPpn?: boolean | undefined;
  readonly satuan: readonly UbahSatuanHarga[];
}

/** Galat per isian (untuk UI: tampil di bawah field). Tanpa nominal. */
export interface GalatIsianHarga {
  readonly satuanJualId: string | null;
  readonly level: LevelHarga | null;
  readonly bidang: "sel" | "modal" | "timpaan" | "moq" | "produk" | "satuan";
  readonly kode: string;
  readonly pesan: string;
}

// ---------------------------------------------------------------------------------------------------
// Isian ↔ baris DB
// ---------------------------------------------------------------------------------------------------

/** Teks persen panel ("12,5" / "12.50") → teks numeric kanonik "12.50"; null bila format salah. */
export function normalisasiPersen(teks: string): string | null {
  const m = /^(\d{1,5})(?:[.,](\d{1,2}))?$/.exec(teks.trim());
  if (!m) return null;
  const bulat = String(Number(m[1] ?? "0"));
  const desimal = (m[2] ?? "").padEnd(2, "0");
  return `${bulat}.${desimal}`;
}

/** Isian sel → baris `harga_level` (bentuk katalog). Persen salah format → null (ditolak sebelumnya). */
export function isianKeBaris(
  satuanJualId: string,
  level: LevelHarga,
  isi: IsianSelAdmin,
): BarisHargaLevelKatalog | null {
  if (isi.mode === "PERSEN") {
    const p = normalisasiPersen(isi.persen);
    if (p === null) return null;
    return { satuanJualId, level, mode: "PERSEN", marginPersen: p, hargaJualRp: null };
  }
  return { satuanJualId, level, mode: "RUPIAH", marginPersen: null, hargaJualRp: isi.rupiah };
}

/** Baris `harga_level` → isian panel (untuk form). Persen ditampilkan tanpa nol berlebih. */
export function barisKeIsian(b: BarisHargaLevelKatalog): IsianSelAdmin | null {
  if (b.mode === "PERSEN" && b.marginPersen !== null) {
    const bp = persenKeBp(b.marginPersen);
    if (!Number.isSafeInteger(bp)) return { mode: "PERSEN", persen: b.marginPersen };
    const bulat = Math.trunc(bp / 100);
    const sisa = bp % 100;
    const persen =
      sisa === 0
        ? String(bulat)
        : `${String(bulat)},${String(sisa).padStart(2, "0").replace(/0$/, "")}`;
    return { mode: "PERSEN", persen };
  }
  if (b.mode === "RUPIAH" && b.hargaJualRp !== null)
    return { mode: "RUPIAH", rupiah: b.hargaJualRp };
  return null;
}

/** Sel per level satuan jual (isian panel). Level tanpa baris = null (kosong). */
export function isianSatuan(s: SatuanHargaMentah): Record<LevelHarga, IsianSelAdmin | null> {
  const hasil = { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null } as Record<
    LevelHarga,
    IsianSelAdmin | null
  >;
  for (const b of s.harga) {
    if ((LEVEL_HARGA as readonly string[]).includes(b.level)) {
      hasil[b.level as LevelHarga] = barisKeIsian(b);
    }
  }
  return hasil;
}

/**
 * Terapkan isian admin ke data mentah (murni, tanpa I/O). Galat struktural (satuan bukan milik produk,
 * ganda, modal di mode Gudang, timpaan di mode lokal, persen salah format) dikembalikan per isian.
 */
export function terapkanUbahHarga(
  data: DataHargaProduk,
  ubah: UbahHargaProduk,
  sumber: "local" | "gudang",
):
  | { readonly ok: true; readonly data: DataHargaProduk }
  | { readonly ok: false; readonly galat: GalatIsianHarga[] } {
  const galat: GalatIsianHarga[] = [];
  const perId = new Map(ubah.satuan.map((s) => [s.id, s]));
  const milik = new Set(data.sku.flatMap((k) => k.satuan.map((s) => s.id)));
  const dilihat = new Set<string>();
  for (const s of ubah.satuan) {
    if (dilihat.has(s.id)) {
      galat.push(
        gStruktur(s.id, "satuan", "SATUAN_GANDA", "Satuan jual dikirim lebih dari sekali."),
      );
    }
    dilihat.add(s.id);
    if (!milik.has(s.id)) {
      galat.push(
        gStruktur(s.id, "satuan", "SATUAN_BUKAN_MILIK", "Satuan jual bukan milik produk ini."),
      );
    }
    if (s.modalRp !== undefined && sumber !== "local") {
      galat.push(
        gStruktur(
          s.id,
          "modal",
          "MODAL_DARI_GUDANG",
          "Sumber stok = Gudang: modal diambil dari Gudang. Pakai timpaan modal bila perlu (P-25).",
        ),
      );
    }
    if (s.timpaan !== undefined && sumber !== "gudang") {
      galat.push(
        gStruktur(
          s.id,
          "timpaan",
          "TIMPAAN_HANYA_GUDANG",
          "Mode lokal: isi modal langsung. Timpaan modal hanya untuk sumber stok Gudang (P-25).",
        ),
      );
    }
    for (const level of LEVEL_HARGA) {
      const isi = s.sel[level];
      if (isi?.mode === "PERSEN" && normalisasiPersen(isi.persen) === null) {
        galat.push({
          satuanJualId: s.id,
          level,
          bidang: "sel",
          kode: "FORMAT_PERSEN",
          pesan: buatMasalah("FORMAT_PERSEN", { level }).pesan,
        });
      }
    }
  }
  if (galat.length > 0) return { ok: false, galat };

  const sku = data.sku.map((k) => ({
    ...k,
    satuan: k.satuan.map((s): SatuanHargaMentah => {
      const u = perId.get(s.id);
      if (!u) return s;
      const harga: BarisHargaLevelKatalog[] = [];
      for (const level of LEVEL_HARGA) {
        const isi = u.sel[level];
        if (isi === null) continue;
        const b = isianKeBaris(s.id, level, isi);
        if (b) harga.push(b);
      }
      return {
        ...s,
        harga,
        moqMitraGrosir: u.moqMitraGrosir,
        bolehGrup: u.bolehGrup,
        modal:
          u.modalRp === undefined
            ? s.modal
            : { modalRp: u.modalRp, sumber: "MANUAL", dataPada: s.modal.dataPada },
        timpaan: u.timpaan === undefined ? s.timpaan : u.timpaan,
      };
    }),
  }));
  return {
    ok: true,
    data: {
      produk: { ...data.produk, bebasPpn: ubah.bebasPpn ?? data.produk.bebasPpn },
      kategori: data.kategori,
      sku,
    },
  };
}

function gStruktur(
  id: string | null,
  bidang: GalatIsianHarga["bidang"],
  kode: string,
  pesan: string,
): GalatIsianHarga {
  return { satuanJualId: id, level: null, bidang, kode, pesan };
}

// ---------------------------------------------------------------------------------------------------
// Penilaian (pratinjau) — engine T-020 yang sama dengan katalog
// ---------------------------------------------------------------------------------------------------

/** Alasan tidak tayang DI LUAR engine harga (katalog menyaring hal yang sama). */
export const ALASAN_LUAR_HARGA = {
  PRODUK_NONAKTIF: "Produk nonaktif.",
  SKU_NONAKTIF: "SKU/varian nonaktif (di sumber stok).",
  KATEGORI_TIDAK_TAYANG:
    "Kategori/induk kategori nonaktif, terlarang (P-24), atau lebih dari 2 tingkat.",
} as const;
export type AlasanLuarHarga = keyof typeof ALASAN_LUAR_HARGA;

export type SumberModalEfektif = "TIMPAAN" | "MANUAL" | "GUDANG" | null;

export interface SatuanPanelHarga {
  readonly id: string;
  readonly jenis: string;
  readonly label: string;
  readonly isi: number;
  readonly tabel: TabelHarga;
  /** Harga kartu & detail (PG-6) — null bila tidak tayang. */
  readonly tampilan: TampilanHargaKatalog | null;
  /** Hemat per satuan saat Belanja Bareng (perbandingan grup vs sendiri, K-18). */
  readonly hematGrupRp: number | null;
  readonly tayang: boolean;
  readonly status: StatusTayang;
  readonly alasanLuar: readonly AlasanLuarHarga[];
  readonly modalEfektifRp: number | null;
  readonly sumberModal: SumberModalEfektif;
}

export interface SkuPanelHarga {
  readonly id: string;
  readonly kodeSku: string;
  readonly namaVarian: string | null;
  readonly aktif: boolean;
  readonly satuan: readonly SatuanPanelHarga[];
}

export type StatusProdukHarga = "TAYANG" | "KURANG_LENGKAP" | "TIDAK_TAYANG";

export interface HasilPanelHarga {
  readonly produkId: string;
  readonly kategoriIds: readonly string[];
  readonly bebasPpn: boolean;
  readonly sku: readonly SkuPanelHarga[];
  readonly ringkas: {
    readonly satuan: number;
    readonly tayang: number;
    /** Satuan tayang yang Harga Mitra Grosir-nya kosong/tidak valid padahal tier grup aktif (K-27). */
    readonly tanpaHargaGrup: number;
    readonly status: StatusProdukHarga;
  };
}

/** Posisi kategori sah untuk katalog (sama dengan `susunKatalog`): aktif, ≤ 2 tingkat, tidak terlarang. */
function kategoriTayang(k: KategoriHargaMentah, konfig: KonfigurasiHarga): boolean {
  const terlarangEngine = new Set(konfig.kategoriTerlarang.map(normalisasiKodeKategori));
  const terlarang = (kode: string) =>
    terlarangEngine.has(normalisasiKodeKategori(kode)) || kodeKategoriTerlarang(kode);
  if (!k.aktif || terlarang(k.kode)) return false;
  if (k.induk === null) return true;
  return k.induk.aktif && !k.induk.berinduk && !terlarang(k.induk.kode);
}

/**
 * T-059 (audit T-046 #7): timpaan modal aktif LEBIH RENDAH dari modal Gudang terkini. Timpaan menang atas modal
 * Gudang (P-25), jadi harga persen dihitung dari modal yang lebih rendah dari harga beli — hanya ditandai untuk
 * ditinjau admin (tidak ada perubahan otomatis; keputusan tetap di admin). Sama dengan kueri job harian worker
 * (`modal_satuan_jual.sumber = 'GUDANG'`, `modal_timpaan.modal_rp < modal_rp Gudang`).
 */
export function timpaanDiBawahModalGudang(s: SatuanHargaMentah): boolean {
  return (
    s.timpaan !== null &&
    s.modal.sumber === "GUDANG" &&
    s.modal.modalRp !== null &&
    s.timpaan.modalRp < s.modal.modalRp
  );
}

function modalEfektif(s: SatuanHargaMentah): { nilai: number | null; sumber: SumberModalEfektif } {
  if (s.timpaan) return { nilai: s.timpaan.modalRp, sumber: "TIMPAAN" };
  if (s.modal.modalRp === null) return { nilai: null, sumber: null };
  return { nilai: s.modal.modalRp, sumber: s.modal.sumber };
}

/**
 * Nilai seluruh satuan jual satu produk dengan engine T-020, PER SKU (sama dengan katalog: pagar kemasan
 * P-14 berlaku antar satuan satu SKU). `sekarang` dipakai sebagai waktu data timpaan (sama dengan katalog).
 */
export function nilaiPanelHarga(
  d: DataHargaProduk,
  konfig: KonfigurasiHarga,
  sekarang: Date,
): HasilPanelHarga {
  const katOk = kategoriTayang(d.kategori, konfig);
  const kodeKategori = d.kategori.kode;
  const kategoriIds = d.kategori.induk ? [d.kategori.id, d.kategori.induk.id] : [d.kategori.id];
  const skuHasil: SkuPanelHarga[] = [];
  let total = 0;
  let tayang = 0;
  let tanpaGrup = 0;
  for (const k of d.sku) {
    const urut = [...k.satuan].sort(
      (a, b) =>
        a.isiSatuanDasar - b.isiSatuanDasar || (a.jenis < b.jenis ? -1 : a.jenis > b.jenis ? 1 : 0),
    );
    const masukan: InputSatuanJual[] = urut.map((s) => {
      const m = modalEfektif(s);
      return {
        idSatuanJual: s.id,
        kode: s.jenis,
        isi: s.isiSatuanDasar,
        moqGrosir: s.moqMitraGrosir,
        bolehGrup: s.bolehGrup,
        modal: m.nilai,
        waktuDataModal: s.timpaan ? sekarang : s.modal.dataPada,
        sel: selDariBarisHarga(s.harga),
      };
    });
    const h = hitungHargaProduk(
      {
        idProduk: k.id,
        kodeKategori,
        tinjauanKategori: keTinjauan(d.produk.tinjauanKategori),
        bebasPpn: d.produk.bebasPpn,
        satuan: masukan,
      },
      konfig,
    );
    const perId = new Map(urut.map((s) => [s.id, s]));
    const satuan: SatuanPanelHarga[] = h.satuan.map((t) => {
      const s = perId.get(t.idSatuanJual);
      const alasanLuar: AlasanLuarHarga[] = [];
      if (!d.produk.aktif) alasanLuar.push("PRODUK_NONAKTIF");
      if (!k.aktif) alasanLuar.push("SKU_NONAKTIF");
      if (!katOk) alasanLuar.push("KATEGORI_TIDAK_TAYANG");
      const tampilanEngine = tampilanHargaKatalog(t);
      const ok = tampilanEngine !== null && alasanLuar.length === 0;
      const m = s ? modalEfektif(s) : { nilai: null, sumber: null };
      total += 1;
      if (ok) tayang += 1;
      if (ok && t.bolehGrup && tampilanEngine.hargaBelanjaBareng === null) tanpaGrup += 1;
      return {
        id: t.idSatuanJual,
        jenis: s?.jenis ?? "",
        label: labelSatuan(s?.jenis ?? ""),
        isi: t.isi,
        tabel: t,
        tampilan: ok ? tampilanEngine : null,
        hematGrupRp:
          ok && tampilanEngine.hargaBelanjaBareng !== null
            ? tampilanEngine.hargaSatuan - tampilanEngine.hargaBelanjaBareng
            : null,
        tayang: ok,
        status: ok ? "TAYANG" : t.status === "TAYANG" ? "TIDAK_TAYANG" : t.status,
        alasanLuar,
        modalEfektifRp: m.nilai,
        sumberModal: m.sumber,
      };
    });
    skuHasil.push({
      id: k.id,
      kodeSku: k.kodeSku,
      namaVarian: k.namaVarian,
      aktif: k.aktif,
      satuan,
    });
  }
  const status: StatusProdukHarga =
    total === 0 || tayang < total ? "TIDAK_TAYANG" : tanpaGrup > 0 ? "KURANG_LENGKAP" : "TAYANG";
  return {
    produkId: d.produk.id,
    kategoriIds,
    bebasPpn: d.produk.bebasPpn,
    sku: skuHasil,
    ringkas: { satuan: total, tayang, tanpaHargaGrup: tanpaGrup, status },
  };
}

// ---------------------------------------------------------------------------------------------------
// Aturan simpan: galat (menolak), peringatan (butuh konfirmasi), perubahan tayang
// ---------------------------------------------------------------------------------------------------

/**
 * Kode engine yang MENOLAK simpan: isian admin salah atau melanggar pagar (≥ modal, P-16, H6/K-28, PG-2,
 * P-14). Kode "belum diisi" (SEL_KOSONG, MODAL_KOSONG), konfigurasi (PPN), kategori, dan kedaluwarsa modal
 * TIDAK menolak: produk boleh disimpan tidak tayang.
 */
export const KODE_TOLAK_SIMPAN: ReadonlySet<KodeMasalah> = new Set<KodeMasalah>([
  "MODAL_TIDAK_VALID",
  "MODAL_PECAHAN",
  "FORMAT_PERSEN",
  "FORMAT_HARGA",
  "HARGA_PECAHAN",
  "MARGIN_NEGATIF",
  "MARGIN_NOL",
  "HARGA_DI_BAWAH_MODAL",
  "MARGIN_DI_BAWAH_MINIMUM",
  "PAGAR_LEVEL_DILANGGAR",
  "PAGAR_KEMASAN_DILANGGAR",
  "ANGKA_OVERFLOW",
]);

/**
 * P-22 pagar KETAT (T-037 AH-02): di panel, urutan Satuan ≥ Mitra Grosir ≥ Franchise juga MENOLAK simpan
 * untuk level yang belum aktif (engine katalog menandainya PERINGATAN `PAGAR_LEVEL_NONAKTIF`). Sama dengan
 * lapis DB `harga_level_pagar` (migrasi 0018) yang memeriksa semua level.
 */
const KODE_TOLAK_WALAU_PERINGATAN: ReadonlySet<KodeMasalah> = new Set<KodeMasalah>([
  "PAGAR_LEVEL_NONAKTIF",
]);

/** Apakah masalah engine ini menolak simpan di panel. */
export function menolakSimpan(m: Masalah): boolean {
  return (
    (KODE_TOLAK_SIMPAN.has(m.kode) && m.jenis === "ERROR") ||
    KODE_TOLAK_WALAU_PERINGATAN.has(m.kode)
  );
}

function bidangMasalah(m: Masalah): GalatIsianHarga["bidang"] {
  if (m.level !== null) return "sel";
  if (m.kode.startsWith("MODAL_") || m.kode === "ANGKA_OVERFLOW") return "modal";
  return "satuan";
}

function keGalat(m: Masalah): GalatIsianHarga {
  return {
    satuanJualId: m.idSatuanJual,
    level: m.level,
    bidang: bidangMasalah(m),
    kode: m.kode,
    pesan: m.pesan,
  };
}

/**
 * Pagar level saat modal belum ada (engine tidak bisa menghitung harga tanpa modal): dua isian RUPIAH
 * dibandingkan rupiahnya, dua isian PERSEN dibandingkan persennya (urutan tidak bergantung modal). Semua
 * level (P-22 ketat), sama dengan lapis DB 0018.
 */
function pagarTanpaModal(s: SatuanPanelHarga): GalatIsianHarga[] {
  if (s.modalEfektifRp !== null) return [];
  const galat: GalatIsianHarga[] = [];
  const nilaiSel = (l: LevelHarga): { mode: "RUPIAH" | "PERSEN"; n: number } | null => {
    const isi = s.tabel.sel[l].isi;
    if (isi?.mode === "RUPIAH" && Number.isSafeInteger(isi.hargaRp)) {
      return { mode: "RUPIAH", n: isi.hargaRp };
    }
    if (isi?.mode === "PERSEN" && Number.isSafeInteger(isi.markupBp)) {
      return { mode: "PERSEN", n: isi.markupBp };
    }
    return null;
  };
  for (const [i, atas] of LEVEL_HARGA.entries()) {
    for (const bawah of LEVEL_HARGA.slice(i + 1)) {
      const a = nilaiSel(atas);
      const b = nilaiSel(bawah);
      if (a === null || b === null) continue;
      if (a.mode !== b.mode || a.n >= b.n) continue;
      galat.push({
        satuanJualId: s.id,
        level: bawah,
        bidang: "sel",
        kode: "PAGAR_LEVEL_DILANGGAR",
        pesan: buatMasalah("PAGAR_LEVEL_DILANGGAR", {
          kodeSatuan: s.jenis,
          level: bawah,
          rincian: `${LABEL_LEVEL[bawah]} lebih tinggi dari ${LABEL_LEVEL[atas]}.`,
        }).pesan,
      });
    }
  }
  return galat;
}

/** Galat yang menolak simpan (unik per satuan+level+kode). */
export function galatSimpanHarga(h: HasilPanelHarga): GalatIsianHarga[] {
  const hasil: GalatIsianHarga[] = [];
  const kunci = new Set<string>();
  const tambah = (g: GalatIsianHarga) => {
    const k = `${g.satuanJualId ?? ""}|${g.level ?? ""}|${g.kode}`;
    if (kunci.has(k)) return;
    kunci.add(k);
    hasil.push(g);
  };
  for (const k of h.sku) {
    for (const s of k.satuan) {
      for (const m of s.tabel.alasanTidakTayang) {
        if (menolakSimpan(m)) tambah(keGalat(m));
      }
      for (const level of LEVEL_HARGA) {
        for (const m of s.tabel.sel[level].masalah) {
          if (menolakSimpan(m)) {
            tambah(keGalat({ ...m, idSatuanJual: m.idSatuanJual ?? s.id }));
          }
        }
      }
      for (const g of pagarTanpaModal(s)) tambah(g);
    }
  }
  return hasil;
}

export interface PerubahanTayang {
  readonly satuanJualId: string;
  readonly label: string;
  readonly dari: boolean;
  readonly ke: boolean;
}

/** Satuan yang status tayangnya berubah karena simpan ini (peringatan wajib konfirmasi). */
export function perubahanTayang(
  sebelum: HasilPanelHarga,
  sesudah: HasilPanelHarga,
): PerubahanTayang[] {
  const lama = new Map(sebelum.sku.flatMap((k) => k.satuan.map((s) => [s.id, s.tayang])));
  const hasil: PerubahanTayang[] = [];
  for (const k of sesudah.sku) {
    for (const s of k.satuan) {
      const dari = lama.get(s.id) ?? false;
      if (dari !== s.tayang) {
        hasil.push({
          satuanJualId: s.id,
          label: `${k.namaVarian ?? k.kodeSku} · ${s.label}`,
          dari,
          ke: s.tayang,
        });
      }
    }
  }
  return hasil;
}

export interface PeringatanHarga {
  readonly satuanJualId: string | null;
  readonly level: LevelHarga | null;
  readonly kode: string;
  readonly pesan: string;
}

/** Peringatan engine (jenis PERINGATAN) yang perlu konfirmasi admin; INFO (K-27) hanya ditampilkan. */
export function peringatanHarga(h: HasilPanelHarga): {
  readonly konfirmasi: PeringatanHarga[];
  readonly info: PeringatanHarga[];
} {
  const konfirmasi: PeringatanHarga[] = [];
  const info: PeringatanHarga[] = [];
  const kunci = new Set<string>();
  for (const k of h.sku) {
    for (const s of k.satuan) {
      const semua = [
        ...s.tabel.peringatan,
        ...LEVEL_HARGA.flatMap((l) => s.tabel.sel[l].masalah.filter((m) => m.jenis !== "ERROR")),
      ];
      for (const m of semua) {
        if (menolakSimpan(m)) continue; // sudah menjadi galat simpan, bukan peringatan
        const id = m.idSatuanJual ?? s.id;
        const kk = `${id}|${m.level ?? ""}|${m.kode}`;
        if (kunci.has(kk)) continue;
        kunci.add(kk);
        const p = { satuanJualId: id, level: m.level, kode: m.kode, pesan: m.pesan };
        if (m.jenis === "PERINGATAN") konfirmasi.push(p);
        else info.push(p);
      }
    }
  }
  return { konfirmasi, info };
}

export interface DampakPromoHarga {
  readonly aturanId: string;
  readonly namaAturan: string;
  readonly satuanJualId: string;
  readonly level: "SATUAN" | "MITRA_GROSIR";
  readonly status: Exclude<StatusDampak, "AMAN">;
}

const PHI_BEBAS: Rasional = { pembilang: 1, penyebut: 1 };

/**
 * Dampak harga baru pada aturan diskon AKTIF (PG-3, K-16). Promo tidak pernah menembus β (dibatasi saat
 * tagihan), jadi ini PERINGATAN: harga baru membuat potongan dibatasi/terblokir. Kosong bila β belum diatur.
 */
export function dampakPromoHarga(
  h: HasilPanelHarga,
  aturan: readonly AturanDiskon[],
  promo: KonfigurasiPromo,
  konfig: KonfigurasiHarga,
): DampakPromoHarga[] {
  const beta = promo.batasBawahBp;
  if (!batasBawahValid(beta)) return [];
  const phi = h.bebasPpn ? PHI_BEBAS : konfig.ppnFaktor;
  if (phi === null) return [];
  const hasil: DampakPromoHarga[] = [];
  for (const a of aturan) {
    if (!a.aktif) continue;
    if (!barisDalamCakupan(a, { idProduk: h.produkId, kategoriIds: h.kategoriIds })) continue;
    for (const k of h.sku) {
      for (const s of k.satuan) {
        if (!s.tampilan || s.modalEfektifRp === null) continue;
        const harga: { level: "SATUAN" | "MITRA_GROSIR"; rp: Rupiah }[] = [
          { level: "SATUAN", rp: s.tampilan.hargaSatuan },
        ];
        if (s.tampilan.hargaBelanjaBareng !== null) {
          harga.push({ level: "MITRA_GROSIR", rp: s.tampilan.hargaBelanjaBareng });
        }
        for (const x of harga) {
          const st = statusDampakSatu(a, x.rp, s.modalEfektifRp, phi, beta);
          if (st !== "AMAN") {
            hasil.push({
              aturanId: a.id,
              namaAturan: a.nama,
              satuanJualId: s.id,
              level: x.level,
              status: st,
            });
          }
        }
      }
    }
  }
  return hasil;
}

/** Dampak promo yang BARU muncul/memburuk karena perubahan (yang sudah ada sebelumnya tidak diulang). */
export function dampakPromoBaru(
  sebelum: readonly DampakPromoHarga[],
  sesudah: readonly DampakPromoHarga[],
): DampakPromoHarga[] {
  const lama = new Map(
    sebelum.map((d) => [`${d.aturanId}|${d.satuanJualId}|${d.level}`, d.status]),
  );
  return sesudah.filter((d) => {
    const s = lama.get(`${d.aturanId}|${d.satuanJualId}|${d.level}`);
    return s === undefined || (s === "DIBATASI" && d.status === "TERBLOKIR");
  });
}

/** Markup efektif (basis poin) harga atas modal, untuk ditampilkan di panel. null bila tidak terhitung. */
export function markupBp(harga: number | null, modal: number | null): number | null {
  if (harga === null || modal === null || modal <= 0) return null;
  const selisih = BigInt(harga - modal) * BigInt(BP_PER_SATU);
  // Dipotong ke bawah: hanya tampilan (tidak dipakai menghitung harga, H6 tidak terlanggar).
  return Number(selisih / BigInt(modal));
}

// ---------------------------------------------------------------------------------------------------
// Penanda konfirmasi & snapshot log
// ---------------------------------------------------------------------------------------------------

/**
 * Tanda deterministik daftar hal yang wajib dikonfirmasi admin (peringatan + perubahan tayang + dampak
 * promo). Klien mengirim balik tanda yang dilihatnya; beda → server minta konfirmasi ulang.
 */
export function tandaKonfirmasi(
  peringatan: readonly PeringatanHarga[],
  tayang: readonly PerubahanTayang[],
  promo: readonly DampakPromoHarga[],
): string {
  const bagian = [
    ...peringatan.map((p) => `P:${p.satuanJualId ?? ""}:${p.level ?? ""}:${p.kode}`),
    ...tayang.map((t) => `T:${t.satuanJualId}:${t.ke ? "1" : "0"}`),
    ...promo.map((d) => `D:${d.aturanId}:${d.satuanJualId}:${d.level}:${d.status}`),
  ].sort();
  return bagian.join(";");
}

/** Snapshot nilai harga untuk log_admin/log_audit (sebelum/sesudah). Tanpa PII. */
export function snapshotLogHarga(d: DataHargaProduk): Record<string, unknown> {
  return {
    bebasPpn: d.produk.bebasPpn,
    satuan: d.sku.flatMap((k) =>
      k.satuan.map((s) => ({
        id: s.id,
        jenis: s.jenis,
        moqMitraGrosir: s.moqMitraGrosir,
        bolehGrup: s.bolehGrup,
        sel: isianSatuan(s),
        modalManualRp: s.modal.sumber === "MANUAL" ? s.modal.modalRp : null,
        timpaan: s.timpaan,
      })),
    ),
  };
}
