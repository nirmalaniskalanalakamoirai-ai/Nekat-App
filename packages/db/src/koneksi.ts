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

export function buatDb(databaseUrl: string, opsi: OpsiDb = {}): Db {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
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

/** Jalankan semua migrasi yang belum diterapkan (hanya maju, ADR-0001). */
export async function jalankanMigrasi(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: FOLDER_MIGRASI, migrationsSchema: "public" });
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
