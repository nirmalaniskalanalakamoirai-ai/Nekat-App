import { buatDb, OPSI_SESI_DB, tutupDb, type Db } from "@nekat/db";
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
    // aplikasi `nekat_app` tidak punya hak itu; skema `pgboss` (milik nekat_migrator) dibuat
    // `cli.js siapkan-peran` dan tabelnya dipasang `cli-antrean.js migrasi` sebagai migrator.
    createSchema: opsi.buatSkema ?? true,
    ...OPSI_KONEKSI_PGBOSS,
  });
}

/** Nama skema bawaan pg-boss. */
export const SKEMA_PGBOSS = "pgboss";

/**
 * T-056 (audit B1): search_path sesi pg-boss dipaksa sama dengan koneksi aplikasi (`OPSI_SESI_DB`). pg-boss
 * meneruskan seluruh konfigurasi ke `pg.Pool`, jadi `options` sampai ke parameter startup.
 */
const OPSI_KONEKSI_PGBOSS = { options: OPSI_SESI_DB } as Record<string, unknown>;

/**
 * T-056: pg-boss perlu membuat skemanya sendiri? false bila skema sudah ada (disiapkan
 * `cli.js siapkan-peran`), true bila belum (dev lokal: satu role pemilik).
 */
export async function perluBuatSkemaPgBoss(db: Db): Promise<boolean> {
  const r = await db.$client.query<{ ada: boolean }>(
    `SELECT to_regnamespace($1) IS NOT NULL AS ada`,
    [SKEMA_PGBOSS],
  );
  return r.rows[0]?.ada !== true;
}

/**
 * T-056: pasang / migrasikan tabel pg-boss sebagai role PEMILIK (nekat_migrator) — langkah deploy, setelah
 * `cli.js migrasi`. Worker (nekat_app) lalu hanya memakai tabel itu (DML). Menunggu indeks async pg-boss
 * (tabel `bam`) selesai agar DDL tidak tertinggal untuk dijalankan worker tanpa hak DDL.
 */
export async function pasangSkemaAntrean(
  databaseUrl: string,
  opsi: { readonly tungguMs?: number; readonly tidur?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const db = buatDb(databaseUrl);
  const boss = new PgBoss({
    connectionString: databaseUrl,
    application_name: "nekat-antrean-migrasi",
    createSchema: await perluBuatSkemaPgBoss(db),
    schedule: false,
    ...OPSI_KONEKSI_PGBOSS,
  });
  boss.on("error", (galat: Error) => {
    console.error(`[antrean] ${galat.name}: ${galat.message}`);
  });
  const tidur = opsi.tidur ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  try {
    await boss.start();
    const batas = Date.now() + (opsi.tungguMs ?? 600_000);
    for (;;) {
      const r = await db.$client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${SKEMA_PGBOSS}.bam WHERE status IN ('pending', 'in_progress')`,
      );
      if ((r.rows[0]?.n ?? 0) === 0) break;
      if (Date.now() > batas) throw new Error("indeks async pg-boss (bam) belum selesai");
      await tidur(1_000);
    }
  } finally {
    await boss.stop({ graceful: false });
    await tutupDb(db);
  }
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

/** Antrean J-04 batas terbit tagihan / terbit otomatis (T-069, T-010 §4.2). */
export const ANTREAN_TERBIT_OTOMATIS = "grup-batas-terbit";

/**
 * J-04 tiap menit, antrean `singleton` (satu sapuan aktif). Per grup: lease `job_run(terbit-otomatis:{grup})` +
 * kunci grup FOR UPDATE; efek ganda dicegah status grup + kunci unik outbox/tagihan.
 */
export async function daftarkanJobTerbitOtomatis(
  boss: BossJob,
  kerja: () => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_TERBIT_OTOMATIS)) === null) {
    await boss.createQueue(ANTREAN_TERBIT_OTOMATIS, { policy: "singleton" });
  }
  await boss.schedule(ANTREAN_TERBIT_OTOMATIS, "* * * * *");
  await boss.work(ANTREAN_TERBIT_OTOMATIS, async () => {
    await kerja();
  });
}
