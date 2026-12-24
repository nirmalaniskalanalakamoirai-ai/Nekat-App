import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as skema from "./skema/index.js";

export type Db = NodePgDatabase<typeof skema> & { $client: pg.Pool };

/** Folder migrasi SQL (sejajar src/ dan dist/). */
export const FOLDER_MIGRASI = fileURLToPath(new URL("../migrasi", import.meta.url));

export interface OpsiDb {
  /** `lock_timeout` per koneksi (ms); tidak diisi = default server PostgreSQL. */
  readonly lockTimeoutMs?: number;
  /** `statement_timeout` per koneksi (ms); tidak diisi = default server PostgreSQL. */
  readonly statementTimeoutMs?: number;
}

/**
 * T-056 (audit B1, CWE-427): search_path sesi DIPAKSA lewat parameter startup, mengalahkan
 * `ALTER ROLE … SET search_path` / `ALTER DATABASE … SET` yang mungkin dipasang role aplikasi untuk dirinya
 * sendiri. pg_temp ditulis eksplisit di akhir agar TEMP TABLE tidak pernah membayangi tabel public.
 */
export const OPSI_SESI_DB = "-c search_path=public,pg_temp";

export function buatDb(databaseUrl: string, opsi: OpsiDb = {}): Db {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    options: OPSI_SESI_DB,
    max: 10,
    ...(opsi.lockTimeoutMs !== undefined ? { lock_timeout: opsi.lockTimeoutMs } : {}),
    ...(opsi.statementTimeoutMs !== undefined
      ? { statement_timeout: opsi.statementTimeoutMs }
      : {}),
  });
  // Koneksi IDLE yang diputus server (restart DB, pg_terminate_backend, jaringan) memancarkan `error` di
  // pool. Tanpa listener Node menganggapnya galat tak tertangani dan proses jatuh. Pool sudah membuang
  // koneksi itu; permintaan berikutnya membuka koneksi baru. Cukup catat (nama & SQLSTATE saja, tanpa
  // pesan/params yang bisa memuat data) lalu lanjut.
  pool.on("error", (err: Error & { code?: unknown }) => {
    const kode = typeof err.code === "string" ? err.code : undefined;
    console.warn(
      JSON.stringify({ level: "warn", msg: "db: koneksi idle error", type: err.name, code: kode }),
    );
  });
  // T-033a R2 (audit): koneksi yang SEDANG dipinjam (transaksi aktif) lalu diputus server
  // (pg_terminate_backend, restart, jaringan) memancarkan `error` di objek klien itu sendiri. pg-pool hanya
  // memasang listener selama klien idle, jadi tanpa ini galat `read ECONNRESET` / "Connection terminated"
  // menjadi uncaughtException dan proses worker jatuh. Query yang sedang berjalan tetap gagal ke pemanggil
  // (transaksi rollback, job diulang); di sini cukup dicatat.
  pool.on("connect", (klien) => {
    klien.on("error", (err: Error & { code?: unknown }) => {
      const kode = typeof err.code === "string" ? err.code : undefined;
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "db: koneksi aktif error",
          type: err.name,
          code: kode,
        }),
      );
    });
  });
  return drizzle(pool, { schema: skema, casing: "snake_case" });
}

export interface EntriJurnal {
  readonly idx: number;
  readonly when: number;
  readonly tag: string;
}

/** Baca `meta/_journal.json` folder migrasi. */
export function bacaJurnalMigrasi(folder: string = FOLDER_MIGRASI): EntriJurnal[] {
  const j = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as {
    entries: EntriJurnal[];
  };
  return j.entries;
}

/**
 * Pagar urutan migrasi (T-039 putaran 1). Migrator drizzle hanya menerapkan migrasi yang `when`-nya LEBIH
 * BESAR dari migrasi terakhir yang sudah diterapkan: jurnal yang tidak naik ketat (mis. merge dua branch
 * dengan urutan salah) membuat migrasi terlewat diam-diam. Mengembalikan daftar masalah (kosong = sah):
 * idx berurutan 0..n-1, `when` naik ketat, tag = `NNNN_…` dengan NNNN = idx, dan setiap berkas .sql
 * punya entri (dan sebaliknya).
 */
export function periksaJurnalMigrasi(
  entri: readonly EntriJurnal[],
  berkasSql: readonly string[],
): string[] {
  const masalah: string[] = [];
  entri.forEach((e, i) => {
    if (e.idx !== i)
      masalah.push(`idx ${String(e.idx)} pada posisi ${String(i)} (harus berurutan)`);
    const sebelum = entri[i - 1];
    if (sebelum && !(e.when > sebelum.when)) {
      masalah.push(`when ${e.tag} tidak lebih besar dari ${sebelum.tag}`);
    }
    if (!e.tag.startsWith(`${String(e.idx).padStart(4, "0")}_`)) {
      masalah.push(`tag ${e.tag} tidak cocok dengan idx ${String(e.idx)}`);
    }
  });
  const tag = new Set(entri.map((e) => e.tag));
  const sql = new Set(berkasSql.map((f) => f.replace(/\.sql$/, "")));
  for (const t of tag) if (!sql.has(t)) masalah.push(`berkas ${t}.sql tidak ada`);
  for (const f of sql) if (!tag.has(f)) masalah.push(`berkas ${f}.sql tidak ada di jurnal`);
  return masalah;
}

/**
 * Jalankan semua migrasi yang belum diterapkan (hanya maju, ADR-0001), lalu pastikan SETIAP entri jurnal
 * tercatat di `__drizzle_migrations` (created_at = `when`). Ada yang terlewat → galat jelas (bukan diam).
 */
export async function jalankanMigrasi(db: Db): Promise<void> {
  const entri = bacaJurnalMigrasi();
  const masalah = periksaJurnalMigrasi(
    entri,
    readdirSync(FOLDER_MIGRASI).filter((f) => f.endsWith(".sql")),
  );
  if (masalah.length > 0) {
    throw new Error(`Jurnal migrasi tidak sah: ${masalah.join("; ")}`);
  }
  await migrate(db, { migrationsFolder: FOLDER_MIGRASI, migrationsSchema: "public" });
  const r = await db.$client.query<{ created_at: string }>(
    `SELECT created_at::text AS created_at FROM "public"."__drizzle_migrations"`,
  );
  const terapan = new Set(r.rows.map((x) => x.created_at));
  const terlewat = entri.filter((e) => !terapan.has(String(e.when))).map((e) => e.tag);
  if (terlewat.length > 0) {
    throw new Error(
      `Migrasi terlewat (tidak tercatat di __drizzle_migrations): ${terlewat.join(", ")}. ` +
        "Kemungkinan migrasi ber-`when` lebih kecil di-merge setelah migrasi yang lebih baru diterapkan; " +
        "terapkan manual atau perbaiki urutan jurnal.",
    );
  }
}

/**
 * Tutup pool dengan aman (T-016c). `pool.end()` selesai SEBELUM socket klien idle benar-benar tertutup;
 * bila server memutus koneksi di jeda itu (restart DB, DROP DATABASE … WITH (FORCE) di teardown tes →
 * FATAL 57P01), pool memancarkan `error`. Tanpa listener Node menganggapnya galat tak tertangani.
 * Pool sedang ditutup, jadi galat itu aman diabaikan.
 */
export async function tutupDb(db: Db): Promise<void> {
  // Ganti listener pencatat dari `buatDb`: galat saat pool ditutup memang diharapkan, tidak perlu dicatat.
  db.$client.removeAllListeners("error");
  db.$client.on("error", () => undefined);
  await db.$client.end();
}

/**
 * T-056 (audit B1): tolak start bila role yang dipakai punya setelan per-role (`ALTER ROLE … SET …`, juga per
 * database). Role aplikasi bisa memasang setelan untuk dirinya sendiri tanpa hak khusus (mis. search_path
 * yang membayangi tabel public); setelan sah tidak dibutuhkan aplikasi — semua diatur lewat env/koneksi.
 * Melempar galat yang hanya memuat NAMA parameter (tanpa nilai).
 */
export class GalatSetelanPeran extends Error {
  override readonly name = "GalatSetelanPeran";
}

export async function periksaSetelanPeran(db: Db): Promise<void> {
  const r = await db.$client.query<{ nama: string }>(
    `SELECT DISTINCT split_part(c, '=', 1) AS nama
       FROM pg_db_role_setting s, unnest(s.setconfig) AS c
      WHERE s.setrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        AND s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
      ORDER BY 1`,
  );
  if (r.rows.length > 0) {
    throw new GalatSetelanPeran(
      `Role database punya setelan per-role (${r.rows.map((x) => x.nama).join(", ")}); hapus dengan ` +
        "ALTER ROLE … RESET ALL (dan ALTER ROLE … IN DATABASE … RESET ALL) sebelum menjalankan aplikasi.",
    );
  }
}
