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
 * CATATAN: pool yang MASIH dipakai juga butuh listener `error` (lihat progress.md, usul setelah #43).
 */
export async function tutupDb(db: Db): Promise<void> {
  db.$client.on("error", () => undefined);
  await db.$client.end();
}
