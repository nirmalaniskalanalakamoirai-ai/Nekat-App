// Job TTL tagihan J-01 (T-033a; docs/spec/T-010-notifikasi-job.md §4.2 J-01, docs/flow/pembayaran.md §7):
//   - `tagihan-ttl`: satu tagihan (`ttl:{invoice_id}`) = LayananTtl.proses. Antrean `stately` + singletonKey
//     (1 antre + 1 aktif per tagihan), retry 5× backoff mulai 30 dtk, batas waktu 120 dtk.
//   - `tagihan-ttl-sapu`: tiap menit, tagihan DITERBITKAN yang lewat `kedaluwarsa_pada + tenggang` → antrean
//     di atas (jalur cadangan; penjadwalan `startAfter` saat terbit menjadi tugas penerbit tagihan T-033).
//   - `cutoff-tertahan-alert`: tiap menit, alert CUTOFF_TERTAHAN sekali per grup per jendela.
import type { PgBoss } from "pg-boss";
import { kunciJobTtl } from "@nekat/domain";

export const ANTREAN_TTL = {
  proses: "tagihan-ttl",
  sapu: "tagihan-ttl-sapu",
  alertTertahan: "cutoff-tertahan-alert",
} as const;

/** T-010 §4.2: 120 dtk · 5×, backoff 30 dtk. */
export const OPSI_ANTREAN_TTL = {
  policy: "stately",
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 600,
  expireInSeconds: 120,
} as const;

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function idInvoiceDariData(data: unknown): string | null {
  if (data === null || typeof data !== "object") return null;
  const id = (data as Record<string, unknown>)["invoiceId"];
  return typeof id === "string" && POLA_UUID.test(id.toLowerCase()) ? id.toLowerCase() : null;
}

type BossKirim = Pick<PgBoss, "send">;

/** Kirim job J-01. `null` dari pg-boss = sudah ada yang antre untuk kunci itu (stately) → aman. */
export function pengirimTtl(boss: BossKirim): (invoiceId: string) => Promise<void> {
  return async (invoiceId) => {
    await boss.send(ANTREAN_TTL.proses, { invoiceId }, { singletonKey: kunciJobTtl(invoiceId) });
  };
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export interface JobTtl {
  /** `idJob` = id job pg-boss, ikut ke pemegang lease (R3). */
  readonly proses: (invoiceId: string, idJob?: string) => Promise<unknown>;
  readonly sapu: () => Promise<unknown>;
}

/** Didaftarkan hanya bila gateway pembayaran aktif (J-01 wajib GET ke gateway sebelum mengedaluwarsakan). */
export async function daftarkanJobTtl(boss: BossJob, job: JobTtl): Promise<void> {
  if ((await boss.getQueue(ANTREAN_TTL.proses)) === null) {
    await boss.createQueue(ANTREAN_TTL.proses, OPSI_ANTREAN_TTL);
  }
  await boss.work<{ invoiceId?: unknown }>(
    ANTREAN_TTL.proses,
    async (jobs: { id?: string; data: unknown }[]) => {
      for (const j of jobs) {
        const id = idInvoiceDariData(j.data);
        // Data rusak = bukan galat sementara: selesai tanpa retry.
        if (id !== null) await job.proses(id, j.id);
      }
    },
  );
  if ((await boss.getQueue(ANTREAN_TTL.sapu)) === null) {
    await boss.createQueue(ANTREAN_TTL.sapu, { policy: "singleton" });
  }
  await boss.schedule(ANTREAN_TTL.sapu, "* * * * *");
  await boss.work(ANTREAN_TTL.sapu, async () => {
    await job.sapu();
  });
}

/** Alert CUTOFF_TERTAHAN tiap menit (tidak butuh gateway; tetap jalan walau pembayaran nonaktif). */
export async function daftarkanJobAlertTertahan(
  boss: BossJob,
  kerja: () => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_TTL.alertTertahan)) === null) {
    await boss.createQueue(ANTREAN_TTL.alertTertahan, { policy: "singleton" });
  }
  await boss.schedule(ANTREAN_TTL.alertTertahan, "* * * * *");
  await boss.work(ANTREAN_TTL.alertTertahan, async () => {
    await kerja();
  });
}
