// Repositori impor CSV produk (T-038, docs/spec/T-038-import-csv.md).
//
// - Pratinjau: `muatKonteks` membaca (repeatable read, read only) kategori, SKU yang sudah ada, data harga lengkap
//   produk yang disentuh, dan berat satuan jual. Rencana disusun domain (`rencanakanImpor`), tanpa tulis.
// - Konfirmasi (`terapkan`): SATU transaksi.
//   1. `pg_advisory_xact_lock` impor (semua impor berurutan) → cek kunci idempotensi `impor_produk.kunci`:
//      sudah ada (berkas & admin sama) → hasil tersimpan dikembalikan, TIDAK menerapkan ulang.
//   2. Kunci produk yang disentuh FOR UPDATE (urut id) + satuan jualnya, muat ulang konteks DI DALAM transaksi,
//      susun ulang rencana (callback memeriksa tanda = pratinjau yang dikonfirmasi admin).
//   3. `SET CONSTRAINTS harga_level_pagar IMMEDIATE` (T-037 §4.1) lalu SAVEPOINT per produk: pelanggaran pagar
//      DB (23514) atau bentrok unik (23505) → ROLLBACK TO SAVEPOINT, baris produk itu dilaporkan ditolak, produk
//      lain tetap masuk. Semua level satu satuan jual ditulis dalam SATU `INSERT … VALUES (…), (…)`.
//   4. `impor_produk` + `log_admin` (ringkasan `impor_produk` + per produk `harga_produk` sebelum/sesudah) +
//      `log_audit` dalam transaksi yang sama.
// - Tidak ada angka bawaan: hanya isian CSV yang ditulis; sel kosong = nilai lama dipertahankan (sudah di rencana).
import {
  redaksiUntukLog,
  snapshotLogHarga,
  type DataHargaProduk,
  type GalatBarisImpor,
  type HasilBarisImpor,
  type KategoriImpor,
  type RencanaImpor,
  type RencanaProdukImpor,
  type SkuAdaImpor,
} from "@nekat/domain";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../koneksi.js";
import {
  antreanTinjauan,
  hargaLevel,
  imporProduk,
  kategori,
  logAdmin,
  logAudit,
  pemetaanSkuSumber,
  produk,
  satuanJual,
  sku,
} from "../skema/index.js";
import { galatPg, muatDataHargaPerId, tulisModal, tulisTimpaan } from "./admin-harga.js";
import type { KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";

/** Kunci advisory lock impor (konstanta; semua konfirmasi impor berurutan). */
const KUNCI_ADVISORY_IMPOR = 380_038;
const POTONGAN = 5_000;

export interface DataKonteksImpor {
  readonly kategori: readonly KategoriImpor[];
  readonly skuAda: ReadonlyMap<string, SkuAdaImpor>;
  readonly produkAda: ReadonlyMap<string, DataHargaProduk>;
  readonly beratSatuan: ReadonlyMap<string, number>;
}

export interface ImporTersimpan {
  readonly id: string;
  readonly kunci: string;
  readonly hashBerkas: string;
  readonly adminId: string;
  readonly ringkasan: unknown;
  readonly dibuatPada: Date;
}

export type KodeGalatImpor = "KUNCI_DIPAKAI" | "PRATINJAU_BERUBAH" | "TIDAK_ADA_PERUBAHAN";

export class GalatImpor extends Error {
  constructor(
    readonly kode: KodeGalatImpor,
    readonly alasan: string,
    readonly rincian: Record<string, unknown> = {},
  ) {
    super(`${kode}: ${alasan}`);
    this.name = "GalatImpor";
  }
}

/** Baris hasil yang disimpan di `impor_produk.ringkasan` (tanpa nominal). */
export interface BarisRingkasImpor {
  readonly nomor: number;
  readonly aksi: HasilBarisImpor["aksi"] | "DITOLAK_DB";
  readonly kodeGalat: readonly string[];
  readonly kolomBerubah: readonly string[];
  readonly produkId: string | null;
  readonly skuId: string | null;
  readonly satuanJualId: string | null;
}

export interface RingkasanImpor {
  readonly namaBerkas: string | null;
  readonly ringkas: {
    readonly total: number;
    readonly baru: number;
    readonly ubah: number;
    readonly tetap: number;
    readonly galat: number;
    readonly ditolakDb: number;
    readonly produkDiterapkan: number;
  };
  readonly baris: readonly BarisRingkasImpor[];
}

export type HasilTerapkanImpor =
  | { readonly diulang: false; readonly id: string; readonly ringkasan: RingkasanImpor }
  | { readonly diulang: true; readonly tersimpan: ImporTersimpan };

export interface PerintahTerapkanImpor {
  readonly kunci: string;
  readonly hashBerkas: string;
  readonly namaBerkas: string | null;
  readonly kunciSku: readonly string[];
  readonly sumber: "local" | "gudang";
  /** Susun rencana atas konteks segar; lempar `GalatImpor` PRATINJAU_BERUBAH bila beda dengan pratinjau. */
  readonly rencanakan: (d: DataKonteksImpor) => RencanaImpor;
  readonly log: KonteksLog & { readonly alasan: string };
}

export interface RepoImporProduk {
  muatKonteks(kunciSku: readonly string[], sumber: "local" | "gudang"): Promise<DataKonteksImpor>;
  cariKunci(kunci: string): Promise<ImporTersimpan | null>;
  /** Impor terakhir dengan hash berkas sama (info "pernah diterapkan" di pratinjau). */
  terakhirDenganHash(
    hash: string,
  ): Promise<{ readonly id: string; readonly dibuatPada: Date } | null>;
  terapkan(p: PerintahTerapkanImpor): Promise<HasilTerapkanImpor>;
}

type Pembaca = Pick<Db, "select" | "execute">;

function potong<T>(d: readonly T[]): T[][] {
  const h: T[][] = [];
  for (let i = 0; i < d.length; i += POTONGAN) h.push(d.slice(i, i + POTONGAN));
  return h;
}

/** SKU yang sudah ada per kunci impor: lokal = upper(kode_sku), Gudang = pemetaan_sku_sumber. */
async function cariSku(
  p: Pembaca,
  kunci: readonly string[],
  sumber: "local" | "gudang",
): Promise<Map<string, SkuAdaImpor>> {
  const peta = new Map<string, SkuAdaImpor>();
  for (const ks of potong([...new Set(kunci)])) {
    if (sumber === "local") {
      const r = await p
        .select({ id: sku.id, produkId: sku.produkId, kunci: sql<string>`upper(${sku.kodeSku})` })
        .from(sku)
        .where(inArray(sql`upper(${sku.kodeSku})`, ks))
        .orderBy(asc(sku.id));
      for (const x of r)
        if (!peta.has(x.kunci)) peta.set(x.kunci, { skuId: x.id, produkId: x.produkId });
    } else {
      const r = await p
        .select({ id: sku.id, produkId: sku.produkId, kunci: pemetaanSkuSumber.skuSumberId })
        .from(pemetaanSkuSumber)
        .innerJoin(sku, eq(sku.id, pemetaanSkuSumber.skuId))
        .where(inArray(pemetaanSkuSumber.skuSumberId, ks));
      for (const x of r) peta.set(x.kunci, { skuId: x.id, produkId: x.produkId });
    }
  }
  return peta;
}

async function muatKonteksDengan(
  p: Pembaca,
  kunciSku: readonly string[],
  sumber: "local" | "gudang",
): Promise<DataKonteksImpor> {
  const induk = alias(kategori, "induk");
  const barisKat = await p
    .select({
      id: kategori.id,
      kode: kategori.kode,
      nama: kategori.nama,
      aktif: kategori.aktif,
      iId: induk.id,
      iKode: induk.kode,
      iNama: induk.nama,
      iAktif: induk.aktif,
      iBerinduk: sql<boolean>`${induk.indukId} IS NOT NULL`,
    })
    .from(kategori)
    .leftJoin(induk, eq(induk.id, kategori.indukId))
    .orderBy(asc(kategori.kode));
  const daftarKategori: KategoriImpor[] = barisKat.map((k) => ({
    id: k.id,
    kode: k.kode,
    nama: k.nama,
    aktif: k.aktif,
    induk:
      k.iId !== null && k.iKode !== null && k.iNama !== null && k.iAktif !== null
        ? { id: k.iId, kode: k.iKode, nama: k.iNama, aktif: k.iAktif, berinduk: k.iBerinduk }
        : null,
  }));
  const skuAda = await cariSku(p, kunciSku, sumber);
  const produkIds = [...new Set([...skuAda.values()].map((x) => x.produkId))];
  const data = await muatDataHargaPerId(p, produkIds);
  const produkAda = new Map(data.map((d) => [d.produk.id, d]));
  const sjIds = data.flatMap((d) => d.sku.flatMap((k) => k.satuan.map((s) => s.id)));
  const beratSatuan = new Map<string, number>();
  for (const ids of potong(sjIds)) {
    const r = await p
      .select({ id: satuanJual.id, berat: satuanJual.beratGram })
      .from(satuanJual)
      .where(inArray(satuanJual.id, ids));
    for (const x of r) beratSatuan.set(x.id, x.berat);
  }
  return { kategori: daftarKategori, skuAda, produkAda, beratSatuan };
}

/** Bandingkan himpunan baris harga satu satuan jual (kanonik). */
function hargaSama(
  a: DataHargaProduk["sku"][number]["satuan"][number]["harga"],
  b: typeof a,
): boolean {
  const kanon = (x: typeof a) =>
    [...x]
      .map((h) => ({
        level: h.level,
        mode: h.mode,
        persen: h.marginPersen === null ? null : Number(h.marginPersen).toFixed(4),
        rp: h.hargaJualRp,
      }))
      .sort((p, q) => (p.level < q.level ? -1 : p.level > q.level ? 1 : 0));
  return JSON.stringify(kanon(a)) === JSON.stringify(kanon(b));
}

function snapshotProduk(d: DataHargaProduk): Record<string, unknown> {
  return {
    produk: {
      nama: d.produk.nama,
      kategoriId: d.kategori.id,
      aktif: d.produk.aktif,
      tinjauanKategori: d.produk.tinjauanKategori,
    },
    ...snapshotLogHarga(d),
  };
}

/** Tulis satu produk (dipanggil di dalam SAVEPOINT, pagar DB IMMEDIATE). */
async function tulisProduk(
  tx: Tx,
  rp: RencanaProdukImpor,
  sumber: "local" | "gudang",
  log: KonteksLog & { readonly alasan: string },
): Promise<void> {
  const ses = rp.sesudah;
  if (rp.produkBaru) {
    await tx.insert(produk).values({
      id: rp.produkId,
      kategoriId: rp.produkBaru.kategoriId,
      nama: rp.produkBaru.nama,
      aktif: rp.produkBaru.aktif,
      bebasPpn: ses.produk.bebasPpn,
      tinjauanKategori: rp.produkBaru.tinjauanKategori,
    });
  } else {
    const set: Record<string, unknown> = { ...(rp.ubahProduk ?? {}) };
    if (ses.produk.bebasPpn !== rp.sebelum.produk.bebasPpn) set["bebasPpn"] = ses.produk.bebasPpn;
    if (Object.keys(set).length > 0) {
      await tx
        .update(produk)
        .set({ ...set, diubahPada: sql`now()` })
        .where(eq(produk.id, rp.produkId));
    }
  }
  if (rp.kataMencurigakan.length > 0) {
    await tx
      .insert(antreanTinjauan)
      .values({
        jenis: "KATEGORI",
        entitasJenis: "produk",
        entitasId: rp.produkId,
        data: { kata: [...rp.kataMencurigakan] },
      })
      .onConflictDoNothing();
  }
  if (rp.skuBaru.length > 0) {
    await tx.insert(sku).values(
      rp.skuBaru.map((k) => ({
        id: k.id,
        produkId: rp.produkId,
        kodeSku: k.kodeSku,
        // Satuan dasar SKU baru dari CSV = pcs (kolom `isi` = pcs dasar, engine-harga §8.2; IC-05).
        satuanDasar: "pcs",
        aktifDiSumber: true,
      })),
    );
  }
  if (rp.satuanBaru.length > 0) {
    // `tayang` bawaan false; ditulis di bawah dari hasil engine (sama dengan T-037).
    await tx.insert(satuanJual).values(
      rp.satuanBaru.map((s) => ({
        id: s.id,
        skuId: s.skuId,
        jenis: s.jenis,
        isiSatuanDasar: s.isiSatuanDasar,
        beratGram: s.beratGram,
      })),
    );
  }
  for (const b of rp.ubahBerat) {
    await tx
      .update(satuanJual)
      .set({ beratGram: b.beratGram, diubahPada: sql`now()` })
      .where(eq(satuanJual.id, b.satuanJualId));
  }

  const lamaPer = new Map(rp.sebelum.sku.flatMap((k) => k.satuan.map((s) => [s.id, s])));
  for (const k of ses.sku) {
    for (const s of k.satuan) {
      const lama = lamaPer.get(s.id);
      if (lama) {
        // Modal dulu (trigger pagar hanya pada harga_level), lalu harga dalam SATU INSERT.
        await tulisModal(tx, lama, s);
        if (sumber === "gudang") await tulisTimpaan(tx, lama, s, log.adminId);
        if (!hargaSama(lama.harga, s.harga)) {
          await tx.delete(hargaLevel).where(eq(hargaLevel.satuanJualId, s.id));
          if (s.harga.length > 0) {
            await tx.insert(hargaLevel).values(
              s.harga.map((h) => ({
                satuanJualId: s.id,
                level: h.level,
                mode: h.mode,
                marginPersen: h.marginPersen,
                hargaJualRp: h.hargaJualRp,
              })),
            );
          }
        }
      }
      const t = rp.tayang.get(s.id) ?? { tayang: false, alasan: ["TIDAK_TAYANG"] };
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

  // Jejak per produk (memuat modal & margin → entitas `harga_produk`, hanya terbaca pemegang harga.ubah).
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis: "harga_produk",
    entitasId: rp.produkId,
    sebelum: rp.baru ? null : redaksiUntukLog(snapshotProduk(rp.sebelum)),
    sesudah: redaksiUntukLog({ ...snapshotProduk(ses), sumber: "IMPOR_CSV", baris: rp.nomorBaris }),
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
}

function keTersimpan(x: typeof imporProduk.$inferSelect): ImporTersimpan {
  return {
    id: x.id,
    kunci: x.kunci,
    hashBerkas: x.hashBerkas,
    adminId: x.adminId,
    ringkasan: x.ringkasan,
    dibuatPada: x.dibuatPada,
  };
}

export function buatRepoImporProduk(db: Db): RepoImporProduk {
  return {
    async muatKonteks(kunciSku, sumber) {
      return db.transaction((tx) => muatKonteksDengan(tx, kunciSku, sumber), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      });
    },

    async cariKunci(kunci) {
      const [x] = await db.select().from(imporProduk).where(eq(imporProduk.kunci, kunci));
      return x ? keTersimpan(x) : null;
    },

    async terakhirDenganHash(hash) {
      const [x] = await db
        .select({ id: imporProduk.id, dibuatPada: imporProduk.dibuatPada })
        .from(imporProduk)
        .where(eq(imporProduk.hashBerkas, hash))
        .orderBy(desc(imporProduk.dibuatPada))
        .limit(1);
      return x ?? null;
    },

    async terapkan(p) {
      return db.transaction(async (tx): Promise<HasilTerapkanImpor> => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${KUNCI_ADVISORY_IMPOR})`);
        const [ada] = await tx.select().from(imporProduk).where(eq(imporProduk.kunci, p.kunci));
        if (ada) {
          if (ada.hashBerkas !== p.hashBerkas || ada.adminId !== p.log.adminId) {
            throw new GalatImpor(
              "KUNCI_DIPAKAI",
              "Kunci konfirmasi ini sudah dipakai untuk berkas lain. Ulangi pratinjau.",
            );
          }
          return { diulang: true, tersimpan: keTersimpan(ada) };
        }
        // Pelaku untuk `riwayat_harga_level` (trigger 0018); berlaku sampai akhir transaksi ini saja.
        await tx.execute(sql`SELECT set_config('nekat.admin_id', ${p.log.adminId}, true)`);

        // Kunci produk yang disentuh (urut id) + satuan jualnya, lalu baca ulang DI DALAM transaksi.
        const awal = await cariSku(tx, p.kunciSku, p.sumber);
        const produkIds = [...new Set([...awal.values()].map((x) => x.produkId))].sort();
        for (const ids of potong(produkIds)) {
          await tx
            .select({ id: produk.id })
            .from(produk)
            .where(inArray(produk.id, ids))
            .orderBy(asc(produk.id))
            .for("update");
          await tx.execute(sql`
            SELECT sj.id FROM ${satuanJual} sj JOIN ${sku} s ON s.id = sj.sku_id
             WHERE s.produk_id IN ${ids} ORDER BY sj.id FOR UPDATE OF sj`);
        }
        const konteks = await muatKonteksDengan(tx, p.kunciSku, p.sumber);
        const rencana = p.rencanakan(konteks);
        if (rencana.produk.length === 0) {
          throw new GalatImpor("TIDAK_ADA_PERUBAHAN", "Tidak ada baris valid yang mengubah data.");
        }

        // Pagar DB 0018 diperiksa per pernyataan (bukan saat commit) agar pelanggaran bisa di-ROLLBACK TO
        // SAVEPOINT per produk (T-037 §4.1).
        await tx.execute(sql`SET CONSTRAINTS harga_level_pagar IMMEDIATE`);
        const ditolak = new Map<number, GalatBarisImpor>();
        let diterapkan = 0;
        for (const rp of rencana.produk) {
          try {
            await tx.transaction(async (sp) => {
              await tulisProduk(sp, rp, p.sumber, p.log);
            });
            diterapkan++;
          } catch (err) {
            const g = galatPg(err);
            if (g?.code !== "23514" && g?.code !== "23505") throw err;
            const item: GalatBarisImpor =
              g.code === "23514"
                ? {
                    kolom: null,
                    kode:
                      g.constraint === "harga_level_di_atas_modal"
                        ? "HARGA_DI_BAWAH_MODAL"
                        : g.constraint === "harga_level_pagar_urutan"
                          ? "PAGAR_LEVEL_DILANGGAR"
                          : "DITOLAK_DATABASE",
                    pesan:
                      "Ditolak pagar harga database (harga > modal, Satuan ≥ Mitra Grosir ≥ Franchise). Produk ini tidak diterapkan.",
                  }
                : {
                    kolom: "sku_sumber",
                    kode: "BENTROK_DATA",
                    pesan:
                      "Data bentrok dengan perubahan lain (mis. SKU/satuan dibuat bersamaan). Produk ini tidak diterapkan; ulangi impor.",
                  };
            for (const n of rp.nomorBaris) ditolak.set(n, item);
          }
        }

        const baris: BarisRingkasImpor[] = rencana.baris.map((b) => {
          const d = ditolak.get(b.nomor);
          return {
            nomor: b.nomor,
            aksi: d ? "DITOLAK_DB" : b.aksi,
            kodeGalat: d ? [d.kode] : b.galat.map((x) => x.kode),
            kolomBerubah: d ? [] : b.kolomBerubah,
            produkId: d ? null : b.produkId,
            skuId: d ? null : b.skuId,
            satuanJualId: d ? null : b.satuanJualId,
          };
        });
        const hitung = (a: BarisRingkasImpor["aksi"]) => baris.filter((x) => x.aksi === a).length;
        const ringkasan: RingkasanImpor = {
          namaBerkas: p.namaBerkas,
          ringkas: {
            total: baris.length,
            baru: hitung("BARU"),
            ubah: hitung("UBAH"),
            tetap: hitung("TETAP"),
            galat: hitung("GALAT"),
            ditolakDb: hitung("DITOLAK_DB"),
            produkDiterapkan: diterapkan,
          },
          baris,
        };
        const [rek] = await tx
          .insert(imporProduk)
          .values({
            kunci: p.kunci,
            hashBerkas: p.hashBerkas,
            namaBerkas: p.namaBerkas,
            adminId: p.log.adminId,
            alasan: p.log.alasan,
            ringkasan,
          })
          .returning({ id: imporProduk.id });
        if (!rek) throw new Error("insert impor_produk tanpa id");
        const ringkasLog = {
          hashBerkas: p.hashBerkas,
          namaBerkas: p.namaBerkas,
          ringkas: ringkasan.ringkas,
          produk: rencana.produk
            .filter((x) => !x.nomorBaris.some((n) => ditolak.has(n)))
            .map((x) => x.produkId),
        };
        await tx.insert(logAdmin).values({
          adminId: p.log.adminId,
          izinKode: p.log.izinKode,
          entitasJenis: "impor_produk",
          entitasId: rek.id,
          sebelum: null,
          sesudah: redaksiUntukLog(ringkasLog),
          alasan: p.log.alasan,
          ipHmac: p.log.ipHmac,
        });
        await tx.insert(logAudit).values({
          jenis: "IMPOR_PRODUK_DITERAPKAN",
          aktor: "ADMIN",
          refJenis: "impor_produk",
          refId: rek.id,
          data: redaksiUntukLog({ adminId: p.log.adminId, izin: p.log.izinKode, ...ringkasLog }),
        });
        return { diulang: false, id: rek.id, ringkasan };
      });
    },
  };
}
