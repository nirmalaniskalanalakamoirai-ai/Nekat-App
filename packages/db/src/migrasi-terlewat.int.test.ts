// T-039 putaran 1: migrasi yang terlewat (urutan merge salah) dilaporkan dengan galat jelas, bukan diam.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bacaJurnalMigrasi, buatDb, jalankanMigrasi, tutupDb, type Db } from "./koneksi.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("pagar migrasi terlewat (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_migrasi_${randomBytes(4).toString("hex")}`;

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
  });

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("semua tag tercatat → lolos (idempoten); catatan migrasi tengah hilang → galat menyebut tag", async () => {
    await jalankanMigrasi(db);
    await jalankanMigrasi(db);
    const entri = bacaJurnalMigrasi();
    const tengah = entri[entri.length - 2];
    if (!tengah) throw new Error("jurnal");
    // Simulasi: migrasi ber-`when` lebih kecil masuk SETELAH yang lebih baru diterapkan → drizzle melewatinya.
    await db.$client.query(`DELETE FROM "public"."__drizzle_migrations" WHERE created_at = $1`, [
      tengah.when,
    ]);
    await expect(jalankanMigrasi(db)).rejects.toThrow(new RegExp(`terlewat.*${tengah.tag}`));
  });
});
