// Picu job worker SEKALI (RT-02 opsi a): kirim job ke antrean pg-boss yang didaftarkan worker
// (apps/worker/src/worker.ts), alih-alih menunggu cron menit berikutnya. Worker yang sedang jalan yang
// mengerjakannya — jalur kode production tidak diubah, tidak ada jam yang disuntik.
import { PgBoss } from "pg-boss";

/** Nama antrean (sama dengan ANTREAN_CUTOFF di apps/worker/src/worker.ts). */
export const ANTREAN = {
  cutoff: "slot-cutoff",
  /** J-01 sapu: tagihan DITERBITKAN lewat kedaluwarsa → antrean proses TTL (apps/worker/src/ttl/jobs.ts). */
  ttlSapu: "tagihan-ttl-sapu",
} as const;

export async function picuJob(nama: (typeof ANTREAN)[keyof typeof ANTREAN]): Promise<void> {
  const url = process.env["E2E_DATABASE_URL"];
  if (!url) throw new Error("E2E_DATABASE_URL wajib diisi");
  // Klien kirim saja: tanpa supervisi/jadwal/migrasi (worker pemilik skema pg-boss).
  const boss = new PgBoss({
    connectionString: url,
    supervise: false,
    schedule: false,
    migrate: false,
    createSchema: false,
    application_name: "nekat-e2e-pemicu",
  });
  boss.on("error", () => undefined);
  await boss.start();
  try {
    const id = await boss.send(nama, {});
    if (id === null) throw new Error(`job ${nama} tidak masuk antrean`);
  } finally {
    await boss.stop({ graceful: false });
  }
}
