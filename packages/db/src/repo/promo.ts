// Repositori promo (T-032): panel admin "Diskon & Gratis Ongkir", konfigurasi β (K-16), bacaan katalog,
// dan kuota (reservasi aman race untuk penerbitan tagihan T-033 / job J-01).
//
// - Setiap perubahan admin + `log_admin` (sebelum/sesudah, alasan, ip_hmac) + `log_audit` dalam SATU
//   transaksi, baris dikunci FOR UPDATE, kunci optimistik `versi` (kolom bigint yang
//   dinaikkan trigger 0013 `jaga_aturan_promo` di setiap perubahan admin; tidak berubah karena kuota).
// - TIDAK ada angka bawaan. Field kosong = NULL. `terpakai` tidak pernah ditulis panel admin.
// - Kuota: baris aturan dikunci FOR UPDATE → semua reservasi satu aturan berurutan; CHECK
//   `terpakai <= kuota` menjadi lantai terakhir. `terpakai` HANYA ditulis trigger pemakaian (0013).
//   Pelepasan otomatis oleh trigger 0013 saat tagihan KEDALUWARSA/DIBATALKAN; LUNAS → TERPAKAI;
//   berlaku untuk seluruh rantai tagihan yang digantikan (K-37, `rantai_invoice`).
import {
  batasBawahValid,
  persenKeBp,
  redaksiUntukLog,
  type AturanDiskon,
  type AturanGratisOngkir,
  type CakupanDiskon,
  type DataAturanDiskonAdmin,
  type DataAturanGratisOngkirAdmin,
  type HasilReservasiPromo,
  type JenisAturanPromo,
  type JenisDiskon,
  type JenisSubsidiOngkir,
  type LevelHarga,
  type PerintahReservasiPromo,
  type PortKuotaPromo,
} from "@nekat/domain";
import { asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  aturanDiskon,
  aturanGratisOngkir,
  kategori,
  konfigurasi,
  logAdmin,
  logAudit,
  produk,
  zona,
} from "../skema/index.js";
import { GalatRepoAdmin, type KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";

/** Kunci `konfigurasi` (format `^[a-z_]+(\.[a-z_]+)+$`). Nilai diisi pemilik (K-16), tidak di seed. */
export const KUNCI_KONFIG_PROMO = {
  batasBawahBp: "promo.batas_bawah_bp",
} as const;

const mikro = (kolom: unknown) =>
  sql<string>`(extract(epoch from ${kolom}) * 1000000)::bigint::text`;
const versiDiskon = sql<string>`${aturanDiskon.versi}::text`;
const versiGratis = sql<string>`${aturanGratisOngkir.versi}::text`;

export interface AturanDiskonTersimpan extends AturanDiskon {
  readonly versi: string;
  readonly dibuatPada: Date;
  readonly diubahPada: Date;
}
export interface AturanGratisOngkirTersimpan extends AturanGratisOngkir {
  readonly versi: string;
  readonly dibuatPada: Date;
  readonly diubahPada: Date;
}

export interface KonfigPromoTersimpan {
  /** null = belum diatur ATAU nilai tersimpan rusak (`rusak`). */
  readonly batasBawahBp: number | null;
  readonly rusak: boolean;
  /** null = baris konfigurasi belum ada. */
  readonly versi: string | null;
}

export interface RepoAdminPromo {
  konfigurasi(): Promise<KonfigPromoTersimpan>;
  /** `versiSebelum` = `KonfigPromoTersimpan.versi` yang dilihat admin; beda → KONFLIK. */
  aturKonfigurasi(
    batasBawahBp: number | null,
    versiSebelum: string | null,
    log: KonteksLog,
  ): Promise<void>;
  daftarDiskon(): Promise<AturanDiskonTersimpan[]>;
  daftarGratisOngkir(): Promise<AturanGratisOngkirTersimpan[]>;
  ambilDiskon(id: string): Promise<AturanDiskonTersimpan | null>;
  ambilGratisOngkir(id: string): Promise<AturanGratisOngkirTersimpan | null>;
  buatDiskon(d: DataAturanDiskonAdmin, log: KonteksLog): Promise<string>;
  ubahDiskon(
    id: string,
    d: DataAturanDiskonAdmin,
    versiSebelum: string,
    log: KonteksLog,
  ): Promise<void>;
  buatGratisOngkir(d: DataAturanGratisOngkirAdmin, log: KonteksLog): Promise<string>;
  ubahGratisOngkir(
    id: string,
    d: DataAturanGratisOngkirAdmin,
    versiSebelum: string,
    log: KonteksLog,
  ): Promise<void>;
}

/** Bacaan katalog pembeli (chip promo kartu, U-09). Hanya SELECT. */
export interface RepoPromoKatalog {
  /** Aturan diskon aktif yang belum berakhir (periode mulai dicek domain). */
  aturanDiskonAktif(): Promise<AturanDiskon[]>;
  konfigurasi(): Promise<KonfigPromoTersimpan>;
  /** `zona.id` dari `kode_konfig`; null bila tidak ada / nonaktif. */
  idZona(kodeKonfig: string): Promise<string | null>;
}

type Pembaca = Pick<Db, "select">;

const LEVEL = new Set(["SATUAN", "MITRA_GROSIR", "FRANCHISE"]);
const keLevel = (x: string | null): LevelHarga | null =>
  x !== null && LEVEL.has(x) ? (x as LevelHarga) : null;

/** numeric(9,4) persen → basis poin; presisi > 0,01 % atau rusak → NaN (domain: NILAI_TIDAK_VALID). */
function keBp(teks: string | null): number | null {
  return teks === null ? null : persenKeBp(teks);
}
/** basis poin → teks numeric persen (eksak, tanpa float). */
function bpKePersen(bp: number | null): string | null {
  if (bp === null) return null;
  const bulat = Math.trunc(bp / 100);
  const sisa = bp % 100;
  return `${String(bulat)}.${String(sisa).padStart(2, "0")}`;
}

const kolomDiskon = {
  id: aturanDiskon.id,
  nama: aturanDiskon.nama,
  labelTampil: aturanDiskon.labelTampil,
  jenis: aturanDiskon.jenis,
  nilaiPersen: aturanDiskon.nilaiPersen,
  nilaiRp: aturanDiskon.nilaiRp,
  cakupanJenis: aturanDiskon.cakupanJenis,
  cakupanIds: aturanDiskon.cakupanIds,
  level: aturanDiskon.level,
  minimalBelanjaRp: aturanDiskon.minimalBelanjaRp,
  berlakuMulai: aturanDiskon.berlakuMulai,
  berlakuSampai: aturanDiskon.berlakuSampai,
  kuota: aturanDiskon.kuota,
  terpakai: aturanDiskon.terpakai,
  maksPerAkun: aturanDiskon.maksPerAkun,
  aktif: aturanDiskon.aktif,
  dibuatPada: aturanDiskon.dibuatPada,
  diubahPada: aturanDiskon.diubahPada,
  versi: versiDiskon,
};
type BarisDiskon = Omit<typeof aturanDiskon.$inferSelect, "caraHitung" | "versi"> & {
  versi: string;
};

function keDiskon(b: BarisDiskon): AturanDiskonTersimpan {
  return {
    id: b.id,
    nama: b.nama,
    labelTampil: b.labelTampil,
    jenis: b.jenis as JenisDiskon,
    nilaiBp: keBp(b.nilaiPersen),
    nilaiRp: b.nilaiRp,
    cakupanJenis: b.cakupanJenis as CakupanDiskon,
    cakupanIds: b.cakupanIds,
    level: keLevel(b.level),
    minimalBelanjaRp: b.minimalBelanjaRp,
    berlakuMulai: b.berlakuMulai,
    berlakuSampai: b.berlakuSampai,
    kuota: b.kuota,
    terpakai: b.terpakai,
    maksPerAkun: b.maksPerAkun,
    aktif: b.aktif,
    dibuatPada: b.dibuatPada,
    diubahPada: b.diubahPada,
    versi: b.versi,
  };
}

const kolomGratis = {
  id: aturanGratisOngkir.id,
  nama: aturanGratisOngkir.nama,
  minimalBelanjaRp: aturanGratisOngkir.minimalBelanjaRp,
  zonaId: aturanGratisOngkir.zonaId,
  level: aturanGratisOngkir.level,
  berlakuMulai: aturanGratisOngkir.berlakuMulai,
  berlakuSampai: aturanGratisOngkir.berlakuSampai,
  subsidiJenis: aturanGratisOngkir.subsidiJenis,
  subsidiMaksRp: aturanGratisOngkir.subsidiMaksRp,
  kuota: aturanGratisOngkir.kuota,
  terpakai: aturanGratisOngkir.terpakai,
  maksPerAkun: aturanGratisOngkir.maksPerAkun,
  aktif: aturanGratisOngkir.aktif,
  dibuatPada: aturanGratisOngkir.dibuatPada,
  diubahPada: aturanGratisOngkir.diubahPada,
  versi: versiGratis,
};

function keGratis(b: {
  id: string;
  nama: string;
  minimalBelanjaRp: number | null;
  zonaId: string | null;
  level: string | null;
  berlakuMulai: Date;
  berlakuSampai: Date;
  subsidiJenis: string;
  subsidiMaksRp: number | null;
  kuota: number | null;
  terpakai: number;
  maksPerAkun: number | null;
  aktif: boolean;
  dibuatPada: Date;
  diubahPada: Date;
  versi: string;
}): AturanGratisOngkirTersimpan {
  return { ...b, level: keLevel(b.level), subsidiJenis: b.subsidiJenis as JenisSubsidiOngkir };
}

/** Nilai konfigurasi β: hanya integer aman dalam batas teknis yang dipakai; selain itu rusak → null. */
export async function bacaKonfigPromo(db: Pembaca): Promise<KonfigPromoTersimpan> {
  const [b] = await db
    .select({ nilai: konfigurasi.nilai, versi: mikro(konfigurasi.diubahPada) })
    .from(konfigurasi)
    .where(eq(konfigurasi.kunci, KUNCI_KONFIG_PROMO.batasBawahBp));
  if (!b) return { batasBawahBp: null, rusak: false, versi: null };
  if (b.nilai === null) return { batasBawahBp: null, rusak: false, versi: b.versi };
  const n = typeof b.nilai === "number" ? b.nilai : Number.NaN;
  return batasBawahValid(n)
    ? { batasBawahBp: n, rusak: false, versi: b.versi }
    : { batasBawahBp: null, rusak: true, versi: b.versi };
}

function snapDiskon(d: DataAturanDiskonAdmin | AturanDiskonTersimpan) {
  return {
    nama: d.nama,
    labelTampil: d.labelTampil,
    jenis: d.jenis,
    nilaiBp: d.nilaiBp,
    nilaiRp: d.nilaiRp,
    cakupanJenis: d.cakupanJenis,
    cakupanIds: [...d.cakupanIds],
    level: d.level,
    minimalBelanjaRp: d.minimalBelanjaRp,
    berlakuMulai: d.berlakuMulai.toISOString(),
    berlakuSampai: d.berlakuSampai.toISOString(),
    kuota: d.kuota,
    maksPerAkun: d.maksPerAkun,
    aktif: d.aktif,
  };
}
function snapGratis(d: DataAturanGratisOngkirAdmin | AturanGratisOngkirTersimpan) {
  return {
    nama: d.nama,
    minimalBelanjaRp: d.minimalBelanjaRp,
    zonaId: d.zonaId,
    level: d.level,
    berlakuMulai: d.berlakuMulai.toISOString(),
    berlakuSampai: d.berlakuSampai.toISOString(),
    subsidiJenis: d.subsidiJenis,
    subsidiMaksRp: d.subsidiMaksRp,
    kuota: d.kuota,
    maksPerAkun: d.maksPerAkun,
    aktif: d.aktif,
  };
}

/**
 * T-059: definisi "tidak ada perubahan" yang SAMA dengan `ubahDiskon`/`ubahGratisOngkir` di bawah, dipakai rute
 * admin sebagai pra-cek SEBELUM kode TOTP dipakai (kode tidak terbuang untuk simpan yang pasti ditolak).
 */
export function aturanDiskonSama(
  a: DataAturanDiskonAdmin | AturanDiskonTersimpan,
  b: DataAturanDiskonAdmin | AturanDiskonTersimpan,
): boolean {
  return JSON.stringify(snapDiskon(a)) === JSON.stringify(snapDiskon(b));
}
export function aturanGratisOngkirSama(
  a: DataAturanGratisOngkirAdmin | AturanGratisOngkirTersimpan,
  b: DataAturanGratisOngkirAdmin | AturanGratisOngkirTersimpan,
): boolean {
  return JSON.stringify(snapGratis(a)) === JSON.stringify(snapGratis(b));
}

type EntitasPromo = "aturan_diskon" | "aturan_gratis_ongkir" | "konfigurasi";
const JENIS_AUDIT: Record<EntitasPromo, [baru: string, ubah: string]> = {
  aturan_diskon: ["PROMO_DISKON_DIBUAT", "PROMO_DISKON_DIUBAH"],
  aturan_gratis_ongkir: ["PROMO_GRATIS_ONGKIR_DIBUAT", "PROMO_GRATIS_ONGKIR_DIUBAH"],
  konfigurasi: ["KONFIGURASI_PROMO_DIUBAH", "KONFIGURASI_PROMO_DIUBAH"],
};

async function tulisLog(
  tx: Tx,
  log: KonteksLog,
  entitasJenis: EntitasPromo,
  entitasId: string,
  sebelum: Record<string, unknown> | null,
  sesudah: Record<string, unknown>,
): Promise<void> {
  const s = sebelum === null ? null : redaksiUntukLog(sebelum);
  const d = redaksiUntukLog(sesudah);
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis,
    entitasId,
    sebelum: s,
    sesudah: d,
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
  // Jejak audit lintas sistem (tanpa PII; alasan teks bebas hanya di log_admin).
  await tx.insert(logAudit).values({
    jenis: JENIS_AUDIT[entitasJenis][sebelum === null ? 0 : 1],
    aktor: "ADMIN",
    refJenis: entitasJenis,
    refId: entitasId,
    data: { adminId: log.adminId, izin: log.izinKode, sebelum: s, sesudah: d },
  });
}

/** Semua id cakupan / zona wajib ada (kategori & zona aktif tidak disyaratkan: aturan bisa disiapkan). */
async function cekRujukanDiskon(tx: Tx, d: DataAturanDiskonAdmin): Promise<void> {
  if (d.cakupanIds.length === 0) return;
  const tabel =
    d.cakupanJenis === "PRODUK"
      ? { t: produk, id: produk.id }
      : d.cakupanJenis === "KATEGORI"
        ? { t: kategori, id: kategori.id }
        : { t: zona, id: zona.id };
  const ada = await tx
    .select({ id: tabel.id })
    .from(tabel.t)
    .where(inArray(tabel.id, [...d.cakupanIds]));
  if (ada.length !== new Set(d.cakupanIds).size) {
    throw new GalatRepoAdmin(
      "DITOLAK",
      "Ada produk/kategori/zona di cakupan yang tidak ditemukan.",
    );
  }
}

async function cekBetaUntukAktif(tx: Tx, aktif: boolean): Promise<void> {
  if (!aktif) return;
  const k = await bacaKonfigPromo(tx);
  if (k.batasBawahBp === null) {
    throw new GalatRepoAdmin(
      "DITOLAK",
      "Batas bawah margin promo (K-16) belum diatur pemilik. Aturan hanya bisa disimpan nonaktif.",
    );
  }
}

function nilaiDiskonDb(d: DataAturanDiskonAdmin) {
  return {
    nama: d.nama,
    labelTampil: d.labelTampil,
    jenis: d.jenis,
    nilaiPersen: bpKePersen(d.nilaiBp),
    nilaiRp: d.nilaiRp,
    cakupanJenis: d.cakupanJenis,
    cakupanIds: [...d.cakupanIds],
    level: d.level,
    minimalBelanjaRp: d.minimalBelanjaRp,
    berlakuMulai: d.berlakuMulai,
    berlakuSampai: d.berlakuSampai,
    kuota: d.kuota,
    maksPerAkun: d.maksPerAkun,
    aktif: d.aktif,
  };
}

/** SQLSTATE dari galat driver (drizzle membungkus di `cause`). */
function kodePg(err: unknown): string | undefined {
  let e: unknown = err;
  for (let i = 0; i < 3 && e && typeof e === "object"; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string") return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}
async function terjemah<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GalatRepoAdmin) throw err;
    const kode = kodePg(err);
    if (kode === "23503") throw new GalatRepoAdmin("TIDAK_ADA", "Data rujukan tidak ditemukan.");
    if (kode === "23514") throw new GalatRepoAdmin("DITOLAK", "Data melanggar aturan isian.");
    throw err;
  }
}

const SAMA = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const KONFLIK = () =>
  new GalatRepoAdmin("KONFLIK", "Aturan sudah diubah orang lain. Muat ulang lalu coba lagi.");

export function buatRepoAdminPromo(db: Db): RepoAdminPromo {
  async function kunciDiskon(tx: Tx, id: string) {
    const [b] = await tx
      .select(kolomDiskon)
      .from(aturanDiskon)
      .where(eq(aturanDiskon.id, id))
      .for("update");
    if (!b) throw new GalatRepoAdmin("TIDAK_ADA", "Aturan diskon tidak ditemukan.");
    return keDiskon(b);
  }
  async function kunciGratis(tx: Tx, id: string) {
    const [b] = await tx
      .select(kolomGratis)
      .from(aturanGratisOngkir)
      .where(eq(aturanGratisOngkir.id, id))
      .for("update");
    if (!b) throw new GalatRepoAdmin("TIDAK_ADA", "Aturan gratis ongkir tidak ditemukan.");
    return keGratis(b);
  }

  return {
    konfigurasi: () => bacaKonfigPromo(db),

    async aturKonfigurasi(batasBawahBp, versiSebelum, log) {
      if (batasBawahBp !== null && !batasBawahValid(batasBawahBp)) {
        throw new GalatRepoAdmin(
          "DITOLAK",
          "Batas bawah harus bilangan bulat basis poin dalam batas.",
        );
      }
      await db.transaction(async (tx) => {
        // Kunci baris (bila ada) agar dua admin berurutan; baris baru: PK konfigurasi mencegah ganda.
        const [lama] = await tx
          .select({ nilai: konfigurasi.nilai, versi: mikro(konfigurasi.diubahPada) })
          .from(konfigurasi)
          .where(eq(konfigurasi.kunci, KUNCI_KONFIG_PROMO.batasBawahBp))
          .for("update");
        if ((lama?.versi ?? null) !== versiSebelum) {
          throw new GalatRepoAdmin("KONFLIK", "Konfigurasi sudah diubah orang lain. Muat ulang.");
        }
        const nilaiLama = lama?.nilai ?? null;
        if (SAMA(nilaiLama, batasBawahBp))
          throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
        const nilai =
          batasBawahBp === null ? sql`'null'::jsonb` : sql`${JSON.stringify(batasBawahBp)}::jsonb`;
        if (lama) {
          await tx
            .update(konfigurasi)
            .set({ nilai, diubahOleh: log.adminId, diubahPada: sql`clock_timestamp()` })
            .where(eq(konfigurasi.kunci, KUNCI_KONFIG_PROMO.batasBawahBp));
        } else {
          // Dua admin pertama bersamaan: PK `konfigurasi` → satu gagal 23505 → KONFLIK.
          await tx
            .insert(konfigurasi)
            .values({
              kunci: KUNCI_KONFIG_PROMO.batasBawahBp,
              nilai,
              diubahOleh: log.adminId,
              diubahPada: sql`clock_timestamp()`,
            })
            .onConflictDoNothing()
            .returning({ kunci: konfigurasi.kunci })
            .then((r) => {
              if (r.length === 0)
                throw new GalatRepoAdmin(
                  "KONFLIK",
                  "Konfigurasi sudah diubah orang lain. Muat ulang.",
                );
            });
        }
        await tulisLog(
          tx,
          log,
          "konfigurasi",
          KUNCI_KONFIG_PROMO.batasBawahBp,
          lama ? { nilai: nilaiLama } : null,
          { nilai: batasBawahBp },
        );
      });
    },

    async daftarDiskon() {
      const b = await db
        .select(kolomDiskon)
        .from(aturanDiskon)
        .orderBy(asc(aturanDiskon.berlakuMulai), asc(aturanDiskon.id));
      return b.map((x) => keDiskon(x as BarisDiskon));
    },

    async daftarGratisOngkir() {
      const b = await db
        .select(kolomGratis)
        .from(aturanGratisOngkir)
        .orderBy(asc(aturanGratisOngkir.berlakuMulai), asc(aturanGratisOngkir.id));
      return b.map(keGratis);
    },

    async ambilDiskon(id) {
      const [b] = await db.select(kolomDiskon).from(aturanDiskon).where(eq(aturanDiskon.id, id));
      return b ? keDiskon(b) : null;
    },

    async ambilGratisOngkir(id) {
      const [b] = await db
        .select(kolomGratis)
        .from(aturanGratisOngkir)
        .where(eq(aturanGratisOngkir.id, id));
      return b ? keGratis(b) : null;
    },

    buatDiskon(d, log) {
      return terjemah(() =>
        db.transaction(async (tx) => {
          await cekRujukanDiskon(tx, d);
          await cekBetaUntukAktif(tx, d.aktif);
          const [b] = await tx
            .insert(aturanDiskon)
            .values(nilaiDiskonDb(d))
            .returning({ id: aturanDiskon.id });
          if (!b) throw new Error("insert aturan_diskon tanpa id");
          await tulisLog(tx, log, "aturan_diskon", b.id, null, snapDiskon(d));
          return b.id;
        }),
      );
    },

    ubahDiskon(id, d, versiSebelum, log) {
      return terjemah(() =>
        db.transaction(async (tx) => {
          const lama = await kunciDiskon(tx, id);
          if (lama.versi !== versiSebelum) throw KONFLIK();
          const sebelum = snapDiskon(lama);
          const sesudah = snapDiskon(d);
          if (SAMA(sebelum, sesudah)) throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
          if (d.kuota !== null && d.kuota < lama.terpakai) {
            throw new GalatRepoAdmin(
              "DITOLAK",
              "Kuota tidak boleh lebih kecil dari yang sudah terpakai/direservasi.",
            );
          }
          await cekRujukanDiskon(tx, d);
          await cekBetaUntukAktif(tx, d.aktif);
          await tx.update(aturanDiskon).set(nilaiDiskonDb(d)).where(eq(aturanDiskon.id, id));
          await tulisLog(tx, log, "aturan_diskon", id, sebelum, sesudah);
        }),
      );
    },

    buatGratisOngkir(d, log) {
      return terjemah(() =>
        db.transaction(async (tx) => {
          await cekBetaUntukAktif(tx, d.aktif);
          const [b] = await tx
            .insert(aturanGratisOngkir)
            .values(d)
            .returning({ id: aturanGratisOngkir.id });
          if (!b) throw new Error("insert aturan_gratis_ongkir tanpa id");
          await tulisLog(tx, log, "aturan_gratis_ongkir", b.id, null, snapGratis(d));
          return b.id;
        }),
      );
    },

    ubahGratisOngkir(id, d, versiSebelum, log) {
      return terjemah(() =>
        db.transaction(async (tx) => {
          const lama = await kunciGratis(tx, id);
          if (lama.versi !== versiSebelum) throw KONFLIK();
          const sebelum = snapGratis(lama);
          const sesudah = snapGratis(d);
          if (SAMA(sebelum, sesudah)) throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
          if (d.kuota !== null && d.kuota < lama.terpakai) {
            throw new GalatRepoAdmin(
              "DITOLAK",
              "Kuota tidak boleh lebih kecil dari yang sudah terpakai/direservasi.",
            );
          }
          await cekBetaUntukAktif(tx, d.aktif);
          await tx.update(aturanGratisOngkir).set(d).where(eq(aturanGratisOngkir.id, id));
          await tulisLog(tx, log, "aturan_gratis_ongkir", id, sebelum, sesudah);
        }),
      );
    },
  };
}

export function buatRepoPromoKatalog(db: Db): RepoPromoKatalog {
  return {
    async aturanDiskonAktif() {
      const b = await db
        .select(kolomDiskon)
        .from(aturanDiskon)
        .where(sql`${aturanDiskon.aktif} AND ${gt(aturanDiskon.berlakuSampai, sql`now()`)}`);
      return b.map((x) => keDiskon(x as BarisDiskon));
    },
    konfigurasi: () => bacaKonfigPromo(db),
    async idZona(kodeKonfig) {
      const [b] = await db
        .select({ id: zona.id })
        .from(zona)
        .where(sql`${zona.kodeKonfig} = ${kodeKonfig} AND ${zona.aktif}`);
      return b?.id ?? null;
    },
  };
}

/**
 * T-033b: aturan diskon & gratis ongkir aktif yang belum berakhir (periode mulai, level, zona, kuota dicek
 * domain; penegak akhir = reservasi DB). Untuk penerbitan tagihan & pratinjau checkout.
 */
export async function bacaAturanPromoAktif(
  db: Pembaca,
): Promise<{ diskon: AturanDiskon[]; gratisOngkir: AturanGratisOngkir[] }> {
  const [d, g] = await Promise.all([
    db
      .select(kolomDiskon)
      .from(aturanDiskon)
      .where(sql`${aturanDiskon.aktif} AND ${gt(aturanDiskon.berlakuSampai, sql`now()`)}`)
      .orderBy(asc(aturanDiskon.id)),
    db
      .select(kolomGratis)
      .from(aturanGratisOngkir)
      .where(
        sql`${aturanGratisOngkir.aktif} AND ${gt(aturanGratisOngkir.berlakuSampai, sql`now()`)}`,
      )
      .orderBy(asc(aturanGratisOngkir.id)),
  ]);
  return { diskon: d.map((x) => keDiskon(x as BarisDiskon)), gratisOngkir: g.map(keGratis) };
}

// ---------------------------------------------------------------- kuota

/** Eksekutor: koneksi `Db` (repo membuka transaksi sendiri) atau transaksi pemanggil (savepoint). */
export type EksekutorPromo = Db | Tx;

const TABEL = {
  DISKON: { tabel: "aturan_diskon", kolom: "aturan_diskon_id" },
  GRATIS_ONGKIR: { tabel: "aturan_gratis_ongkir", kolom: "aturan_gratis_ongkir_id" },
} as const;

type Baris = Record<string, unknown>;
async function baris(ex: EksekutorPromo, q: ReturnType<typeof sql>): Promise<Baris[]> {
  const r = await ex.execute(q);
  return r.rows;
}

async function reservasiDalam(
  ex: EksekutorPromo,
  p: PerintahReservasiPromo,
  tabel: ReturnType<typeof sql.identifier>,
  kolom: ReturnType<typeof sql.identifier>,
): Promise<HasilReservasiPromo> {
  return ex.transaction(async (tx) => {
    // Tagihan dikunci FOR SHARE: status & keanggotaan akun tidak berubah selama reservasi.
    const [inv] = await baris(
      tx,
      sql`SELECT status, pembayar_akun_id FROM invoice WHERE id = ${p.invoiceId}::uuid FOR SHARE`,
    );
    if (inv?.["status"] !== "DITERBITKAN") return { ok: false, alasan: "TAGIHAN_TIDAK_AKTIF" };
    if (inv["pembayar_akun_id"] !== p.akunId) {
      const [peserta] = await baris(
        tx,
        sql`SELECT 1 AS ada FROM invoice_peserta ip JOIN peserta_grup pg ON pg.id = ip.peserta_id
             WHERE ip.invoice_id = ${p.invoiceId}::uuid AND ip.aktif AND pg.akun_id = ${p.akunId}::uuid`,
      );
      if (!peserta) return { ok: false, alasan: "AKUN_BUKAN_PESERTA" };
    }

    const [a] = await baris(
      tx,
      sql`SELECT aktif, (berlaku_mulai <= now() AND now() < berlaku_sampai) AS dalam_periode,
                     kuota, terpakai, maks_per_akun
                FROM ${tabel} WHERE id = ${p.aturanId}::uuid FOR UPDATE`,
    );
    if (!a) return { ok: false, alasan: "ATURAN_TIDAK_ADA" };

    const [persis] = await baris(
      tx,
      sql`SELECT status FROM pemakaian_promo
           WHERE ${kolom} = ${p.aturanId}::uuid AND invoice_id = ${p.invoiceId}::uuid`,
    );
    if (persis?.["status"] === "DILEPAS") return { ok: false, alasan: "SUDAH_DILEPAS" };
    if (persis?.["status"] === "TIDAK_MEMENUHI")
      return { ok: false, alasan: "TIDAK_MEMENUHI_SYARAT" };
    // K-37: reservasi hidup di tagihan yang DIGANTIKAN tagihan ini (transitif) dianggap milik tagihan
    // ini — untuk idempotensi maupun P-15 — sehingga penggabungan tidak memakan kuota dua kali.
    const hidup = await baris(
      tx,
      sql`SELECT id, ${kolom} AS aturan, akun_id, invoice_id FROM pemakaian_promo
           WHERE invoice_id IN (SELECT id FROM rantai_invoice(${p.invoiceId}::uuid))
             AND ${kolom} IS NOT NULL AND status IN ('DIRESERVASI', 'TERPAKAI')`,
    );
    const sama = hidup.find((x) => x["aturan"] === p.aturanId && x["akun_id"] === p.akunId);
    // Aturan wajib masih berlaku, juga untuk jalur idempoten. Reservasi rantai lama yang aturannya sudah
    // berakhir tidak dipakai ulang; id-nya dikembalikan agar pemanggil bisa `lepasPemakaian` (§5a).
    if (a["aktif"] !== true || a["dalam_periode"] !== true) {
      return sama
        ? { ok: false, alasan: "ATURAN_TIDAK_BERLAKU", pemakaianIdRantai: String(sama["id"]) }
        : { ok: false, alasan: "ATURAN_TIDAK_BERLAKU" };
    }
    if (sama) return { ok: true, pemakaianId: String(sama["id"]), baru: false };
    // P-15: satu promo per jenis per akun di rantai, dan satu per tagihan (UK DB).
    if (hidup.some((x) => x["akun_id"] === p.akunId || x["invoice_id"] === p.invoiceId)) {
      return { ok: false, alasan: "SUDAH_ADA_PROMO_LAIN" };
    }
    const kuota = a["kuota"] === null ? null : Number(a["kuota"]);
    if (kuota !== null && Number(a["terpakai"]) >= kuota) {
      return { ok: false, alasan: "KUOTA_HABIS" };
    }
    if (a["maks_per_akun"] !== null) {
      const [n] = await baris(
        tx,
        sql`SELECT count(*)::int AS n FROM pemakaian_promo
                 WHERE ${kolom} = ${p.aturanId}::uuid AND akun_id = ${p.akunId}::uuid
                   AND status IN ('DIRESERVASI', 'TERPAKAI')`,
      );
      if (Number(n?.["n"] ?? 0) >= Number(a["maks_per_akun"])) {
        return { ok: false, alasan: "BATAS_PER_AKUN_TERCAPAI" };
      }
    }

    // `terpakai` dinaikkan trigger `pemakaian_promo_hitung_terpakai` (0013), di transaksi yang sama.
    const [baru] = await baris(
      tx,
      sql`INSERT INTO pemakaian_promo (${kolom}, invoice_id, akun_id, status)
              VALUES (${p.aturanId}::uuid, ${p.invoiceId}::uuid, ${p.akunId}::uuid, 'DIRESERVASI')
              RETURNING id`,
    );
    return { ok: true, pemakaianId: String(baru?.["id"]), baru: true };
  });
}

/**
 * Port kuota promo (PortKuotaPromo) untuk PostgreSQL.
 *
 * URUTAN KUNCI (keputusan lintas branch, pembayaran.md §3 butir 5, ADR §3.2): aturan promo
 * (`aturan_diskon`/`aturan_gratis_ongkir`, lalu `pemakaian_promo`) dikunci SETELAH invoice/pembayaran dan
 * SEBELUM `akun` (FOR SHARE) / `akun_saldo`. Di sini: invoice (FOR SHARE) → aturan (FOR UPDATE) →
 * pemakaian. Trigger 0013 saat status tagihan berubah: invoice → pemakaian → aturan (aturan yang sama
 * setelah invoice yang sama). Pemanggil yang memegang `akun`/`akun_saldo` TIDAK boleh lalu memanggil
 * reservasi (T-033: reservasi promo SEBELUM debit saldo; J-01: UPDATE status invoice sebelum
 * `kunciLedgerBatch`). Urutan ini menghindari siklus kunci, bukan menjamin bebas deadlock untuk pemanggil
 * yang melanggarnya.
 */
export function buatKuotaPromo(): PortKuotaPromo<EksekutorPromo> {
  return {
    async reservasi(ex, p: PerintahReservasiPromo): Promise<HasilReservasiPromo> {
      const t = TABEL[p.jenis];
      const tabel = sql.identifier(t.tabel);
      const kolom = sql.identifier(t.kolom);
      try {
        return await reservasiDalam(ex, p, tabel, kolom);
      } catch (err) {
        // Dua aturan BERBEDA untuk tagihan yang sama bersamaan: UK `promo_satu_*_per_invoice_uk`
        // menolak yang kalah (savepoint/transaksi reservasi sudah di-rollback).
        if (kodePg(err) === "23505") return { ok: false, alasan: "SUDAH_ADA_PROMO_LAIN" };
        throw err;
      }
    },

    async lepasPemakaian(ex, invoiceId, pemakaianId) {
      return ex.transaction(async (tx) => {
        // Sempit: hanya reservasi DIRESERVASI di rantai tagihan AKTIF yang sedang diterbitkan/digabung.
        // Tagihan kedaluwarsa/batal dilepas trigger 0013, bukan lewat sini.
        const [inv] = await baris(
          tx,
          sql`SELECT status FROM invoice WHERE id = ${invoiceId}::uuid FOR SHARE`,
        );
        if (inv?.["status"] !== "DITERBITKAN") return false;
        // T-056: jalur sah = fungsi SECURITY DEFINER milik pemilik tabel (penanda GUC saja tidak lagi cukup;
        // role aplikasi bisa set_config sendiri).
        const [r] = await baris(
          tx,
          sql`SELECT lepas_pemakaian_promo(${invoiceId}::uuid, ${pemakaianId}::uuid) AS ok`,
        );
        return r?.["ok"] === true;
      });
    },

    async pemakaianAkun(ex, akunId, jenis: JenisAturanPromo) {
      const kolom = sql.identifier(TABEL[jenis].kolom);
      const r = await baris(
        ex,
        sql`SELECT ${kolom} AS aturan, count(*)::int AS n FROM pemakaian_promo
             WHERE akun_id = ${akunId}::uuid AND ${kolom} IS NOT NULL
               AND status IN ('DIRESERVASI', 'TERPAKAI')
          GROUP BY ${kolom}`,
      );
      return new Map(r.map((x) => [String(x["aturan"]), Number(x["n"])]));
    },
  };
}
