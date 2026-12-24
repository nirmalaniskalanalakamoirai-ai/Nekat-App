// Fixture role database uji (T-056) — HANYA UNTUK TES, tidak ikut build (`*.test-util.ts`).
// Role adalah objek tingkat CLUSTER: nama diberi akhiran acak agar tes paralel/berulang tidak bentrok, dan
// dihapus lagi di akhir tes (`hapusPeranUji`, setelah semua database uji yang memakainya di-DROP).
import { randomBytes } from "node:crypto";
import pg from "pg";
import { buatDb, jalankanMigrasi, tutupDb } from "../koneksi.js";
import { siapkanPeran } from "../peran.js";

export interface PeranUji {
  readonly app: string;
  readonly migrator: string;
  readonly sandi: string;
  /** Skema antrean pg-boss milik role app (nama unik per database tidak perlu: skema per database). */
  readonly skemaAntrean: string;
}

export function buatPeranUji(): PeranUji {
  const akhiran = randomBytes(4).toString("hex");
  return {
    app: `nekat_app_uji_${akhiran}`,
    migrator: `nekat_migrator_uji_${akhiran}`,
    sandi: randomBytes(18).toString("base64url"),
    skemaAntrean: "pgboss",
  };
}

/** URL database yang sama dengan pengguna/sandi diganti. */
export function urlSebagai(urlDb: string, pengguna: string, sandi: string): string {
  const u = new URL(urlDb);
  u.username = pengguna;
  u.password = sandi;
  return u.toString();
}

/**
 * Siapkan role di database `urlDbAdmin` (koneksi superuser ke database uji), jalankan migrasi SEBAGAI
 * migrator, lalu siapkan ulang (idempoten; mencabut hak app atas `__drizzle_migrations`).
 */
export async function siapkanDbBerperan(
  urlDbAdmin: string,
  p: PeranUji,
): Promise<{ urlApp: string; urlMigrator: string }> {
  const database = decodeURIComponent(new URL(urlDbAdmin).pathname.slice(1));
  const opsi = {
    database,
    peranApp: p.app,
    peranMigrator: p.migrator,
    sandiApp: p.sandi,
    sandiMigrator: p.sandi,
    skemaAntrean: p.skemaAntrean,
  };
  const admin = new pg.Client({ connectionString: urlDbAdmin });
  await admin.connect();
  try {
    await siapkanPeran(admin, opsi);
    const urlMigrator = urlSebagai(urlDbAdmin, p.migrator, p.sandi);
    const mig = buatDb(urlMigrator);
    try {
      await jalankanMigrasi(mig);
    } finally {
      await tutupDb(mig);
    }
    await siapkanPeran(admin, opsi);
    return { urlApp: urlSebagai(urlDbAdmin, p.app, p.sandi), urlMigrator };
  } finally {
    await admin.end();
  }
}

/** Hapus role uji (panggil setelah SEMUA database uji yang memakainya di-DROP). */
export async function hapusPeranUji(urlAdmin: string, p: PeranUji): Promise<void> {
  const admin = new pg.Client({ connectionString: urlAdmin });
  await admin.connect();
  try {
    for (const r of [p.app, p.migrator]) {
      await admin.query(`DROP ROLE IF EXISTS ${pg.escapeIdentifier(r)}`);
    }
  } finally {
    await admin.end();
  }
}
