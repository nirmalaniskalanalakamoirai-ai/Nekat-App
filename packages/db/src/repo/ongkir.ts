// Repositori ongkir (T-031): armada & tarif fallback panel admin, data pratinjau ongkir pembeli.
//
// - Tarif = versi append-only di `tarif_armada` (flow §2). Panel admin menulis `sumber_adapter = 'ADMIN'`
//   (fallback #3 di flow §3.3); adapter aplikasi eksternal (#4, K-05) menyusul lewat port yang sama.
// - Field NULL = belum diatur. Kalkulator gagal tertutup bila armada AKTIF berfield kosong; repo ini
//   juga menolak menulis keadaan seperti itu (domain `cekKeadaanArmadaAdmin`).
// - Setiap perubahan admin + `log_admin` (sebelum/sesudah, alasan, ip_hmac) + `log_audit` dalam SATU
//   transaksi. Baris armada dikunci FOR UPDATE: penulis armada/tarif yang sama berurutan, "sebelum" akurat.
// - Tanpa PII di log. Koordinat alamat (PII) hanya dibaca untuk menghitung jarak; tidak dicatat.
import {
  cekKeadaanArmadaAdmin,
  redaksiUntukLog,
  type KonfigArmada,
  type SumberKonfigArmada,
} from "@nekat/domain";
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  alamat,
  armada,
  dropPoint,
  gudang,
  konfigurasi,
  logAdmin,
  logAudit,
  satuanJual,
  tarifArmada,
  zona,
} from "../skema/index.js";
import { GalatRepoAdmin, type KonteksLog } from "./admin-katalog.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** `diubah_pada` → mikrodetik epoch (teks); presisi penuh timestamptz (Date JS hanya milidetik). */
const versiArmada = sql<string>`(extract(epoch from ${armada.diubahPada}) * 1000000)::bigint::text`;
type Pembaca = Pick<Db, "selectDistinctOn">;

/** Nilai `tarif_armada.sumber_adapter` untuk tarif yang diisi lewat panel admin. */
export const SUMBER_TARIF_ADMIN = "ADMIN";

/** Kunci `konfigurasi`. Flag O-05 (bawaan MATI: hanya `true` boolean yang menyalakan). */
export const KUNCI_KONFIG_ONGKIR = {
  hargaMitraDropPoint: "ongkir.harga_mitra_drop_point",
} as const;

export interface TarifTersimpan {
  readonly id: string;
  readonly dasarRp: number | null;
  readonly perKgRp: number | null;
  readonly perKmRp: number | null;
  readonly berlakuMulai: Date;
  readonly sumber: string;
}

export interface ArmadaAdmin {
  readonly kode: string;
  readonly nama: string;
  readonly kapasitasGram: number | null;
  readonly aktif: boolean;
  readonly diubahPada: Date;
  /**
   * Versi baris armada untuk kunci optimistik = `diubah_pada` dalam mikrodetik epoch (teks). Berubah di
   * setiap simpan, jadi perubahan A→B→A oleh admin lain tetap terdeteksi (masalah ABA).
   */
  readonly versi: string;
  /** Versi tarif ADMIN terbaru yang sudah berlaku; null = belum pernah diisi. */
  readonly tarif: TarifTersimpan | null;
}

export interface UbahArmada {
  readonly kapasitasGram?: number | null;
  readonly aktif?: boolean;
}

export interface DataTarifAdmin {
  readonly dasarRp: number | null;
  readonly perKgRp: number | null;
  readonly perKmRp: number | null;
}

export interface RepoAdminOngkir {
  daftarArmada(): Promise<ArmadaAdmin[]>;
  /**
   * Ubah kapasitas/aktif. `versiSebelum` = `ArmadaAdmin.versi` yang dilihat admin (kunci optimistik):
   * beda → KONFLIK.
   * Keadaan akhir tidak konsisten (aktif tanpa kapasitas/tarif lengkap) → DITOLAK.
   */
  ubahArmada(kode: string, ubah: UbahArmada, versiSebelum: string, log: KonteksLog): Promise<void>;
  /**
   * Simpan versi tarif ADMIN baru (append-only, berlaku segera). `tarifIdSebelum` = id versi yang
   * dilihat admin (null = belum ada); beda → KONFLIK. Sama persis dengan versi berlaku, atau versi
   * pertama yang ketiga tarifnya kosong (tidak mengubah apa pun) → DITOLAK.
   */
  simpanTarif(
    kode: string,
    tarif: DataTarifAdmin,
    tarifIdSebelum: string | null,
    log: KonteksLog,
  ): Promise<string>;
  /** AL-02: zona + ongkir minimum antar rumah (angka pemilik; null = belum diisi → antar rumah nonaktif). */
  daftarZonaOngkir(): Promise<ZonaOngkirAdmin[]>;
  /**
   * AL-02: isi / kosongkan ongkir minimum zona. Kunci optimistik `versiSebelum` (beda → KONFLIK); nilai sama →
   * DITOLAK. Tercatat log_admin + log_audit (ONGKIR_MINIMUM_ZONA_DIUBAH).
   */
  ubahOngkirMinimumZona(
    kode: string,
    ongkirMinimumRp: number | null,
    versiSebelum: string,
    log: KonteksLog,
  ): Promise<void>;
}

export interface ZonaOngkirAdmin {
  readonly kode: string;
  readonly namaKelurahan: string;
  readonly aktif: boolean;
  readonly ongkirMinimumRp: number | null;
  readonly versi: string;
}

export type TujuanPratinjauMasukan =
  | { readonly jenis: "ALAMAT"; readonly alamatId: string }
  | { readonly jenis: "DROP_POINT"; readonly dropPointId: string }
  | { readonly jenis: "DROP_POINT"; readonly dropPointKode: string };

export type TujuanPratinjau =
  | null
  | {
      readonly jenis: "ALAMAT";
      /** null = alamat di luar zona (F-18). */
      readonly zonaKode: string | null;
      readonly zonaAktif: boolean;
      /** kode_konfig gudang penerima zona (asal jarak, F-20/O-02). */
      readonly gudangKode: string | null;
      /** [PII] koordinat rumah; null = belum dipin. */
      readonly titik: { readonly lat: number; readonly lng: number } | null;
      /** AL-02: `zona.ongkir_minimum_rp`; null = belum diisi → antar rumah tidak tersedia. */
      readonly ongkirMinimumRp: number | null;
    }
  | {
      readonly jenis: "DROP_POINT";
      readonly nama: string;
      readonly jamAmbil: string | null;
      readonly zonaKode: string;
      readonly zonaAktif: boolean;
    };

export interface RepoPratinjauOngkir extends SumberKonfigArmada {
  /** null = tidak ditemukan / bukan milik akun / drop point nonaktif. */
  tujuan(akunId: string, t: TujuanPratinjauMasukan): Promise<TujuanPratinjau>;
  /** Berat per satuan jual TAYANG (gram). Id tak dikenal / tidak tayang tidak ada di Map. */
  beratSatuan(ids: readonly string[]): Promise<Map<string, number>>;
  /** Flag O-05 `hargaMitraDropPoint` (bawaan false). */
  hargaMitraDropPoint(): Promise<boolean>;
}

/** Versi tarif ADMIN terbaru yang sudah berlaku per armada (DISTINCT ON). */
async function tarifTerbaru(db: Pembaca, kode?: string): Promise<Map<string, TarifTersimpan>> {
  const baris = await db
    .selectDistinctOn([tarifArmada.armadaKode], {
      armadaKode: tarifArmada.armadaKode,
      id: tarifArmada.id,
      dasarRp: tarifArmada.tarifDasarRp,
      perKgRp: tarifArmada.tarifPerKgRp,
      perKmRp: tarifArmada.tarifPerKmRp,
      berlakuMulai: tarifArmada.berlakuMulai,
      sumber: tarifArmada.sumberAdapter,
    })
    .from(tarifArmada)
    .where(
      and(
        eq(tarifArmada.sumberAdapter, SUMBER_TARIF_ADMIN),
        // clock_timestamp: di dalam transaksi panjang, versi yang baru ditulis tetap terlihat.
        lte(tarifArmada.berlakuMulai, sql`clock_timestamp()`),
        kode === undefined ? undefined : eq(tarifArmada.armadaKode, kode),
      ),
    )
    .orderBy(
      tarifArmada.armadaKode,
      desc(tarifArmada.berlakuMulai),
      desc(tarifArmada.dibuatPada),
      desc(tarifArmada.id),
    );
  return new Map(
    baris.map((b) => [
      b.armadaKode,
      {
        id: b.id,
        dasarRp: b.dasarRp,
        perKgRp: b.perKgRp,
        perKmRp: b.perKmRp,
        berlakuMulai: b.berlakuMulai,
        sumber: b.sumber,
      },
    ]),
  );
}

/** Armada + tarif ADMIN berlaku (dipakai juga penerbit tagihan T-033b untuk ongkir grup O-03). */
export async function bacaKonfigArmada(db: Db): Promise<KonfigArmada[]> {
  const [daftar, tarif] = await Promise.all([
    db
      .select({ kode: armada.kode, aktif: armada.aktif, kapasitasGram: armada.kapasitasGram })
      .from(armada)
      .orderBy(asc(armada.kode)),
    tarifTerbaru(db),
  ]);
  return daftar.map((a) => {
    const t = tarif.get(a.kode);
    return {
      kode: a.kode,
      aktif: a.aktif,
      kapasitasGram: a.kapasitasGram,
      tarif: t ? { dasarRp: t.dasarRp, perKgRp: t.perKgRp, perKmRp: t.perKmRp } : null,
    };
  });
}

async function tulisLog(
  tx: Tx,
  log: KonteksLog,
  entitasJenis: "armada" | "tarif_armada" | "zona",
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
    jenis:
      entitasJenis === "armada"
        ? "ONGKIR_ARMADA_DIUBAH"
        : entitasJenis === "zona"
          ? "ONGKIR_MINIMUM_ZONA_DIUBAH"
          : "ONGKIR_TARIF_DIUBAH",
    aktor: "ADMIN",
    refJenis: entitasJenis,
    refId: entitasId,
    data: { adminId: log.adminId, izin: log.izinKode, sebelum: s, sesudah: d },
  });
}

async function kunciArmada(tx: Tx, kode: string) {
  const [a] = await tx
    .select({
      kode: armada.kode,
      kapasitasGram: armada.kapasitasGram,
      aktif: armada.aktif,
      versi: versiArmada,
    })
    .from(armada)
    .where(eq(armada.kode, kode))
    .for("update");
  if (!a) throw new GalatRepoAdmin("TIDAK_ADA", "Armada tidak ditemukan.");
  return a;
}

const snapTarif = (t: TarifTersimpan | DataTarifAdmin | null) =>
  t === null ? null : { dasarRp: t.dasarRp, perKgRp: t.perKgRp, perKmRp: t.perKmRp };

export function buatRepoAdminOngkir(db: Db): RepoAdminOngkir {
  return {
    async daftarArmada() {
      const [daftar, tarif] = await Promise.all([
        db
          .select({
            kode: armada.kode,
            nama: armada.nama,
            kapasitasGram: armada.kapasitasGram,
            aktif: armada.aktif,
            diubahPada: armada.diubahPada,
            versi: versiArmada,
          })
          .from(armada)
          .orderBy(asc(armada.kapasitasGram), asc(armada.kode)),
        tarifTerbaru(db),
      ]);
      return daftar.map((a) => ({ ...a, tarif: tarif.get(a.kode) ?? null }));
    },

    async daftarZonaOngkir() {
      const r = await db.execute<{
        kode: string;
        nama: string;
        aktif: boolean;
        minimum: string | null;
        versi: string;
      }>(sql`
        SELECT kode_konfig AS kode, nama_kelurahan AS nama, aktif, ongkir_minimum_rp::text AS minimum,
               (extract(epoch from diubah_pada) * 1000000)::bigint::text AS versi
          FROM zona ORDER BY kode_konfig`);
      return r.rows.map((z) => ({
        kode: z.kode,
        namaKelurahan: z.nama,
        aktif: z.aktif,
        ongkirMinimumRp: angkaMinimum(z.minimum),
        versi: z.versi,
      }));
    },

    async ubahOngkirMinimumZona(kode, nilai, versiSebelum, log) {
      await db.transaction(async (tx) => {
        const r = await tx.execute<{ id: string; minimum: string | null; versi: string }>(sql`
          SELECT id, ongkir_minimum_rp::text AS minimum,
                 (extract(epoch from diubah_pada) * 1000000)::bigint::text AS versi
            FROM zona WHERE kode_konfig = ${kode} FOR NO KEY UPDATE`);
        // T-078a: FOR NO KEY UPDATE (kolom non-kunci) — tidak bentrok dengan FOR KEY SHARE pemeriksaan FK INSERT
        // grup/peserta/pesanan yang merujuk zona; tetap serial dengan sinkron lokasi & pembaca zona FOR SHARE.
        const z = r.rows[0];
        if (!z) throw new GalatRepoAdmin("TIDAK_ADA", "Zona tidak ditemukan.");
        if (z.versi !== versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Zona sudah diubah orang lain. Muat ulang lalu coba lagi.",
          );
        }
        const lama = angkaMinimum(z.minimum);
        if (lama === nilai) throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
        await tx.execute(sql`
          UPDATE zona SET ongkir_minimum_rp = ${nilai}, diubah_pada = clock_timestamp() WHERE id = ${z.id}`);
        await tulisLog(
          tx,
          log,
          "zona",
          kode,
          { ongkirMinimumRp: lama },
          { ongkirMinimumRp: nilai },
        );
      });
    },

    async ubahArmada(kode, ubah, versiSebelum, log) {
      await db.transaction(async (tx) => {
        const a = await kunciArmada(tx, kode);
        if (a.versi !== versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Armada sudah diubah orang lain. Muat ulang lalu coba lagi.",
          );
        }
        const baru = {
          kapasitasGram: ubah.kapasitasGram !== undefined ? ubah.kapasitasGram : a.kapasitasGram,
          aktif: ubah.aktif ?? a.aktif,
        };
        if (baru.kapasitasGram === a.kapasitasGram && baru.aktif === a.aktif) {
          throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
        }
        const tarif = (await tarifTerbaru(tx, kode)).get(kode) ?? null;
        const cek = cekKeadaanArmadaAdmin({ ...baru, tarif });
        if (!cek.ok) throw new GalatRepoAdmin("DITOLAK", cek.alasan);
        await tx
          .update(armada)
          // clock_timestamp: versi selalu berubah (now() = awal transaksi, bisa sama/lebih tua).
          .set({ ...baru, diubahPada: sql`clock_timestamp()` })
          .where(eq(armada.kode, kode));
        await tulisLog(
          tx,
          log,
          "armada",
          kode,
          { kapasitasGram: a.kapasitasGram, aktif: a.aktif },
          baru,
        );
      });
    },

    async simpanTarif(kode, data, tarifIdSebelum, log) {
      return db.transaction(async (tx) => {
        const a = await kunciArmada(tx, kode);
        const lama = (await tarifTerbaru(tx, kode)).get(kode) ?? null;
        if ((lama?.id ?? null) !== tarifIdSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Tarif sudah diubah orang lain. Muat ulang lalu coba lagi.",
          );
        }
        if (
          lama?.dasarRp === data.dasarRp &&
          lama.perKgRp === data.perKgRp &&
          lama.perKmRp === data.perKmRp
        ) {
          throw new GalatRepoAdmin("DITOLAK", "Tarif sama dengan yang sedang berlaku.");
        }
        if (!lama && data.dasarRp === null && data.perKgRp === null && data.perKmRp === null) {
          throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan: semua tarif masih kosong.");
        }
        const cek = cekKeadaanArmadaAdmin({
          aktif: a.aktif,
          kapasitasGram: a.kapasitasGram,
          tarif: data,
        });
        if (!cek.ok) throw new GalatRepoAdmin("DITOLAK", cek.alasan);
        const [baris] = await tx
          .insert(tarifArmada)
          .values({
            armadaKode: kode,
            tarifDasarRp: data.dasarRp,
            tarifPerKgRp: data.perKgRp,
            tarifPerKmRp: data.perKmRp,
            sumberAdapter: SUMBER_TARIF_ADMIN,
            // Setelah kunci armada: urutan versi = urutan commit (now() = awal transaksi, bisa lebih tua).
            berlakuMulai: sql`clock_timestamp()`,
          })
          .returning({ id: tarifArmada.id });
        if (!baris) throw new Error("insert tarif_armada tanpa id");
        await tulisLog(
          tx,
          log,
          "tarif_armada",
          kode,
          lama ? { tarifId: lama.id, ...snapTarif(lama) } : null,
          { tarifId: baris.id, ...snapTarif(data) },
        );
        return baris.id;
      });
    },
  };
}

const keAngka = (v: string | null): number | null => {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** `zona.ongkir_minimum_rp` (bigint teks) → angka aman; null / rusak → null (gagal tertutup, AL-02). */
export function angkaMinimum(v: string | null): number | null {
  if (v === null) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function buatRepoPratinjauOngkir(db: Db): RepoPratinjauOngkir {
  return {
    bacaArmada: () => bacaKonfigArmada(db),

    async tujuan(akunId, t) {
      if (t.jenis === "ALAMAT") {
        const [a] = await db
          .select({
            zonaKode: zona.kodeKonfig,
            zonaAktif: zona.aktif,
            gudangKode: gudang.kodeKonfig,
            lat: alamat.lat,
            lng: alamat.lng,
            ongkirMinimum: sql<string | null>`${zona.ongkirMinimumRp}::text`,
          })
          .from(alamat)
          .leftJoin(zona, eq(zona.id, alamat.zonaId))
          .leftJoin(gudang, eq(gudang.id, zona.gudangId))
          .where(
            and(eq(alamat.id, t.alamatId), eq(alamat.akunId, akunId), isNull(alamat.dihapusPada)),
          );
        if (!a) return null;
        const lat = keAngka(a.lat);
        const lng = keAngka(a.lng);
        return {
          jenis: "ALAMAT",
          zonaKode: a.zonaKode,
          zonaAktif: a.zonaAktif === true,
          gudangKode: a.gudangKode,
          titik: lat !== null && lng !== null ? { lat, lng } : null,
          ongkirMinimumRp: angkaMinimum(a.ongkirMinimum),
        };
      }
      const [d] = await db
        .select({
          nama: dropPoint.nama,
          jamAmbil: dropPoint.jamAmbil,
          zonaKode: zona.kodeKonfig,
          zonaAktif: zona.aktif,
        })
        .from(dropPoint)
        .innerJoin(zona, eq(zona.id, dropPoint.zonaId))
        .where(
          and(
            "dropPointId" in t
              ? eq(dropPoint.id, t.dropPointId)
              : eq(dropPoint.kodeKonfig, t.dropPointKode),
            eq(dropPoint.aktif, true),
          ),
        );
      if (!d) return null;
      return { jenis: "DROP_POINT", ...d };
    },

    async beratSatuan(ids) {
      if (ids.length === 0) return new Map();
      const baris = await db
        .select({ id: satuanJual.id, beratGram: satuanJual.beratGram })
        .from(satuanJual)
        // Hanya satuan yang tayang (bisa dibeli); lainnya = tidak dikenal (tidak membocorkan berat).
        .where(and(inArray(satuanJual.id, [...ids]), eq(satuanJual.tayang, true)));
      return new Map(baris.map((b) => [b.id, b.beratGram]));
    },

    async hargaMitraDropPoint() {
      // Dibandingkan di DB: driver jsonb drizzle mem-parse ulang string ("true" → true), jadi hanya
      // jsonb boolean `true` yang menyalakan flag; nilai lain (termasuk string) = mati.
      const [k] = await db
        .select({ nyala: sql<boolean>`${konfigurasi.nilai} = 'true'::jsonb` })
        .from(konfigurasi)
        .where(eq(konfigurasi.kunci, KUNCI_KONFIG_ONGKIR.hargaMitraDropPoint));
      return k?.nyala === true;
    },
  };
}
