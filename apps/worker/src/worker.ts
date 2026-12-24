import type { Db } from "@nekat/db";
import { PgBoss } from "pg-boss";
import type { KonfigurasiWorker } from "./config.js";

/**
 * Membuat instans pg-boss TANPA menyambung ke database (koneksi baru dibuka saat `start()`).
 * Pendaftaran job (cut-off, picking, laporan, outbox WA/Gudang) menyusul di task masing-masing
 * (ADR-0001 §3.3).
 */
export function buatWorker(
  konfigurasi: Pick<KonfigurasiWorker, "databaseUrl">,
  opsi: { readonly buatSkema?: boolean } = {},
): PgBoss {
  return new PgBoss({
    connectionString: konfigurasi.databaseUrl,
    application_name: "nekat-worker",
    // T-056: `CREATE SCHEMA IF NOT EXISTS` butuh hak CREATE di database walau skemanya sudah ada. Role
    // aplikasi `nekat_app` tidak punya hak itu; skema `pgboss` miliknya dibuat `cli.js siapkan-peran`.
    createSchema: opsi.buatSkema ?? true,
  });
}

/** Nama skema bawaan pg-boss. */
export const SKEMA_PGBOSS = "pgboss";

/**
 * T-056: pg-boss perlu membuat skemanya sendiri? false bila skema sudah ada (mis. disiapkan
 * `cli.js siapkan-peran` untuk role `nekat_app`), true bila belum (dev lokal: satu role pemilik).
 */
export async function perluBuatSkemaPgBoss(db: Db): Promise<boolean> {
  const r = await db.$client.query<{ ada: boolean }>(
    `SELECT to_regnamespace($1) IS NOT NULL AS ada`,
    [SKEMA_PGBOSS],
  );
  return r.rows[0]?.ada !== true;
}

/** Nama antrean pg-boss job inventori (T-019). */
export const ANTREAN_INVENTORI = {
  sinkron: "inventori-sinkron",
  kirimPicking: "inventori-kirim-picking",
} as const;

/**
 * Cron dari `INVENTORY_INTERVAL_SINKRON_MENIT` (1–1440). < 60 → tiap N menit; ≥ 60 → tiap
 * floor(N/60) jam (pembulatan ke bawah = lebih sering, lebih aman untuk umur data P-10).
 */
export function cronSinkron(intervalMenit: number): string {
  if (!Number.isInteger(intervalMenit) || intervalMenit < 1) {
    throw new RangeError("interval sinkron harus bilangan bulat >= 1");
  }
  if (intervalMenit < 60) return intervalMenit === 1 ? "* * * * *" : `*/${intervalMenit} * * * *`;
  const jam = Math.floor(intervalMenit / 60);
  return jam >= 24 ? "0 0 * * *" : `0 */${jam} * * *`;
}

export interface JobInventori {
  /** null = mode `local` (tidak ada yang disinkron). */
  readonly sinkron: (() => Promise<unknown>) | null;
  readonly kirimPicking: () => Promise<unknown>;
  readonly intervalSinkronMenit: number;
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

/**
 * Mendaftarkan job inventori. Antrean `singleton`: satu putaran aktif sekaligus walau worker lebih
 * dari satu (sinkron & kirim picking tidak berjalan ganda).
 */
export async function daftarkanJobInventori(boss: BossJob, job: JobInventori): Promise<void> {
  const siapkan = async (nama: string, cron: string, kerja: () => Promise<unknown>) => {
    if ((await boss.getQueue(nama)) === null) await boss.createQueue(nama, { policy: "singleton" });
    await boss.schedule(nama, cron);
    await boss.work(nama, async () => {
      await kerja();
    });
  };
  if (job.sinkron) {
    await siapkan(ANTREAN_INVENTORI.sinkron, cronSinkron(job.intervalSinkronMenit), job.sinkron);
  }
  // Tiap menit; jadwal kirim ulang per entri diatur kolom `outbox.kirim_setelah`.
  await siapkan(ANTREAN_INVENTORI.kirimPicking, "* * * * *", job.kirimPicking);
}

/** Antrean jalan keluar grup DITAHAN (T-039): G7 lepas tahanan & J-10 batas tahan F-13. */
export const ANTREAN_TAHANAN = {
  lepasTahan: "grup-lepas-tahan",
  batasTahan: "grup-ditahan-batas",
} as const;

/** Keduanya tiap menit, antrean `singleton`; efek ganda dicegah status grup + kunci unik ledger. */
export async function daftarkanJobTahanan(
  boss: BossJob,
  job: { readonly lepasTahan: () => Promise<unknown>; readonly batasTahan: () => Promise<unknown> },
): Promise<void> {
  for (const [nama, kerja] of [
    [ANTREAN_TAHANAN.lepasTahan, job.lepasTahan],
    [ANTREAN_TAHANAN.batasTahan, job.batasTahan],
  ] as const) {
    if ((await boss.getQueue(nama)) === null) await boss.createQueue(nama, { policy: "singleton" });
    await boss.schedule(nama, "* * * * *");
    await boss.work(nama, async () => {
      await kerja();
    });
  }
}

/** Antrean pasca cut-off T-040: J-08 daftar antar & alert PICKING_BELUM_TERKIRIM (J-06 tambahan). */
export const ANTREAN_PENGIRIMAN = {
  daftarAntar: "pengiriman-daftar-antar",
  alertPicking: "pengiriman-alert-picking",
  /** T-052c: pesanan individu (COD terbit / Xendit lunas) → outbox picking. */
  individuSiap: "pengiriman-individu-siap",
} as const;

/**
 * Tiap menit, antrean `singleton`; daftar antar idempoten per himpunan paket, alert sekali per jam per grup,
 * pesanan individu siap idempoten per kunci outbox `picking:{invoice}:v1` (T-052c).
 */
export async function daftarkanJobPengiriman(
  boss: BossJob,
  job: {
    readonly daftarAntar: () => Promise<unknown>;
    readonly alertPicking: () => Promise<unknown>;
    readonly individuSiap: () => Promise<unknown>;
  },
): Promise<void> {
  for (const [nama, kerja] of [
    [ANTREAN_PENGIRIMAN.individuSiap, job.individuSiap],
    [ANTREAN_PENGIRIMAN.daftarAntar, job.daftarAntar],
    [ANTREAN_PENGIRIMAN.alertPicking, job.alertPicking],
  ] as const) {
    if ((await boss.getQueue(nama)) === null) await boss.createQueue(nama, { policy: "singleton" });
    await boss.schedule(nama, "* * * * *");
    await boss.work(nama, async () => {
      await kerja();
    });
  }
}

/** Antrean job cut-off J-05 (T-023, T-010 §4.2). */
export const ANTREAN_CUTOFF = "slot-cutoff";

/**
 * J-05 tiap menit, antrean `singleton` (satu putaran aktif per antrean). Worker lebih dari satu tetap
 * aman: lease `job_run(cutoff:{slot_id})` + status grup sebagai checkpoint + kunci unik ledger/outbox.
 */
export async function daftarkanJobCutoff(
  boss: BossJob,
  kerja: () => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_CUTOFF)) === null) {
    await boss.createQueue(ANTREAN_CUTOFF, { policy: "singleton" });
  }
  await boss.schedule(ANTREAN_CUTOFF, "* * * * *");
  await boss.work(ANTREAN_CUTOFF, async () => {
    await kerja();
  });
}
