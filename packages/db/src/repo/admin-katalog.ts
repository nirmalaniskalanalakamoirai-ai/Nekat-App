// Repositori panel admin (T-036): CRUD produk / SKU / satuan jual, stok lokal, log_admin.
// Setiap perubahan + baris `log_admin` ditulis dalam SATU transaksi (perubahan tanpa log tidak
// mungkin terjadi). Baris diubah dikunci `FOR UPDATE` agar "sebelum" di log akurat.
// Harga, modal, margin, MOQ, `bebas_ppn`, `tayang` TIDAK ditulis di sini (T-037 / use case harga).
import { redaksiUntukLog } from "@nekat/domain";
import { and, asc, desc, eq, ilike, inArray, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../koneksi.js";
import { bacaTerikat, kunciTerikat } from "./stok-terikat.js";
import {
  admin,
  antreanTinjauan,
  barisInvoice,
  gudang,
  hargaLevel,
  itemKeranjang,
  modalSatuanJual,
  modalTimpaan,
  kategori,
  logAdmin,
  logAudit,
  produk,
  satuanJual,
  sku,
  stokLokasi,
} from "../skema/index.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type KodeGalatRepoAdmin = "TIDAK_ADA" | "DUPLIKAT" | "DITOLAK" | "KONFLIK";

/** Galat yang aman diteruskan ke rute (tanpa detail SQL). */
export class GalatRepoAdmin extends Error {
  constructor(
    readonly kode: KodeGalatRepoAdmin,
    readonly alasan: string,
  ) {
    super(`${kode}: ${alasan}`);
    this.name = "GalatRepoAdmin";
  }
}

export interface KonteksLog {
  readonly adminId: string;
  readonly izinKode: string;
  readonly ipHmac: Buffer | null;
  readonly alasan: string | null;
}

export interface KategoriAdmin {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
  readonly aktif: boolean;
  readonly indukId: string | null;
  readonly induk: { readonly kode: string; readonly nama: string; readonly aktif: boolean } | null;
}

export interface ProdukAdmin {
  readonly id: string;
  readonly kategoriId: string;
  readonly kategoriNama: string;
  readonly indukKategoriNama: string | null;
  readonly nama: string;
  readonly deskripsi: string | null;
  readonly gambarUrl: string | null;
  readonly aktif: boolean;
  readonly bebasPpn: boolean;
  readonly tinjauanKategori: string;
  readonly jumlahSku: number;
  readonly diubahPada: Date;
}

export interface SatuanAdmin {
  readonly id: string;
  readonly skuId: string;
  readonly jenis: string;
  readonly isiSatuanDasar: number;
  readonly beratGram: number;
  readonly tayang: boolean;
  readonly alasanTidakTayang: readonly string[];
}

export interface SkuAdmin {
  readonly id: string;
  readonly produkId: string;
  readonly kodeSku: string;
  readonly barcode: string | null;
  readonly namaVarian: string | null;
  readonly satuanDasar: string;
  readonly aktifDiSumber: boolean;
  readonly satuan: readonly SatuanAdmin[];
}

export interface DataProduk {
  readonly kategoriId: string;
  readonly nama: string;
  readonly deskripsi: string | null;
  readonly gambarUrl: string | null;
  readonly aktif: boolean;
}

/** Hasil cek domain untuk produk; repo hanya meneruskannya ke DB. */
export type CekProdukRepo =
  | { ok: true; tinjauanKategori: string; kataMencurigakan: readonly string[] }
  | { ok: false; alasan: string };

export interface DataSku {
  readonly kodeSku: string;
  readonly barcode: string | null;
  readonly namaVarian: string | null;
  readonly satuanDasar: string;
  readonly aktifDiSumber: boolean;
}

export interface BarisStokAdmin {
  readonly skuId: string;
  readonly kodeSku: string;
  readonly namaProduk: string;
  readonly namaVarian: string | null;
  readonly satuanDasar: string;
  readonly gudangId: string;
  /** NULL = belum ada baris stok (dianggap 0 / belum diisi). */
  readonly tersedia: number | null;
  readonly dataPada: Date | null;
  /**
   * T-079 (spec T-077 §6.1 butir 1, T-009 §9): Σ reservasi AKTIF (+ unit teralokasi grup HARGA_TERKUNCI yang belum
   * dipicking di mode lokal). `bebas = tersedia − terikat` (bisa negatif setelah koreksi di bawah terikat, MG-10).
   */
  readonly terikat: number;
  readonly bebas: number | null;
}

/** T-079: hasil daftar stok satu gudang (+ identitas gudang untuk label "Nonaktif"). */
export interface DaftarStokGudang extends Halaman<BarisStokAdmin> {
  readonly gudang: {
    readonly id: string;
    readonly kode: string;
    readonly nama: string;
    readonly aktif: boolean;
  };
}

/**
 * T-079 MG-10: `tersedia` baru < terikat tanpa konfirmasi. Rute → 409 `STOK_DI_BAWAH_TERIKAT` + angka `terikat`.
 * Tidak ada yang ditulis.
 */
export class GalatStokDiBawahTerikat extends Error {
  constructor(readonly terikat: number) {
    super(`STOK_DI_BAWAH_TERIKAT: terikat ${String(terikat)}`);
    this.name = "GalatStokDiBawahTerikat";
  }
}

export interface BarisLogAdmin {
  readonly id: number;
  readonly waktu: Date;
  readonly adminId: string;
  readonly adminNama: string;
  readonly izinKode: string;
  readonly entitasJenis: string;
  readonly entitasId: string | null;
  readonly sebelum: unknown;
  readonly sesudah: unknown;
  readonly alasan: string | null;
}

export interface Halaman<T> {
  readonly isi: readonly T[];
  readonly total: number;
}

export interface RepoAdminKatalog {
  daftarKategori(): Promise<KategoriAdmin[]>;
  kategoriPerId(id: string): Promise<KategoriAdmin | null>;
  daftarProduk(q: {
    cari?: string | undefined;
    halaman: number;
    perHalaman: number;
  }): Promise<Halaman<ProdukAdmin>>;
  ambilProduk(id: string): Promise<{ produk: ProdukAdmin; sku: SkuAdmin[] } | null>;
  buatProduk(
    data: DataProduk,
    cek: (kategori: KategoriAdmin | null) => CekProdukRepo,
    log: KonteksLog,
  ): Promise<string>;
  ubahProduk(
    id: string,
    ubah: Partial<DataProduk>,
    cek: (
      kategori: KategoriAdmin | null,
      sebelum: DataProduk & { tinjauanKategori: string },
      baru: DataProduk,
    ) => CekProdukRepo,
    log: KonteksLog,
  ): Promise<void>;
  buatSku(produkId: string, data: DataSku, log: KonteksLog): Promise<string>;
  ubahSku(id: string, ubah: Partial<DataSku>, log: KonteksLog): Promise<void>;
  buatSatuan(
    skuId: string,
    data: { jenis: string; isiSatuanDasar: number; beratGram: number },
    log: KonteksLog,
  ): Promise<string>;
  ubahSatuan(
    id: string,
    hitung: (sebelum: {
      jenis: string;
      isiSatuanDasar: number;
      beratGram: number;
    }) => { ok: true; isiSatuanDasar: number; beratGram: number } | { ok: false; alasan: string },
    log: KonteksLog,
  ): Promise<void>;
  /**
   * T-078b (kelas GUDANG): `gudangIds` = saringan cakupan admin TERBATAS; null = semua gudang (SEMUA).
   * `jumlahZonaAktif` = zona aktif yang menunjuk gudang itu (gudang penerima zona, ADR-0002 K1).
   */
  daftarGudang(
    gudangIds?: readonly string[] | null,
  ): Promise<{ id: string; kode: string; nama: string; aktif: boolean; jumlahZonaAktif: number }[]>;
  /** T-079: null = gudang tidak ada (rute menjawab 404 identik dengan gudang di luar cakupan). */
  daftarStok(q: {
    gudangId: string;
    cari?: string | undefined;
    halaman: number;
    perHalaman: number;
    /** Rumus `terikat` (T-009 §9). Bawaan `local`. */
    sumber?: "local" | "gudang" | undefined;
  }): Promise<DaftarStokGudang | null>;
  /**
   * Set stok absolut (mode lokal) dengan kunci optimistik: `tersediaSebelum` = nilai yang dilihat
   * admin (null = belum ada baris). Beda dengan nilai saat ini → KONFLIK (tidak menimpa). Baris belum ada → dibuat.
   * T-079 MG-10: `tersedia` < terikat (dibaca di bawah kunci stok) tanpa `konfirmasiDiBawahTerikat` →
   * `GalatStokDiBawahTerikat`; dengan konfirmasi → tersimpan + `log_audit STOK_DI_BAWAH_TERIKAT` (tanpa uang).
   * Urutan kunci (ADR-0002 §5): `sku` FOR NO KEY UPDATE → `stok_lokasi` FOR UPDATE (sama dengan impor stok).
   */
  aturStok(
    skuId: string,
    gudangId: string,
    tersedia: number,
    tersediaSebelum: number | null,
    log: KonteksLog,
    opsi?: { readonly konfirmasiDiBawahTerikat?: boolean | undefined },
  ): Promise<void>;
  daftarLog(q: {
    entitasJenis?: string | undefined;
    entitasId?: string | undefined;
    sebelumId?: number | undefined;
    batas: number;
    /** T-037: jenis entitas yang tidak boleh dibaca admin ini (mis. `harga_produk` tanpa `harga.ubah`). */
    kecualiJenis?: readonly string[] | undefined;
  }): Promise<BarisLogAdmin[]>;
}

/** Kode SQLSTATE PostgreSQL. */
function kodePg(err: unknown): string | undefined {
  let e: unknown = err;
  // drizzle membungkus galat driver di `cause`.
  for (let i = 0; i < 3 && e && typeof e === "object"; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string") return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

async function terjemahGalat<T>(fn: () => Promise<T>, pesanDuplikat: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GalatRepoAdmin || err instanceof GalatStokDiBawahTerikat) throw err;
    const kode = kodePg(err);
    if (kode === "23505") throw new GalatRepoAdmin("DUPLIKAT", pesanDuplikat);
    if (kode === "23503") throw new GalatRepoAdmin("TIDAK_ADA", "Data rujukan tidak ditemukan.");
    if (kode === "23514") throw new GalatRepoAdmin("DITOLAK", "Data melanggar aturan isian.");
    throw err;
  }
}

async function tulisLog(
  tx: Tx,
  log: KonteksLog,
  entitasJenis: string,
  entitasId: string,
  sebelum: unknown,
  sesudah: unknown,
): Promise<void> {
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis,
    entitasId,
    sebelum: sebelum === null ? null : redaksiUntukLog(sebelum),
    sesudah: sesudah === null ? null : redaksiUntukLog(sesudah),
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
}

/** Snapshot field yang dicatat di log (tanpa kolom audit). */
function snapProduk(p: {
  kategoriId: string;
  nama: string;
  deskripsi: string | null;
  gambarUrl: string | null;
  aktif: boolean;
  tinjauanKategori: string;
}) {
  return {
    kategoriId: p.kategoriId,
    nama: p.nama,
    deskripsi: p.deskripsi,
    gambarUrl: p.gambarUrl,
    aktif: p.aktif,
    tinjauanKategori: p.tinjauanKategori,
  };
}

function snapSku(s: DataSku & { produkId: string }) {
  return {
    produkId: s.produkId,
    kodeSku: s.kodeSku,
    barcode: s.barcode,
    namaVarian: s.namaVarian,
    satuanDasar: s.satuanDasar,
    aktifDiSumber: s.aktifDiSumber,
  };
}

const POTONG_CARI = (cari: string) => `%${cari.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function buatRepoAdminKatalog(db: Db): RepoAdminKatalog {
  const induk = alias(kategori, "induk");

  async function kategoriPerId(
    pembaca: Pick<Db, "select">,
    id: string,
  ): Promise<KategoriAdmin | null> {
    const [k] = await pembaca
      .select({
        id: kategori.id,
        kode: kategori.kode,
        nama: kategori.nama,
        aktif: kategori.aktif,
        indukId: kategori.indukId,
        indukKode: induk.kode,
        indukNama: induk.nama,
        indukAktif: induk.aktif,
      })
      .from(kategori)
      .leftJoin(induk, eq(induk.id, kategori.indukId))
      .where(eq(kategori.id, id));
    if (!k) return null;
    return {
      id: k.id,
      kode: k.kode,
      nama: k.nama,
      aktif: k.aktif,
      indukId: k.indukId,
      induk:
        k.indukKode !== null && k.indukNama !== null && k.indukAktif !== null
          ? { kode: k.indukKode, nama: k.indukNama, aktif: k.indukAktif }
          : null,
    };
  }

  async function antreKategori(tx: Tx, produkId: string, kata: readonly string[]): Promise<void> {
    if (kata.length === 0) return;
    await tx
      .insert(antreanTinjauan)
      .values({
        jenis: "KATEGORI",
        entitasJenis: "produk",
        entitasId: produkId,
        data: { kata: [...kata] },
      })
      .onConflictDoNothing();
  }

  const kolomProduk = {
    id: produk.id,
    kategoriId: produk.kategoriId,
    kategoriNama: kategori.nama,
    indukKategoriNama: induk.nama,
    nama: produk.nama,
    deskripsi: produk.deskripsi,
    gambarUrl: produk.gambarUrl,
    aktif: produk.aktif,
    bebasPpn: produk.bebasPpn,
    tinjauanKategori: produk.tinjauanKategori,
    jumlahSku: sql<number>`(SELECT count(*)::int FROM ${sku} WHERE ${sku.produkId} = ${produk.id})`,
    diubahPada: produk.diubahPada,
  };

  return {
    async daftarKategori() {
      const semua = await db
        .select({
          id: kategori.id,
          kode: kategori.kode,
          nama: kategori.nama,
          aktif: kategori.aktif,
          indukId: kategori.indukId,
          urutan: kategori.urutan,
        })
        .from(kategori)
        .orderBy(asc(kategori.urutan), asc(kategori.kode));
      const perId = new Map(semua.map((k) => [k.id, k]));
      return semua.map((k) => {
        const i = k.indukId ? perId.get(k.indukId) : undefined;
        return {
          id: k.id,
          kode: k.kode,
          nama: k.nama,
          aktif: k.aktif,
          indukId: k.indukId,
          induk: i ? { kode: i.kode, nama: i.nama, aktif: i.aktif } : null,
        };
      });
    },

    kategoriPerId: (id) => kategoriPerId(db, id),

    async daftarProduk(q) {
      const syarat: SQL | undefined = q.cari
        ? or(
            ilike(produk.nama, POTONG_CARI(q.cari)),
            sql`EXISTS (SELECT 1 FROM ${sku} WHERE ${sku.produkId} = ${produk.id} AND (${sku.kodeSku} ILIKE ${POTONG_CARI(q.cari)} OR ${sku.barcode} = ${q.cari}))`,
          )
        : undefined;
      const [jumlah] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(produk)
        .where(syarat);
      const isi = await db
        .select(kolomProduk)
        .from(produk)
        .innerJoin(kategori, eq(kategori.id, produk.kategoriId))
        .leftJoin(induk, eq(induk.id, kategori.indukId))
        .where(syarat)
        .orderBy(desc(produk.diubahPada), asc(produk.id))
        .limit(q.perHalaman)
        .offset((q.halaman - 1) * q.perHalaman);
      return { isi, total: jumlah?.n ?? 0 };
    },

    async ambilProduk(id) {
      const [p] = await db
        .select(kolomProduk)
        .from(produk)
        .innerJoin(kategori, eq(kategori.id, produk.kategoriId))
        .leftJoin(induk, eq(induk.id, kategori.indukId))
        .where(eq(produk.id, id));
      if (!p) return null;
      const daftarSku = await db
        .select({
          id: sku.id,
          produkId: sku.produkId,
          kodeSku: sku.kodeSku,
          barcode: sku.barcode,
          namaVarian: sku.namaVarian,
          satuanDasar: sku.satuanDasar,
          aktifDiSumber: sku.aktifDiSumber,
        })
        .from(sku)
        .where(eq(sku.produkId, id))
        .orderBy(asc(sku.kodeSku));
      const satuan =
        daftarSku.length === 0
          ? []
          : await db
              .select({
                id: satuanJual.id,
                skuId: satuanJual.skuId,
                jenis: satuanJual.jenis,
                isiSatuanDasar: satuanJual.isiSatuanDasar,
                beratGram: satuanJual.beratGram,
                tayang: satuanJual.tayang,
                alasanTidakTayang: satuanJual.alasanTidakTayang,
              })
              .from(satuanJual)
              .where(
                inArray(
                  satuanJual.skuId,
                  daftarSku.map((s) => s.id),
                ),
              )
              .orderBy(asc(satuanJual.isiSatuanDasar), asc(satuanJual.jenis));
      return {
        produk: p,
        sku: daftarSku.map((s) => ({ ...s, satuan: satuan.filter((x) => x.skuId === s.id) })),
      };
    },

    async buatProduk(data, cek, log) {
      return terjemahGalat(
        () =>
          db.transaction(async (tx) => {
            const k = await kategoriPerId(tx, data.kategoriId);
            const hasil = cek(k);
            if (!hasil.ok) throw new GalatRepoAdmin("DITOLAK", hasil.alasan);
            const [baru] = await tx
              .insert(produk)
              .values({ ...data, tinjauanKategori: hasil.tinjauanKategori })
              .returning({ id: produk.id });
            if (!baru) throw new Error("insert produk tanpa id");
            await antreKategori(tx, baru.id, hasil.kataMencurigakan);
            await tulisLog(
              tx,
              log,
              "produk",
              baru.id,
              null,
              snapProduk({ ...data, tinjauanKategori: hasil.tinjauanKategori }),
            );
            return baru.id;
          }),
        "Produk sudah ada.",
      );
    },

    async ubahProduk(id, ubah, cek, log) {
      await terjemahGalat(
        () =>
          db.transaction(async (tx) => {
            const [lama] = await tx
              .select({
                kategoriId: produk.kategoriId,
                nama: produk.nama,
                deskripsi: produk.deskripsi,
                gambarUrl: produk.gambarUrl,
                aktif: produk.aktif,
                tinjauanKategori: produk.tinjauanKategori,
              })
              .from(produk)
              .where(eq(produk.id, id))
              .for("update");
            if (!lama) throw new GalatRepoAdmin("TIDAK_ADA", "Produk tidak ditemukan.");
            const baru = { ...lama, ...ubah };
            const hasil = cek(await kategoriPerId(tx, baru.kategoriId), lama, baru);
            if (!hasil.ok) throw new GalatRepoAdmin("DITOLAK", hasil.alasan);
            const sesudah = { ...baru, tinjauanKategori: hasil.tinjauanKategori };
            await tx
              .update(produk)
              .set({ ...sesudah, diubahPada: sql`now()` })
              .where(eq(produk.id, id));
            await antreKategori(tx, id, hasil.kataMencurigakan);
            await tulisLog(tx, log, "produk", id, snapProduk(lama), snapProduk(sesudah));
          }),
        "Produk sudah ada.",
      );
    },

    async buatSku(produkId, data, log) {
      return terjemahGalat(
        () =>
          db.transaction(async (tx) => {
            const [p] = await tx
              .select({ id: produk.id })
              .from(produk)
              .where(eq(produk.id, produkId))
              .for("update");
            if (!p) throw new GalatRepoAdmin("TIDAK_ADA", "Produk tidak ditemukan.");
            const [baru] = await tx
              .insert(sku)
              .values({ produkId, ...data })
              .returning({ id: sku.id });
            if (!baru) throw new Error("insert sku tanpa id");
            await tulisLog(tx, log, "sku", baru.id, null, snapSku({ produkId, ...data }));
            return baru.id;
          }),
        "Kode SKU sudah dipakai.",
      );
    },

    async ubahSku(id, ubah, log) {
      await terjemahGalat(
        () =>
          db.transaction(async (tx) => {
            const [lama] = await tx
              .select({
                produkId: sku.produkId,
                kodeSku: sku.kodeSku,
                barcode: sku.barcode,
                namaVarian: sku.namaVarian,
                satuanDasar: sku.satuanDasar,
                aktifDiSumber: sku.aktifDiSumber,
              })
              .from(sku)
              .where(eq(sku.id, id))
              .for("update");
            if (!lama) throw new GalatRepoAdmin("TIDAK_ADA", "SKU tidak ditemukan.");
            const baru = { ...lama, ...ubah };
            await tx
              .update(sku)
              .set({ ...ubah, diubahPada: sql`now()` })
              .where(eq(sku.id, id));
            await tulisLog(tx, log, "sku", id, snapSku(lama), snapSku(baru));
          }),
        "Kode SKU sudah dipakai.",
      );
    },

    async buatSatuan(skuId, data, log) {
      return terjemahGalat(
        () =>
          db.transaction(async (tx) => {
            const [s] = await tx
              .select({ id: sku.id })
              .from(sku)
              .where(eq(sku.id, skuId))
              .for("update");
            if (!s) throw new GalatRepoAdmin("TIDAK_ADA", "SKU tidak ditemukan.");
            // `tayang` tetap bawaan false: hanya use case harga/stok yang menulisnya.
            const [baru] = await tx
              .insert(satuanJual)
              .values({ skuId, ...data })
              .returning({ id: satuanJual.id });
            if (!baru) throw new Error("insert satuan tanpa id");
            await tulisLog(tx, log, "satuan_jual", baru.id, null, { skuId, ...data });
            return baru.id;
          }),
        "Satuan jual jenis ini sudah ada untuk SKU tersebut.",
      );
    },

    async ubahSatuan(id, hitung, log) {
      await terjemahGalat(
        () =>
          db.transaction(async (tx) => {
            const [lama] = await tx
              .select({
                skuId: satuanJual.skuId,
                jenis: satuanJual.jenis,
                isiSatuanDasar: satuanJual.isiSatuanDasar,
                beratGram: satuanJual.beratGram,
              })
              .from(satuanJual)
              .where(eq(satuanJual.id, id))
              .for("update");
            if (!lama) throw new GalatRepoAdmin("TIDAK_ADA", "Satuan jual tidak ditemukan.");
            const h = hitung(lama);
            if (!h.ok) throw new GalatRepoAdmin("DITOLAK", h.alasan);
            if (h.isiSatuanDasar !== lama.isiSatuanDasar) {
              // Isi menentukan modal/harga per satuan (K-01) & riwayat transaksi: tidak boleh berubah
              // setelah satuan punya modal/harga, tayang, atau sudah masuk keranjang/tagihan.
              const [pakai] = await tx
                .execute<{ dipakai: boolean }>(
                  sql`SELECT (
                EXISTS (SELECT 1 FROM ${satuanJual} WHERE ${satuanJual.id} = ${id} AND ${satuanJual.tayang})
                OR EXISTS (SELECT 1 FROM ${modalSatuanJual} WHERE ${modalSatuanJual.satuanJualId} = ${id} AND ${modalSatuanJual.modalRp} IS NOT NULL)
                OR EXISTS (SELECT 1 FROM ${modalTimpaan} WHERE ${modalTimpaan.satuanJualId} = ${id})
                OR EXISTS (SELECT 1 FROM ${hargaLevel} WHERE ${hargaLevel.satuanJualId} = ${id})
                OR EXISTS (SELECT 1 FROM ${itemKeranjang} WHERE ${itemKeranjang.satuanJualId} = ${id})
                OR EXISTS (SELECT 1 FROM ${barisInvoice} WHERE ${barisInvoice.satuanJualId} = ${id})
              ) AS dipakai`,
                )
                .then((x) => x.rows);
              if (pakai?.dipakai) {
                throw new GalatRepoAdmin(
                  "DITOLAK",
                  "Isi satuan ini tidak bisa diubah karena sudah punya modal/harga atau sudah dibeli. Buat satuan jual baru.",
                );
              }
            }
            await tx
              .update(satuanJual)
              .set({
                isiSatuanDasar: h.isiSatuanDasar,
                beratGram: h.beratGram,
                diubahPada: sql`now()`,
              })
              .where(eq(satuanJual.id, id));
            await tulisLog(tx, log, "satuan_jual", id, lama, {
              ...lama,
              isiSatuanDasar: h.isiSatuanDasar,
              beratGram: h.beratGram,
            });
          }),
        "Satuan jual duplikat.",
      );
    },

    async daftarGudang(gudangIds = null) {
      if (gudangIds !== null && gudangIds.length === 0) return [];
      return db
        .select({
          id: gudang.id,
          kode: gudang.kodeKonfig,
          nama: gudang.nama,
          aktif: gudang.aktif,
          // Kolom ditulis eksplisit "gudang".id: drizzle bisa merender ${gudang.id} tanpa nama tabel di
          // daftar select, sehingga di subquery terikat ke zona.id.
          jumlahZonaAktif: sql<number>`(SELECT count(*)::int FROM zona z
                                         WHERE z.gudang_id = "gudang"."id" AND z.aktif)`,
        })
        .from(gudang)
        .where(gudangIds === null ? undefined : inArray(gudang.id, [...gudangIds]))
        .orderBy(asc(gudang.jenis), asc(gudang.kodeKonfig));
    },

    async daftarStok(q) {
      const [gd] = await db
        .select({ id: gudang.id, kode: gudang.kodeKonfig, nama: gudang.nama, aktif: gudang.aktif })
        .from(gudang)
        .where(eq(gudang.id, q.gudangId));
      if (!gd) return null;
      const syarat: SQL | undefined = q.cari
        ? or(
            ilike(produk.nama, POTONG_CARI(q.cari)),
            ilike(sku.kodeSku, POTONG_CARI(q.cari)),
            eq(sku.barcode, q.cari),
          )
        : undefined;
      const [jumlah] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(sku)
        .innerJoin(produk, eq(produk.id, sku.produkId))
        .where(syarat);
      const isi = await db
        .select({
          skuId: sku.id,
          kodeSku: sku.kodeSku,
          namaProduk: produk.nama,
          namaVarian: sku.namaVarian,
          satuanDasar: sku.satuanDasar,
          tersedia: stokLokasi.tersedia,
          dataPada: stokLokasi.dataPada,
        })
        .from(sku)
        .innerJoin(produk, eq(produk.id, sku.produkId))
        .leftJoin(
          stokLokasi,
          and(eq(stokLokasi.skuId, sku.id), eq(stokLokasi.gudangId, q.gudangId)),
        )
        .where(syarat)
        .orderBy(asc(produk.nama), asc(sku.kodeSku))
        .limit(q.perHalaman)
        .offset((q.halaman - 1) * q.perHalaman);
      const terikat = await bacaTerikat(
        db,
        [q.gudangId],
        isi.map((b) => b.skuId),
        q.sumber ?? "local",
      );
      return {
        gudang: gd,
        isi: isi.map((b) => {
          const t = terikat.get(kunciTerikat(q.gudangId, b.skuId)) ?? 0;
          return {
            ...b,
            gudangId: q.gudangId,
            terikat: t,
            bebas: b.tersedia === null ? null : b.tersedia - t,
          };
        }),
        total: jumlah?.n ?? 0,
      };
    },

    async aturStok(skuId, gudangId, tersedia, tersediaSebelum, log, opsi = {}) {
      await terjemahGalat(
        () =>
          db.transaction(async (tx) => {
            // Kunci baris SKU (NO KEY: tidak menghalangi FK) → semua ubah stok SKU ini berurutan,
            // termasuk saat baris stok belum ada.
            const [s] = await tx
              .select({ id: sku.id })
              .from(sku)
              .where(eq(sku.id, skuId))
              .for("no key update");
            const [g] = await tx
              .select({ id: gudang.id })
              .from(gudang)
              .where(eq(gudang.id, gudangId));
            if (!s || !g) throw new GalatRepoAdmin("TIDAK_ADA", "SKU atau gudang tidak ditemukan.");
            const [lama] = await tx
              .select({ tersedia: stokLokasi.tersedia })
              .from(stokLokasi)
              .where(and(eq(stokLokasi.skuId, skuId), eq(stokLokasi.gudangId, gudangId)))
              .for("update");
            if ((lama?.tersedia ?? null) !== tersediaSebelum) {
              throw new GalatRepoAdmin(
                "KONFLIK",
                "Stok sudah diubah orang lain sejak halaman dimuat. Muat ulang lalu coba lagi.",
              );
            }
            // MG-10: terikat dibaca DI BAWAH kunci stok_lokasi (checkout menambah reservasi di bawah kunci yang sama).
            // PUT /stok hanya mode lokal → rumus lokal.
            const terikat =
              (await bacaTerikat(tx, [gudangId], [skuId], "local")).get(
                kunciTerikat(gudangId, skuId),
              ) ?? 0;
            const diBawah = tersedia < terikat && tersedia !== lama?.tersedia;
            if (diBawah && opsi.konfirmasiDiBawahTerikat !== true) {
              throw new GalatStokDiBawahTerikat(terikat);
            }
            if (diBawah) {
              await tx.insert(logAudit).values({
                jenis: "STOK_DI_BAWAH_TERIKAT",
                aktor: "ADMIN",
                refJenis: "stok_lokasi",
                refId: `${skuId}:${gudangId}`,
                data: {
                  sumber: "PANEL",
                  adminId: log.adminId,
                  skuId,
                  gudangId,
                  tersediaSebelum: lama?.tersedia ?? null,
                  tersedia,
                  terikat,
                },
              });
            }
            await tx
              .insert(stokLokasi)
              .values({
                skuId,
                gudangId,
                tersedia,
                dataPada: sql`now()`,
                disinkronPada: sql`now()`,
              })
              .onConflictDoUpdate({
                target: [stokLokasi.skuId, stokLokasi.gudangId],
                set: {
                  tersedia,
                  dataPada: sql`now()`,
                  disinkronPada: sql`now()`,
                  diubahPada: sql`now()`,
                },
              });
            await tulisLog(
              tx,
              log,
              "stok_lokasi",
              `${skuId}:${gudangId}`,
              lama ? { skuId, gudangId, tersedia: lama.tersedia } : null,
              { skuId, gudangId, tersedia },
            );
          }),
        "Stok duplikat.",
      );
    },

    async daftarLog(q) {
      const syarat = and(
        q.entitasJenis ? eq(logAdmin.entitasJenis, q.entitasJenis) : undefined,
        q.entitasId ? eq(logAdmin.entitasId, q.entitasId) : undefined,
        q.sebelumId !== undefined ? lt(logAdmin.id, q.sebelumId) : undefined,
        q.kecualiJenis && q.kecualiJenis.length > 0
          ? notInArray(logAdmin.entitasJenis, [...q.kecualiJenis])
          : undefined,
      );
      return db
        .select({
          id: logAdmin.id,
          waktu: logAdmin.waktu,
          adminId: logAdmin.adminId,
          adminNama: admin.nama,
          izinKode: logAdmin.izinKode,
          entitasJenis: logAdmin.entitasJenis,
          entitasId: logAdmin.entitasId,
          sebelum: logAdmin.sebelum,
          sesudah: logAdmin.sesudah,
          alasan: logAdmin.alasan,
        })
        .from(logAdmin)
        .innerJoin(admin, eq(admin.id, logAdmin.adminId))
        .where(syarat)
        .orderBy(desc(logAdmin.id))
        .limit(q.batas);
    },
  };
}
