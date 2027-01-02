// T-079 impor CSV stok per gudang (S-16, spec T-077 §6.1 butir 3): pengurai & perencana (fungsi murni).
//
// - Impor TERPISAH dari impor produk (IC-06 tetap berlaku). Pembacaan aman (batas berkas, UTF-8, kutip, formula,
//   kontrol) memakai `bacaBerkasCsv` T-038 yang sama, tidak disalin.
// - Kolom: `sku_sumber` (mode lokal = `sku.kode_sku`), `kode_gudang`, `tersedia` (bulat ≥ 0, satuan dasar), opsional
//   `tersedia_sebelum` (kunci optimistik per baris; baris stok yang belum ada dibandingkan sebagai 0).
// - `kode_gudang` kosong: gudang aktif + nonaktif-berjalan DALAM CAKUPAN = 1 → gudang itu; lainnya →
//   `KODE_GUDANG_WAJIB` (gudang di luar cakupan tidak dihitung, CWE-203).
//   Gudang tak dikenal dan gudang di luar cakupan admin → galat IDENTIK `GUDANG_TIDAK_DIKENAL` (MG-I7, tanpa
//   membocorkan keberadaan gudang lain). Gudang nonaktif tetap boleh disebut eksplisit (koreksi stok tercatat).
// - Pasangan (sku, gudang) ganda → `BARIS_GANDA` pada semua kemunculan.
// - ATOMIK: satu baris galat → tidak ada yang diterapkan (`bisaDiterapkan = false`). Pindah stok fisik A → B = dua
//   baris dalam satu berkas (MG-11).
// - Di bawah terikat (MG-10): `tersedia` baru < `terikat` → peringatan `DI_BAWAH_TERIKAT` yang wajib dikonfirmasi.
// - Agen tidak mengisi angka: tidak ada nilai bawaan stok.
import { selCsv } from "@nekat/shared";
import {
  AWALAN_CONTOH,
  bacaBerkasCsv,
  type BarisMentahCsv,
  type GalatBarisCsv,
  type HasilBacaBerkasCsv,
  type SpekBerkasCsv,
} from "./impor-csv.js";
import { kunciSkuImpor } from "./impor-rencana.js";

export const KOLOM_IMPOR_STOK = [
  "sku_sumber",
  "kode_gudang",
  "tersedia",
  "tersedia_sebelum",
] as const;
export type KolomImporStok = (typeof KOLOM_IMPOR_STOK)[number];

export const SPEK_BERKAS_IMPOR_STOK: SpekBerkasCsv<KolomImporStok> = {
  kolom: KOLOM_IMPOR_STOK,
  kolomWajib: ["sku_sumber", "tersedia"],
  kolomAngka: new Set<KolomImporStok>(["tersedia", "tersedia_sebelum"]),
};

/** Batas teknis nilai stok (sama dengan panel `PUT /stok`), bukan angka bisnis. */
export const MAKS_STOK_IMPOR = 1_000_000_000_000;

export type GalatBarisImporStok = GalatBarisCsv<KolomImporStok>;

export function bacaBerkasImporStok(bytes: Uint8Array): HasilBacaBerkasCsv<KolomImporStok> {
  return bacaBerkasCsv(bytes, SPEK_BERKAS_IMPOR_STOK);
}

export interface BarisImporStok {
  readonly nomor: number;
  readonly skuSumber: string | null;
  /** null = sel kosong / kolom tidak ada. */
  readonly kodeGudang: string | null;
  readonly tersedia: number | null;
  readonly tersediaSebelum: number | null;
  readonly galat: readonly GalatBarisImporStok[];
}

type HasilBulat = { ok: true; nilai: number } | { ok: false; galat: GalatBarisImporStok };

function uraiBulat(teks: string, kolom: KolomImporStok): HasilBulat {
  const t = teks.trim();
  if (/^[-\uFF0D]/.test(t)) {
    return {
      ok: false,
      galat: { kolom, kode: "ANGKA_NEGATIF", pesan: "Stok tidak boleh negatif." },
    };
  }
  if (!/^\d+$/.test(t)) {
    return {
      ok: false,
      galat: {
        kolom,
        kode: "ANGKA_TIDAK_SAH",
        pesan: "Tulis angka bulat dalam satuan dasar, tanpa titik, koma, atau satuan.",
      },
    };
  }
  const n = Number(t);
  if (!Number.isSafeInteger(n) || n > MAKS_STOK_IMPOR) {
    return {
      ok: false,
      galat: { kolom, kode: "ANGKA_TERLALU_BESAR", pesan: "Angka stok terlalu besar." },
    };
  }
  return { ok: true, nilai: n };
}

/** Urai satu baris mentah (sel sudah lolos pemeriksaan keamanan `bacaBerkasCsv`). */
export function uraiBarisImporStok(b: BarisMentahCsv<KolomImporStok>): BarisImporStok {
  const galat: GalatBarisImporStok[] = [...b.galat];
  const sku = b.sel.sku_sumber ?? "";
  let skuSumber: string | null = null;
  if (sku === "") {
    if (!galat.some((g) => g.kolom === "sku_sumber")) {
      galat.push({ kolom: "sku_sumber", kode: "WAJIB_DIISI", pesan: "sku_sumber wajib diisi." });
    }
  } else if (sku.toUpperCase().startsWith(AWALAN_CONTOH)) {
    galat.push({
      kolom: "sku_sumber",
      kode: "BARIS_CONTOH",
      pesan: "Baris contoh template (CONTOH-…) tidak diimpor. Hapus baris ini.",
    });
  } else {
    skuSumber = sku;
  }
  const kode = b.sel.kode_gudang ?? "";
  const kodeGudang = kode === "" ? null : kode;
  let tersedia: number | null = null;
  const t = b.sel.tersedia;
  if (t === undefined || t === "") {
    if (!galat.some((g) => g.kolom === "tersedia")) {
      galat.push({ kolom: "tersedia", kode: "WAJIB_DIISI", pesan: "tersedia wajib diisi." });
    }
  } else {
    const u = uraiBulat(t, "tersedia");
    if (u.ok) tersedia = u.nilai;
    else galat.push(u.galat);
  }
  let tersediaSebelum: number | null = null;
  const s = b.sel.tersedia_sebelum;
  if (s !== undefined && s !== "") {
    const u = uraiBulat(s, "tersedia_sebelum");
    if (u.ok) tersediaSebelum = u.nilai;
    else galat.push(u.galat);
  }
  return { nomor: b.nomor, skuSumber, kodeGudang, tersedia, tersediaSebelum, galat };
}

// ---------------------------------------------------------------------------------------------------
// Rencana
// ---------------------------------------------------------------------------------------------------

export interface GudangImporStok {
  readonly id: string;
  readonly kode: string;
  readonly aktif: boolean;
  /** Gudang nonaktif yang masih punya pekerjaan berjalan (dihitung untuk `kode_gudang` kosong). */
  readonly berjalan: boolean;
}

export interface StokAdaImporStok {
  readonly tersedia: number;
  readonly terikat: number;
}

export interface KonteksRencanaImporStok {
  /** SEMUA gudang di DB (aktif & nonaktif). */
  readonly gudang: readonly GudangImporStok[];
  /** Id gudang dalam cakupan admin; null = SEMUA. */
  readonly cakupan: readonly string[] | null;
  /** kunci SKU (`kunciSkuImpor`, mode lokal) → id SKU. */
  readonly skuAda: ReadonlyMap<string, string>;
  /** `kunciStok(gudangId, skuId)` → stok tersimpan + terikat. Tidak ada = belum ada baris (terikat 0). */
  readonly stok: ReadonlyMap<string, StokAdaImporStok>;
}

export const kunciStok = (gudangId: string, skuId: string) => `${gudangId}|${skuId}`;

export type AksiBarisImporStok = "BARU" | "UBAH" | "TETAP" | "GALAT";

export interface HasilBarisImporStok {
  readonly nomor: number;
  readonly skuSumber: string | null;
  /** Kode gudang hasil penentuan (atau isian mentah bila tidak dikenal). */
  readonly kodeGudang: string | null;
  readonly gudangId: string | null;
  readonly skuId: string | null;
  readonly aksi: AksiBarisImporStok;
  /** null = belum ada baris stok. */
  readonly tersediaLama: number | null;
  readonly tersediaBaru: number | null;
  readonly terikat: number | null;
  /** MG-10: tersedia baru < terikat (wajib dikonfirmasi). */
  readonly diBawahTerikat: boolean;
  readonly galat: readonly GalatBarisImporStok[];
}

export interface PerubahanStokImpor {
  readonly nomor: number;
  readonly gudangId: string;
  readonly skuId: string;
  readonly tersediaLama: number | null;
  readonly tersediaBaru: number;
  readonly terikat: number;
  readonly diBawahTerikat: boolean;
}

export interface RingkasImporStok {
  readonly total: number;
  readonly baru: number;
  readonly ubah: number;
  readonly tetap: number;
  readonly galat: number;
  readonly diBawahTerikat: number;
}

export interface RencanaImporStok {
  readonly baris: readonly HasilBarisImporStok[];
  /** Baris yang mengubah DB, urut (gudang_id, sku_id) = urutan kunci (ADR-0002 §5). */
  readonly perubahan: readonly PerubahanStokImpor[];
  readonly ringkas: RingkasImporStok;
  /** Hitungan per gudang (tanpa isi baris): untuk `impor_stok.ringkasan`. */
  readonly perGudang: readonly {
    readonly gudangId: string;
    readonly kode: string;
    readonly baru: number;
    readonly ubah: number;
    readonly tetap: number;
    readonly diBawahTerikat: number;
  }[];
  /** ATOMIK: tidak ada galat dan ada ≥ 1 perubahan. */
  readonly bisaDiterapkan: boolean;
  /** Ada perubahan di bawah terikat → konfirmasi wajib. */
  readonly perluKonfirmasi: boolean;
  /** Tanda deterministik (bandingkan pratinjau vs konfirmasi). Memuat nilai lama: data berubah → beda. */
  readonly tanda: string;
}

const GALAT_GUDANG_TIDAK_DIKENAL: GalatBarisImporStok = {
  kolom: "kode_gudang",
  kode: "GUDANG_TIDAK_DIKENAL",
  pesan: "Kode gudang tidak dikenal. Pakai kode gudang dari menu Stok & Gudang.",
};

type HasilGudang = { ok: true; g: GudangImporStok } | { ok: false; galat: GalatBarisImporStok };

function tentukanGudang(kode: string | null, k: KonteksRencanaImporStok): HasilGudang {
  const boleh = (g: GudangImporStok) => k.cakupan === null || k.cakupan.includes(g.id);
  if (kode === null) {
    // Carry-over review T-079 (CWE-203): hanya gudang DALAM CAKUPAN yang dihitung, sehingga hasil admin TERBATAS
    // tidak membocorkan jumlah gudang di luar cakupannya.
    const calon = k.gudang.filter((g) => (g.aktif || g.berjalan) && boleh(g));
    const [satu, ...lain] = calon;
    if (satu === undefined || lain.length > 0) {
      return {
        ok: false,
        galat: {
          kolom: "kode_gudang",
          kode: "KODE_GUDANG_WAJIB",
          pesan: "Ada lebih dari satu gudang: isi kode_gudang di setiap baris.",
        },
      };
    }
    return { ok: true, g: satu };
  }
  const cari = kode.toLowerCase();
  const g = k.gudang.find((x) => x.kode.toLowerCase() === cari);
  // Tak dikenal = di luar cakupan: galat & pesan identik (MG-I7).
  if (!g || !boleh(g)) return { ok: false, galat: GALAT_GUDANG_TIDAK_DIKENAL };
  return { ok: true, g };
}

export function rencanakanImporStok(
  daftar: readonly BarisImporStok[],
  k: KonteksRencanaImporStok,
): RencanaImporStok {
  interface Antara {
    b: BarisImporStok;
    galat: GalatBarisImporStok[];
    g: GudangImporStok | null;
    skuId: string | null;
    kunciGanda: string | null;
  }
  const antara: Antara[] = daftar.map((b) => {
    const galat = [...b.galat];
    const hg = tentukanGudang(b.kodeGudang, k);
    if (!hg.ok) galat.push(hg.galat);
    let skuId: string | null = null;
    const kunciSku = b.skuSumber === null ? null : kunciSkuImpor(b.skuSumber, "local");
    if (kunciSku !== null) {
      skuId = k.skuAda.get(kunciSku) ?? null;
      if (skuId === null) {
        galat.push({
          kolom: "sku_sumber",
          kode: "SKU_TIDAK_DIKENAL",
          pesan: "SKU tidak ditemukan. Buat SKU lewat menu Produk atau impor produk lebih dulu.",
        });
      }
    }
    const g = hg.ok ? hg.g : null;
    const kunciGanda =
      kunciSku === null
        ? null
        : `${kunciSku}|${g ? `id:${g.id}` : `kode:${(b.kodeGudang ?? "").toLowerCase()}`}`;
    return { b, galat, g, skuId, kunciGanda };
  });
  const hitungGanda = new Map<string, number>();
  for (const a of antara) {
    if (a.kunciGanda !== null)
      hitungGanda.set(a.kunciGanda, (hitungGanda.get(a.kunciGanda) ?? 0) + 1);
  }
  const baris: HasilBarisImporStok[] = antara.map((a) => {
    if (a.kunciGanda !== null && (hitungGanda.get(a.kunciGanda) ?? 0) > 1) {
      a.galat.push({
        kolom: null,
        kode: "BARIS_GANDA",
        pesan: "Pasangan SKU dan gudang ini muncul lebih dari sekali di berkas.",
      });
    }
    const ada = a.g && a.skuId ? k.stok.get(kunciStok(a.g.id, a.skuId)) : undefined;
    const lama = ada?.tersedia ?? null;
    const terikat = a.g && a.skuId ? (ada?.terikat ?? 0) : null;
    if (a.b.tersediaSebelum !== null && a.g && a.skuId && (lama ?? 0) !== a.b.tersediaSebelum) {
      a.galat.push({
        kolom: "tersedia_sebelum",
        kode: "TERSEDIA_SEBELUM_BEDA",
        pesan:
          "Stok tersimpan sudah berbeda dengan tersedia_sebelum. Periksa stok terbaru lalu ulangi.",
      });
    }
    const baru = a.b.tersedia;
    const galat = a.galat.length > 0;
    const aksi: AksiBarisImporStok = galat
      ? "GALAT"
      : lama === null
        ? "BARU"
        : lama === baru
          ? "TETAP"
          : "UBAH";
    const diBawahTerikat =
      (aksi === "BARU" || aksi === "UBAH") && baru !== null && terikat !== null && baru < terikat;
    return {
      nomor: a.b.nomor,
      skuSumber: a.b.skuSumber,
      kodeGudang: a.g ? a.g.kode : a.b.kodeGudang,
      gudangId: a.g?.id ?? null,
      skuId: a.skuId,
      aksi,
      tersediaLama: lama,
      tersediaBaru: baru,
      terikat,
      diBawahTerikat,
      galat: a.galat,
    };
  });

  const perubahan: PerubahanStokImpor[] = baris
    .filter(
      (b): b is HasilBarisImporStok & { gudangId: string; skuId: string; tersediaBaru: number } =>
        (b.aksi === "BARU" || b.aksi === "UBAH") &&
        b.gudangId !== null &&
        b.skuId !== null &&
        b.tersediaBaru !== null,
    )
    .map((b) => ({
      nomor: b.nomor,
      gudangId: b.gudangId,
      skuId: b.skuId,
      tersediaLama: b.tersediaLama,
      tersediaBaru: b.tersediaBaru,
      terikat: b.terikat ?? 0,
      diBawahTerikat: b.diBawahTerikat,
    }))
    .sort((x, y) => banding(x.gudangId, y.gudangId) || banding(x.skuId, y.skuId));

  const n = (a: AksiBarisImporStok) => baris.filter((x) => x.aksi === a).length;
  const ringkas: RingkasImporStok = {
    total: baris.length,
    baru: n("BARU"),
    ubah: n("UBAH"),
    tetap: n("TETAP"),
    galat: n("GALAT"),
    diBawahTerikat: baris.filter((x) => x.diBawahTerikat).length,
  };
  const perGudangPeta = new Map<
    string,
    {
      gudangId: string;
      kode: string;
      baru: number;
      ubah: number;
      tetap: number;
      diBawahTerikat: number;
    }
  >();
  for (const b of baris) {
    if (b.gudangId === null || b.aksi === "GALAT") continue;
    const x = perGudangPeta.get(b.gudangId) ?? {
      gudangId: b.gudangId,
      kode: b.kodeGudang ?? "",
      baru: 0,
      ubah: 0,
      tetap: 0,
      diBawahTerikat: 0,
    };
    if (b.aksi === "BARU") x.baru++;
    else if (b.aksi === "UBAH") x.ubah++;
    else x.tetap++;
    if (b.diBawahTerikat) x.diBawahTerikat++;
    perGudangPeta.set(b.gudangId, x);
  }
  const perGudang = [...perGudangPeta.values()].sort((x, y) => banding(x.kode, y.kode));
  const tanda = baris
    .map((x) =>
      [
        String(x.nomor),
        x.aksi,
        x.gudangId ?? "-",
        x.skuId ?? "-",
        x.tersediaLama === null ? "-" : String(x.tersediaLama),
        x.tersediaBaru === null ? "-" : String(x.tersediaBaru),
        x.diBawahTerikat ? "T" : "-",
        x.galat.map((g) => `${g.kolom ?? ""}:${g.kode}`).join(","),
      ].join("|"),
    )
    .join("\n");
  return {
    baris,
    perubahan,
    ringkas,
    perGudang,
    bisaDiterapkan: ringkas.galat === 0 && perubahan.length > 0,
    perluKonfirmasi: perubahan.some((p) => p.diBawahTerikat),
    tanda,
  };
}

function banding(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Template CSV stok (baris contoh FIKTIF berawalan CONTOH-, selalu ditolak). Sel lewat `selCsv` (T-038). */
export function templateCsvImporStok(pemisah: "," | ";" = ","): string {
  const contoh: readonly (readonly string[])[] = [
    ["CONTOH-001", "CONTOH-GUDANG-A", "0", ""],
    ["CONTOH-001", "CONTOH-GUDANG-B", "0", "0"],
  ];
  const baris = [KOLOM_IMPOR_STOK, ...contoh].map((r) => r.map(selCsv).join(pemisah));
  return `\uFEFF${baris.join("\r\n")}\r\n`;
}
