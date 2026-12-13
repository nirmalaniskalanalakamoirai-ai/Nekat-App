// Job WhatsApp (T-035; docs/spec/T-010-notifikasi-job.md §4.2):
//   - J-19 `wa-kirim`: pengirim outbox WA, tiap menit + dibangunkan penulis outbox. Policy `stately`.
//   - J-03 `grup-pengingat`: dua jadwal dengan `key` berbeda (TC-NJ-42): `sapu-5mnt` tiap 5 menit dan
//     `harian` 10.07 WIB (`tz: Asia/Jakarta`, `missed: once`; N-05/N-09 DEFAULT).
//   - J-02 `tagihan-pengingat`: sapuan tiap menit (bukan job per tagihan; kunci outbox per tagihan sudah
//     idempoten, dan penerbit tagihan tidak perlu menjadwalkan apa pun — SP-06).
import type { PgBoss } from "pg-boss";

export const ANTREAN_WA = {
  kirim: "wa-kirim",
  pengingatGrup: "grup-pengingat",
  pengingatBayar: "tagihan-pengingat",
} as const;

/** Jadwal J-03 (menit sengaja bukan :00, T-010 §4.1). */
export const JADWAL_PENGINGAT_GRUP = [
  { key: "sapu-5mnt", cron: "*/5 * * * *", data: { mode: "sapu" }, opsi: {} },
  {
    key: "harian",
    cron: "7 10 * * *",
    data: { mode: "harian" },
    opsi: { tz: "Asia/Jakarta", missed: "once" },
  },
] as const;

export function modePengingatDariData(data: unknown): "sapu" | "harian" {
  return data !== null &&
    typeof data === "object" &&
    (data as Record<string, unknown>)["mode"] === "harian"
    ? "harian"
    : "sapu";
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export interface JobWa {
  readonly kirim: () => Promise<unknown>;
  readonly pengingatGrup: (mode: "sapu" | "harian") => Promise<unknown>;
  readonly pengingatBayar: () => Promise<unknown>;
}

export async function daftarkanJobWa(boss: BossJob, job: JobWa): Promise<void> {
  if ((await boss.getQueue(ANTREAN_WA.kirim)) === null) {
    // stately: banyak pembangun digabung jadi satu job antre, satu pengirim aktif (T-010 §3.3 langkah 5).
    await boss.createQueue(ANTREAN_WA.kirim, { policy: "stately", expireInSeconds: 300 });
  }
  await boss.schedule(ANTREAN_WA.kirim, "* * * * *");
  await boss.work(ANTREAN_WA.kirim, async () => {
    await job.kirim();
  });

  if ((await boss.getQueue(ANTREAN_WA.pengingatGrup)) === null) {
    await boss.createQueue(ANTREAN_WA.pengingatGrup, {
      policy: "singleton",
      retryLimit: 2,
      expireInSeconds: 120,
    });
  }
  for (const j of JADWAL_PENGINGAT_GRUP) {
    await boss.schedule(ANTREAN_WA.pengingatGrup, j.cron, j.data, { key: j.key, ...j.opsi });
  }
  await boss.work(ANTREAN_WA.pengingatGrup, async (jobs: { data: unknown }[]) => {
    for (const x of jobs) await job.pengingatGrup(modePengingatDariData(x.data));
  });

  if ((await boss.getQueue(ANTREAN_WA.pengingatBayar)) === null) {
    await boss.createQueue(ANTREAN_WA.pengingatBayar, {
      policy: "singleton",
      retryLimit: 3,
      expireInSeconds: 30,
    });
  }
  await boss.schedule(ANTREAN_WA.pengingatBayar, "* * * * *");
  await boss.work(ANTREAN_WA.pengingatBayar, async () => {
    await job.pengingatBayar();
  });
}
