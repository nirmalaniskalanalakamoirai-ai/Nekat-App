// Repositori impor CSV stok per gudang (T-079, S-16; spec T-077 §6.1 butir 3, pola `impor-produk.ts` T-038).
//
// - Pratinjau: `muatKonteks` membaca (repeatable read, read only) semua gudang (+ penanda nonaktif-berjalan), SKU
//   per kunci impor, dan stok + terikat pasangan (gudang, SKU) yang disebut. Rencana disusun domain.
// - Konfirmasi (`terapkan`): SATU transaksi untuk SELURUH berkas (atomik, MG-11 pindah A → B = dua baris).
//   1. advisory impor stok (semua konfirmasi impor stok berurutan) → cek kunci idempotensi `impor_stok.kunci`.
//   2. Urutan kunci ADR-0002 §5 (sama dengan `aturStok`): `sku` FOR NO KEY UPDATE urut `sku_id` → `stok_lokasi`
//      FOR UPDATE urut `(gudang_id, sku_id)`. Checkout & picking lokal juga mengunci `stok_lokasi` urut
//      `(gudang_id, sku_id)` tanpa mengunci `sku` → tanpa siklus.
//   3. Muat ulang konteks DI DALAM transaksi; callback menyusun ulang rencana dan memeriksa tanda = pratinjau.
//   4. Galat apa pun → tidak ada yang ditulis. Di bawah terikat tanpa konfirmasi → `STOK_DI_BAWAH_TERIKAT`.
//   5. UPSERT stok + `log_admin` per baris (`stok_lokasi`, pola `aturStok`) + `impor_stok` + `log_admin`
//      ringkasan + `log_audit IMPOR_STOK` (+ `STOK_DI_BAWAH_TERIKAT` per baris yang dikonfirmasi). Tanpa uang.
import {
  kunciSkuImpor,
  kunciStok,
  redaksiUntukLog,
  type GudangImporStok,
  type RencanaImporStok,
  type StokAdaImporStok,
} from "@nekat/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { gudang, imporStok, logAdmin, logAudit, sku, stokLokasi } from "../skema/index.js";
import type { KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";
import { gudangPunyaPekerjaan } from "./pekerjaan-lokasi.js";
import { bacaTerikat, kunciTerikat } from "./stok-terikat.js";

/** Kunci advisory impor stok (konstanta teknis; berbeda dari impor produk 380_038). */
const KUNCI_ADVISORY_IMPOR_STOK = 380_079;
const POTONGAN = 5_000;

type Pembaca = Pick<Db, "select" | "execute">;

export interface DataKonteksImporStok {
  readonly gudang: readonly GudangImporStok[];
  readonly skuAda: ReadonlyMap<string, string>;
  readonly stok: ReadonlyMap<string, StokAdaImporStok>;
}

export interface ImporStokTersimpan {
  readonly id: string;
  readonly kunci: string;
  readonly hashBerkas: string;
  readonly adminId: string;
  readonly ringkasan: unknown;
  readonly dibuatPada: Date;
}

export type KodeGalatImporStok =
  | "KUNCI_DIPAKAI"
  | "PRATINJAU_BERUBAH"
  | "TIDAK_ADA_PERUBAHAN"
  | "ADA_BARIS_GALAT"
  | "STOK_DI_BAWAH_TERIKAT";

export class GalatImporStok extends Error {
  constructor(
    readonly kode: KodeGalatImporStok,
    readonly alasan: string,
  ) {
    super(`${kode}: ${alasan}`);
    this.name = "GalatImporStok";
  }
}

/** `impor_stok.ringkasan`: hitungan per aksi & per gudang, TANPA isi baris. */
export interface RingkasanImporStok {
  readonly namaBerkas: string | null;
  readonly ringkas: RencanaImporStok["ringkas"];
  readonly perGudang: RencanaImporStok["perGudang"];
}

export type HasilTerapkanImporStok =
  | { readonly diulang: false; readonly id: string; readonly ringkasan: RingkasanImporStok }
  | { readonly diulang: true; readonly tersimpan: ImporStokTersimpan };

export interface PerintahTerapkanImporStok {
  readonly kunci: string;
  readonly hashBerkas: string;
  readonly namaBerkas: string | null;
  /** `sku_sumber` mentah yang disebut berkas (kunci dihitung di repo). */
  readonly skuSumber: readonly string[];
  readonly konfirmasiDiBawahTerikat: boolean;
  /** Susun rencana atas konteks segar; lempar `GalatImporStok` PRATINJAU_BERUBAH bila beda dengan pratinjau. */
  readonly rencanakan: (d: DataKonteksImporStok) => RencanaImporStok;
  readonly log: KonteksLog & { readonly alasan: string };
}

export interface RepoImporStok {
  muatKonteks(skuSumber: readonly string[]): Promise<DataKonteksImporStok>;
  cariKunci(kunci: string): Promise<ImporStokTersimpan | null>;
  /** Impor terakhir ADMIN INI dengan hash berkas sama (info "pernah diterapkan" di pratinjau). */
  terakhirDenganHash(
    hash: string,
    adminId: string,
  ): Promise<{ readonly id: string; readonly dibuatPada: Date } | null>;
  terapkan(p: PerintahTerapkanImporStok): Promise<HasilTerapkanImporStok>;
}

function potong<T>(d: readonly T[]): T[][] {
  const h: T[][] = [];
  for (let i = 0; i < d.length; i += POTONGAN) h.push(d.slice(i, i + POTONGAN));
  return h;
}

async function muatGudang(p: Pembaca): Promise<GudangImporStok[]> {
  const r = await p
    .select({
      id: gudang.id,
      kode: gudang.kodeKonfig,
      aktif: gudang.aktif,
      berjalan: sql<boolean>`(NOT ${gudang.aktif} AND ${gudangPunyaPekerjaan("gudang")})`,
    })
    .from(gudang)
    .orderBy(asc(gudang.id));
  return r.map((x) => ({ id: x.id, kode: x.kode, aktif: x.aktif, berjalan: x.berjalan }));
}

async function cariSkuLokal(
  p: Pembaca,
  skuSumber: readonly string[],
): Promise<Map<string, string>> {
  const peta = new Map<string, string>();
  const kunci = [...new Set(skuSumber.map((s) => kunciSkuImpor(s, "local")))];
  for (const ks of potong(kunci)) {
    const r = await p
      .select({ id: sku.id, kunci: sql<string>`upper(${sku.kodeSku})` })
      .from(sku)
      .where(inArray(sql`upper(${sku.kodeSku})`, ks))
      .orderBy(asc(sku.id));
    for (const x of r) if (!peta.has(x.kunci)) peta.set(x.kunci, x.id);
  }
  return peta;
}

async function muatKonteksDengan(
  p: Pembaca,
  skuSumber: readonly string[],
): Promise<DataKonteksImporStok> {
  const daftarGudang = await muatGudang(p);
  const skuAda = await cariSkuLokal(p, skuSumber);
  const skuIds = [...new Set(skuAda.values())];
  const stok = new Map<string, StokAdaImporStok>();
  if (skuIds.length > 0 && daftarGudang.length > 0) {
    const gudangIds = daftarGudang.map((g) => g.id);
    for (const ids of potong(skuIds)) {
      const terikat = await bacaTerikat(p, gudangIds, ids, "local");
      const baris = await p
        .select({ g: stokLokasi.gudangId, s: stokLokasi.skuId, t: stokLokasi.tersedia })
        .from(stokLokasi)
        .where(inArray(stokLokasi.skuId, ids));
      for (const b of baris) {
        stok.set(kunciStok(b.g, b.s), {
          tersedia: b.t,
          terikat: terikat.get(kunciTerikat(b.g, b.s)) ?? 0,
        });
      }
    }
  }
  return { gudang: daftarGudang, skuAda, stok };
}

function keTersimpan(x: typeof imporStok.$inferSelect): ImporStokTersimpan {
  return {
    id: x.id,
    kunci: x.kunci,
    hashBerkas: x.hashBerkas,
    adminId: x.adminId,
    ringkasan: x.ringkasan,
    dibuatPada: x.dibuatPada,
  };
}

/** Kunci baris yang akan disentuh, urutan ADR-0002 §5: sku → stok_lokasi (gudang_id, sku_id). */
async function kunciBaris(tx: Tx, rencana: RencanaImporStok): Promise<void> {
  const skuIds = [...new Set(rencana.perubahan.map((x) => x.skuId))].sort();
  for (const ids of potong(skuIds)) {
    await tx
      .select({ id: sku.id })
      .from(sku)
      .where(inArray(sku.id, ids))
      .orderBy(asc(sku.id))
      .for("no key update");
  }
  const pasangan = rencana.perubahan.map((x) => sql`(${x.gudangId}::uuid, ${x.skuId}::uuid)`);
  for (const ps of potong(pasangan)) {
    await tx.execute(sql`
      SELECT 1 FROM stok_lokasi WHERE (gudang_id, sku_id) IN (${sql.join(ps, sql`, `)})
       ORDER BY gudang_id, sku_id FOR UPDATE`);
  }
}

export function buatRepoImporStok(db: Db): RepoImporStok {
  return {
    async muatKonteks(skuSumber) {
      return db.transaction((tx) => muatKonteksDengan(tx, skuSumber), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      });
    },

    async cariKunci(kunci) {
      const [x] = await db.select().from(imporStok).where(eq(imporStok.kunci, kunci));
      return x ? keTersimpan(x) : null;
    },

    async terakhirDenganHash(hash, adminId) {
      const [x] = await db
        .select({ id: imporStok.id, dibuatPada: imporStok.dibuatPada })
        .from(imporStok)
        .where(and(eq(imporStok.hashBerkas, hash), eq(imporStok.adminId, adminId)))
        .orderBy(sql`${imporStok.dibuatPada} DESC`)
        .limit(1);
      return x ?? null;
    },

    async terapkan(p) {
      return db.transaction(async (tx): Promise<HasilTerapkanImporStok> => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${KUNCI_ADVISORY_IMPOR_STOK})`);
        const [ada] = await tx.select().from(imporStok).where(eq(imporStok.kunci, p.kunci));
        if (ada) {
          if (ada.hashBerkas !== p.hashBerkas || ada.adminId !== p.log.adminId) {
            throw new GalatImporStok(
              "KUNCI_DIPAKAI",
              "Kunci konfirmasi ini sudah dipakai untuk berkas lain. Ulangi pratinjau.",
            );
          }
          return { diulang: true, tersimpan: keTersimpan(ada) };
        }
        // Rencana awal (tanpa kunci) hanya untuk menentukan baris yang dikunci; keputusan memakai baca ulang.
        const awal = p.rencanakan(await muatKonteksDengan(tx, p.skuSumber));
        await kunciBaris(tx, awal);
        const rencana = p.rencanakan(await muatKonteksDengan(tx, p.skuSumber));
        // Carry-over review T-079: rencana kedua WAJIB ⊆ baris yang sudah dikunci. Bila konteks berubah di antara
        // dua pembacaan (mis. SKU/gudang baru cocok), baris di luar kunci tidak boleh ditulis → ulangi pratinjau.
        const terkunci = new Set(awal.perubahan.map((x) => `${x.gudangId}:${x.skuId}`));
        if (rencana.perubahan.some((x) => !terkunci.has(`${x.gudangId}:${x.skuId}`))) {
          throw new GalatImporStok(
            "PRATINJAU_BERUBAH",
            "Data stok berubah saat diterapkan. Ulangi pratinjau lalu terapkan lagi.",
          );
        }
        if (rencana.ringkas.galat > 0) {
          throw new GalatImporStok(
            "ADA_BARIS_GALAT",
            "Ada baris bergalat. Impor stok atomik: tidak ada yang diterapkan; perbaiki berkas lalu ulangi.",
          );
        }
        if (rencana.perubahan.length === 0) {
          throw new GalatImporStok("TIDAK_ADA_PERUBAHAN", "Tidak ada baris yang mengubah stok.");
        }
        if (rencana.perluKonfirmasi && !p.konfirmasiDiBawahTerikat) {
          throw new GalatImporStok(
            "STOK_DI_BAWAH_TERIKAT",
            "Ada stok baru di bawah jumlah terikat pesanan. Centang konfirmasi untuk tetap menerapkan.",
          );
        }
        for (const x of rencana.perubahan) {
          await tx
            .insert(stokLokasi)
            .values({
              skuId: x.skuId,
              gudangId: x.gudangId,
              tersedia: x.tersediaBaru,
              dataPada: sql`now()`,
              disinkronPada: sql`now()`,
            })
            .onConflictDoUpdate({
              target: [stokLokasi.skuId, stokLokasi.gudangId],
              set: {
                tersedia: x.tersediaBaru,
                dataPada: sql`now()`,
                disinkronPada: sql`now()`,
                diubahPada: sql`now()`,
              },
            });
        }
        const ringkasan: RingkasanImporStok = {
          namaBerkas: p.namaBerkas,
          ringkas: rencana.ringkas,
          perGudang: rencana.perGudang,
        };
        const [rek] = await tx
          .insert(imporStok)
          .values({
            kunci: p.kunci,
            hashBerkas: p.hashBerkas,
            namaBerkas: p.namaBerkas,
            adminId: p.log.adminId,
            alasan: p.log.alasan,
            ringkasan,
          })
          .returning({ id: imporStok.id });
        if (!rek) throw new Error("insert impor_stok tanpa id");
        // Per baris: log_admin stok_lokasi (pola aturStok) — sebelum/sesudah per (sku, gudang).
        for (const ps of potong(rencana.perubahan)) {
          await tx.insert(logAdmin).values(
            ps.map((x) => ({
              adminId: p.log.adminId,
              izinKode: p.log.izinKode,
              entitasJenis: "stok_lokasi",
              entitasId: `${x.skuId}:${x.gudangId}`,
              sebelum:
                x.tersediaLama === null
                  ? null
                  : redaksiUntukLog({
                      skuId: x.skuId,
                      gudangId: x.gudangId,
                      tersedia: x.tersediaLama,
                    }),
              sesudah: redaksiUntukLog({
                skuId: x.skuId,
                gudangId: x.gudangId,
                tersedia: x.tersediaBaru,
                imporStokId: rek.id,
              }),
              alasan: p.log.alasan,
              ipHmac: p.log.ipHmac,
            })),
          );
        }
        const ringkasLog = { hashBerkas: p.hashBerkas, ...ringkasan };
        await tx.insert(logAdmin).values({
          adminId: p.log.adminId,
          izinKode: p.log.izinKode,
          entitasJenis: "impor_stok",
          entitasId: rek.id,
          sebelum: null,
          sesudah: redaksiUntukLog(ringkasLog),
          alasan: p.log.alasan,
          ipHmac: p.log.ipHmac,
        });
        await tx.insert(logAudit).values({
          jenis: "IMPOR_STOK",
          aktor: "ADMIN",
          refJenis: "impor_stok",
          refId: rek.id,
          data: redaksiUntukLog({ adminId: p.log.adminId, izin: p.log.izinKode, ...ringkasLog }),
        });
        const diBawah = rencana.perubahan.filter((x) => x.diBawahTerikat);
        if (diBawah.length > 0) {
          await tx.insert(logAudit).values(
            diBawah.map((x) => ({
              jenis: "STOK_DI_BAWAH_TERIKAT",
              aktor: "ADMIN" as const,
              refJenis: "stok_lokasi",
              refId: `${x.skuId}:${x.gudangId}`,
              data: {
                sumber: "IMPOR",
                imporStokId: rek.id,
                adminId: p.log.adminId,
                skuId: x.skuId,
                gudangId: x.gudangId,
                tersediaSebelum: x.tersediaLama,
                tersedia: x.tersediaBaru,
                terikat: x.terikat,
              },
            })),
          );
        }
        return { diulang: false, id: rek.id, ringkasan };
      });
    },
  };
}
