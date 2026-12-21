// Repositori panel admin "Harga & Margin" (T-037, docs/spec/T-037-admin-harga.md).
//
// - TIDAK ada angka bawaan: repo hanya menulis isian admin. Sel kosong = baris `harga_level` dihapus
//   (tidak pernah diganti 0); modal kosong = `modal_rp` NULL.
// - Satu transaksi per simpan: kunci `produk` FOR UPDATE (semua simpan harga satu produk berurutan), cek
//   kunci optimistik `versi`, kunci satuan jual FOR UPDATE (urut id), muat ulang data DI DALAM transaksi,
//   validasi domain (callback `cek`) atas data segar, tulis, lalu `log_admin` + `log_audit` (sebelum/sesudah).
// - `versi` = md5 atas `diubah_pada` produk + (id, diubah_pada) semua satuan jual & baris harga + id timpaan
//   aktif. Tanpa kolom baru (tanpa migrasi). Hapus lalu isi ulang sel = id baris baru → versi berbeda (tahan ABA).
//   Snapshot modal Gudang SENGAJA tidak masuk versi (job sinkron menyentuhnya tiap putaran); modal selalu
//   dibaca ulang & divalidasi di dalam transaksi.
// - Tagihan yang sudah terbit TIDAK disentuh: `baris_invoice` menyimpan snapshot harga & modal (P-08/K-15,
//   P-19); repo ini tidak pernah menulis tabel invoice.
import {
  redaksiUntukLog,
  snapshotLogHarga,
  type DataHargaProduk,
  type KategoriHargaMentah,
  type SatuanHargaMentah,
  type SkuHargaMentah,
  type SumberModalAdmin,
  type TimpaanModalAdmin,
  type UbahHargaProduk,
} from "@nekat/domain";
import { and, asc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../koneksi.js";
import {
  hargaLevel,
  kategori,
  logAdmin,
  logAudit,
  modalSatuanJual,
  modalTimpaan,
  produk,
  satuanJual,
  sku,
} from "../skema/index.js";
import { GalatRepoAdmin, type KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";

/** Batas produk yang dinilai sekaligus untuk daftar panel (pilot: ratusan–ribuan produk). */
export const MAKS_PRODUK_PANEL_HARGA = 5_000;
const POTONGAN_IN = 5_000;

/** Galat simpan harga dengan rincian untuk UI (galat per isian / daftar konfirmasi). */
export class GalatSimpanHarga extends GalatRepoAdmin {
  constructor(
    readonly kodeSimpan: "DITOLAK" | "PERLU_KONFIRMASI" | "TIDAK_ADA_PERUBAHAN",
    alasan: string,
    readonly rincian: Record<string, unknown> = {},
  ) {
    super("DITOLAK", alasan);
    this.name = "GalatSimpanHarga";
  }
}

/** Galat PostgreSQL (langsung atau dibungkus drizzle sebagai `cause`). Dipakai juga impor CSV (T-038). */
export function galatPg(
  err: unknown,
): { code: string; constraint: string | null; message: string } | null {
  for (let e: unknown = err, i = 0; e && typeof e === "object" && i < 4; i++) {
    const g = e as { code?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };
    if (typeof g.code === "string") {
      return {
        code: g.code,
        constraint: typeof g.constraint === "string" ? g.constraint : null,
        message: typeof g.message === "string" ? g.message : "",
      };
    }
    e = g.cause;
  }
  return null;
}

const POLA_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Jalankan constraint trigger `harga_level_pagar` (0018) sekarang. Pelanggaran → `GalatSimpanHarga` DITOLAK
 * dengan galat per satuan jual (kode domain yang setara), transaksi dibatalkan oleh pemanggil.
 */
async function periksaPagarDb(tx: Pick<Tx, "execute">): Promise<void> {
  try {
    await tx.execute(sql`SET CONSTRAINTS harga_level_pagar IMMEDIATE`);
  } catch (err) {
    const g = galatPg(err);
    if (g?.code !== "23514") throw err;
    const pesanDb = g.message;
    const kode =
      g.constraint === "harga_level_di_atas_modal"
        ? "HARGA_DI_BAWAH_MODAL"
        : "PAGAR_LEVEL_DILANGGAR";
    const level = /harga (SATUAN|MITRA_GROSIR|FRANCHISE)/.exec(pesanDb)?.[1] ?? null;
    throw new GalatSimpanHarga(
      "DITOLAK",
      "Harga ditolak pagar database: perbaiki isian yang ditandai.",
      {
        galat: [
          {
            satuanJualId: POLA_UUID.exec(pesanDb)?.[0] ?? null,
            level,
            bidang: "sel",
            kode,
            pesan:
              kode === "HARGA_DI_BAWAH_MODAL"
                ? "Harga tidak lebih dari modal (pagar database). Tidak boleh menjual di bawah modal."
                : "Urutan harga salah (pagar database): wajib Harga Satuan ≥ Harga Mitra Grosir ≥ Harga Franchise.",
          },
        ],
      },
    );
  }
}

export type HasilCekSimpanHarga =
  | {
      readonly ok: true;
      readonly sesudah: DataHargaProduk;
      /** Status tayang & kode alasan per satuan jual hasil engine (ditulis ke `satuan_jual`). */
      readonly tayang: ReadonlyMap<string, { tayang: boolean; alasan: readonly string[] }>;
      /** Hal yang dikonfirmasi admin (dicatat di log_admin, spes engine-harga §8.1). */
      readonly dikonfirmasi: readonly string[];
    }
  | {
      readonly ok: false;
      readonly kode: "DITOLAK" | "PERLU_KONFIRMASI" | "TIDAK_ADA_PERUBAHAN";
      readonly pesan: string;
      readonly rincian: Record<string, unknown>;
    };

export interface DataHargaTersimpan {
  readonly data: DataHargaProduk;
  readonly versi: string;
}

export interface RepoAdminHarga {
  /** Produk (dengan seluruh SKU & satuan jual) yang cocok dengan pencarian; dibatasi MAKS_PRODUK_PANEL_HARGA. */
  daftar(q: { readonly cari?: string | undefined }): Promise<{
    readonly isi: readonly DataHargaProduk[];
    readonly terpotong: boolean;
  }>;
  ambil(produkId: string): Promise<DataHargaTersimpan | null>;
  simpan(
    produkId: string,
    versiSebelum: string,
    ubah: UbahHargaProduk,
    cek: (sebelum: DataHargaProduk) => HasilCekSimpanHarga,
    log: KonteksLog & { readonly alasan: string },
  ): Promise<{ readonly versi: string }>;
}

type Pembaca = Pick<Db, "select" | "execute">;

function potong<T>(d: readonly T[]): T[][] {
  const h: T[][] = [];
  for (let i = 0; i < d.length; i += POTONGAN_IN) h.push(d.slice(i, i + POTONGAN_IN));
  return h;
}

const POLA_CARI = (cari: string) => `%${cari.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function versiSql(produkId: string | SQL): SQL<string> {
  return sql<string>`md5(concat_ws('|',
    (SELECT p.diubah_pada::text FROM ${produk} p WHERE p.id = ${produkId}),
    coalesce((SELECT string_agg(sj.id::text || '@' || sj.diubah_pada::text, ',' ORDER BY sj.id)
                FROM ${satuanJual} sj JOIN ${sku} s ON s.id = sj.sku_id WHERE s.produk_id = ${produkId}), '-'),
    coalesce((SELECT string_agg(h.id::text || '@' || h.diubah_pada::text, ',' ORDER BY h.id)
                FROM ${hargaLevel} h JOIN ${satuanJual} sj ON sj.id = h.satuan_jual_id
                JOIN ${sku} s ON s.id = sj.sku_id WHERE s.produk_id = ${produkId}), '-'),
    coalesce((SELECT string_agg(t.id::text, ',' ORDER BY t.id)
                FROM ${modalTimpaan} t JOIN ${satuanJual} sj ON sj.id = t.satuan_jual_id
                JOIN ${sku} s ON s.id = sj.sku_id
               WHERE s.produk_id = ${produkId} AND t.dicabut_pada IS NULL), '-')))`;
}

async function bacaVersi(p: Pembaca, produkId: string): Promise<string> {
  const r = await p.execute<{ versi: string }>(sql`SELECT ${versiSql(produkId)} AS versi`);
  return r.rows[0]?.versi ?? "";
}

/** Muat data mentah produk (urut id). `syarat` menyaring `produk`. */
async function muat(
  p: Pembaca,
  syarat: SQL | undefined,
  batas: number,
): Promise<DataHargaProduk[]> {
  const induk = alias(kategori, "induk");
  const barisProduk = await p
    .select({
      id: produk.id,
      nama: produk.nama,
      aktif: produk.aktif,
      bebasPpn: produk.bebasPpn,
      tinjauanKategori: produk.tinjauanKategori,
      kId: kategori.id,
      kKode: kategori.kode,
      kAktif: kategori.aktif,
      iId: induk.id,
      iKode: induk.kode,
      iAktif: induk.aktif,
      iBerinduk: sql<boolean>`${induk.indukId} IS NOT NULL`,
    })
    .from(produk)
    .innerJoin(kategori, eq(kategori.id, produk.kategoriId))
    .leftJoin(induk, eq(induk.id, kategori.indukId))
    .where(syarat)
    .orderBy(asc(produk.nama), asc(produk.id))
    .limit(batas);
  if (barisProduk.length === 0) return [];

  const barisSku = [];
  for (const ids of potong(barisProduk.map((x) => x.id))) {
    barisSku.push(
      ...(await p
        .select({
          id: sku.id,
          produkId: sku.produkId,
          kodeSku: sku.kodeSku,
          namaVarian: sku.namaVarian,
          aktif: sku.aktifDiSumber,
        })
        .from(sku)
        .where(inArray(sku.produkId, ids))
        .orderBy(asc(sku.kodeSku), asc(sku.id))),
    );
  }
  const barisSatuan = [];
  for (const ids of potong(barisSku.map((x) => x.id))) {
    barisSatuan.push(
      ...(await p
        .select({
          id: satuanJual.id,
          skuId: satuanJual.skuId,
          jenis: satuanJual.jenis,
          isiSatuanDasar: satuanJual.isiSatuanDasar,
          moqMitraGrosir: satuanJual.moqMitraGrosir,
          bolehGrup: satuanJual.bolehGrup,
        })
        .from(satuanJual)
        .where(inArray(satuanJual.skuId, ids))
        .orderBy(asc(satuanJual.isiSatuanDasar), asc(satuanJual.jenis))),
    );
  }
  const sjIds = barisSatuan.map((x) => x.id);
  const barisHarga = [];
  const barisModal = [];
  const barisTimpaan = [];
  for (const ids of potong(sjIds)) {
    barisHarga.push(
      ...(await p
        .select({
          satuanJualId: hargaLevel.satuanJualId,
          level: hargaLevel.level,
          mode: hargaLevel.mode,
          marginPersen: hargaLevel.marginPersen,
          hargaJualRp: hargaLevel.hargaJualRp,
        })
        .from(hargaLevel)
        .where(inArray(hargaLevel.satuanJualId, ids))),
    );
    barisModal.push(
      ...(await p
        .select({
          satuanJualId: modalSatuanJual.satuanJualId,
          modalRp: modalSatuanJual.modalRp,
          sumber: modalSatuanJual.sumber,
          dataPada:
            sql<Date | null>`coalesce(${modalSatuanJual.dataPada}, ${modalSatuanJual.diubahPada})`.mapWith(
              modalSatuanJual.diubahPada,
            ),
        })
        .from(modalSatuanJual)
        .where(inArray(modalSatuanJual.satuanJualId, ids))),
    );
    barisTimpaan.push(
      ...(await p
        .select({
          satuanJualId: modalTimpaan.satuanJualId,
          modalRp: modalTimpaan.modalRp,
          catatan: modalTimpaan.catatan,
          kedaluwarsaPada: modalTimpaan.kedaluwarsaPada,
        })
        .from(modalTimpaan)
        .where(and(inArray(modalTimpaan.satuanJualId, ids), isNull(modalTimpaan.dicabutPada)))),
    );
  }

  const hargaPer = kelompok(barisHarga, (x) => x.satuanJualId);
  const modalPer = new Map(barisModal.map((x) => [x.satuanJualId, x]));
  const timpaanPer = new Map(barisTimpaan.map((x) => [x.satuanJualId, x]));
  const satuanPer = kelompok(barisSatuan, (x) => x.skuId);
  const skuPer = kelompok(barisSku, (x) => x.produkId);

  return barisProduk.map((b): DataHargaProduk => {
    const kat: KategoriHargaMentah = {
      id: b.kId,
      kode: b.kKode,
      aktif: b.kAktif,
      induk:
        b.iId !== null && b.iKode !== null && b.iAktif !== null
          ? { id: b.iId, kode: b.iKode, aktif: b.iAktif, berinduk: b.iBerinduk }
          : null,
    };
    const daftarSku: SkuHargaMentah[] = (skuPer.get(b.id) ?? []).map((k) => ({
      id: k.id,
      kodeSku: k.kodeSku,
      namaVarian: k.namaVarian,
      aktif: k.aktif,
      satuan: (satuanPer.get(k.id) ?? []).map((s): SatuanHargaMentah => {
        const m = modalPer.get(s.id);
        const t = timpaanPer.get(s.id);
        const timpaan: TimpaanModalAdmin | null = t
          ? { modalRp: t.modalRp, catatan: t.catatan, kedaluwarsaPada: t.kedaluwarsaPada }
          : null;
        return {
          id: s.id,
          jenis: s.jenis,
          isiSatuanDasar: s.isiSatuanDasar,
          moqMitraGrosir: s.moqMitraGrosir,
          bolehGrup: s.bolehGrup,
          harga: hargaPer.get(s.id) ?? [],
          modal: {
            modalRp: m?.modalRp ?? null,
            sumber: m ? (m.sumber as SumberModalAdmin) : null,
            dataPada: m?.dataPada ?? null,
          },
          timpaan,
        };
      }),
    }));
    return {
      produk: {
        id: b.id,
        nama: b.nama,
        aktif: b.aktif,
        bebasPpn: b.bebasPpn,
        tinjauanKategori: b.tinjauanKategori,
      },
      kategori: kat,
      sku: daftarSku,
    };
  });
}

/** Muat data harga lengkap produk per id (dipakai impor CSV T-038). */
export async function muatDataHargaPerId(
  p: Pembaca,
  ids: readonly string[],
): Promise<DataHargaProduk[]> {
  const hasil: DataHargaProduk[] = [];
  for (const potongan of potong([...new Set(ids)])) {
    hasil.push(...(await muat(p, inArray(produk.id, potongan), potongan.length)));
  }
  return hasil;
}

function kelompok<T>(d: readonly T[], k: (x: T) => string): Map<string, T[]> {
  const h = new Map<string, T[]>();
  for (const x of d) {
    const kk = k(x);
    const a = h.get(kk);
    if (a) a.push(x);
    else h.set(kk, [x]);
  }
  return h;
}

/** Bandingkan isian sel tersimpan vs baru (kanonik). */
function samaBaris(
  a: { mode: string; marginPersen: string | null; hargaJualRp: number | null },
  b: { mode: string; marginPersen: string | null; hargaJualRp: number | null },
): boolean {
  const persen = (x: string | null) => (x === null ? null : Number(x).toFixed(4));
  return (
    a.mode === b.mode &&
    persen(a.marginPersen) === persen(b.marginPersen) &&
    a.hargaJualRp === b.hargaJualRp
  );
}

async function tulisHargaSatuan(
  tx: Tx,
  lama: SatuanHargaMentah,
  baru: SatuanHargaMentah,
): Promise<void> {
  const lamaPer = new Map(lama.harga.map((h) => [h.level, h]));
  const baruPer = new Map(baru.harga.map((h) => [h.level, h]));
  for (const level of ["SATUAN", "MITRA_GROSIR", "FRANCHISE"] as const) {
    const l = lamaPer.get(level);
    const b = baruPer.get(level);
    if (!b && l) {
      await tx
        .delete(hargaLevel)
        .where(and(eq(hargaLevel.satuanJualId, baru.id), eq(hargaLevel.level, level)));
    } else if (b && !l) {
      await tx.insert(hargaLevel).values({
        satuanJualId: baru.id,
        level,
        mode: b.mode,
        marginPersen: b.marginPersen,
        hargaJualRp: b.hargaJualRp,
      });
    } else if (b && l && !samaBaris(l, b)) {
      await tx
        .update(hargaLevel)
        .set({ mode: b.mode, marginPersen: b.marginPersen, hargaJualRp: b.hargaJualRp })
        .where(and(eq(hargaLevel.satuanJualId, baru.id), eq(hargaLevel.level, level)));
    }
  }
}

export async function tulisModal(
  tx: Tx,
  lama: SatuanHargaMentah,
  baru: SatuanHargaMentah,
): Promise<void> {
  if (baru.modal.sumber !== "MANUAL") return;
  if (lama.modal.sumber === "MANUAL" && lama.modal.modalRp === baru.modal.modalRp) return;
  await tx
    .insert(modalSatuanJual)
    .values({
      satuanJualId: baru.id,
      modalRp: baru.modal.modalRp,
      sumber: "MANUAL",
      dataPada: sql`now()`,
      disinkronPada: sql`now()`,
    })
    .onConflictDoUpdate({
      target: modalSatuanJual.satuanJualId,
      set: {
        modalRp: baru.modal.modalRp,
        sumber: "MANUAL",
        dataPada: sql`now()`,
        disinkronPada: sql`now()`,
      },
    });
}

function samaTimpaan(a: TimpaanModalAdmin | null, b: TimpaanModalAdmin | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.modalRp === b.modalRp &&
    a.catatan === b.catatan &&
    (a.kedaluwarsaPada ?? null) === (b.kedaluwarsaPada ?? null)
  );
}

export async function tulisTimpaan(
  tx: Tx,
  lama: SatuanHargaMentah,
  baru: SatuanHargaMentah,
  adminId: string,
): Promise<void> {
  if (samaTimpaan(lama.timpaan, baru.timpaan)) return;
  if (lama.timpaan) {
    await tx
      .update(modalTimpaan)
      .set({ dicabutOleh: adminId, dicabutPada: sql`now()` })
      .where(and(eq(modalTimpaan.satuanJualId, baru.id), isNull(modalTimpaan.dicabutPada)));
  }
  if (baru.timpaan) {
    await tx.insert(modalTimpaan).values({
      satuanJualId: baru.id,
      modalRp: baru.timpaan.modalRp,
      catatan: baru.timpaan.catatan,
      kedaluwarsaPada: baru.timpaan.kedaluwarsaPada,
      dibuatOleh: adminId,
    });
  }
}

export function buatRepoAdminHarga(db: Db): RepoAdminHarga {
  return {
    async daftar(q) {
      const syarat = q.cari
        ? or(
            ilike(produk.nama, POLA_CARI(q.cari)),
            sql`EXISTS (SELECT 1 FROM ${sku} WHERE ${sku.produkId} = ${produk.id} AND (${sku.kodeSku} ILIKE ${POLA_CARI(q.cari)} OR ${sku.barcode} = ${q.cari}))`,
          )
        : undefined;
      const isi = await db.transaction((tx) => muat(tx, syarat, MAKS_PRODUK_PANEL_HARGA + 1), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      });
      return {
        isi: isi.slice(0, MAKS_PRODUK_PANEL_HARGA),
        terpotong: isi.length > MAKS_PRODUK_PANEL_HARGA,
      };
    },

    async ambil(produkId) {
      return db.transaction(
        async (tx) => {
          const [d] = await muat(tx, eq(produk.id, produkId), 1);
          if (!d) return null;
          return { data: d, versi: await bacaVersi(tx, produkId) };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async simpan(produkId, versiSebelum, ubah, cek, log) {
      return db.transaction(async (tx) => {
        const [p] = await tx
          .select({ id: produk.id })
          .from(produk)
          .where(eq(produk.id, produkId))
          .for("update");
        if (!p) throw new GalatRepoAdmin("TIDAK_ADA", "Produk tidak ditemukan.");
        // Pelaku untuk `riwayat_harga_level` (trigger 0018); berlaku sampai akhir transaksi ini saja.
        await tx.execute(sql`SELECT set_config('nekat.admin_id', ${log.adminId}, true)`);
        if ((await bacaVersi(tx, produkId)) !== versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Harga produk ini sudah diubah admin lain sejak halaman dimuat. Muat ulang lalu periksa lagi.",
          );
        }
        // Kunci semua satuan jual produk (urut id): perubahan isi satuan (T-036) menunggu simpan ini.
        await tx.execute(sql`
          SELECT sj.id FROM ${satuanJual} sj JOIN ${sku} s ON s.id = sj.sku_id
           WHERE s.produk_id = ${produkId} ORDER BY sj.id FOR UPDATE OF sj`);
        const [sebelum] = await muat(tx, eq(produk.id, produkId), 1);
        if (!sebelum) throw new GalatRepoAdmin("TIDAK_ADA", "Produk tidak ditemukan.");

        const h = cek(sebelum);
        if (!h.ok) throw new GalatSimpanHarga(h.kode, h.pesan, h.rincian);
        const sesudah = h.sesudah;
        const logSebelum = snapshotLogHarga(sebelum);
        const logSesudah = snapshotLogHarga(sesudah);
        if (JSON.stringify(logSebelum) === JSON.stringify(logSesudah)) {
          throw new GalatSimpanHarga("TIDAK_ADA_PERUBAHAN", "Tidak ada perubahan untuk disimpan.");
        }

        if (sesudah.produk.bebasPpn !== sebelum.produk.bebasPpn) {
          await tx
            .update(produk)
            .set({ bebasPpn: sesudah.produk.bebasPpn })
            .where(eq(produk.id, produkId));
        }
        const lamaPer = new Map(sebelum.sku.flatMap((k) => k.satuan.map((s) => [s.id, s])));
        const diubah = new Set(ubah.satuan.map((s) => s.id));
        for (const k of sesudah.sku) {
          for (const s of k.satuan) {
            const lama = lamaPer.get(s.id);
            if (!lama) continue;
            if (diubah.has(s.id)) {
              await tulisHargaSatuan(tx, lama, s);
              await tulisModal(tx, lama, s);
              await tulisTimpaan(tx, lama, s, log.adminId);
            }
            const t = h.tayang.get(s.id) ?? { tayang: false, alasan: ["TIDAK_TAYANG"] };
            await tx
              .update(satuanJual)
              .set({
                moqMitraGrosir: s.moqMitraGrosir,
                bolehGrup: s.bolehGrup,
                tayang: t.tayang,
                alasanTidakTayang: t.tayang ? [] : [...t.alasan],
              })
              .where(eq(satuanJual.id, s.id));
          }
        }

        // Lapis DB (0018): periksa pagar harga SEKARANG (bukan saat commit) agar pelanggaran menjadi
        // penolakan per satuan jual yang jelas, bukan galat commit. Domain seharusnya sudah menolak lebih dulu.
        await periksaPagarDb(tx);

        const sesudahLog = { ...logSesudah, dikonfirmasi: [...h.dikonfirmasi] };
        await tx.insert(logAdmin).values({
          adminId: log.adminId,
          izinKode: log.izinKode,
          entitasJenis: "harga_produk",
          entitasId: produkId,
          sebelum: redaksiUntukLog(logSebelum),
          sesudah: redaksiUntukLog(sesudahLog),
          alasan: log.alasan,
          ipHmac: log.ipHmac,
        });
        await tx.insert(logAudit).values({
          jenis: "HARGA_PRODUK_DIUBAH",
          aktor: "ADMIN",
          refJenis: "produk",
          refId: produkId,
          data: redaksiUntukLog({
            adminId: log.adminId,
            izin: log.izinKode,
            sebelum: logSebelum,
            sesudah: sesudahLog,
          }),
        });
        return { versi: await bacaVersi(tx, produkId) };
      });
    },
  };
}
