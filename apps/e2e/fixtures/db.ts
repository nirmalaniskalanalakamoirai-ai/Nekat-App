// Koneksi DB fixture E2E (T-043). Hanya untuk SETUP data milik tes & verifikasi pasca-aksi (RT-03 lajur A:
// koneksi langsung dari runner ke DB uji sekali pakai; lajur B/staging menunggu endpoint seed bertoken).
// Tidak pernah dipakai untuk menggantikan aksi pengguna yang sedang diuji.
import pg from "pg";

let pool: pg.Pool | null = null;

/** Awalan nama database yang dibuat `pnpm e2e` (scripts/jalankan.js). */
export const AWALAN_DB_UJI = "nekat_e2e_";

/**
 * URL DB uji dari E2E_DATABASE_URL, dengan pagar: fixture menulis data (harga uji, saldo, zona), jadi DB
 * yang namanya tidak berawalan `nekat_e2e_` DITOLAK kecuali E2E_IZINKAN_DB_NON_UJI=1 diisi sengaja.
 */
export function urlDbUji(): string {
  const url = process.env["E2E_DATABASE_URL"];
  if (!url) throw new Error("E2E_DATABASE_URL wajib diisi (jalankan lewat `pnpm e2e`).");
  const nama = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!nama.startsWith(AWALAN_DB_UJI) && process.env["E2E_IZINKAN_DB_NON_UJI"] !== "1") {
    throw new Error(
      `E2E_DATABASE_URL menunjuk database "${nama}", bukan DB uji (${AWALAN_DB_UJI}*). Fixture E2E menulis ` +
        "data uji; isi E2E_IZINKAN_DB_NON_UJI=1 hanya bila DB itu memang sekali pakai.",
    );
  }
  return url;
}

export function db(): pg.Pool {
  if (pool) return pool;
  pool = new pg.Pool({ connectionString: urlDbUji(), max: 4 });
  return pool;
}

export type Baris = Record<string, unknown>;

export async function q(sql: string, params: unknown[] = []): Promise<Baris[]> {
  return (await db().query<Baris>(sql, params)).rows;
}

/** Nilai kolom pertama baris pertama sebagai string (mis. `RETURNING id`). */
export async function satu(sql: string, params: unknown[] = []): Promise<string> {
  const r = (await db().query<Baris>(sql, params)).rows[0];
  if (!r) throw new Error(`query tanpa baris: ${sql.slice(0, 80)}`);
  return String(Object.values(r)[0]);
}

export async function angka(sql: string, params: unknown[] = []): Promise<number> {
  return Number(await satu(sql, params));
}

export async function transaksi<T>(f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query("BEGIN");
    const hasil = await f(c);
    await c.query("COMMIT");
    return hasil;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

export async function tutupDb(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}
