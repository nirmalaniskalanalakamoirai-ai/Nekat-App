// Picu job worker SEKALI (RT-02 opsi a): kirim job ke antrean pg-boss yang didaftarkan worker
// (apps/worker/src/worker.ts), alih-alih menunggu cron menit berikutnya. Worker yang sedang jalan yang
// mengerjakannya — jalur kode production tidak diubah, tidak ada jam yang disuntik.
import { PgBoss } from "pg-boss";
import { urlDbUji } from "./db.js";

/** Nama antrean (sama dengan ANTREAN_CUTOFF di apps/worker/src/worker.ts). */
export const ANTREAN = {
  cutoff: "slot-cutoff",
  /** J-01 sapu: tagihan DITERBITKAN lewat kedaluwarsa → antrean proses TTL (apps/worker/src/ttl/jobs.ts). */
  ttlSapu: "tagihan-ttl-sapu",
  /** J-19 pengirim outbox WA (apps/worker/src/wa/jobs.ts, policy `stately`). WA_MODE=log → pesan_wa LOG. */
  waKirim: "wa-kirim",
  /** Outbox picking → LocalInventory (apps/worker/src/worker.ts ANTREAN_INVENTORI). Diterima → paket (G12). */
  kirimPicking: "inventori-kirim-picking",
  /** J-08 daftar antar per slot (ANTREAN_PENGIRIMAN). */
  daftarAntar: "pengiriman-daftar-antar",
  /** T-052c: pesanan individu (COD terbit / lunas) → outbox picking (ANTREAN_PENGIRIMAN). */
  individuSiap: "pengiriman-individu-siap",
  /** T-069 J-04 batas terbit tagihan K-39 (apps/worker/src/terbit-otomatis/job.ts). */
  batasTerbit: "grup-batas-terbit",
} as const;

export async function picuJob(nama: (typeof ANTREAN)[keyof typeof ANTREAN]): Promise<void> {
  const url = urlDbUji();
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
    // null = policy antrean menolak job kedua karena sudah ada job MENUNGGU (mis. `stately` wa-kirim). Job yang
    // menunggu itu baru berjalan setelah data tes di-commit, jadi efeknya sama dengan job baru.
    await boss.send(nama, {});
  } finally {
    await boss.stop({ graceful: false });
  }
}
