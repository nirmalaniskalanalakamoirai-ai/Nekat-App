// T-033a R2 (audit): koneksi diputus server saat transaksi aktif → galat sampai ke pemanggil, BUKAN
// uncaughtException (proses worker tidak jatuh), pool tetap bisa dipakai. Jalan bila DATABASE_URL_TEST diisi.
import { describe, expect, it } from "vitest";
import { buatDb, tutupDb } from "./koneksi.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("koneksi diputus saat transaksi aktif", () => {
  it("pg_terminate_backend saat transaksi aktif", async () => {
    const db = buatDb(URL_ADMIN ?? "");
    const admin = buatDb(URL_ADMIN ?? "");
    let tertangkap: unknown = null;
    const tidak: unknown[] = [];
    const h = (e: unknown) => tidak.push(e);
    process.on("uncaughtException", h);
    process.on("unhandledRejection", h);
    try {
      await db
        .transaction(async (tx) => {
          const r = await tx.execute<{ pid: number }>("SELECT pg_backend_pid() AS pid");
          const pid = r.rows[0]?.pid;
          await admin.$client.query("SELECT pg_terminate_backend($1)", [pid]);
          await tx.execute("SELECT 1");
        })
        .catch((e: unknown) => {
          tertangkap = e;
        });
      await new Promise((r) => setTimeout(r, 300));
      // pool tetap dapat dipakai
      const ok = await db.$client.query("SELECT 1 AS v");
      expect(ok.rows[0]).toEqual({ v: 1 });
    } finally {
      process.off("uncaughtException", h);
      process.off("unhandledRejection", h);
      await tutupDb(db);
      await tutupDb(admin);
    }
    expect(tertangkap).not.toBeNull();
    expect(tidak).toEqual([]);
  });
});
