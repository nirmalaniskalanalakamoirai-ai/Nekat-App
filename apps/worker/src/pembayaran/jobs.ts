// Job pembayaran worker (T-030; docs/spec/T-010-notifikasi-job.md J-12, J-13; pembayaran.md §6.4, §7):
//   - `pembayaran-cek-status` (J-13): `cek:{pembayaran_id}` = GET + W5 + §6.2 lewat LayananKonfirmasi.cek,
//     antrean `stately` + singletonKey (1 antre + 1 aktif per pembayaran), retry 6× backoff mulai 30 dtk.
//   - `pembayaran-cek-sapu`: tiap menit memindahkan permintaan durable dari API (outbox CEK_PEMBAYARAN) ke
//     antrean J-13. API tidak memegang pg-boss; outbox di-commit sebelum respons webhook dikirim (W5b).
//   - `pembayaran-rekonsiliasi` (J-12): harian 03.17 WIB (N-09 DEFAULT), `tz: Asia/Jakarta`, `missed: once`.
import type { PgBoss } from "pg-boss";
import type { RepoJobPembayaran } from "@nekat/db";
import { ANGGARAN_REKON_DETIK, MAKS_BATAL_YATIM_REKON } from "./rekonsiliasi.js";

export const ANTREAN_PEMBAYARAN = {
  cek: "pembayaran-cek-status",
  sapuCek: "pembayaran-cek-sapu",
  rekonsiliasi: "pembayaran-rekonsiliasi",
} as const;

/** Jadwal J-12 (WIB). DEFAULT N-09; menit sengaja bukan :00. */
export const CRON_REKONSILIASI = "17 3 * * *";
export const TZ_WIB = "Asia/Jakarta";

/** Opsi antrean J-13 (T-010 §4.2: 60 dtk · 6×, backoff 30 dtk). */
export const OPSI_ANTREAN_CEK = {
  policy: "stately",
  retryLimit: 6,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 600,
  expireInSeconds: 60,
} as const;

/**
 * Opsi antrean J-12. expireInSeconds = anggaran pemeriksaan kandidat (laju × anggaran ≤ maks kandidat)
 * + tagihan yatim pada laju minimum 1/dtk + cadangan 15 menit, sehingga run panjang tidak di-expire
 * pg-boss di tengah jalan. Lease job_run (10 menit) diperpanjang tiap menit oleh run yang hidup.
 */
export const OPSI_ANTREAN_REKON = {
  policy: "singleton",
  retryLimit: 3,
  retryDelay: 300,
  expireInSeconds: ANGGARAN_REKON_DETIK + MAKS_BATAL_YATIM_REKON + 900,
} as const;

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function idPembayaranDariData(data: unknown): string | null {
  if (data === null || typeof data !== "object") return null;
  const id = (data as Record<string, unknown>)["pembayaranId"];
  return typeof id === "string" && POLA_UUID.test(id.toLowerCase()) ? id.toLowerCase() : null;
}

/** singletonKey J-13 = `cek:{pembayaran_id}` (T-010 §4.2). */
export const kunciSingletonCek = (pembayaranId: string) => `cek:${pembayaranId}`;

type BossKirim = Pick<PgBoss, "send">;

/** Kirim job J-13. `null` dari pg-boss = sudah ada yang antre untuk kunci itu (stately) → aman. */
export function pengirimCek(boss: BossKirim): (pembayaranId: string) => Promise<void> {
  return async (pembayaranId) => {
    await boss.send(
      ANTREAN_PEMBAYARAN.cek,
      { pembayaranId },
      { singletonKey: kunciSingletonCek(pembayaranId) },
    );
  };
}

export interface HasilSapuCek {
  readonly dikirim: number;
  readonly rusak: number;
}

/**
 * Sapu outbox CEK_PEMBAYARAN → antrean J-13. Baris ditandai TERKIRIM hanya SETELAH `send` berhasil (pg-boss
 * menyimpan job di Postgres → durable). Worker mati di tengah → lease habis → disapu lagi (job cek idempoten).
 */
export async function sapuCek(d: {
  readonly repo: Pick<RepoJobPembayaran, "klaimOutbox" | "selesaiOutbox">;
  readonly kirim: (pembayaranId: string) => Promise<void>;
  readonly jam?: () => Date;
  readonly batas?: number;
}): Promise<HasilSapuCek> {
  const jam = d.jam ?? (() => new Date());
  const klaim = await d.repo.klaimOutbox("CEK_PEMBAYARAN", d.batas ?? 100, jam(), 120_000);
  let dikirim = 0;
  let rusak = 0;
  for (const k of klaim) {
    const id = idPembayaranDariData(k.payload);
    if (id === null) {
      rusak++;
      await d.repo.selesaiOutbox(k, "GAGAL", jam(), "PAYLOAD_RUSAK");
      continue;
    }
    await d.kirim(id);
    await d.repo.selesaiOutbox(k, "TERKIRIM", jam());
    dikirim++;
  }
  return { dikirim, rusak };
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export interface JobPembayaran {
  readonly cek: (pembayaranId: string) => Promise<unknown>;
  readonly sapuCek: () => Promise<unknown>;
  readonly rekonsiliasi: (data: unknown) => Promise<unknown>;
}

export async function daftarkanJobPembayaran(boss: BossJob, job: JobPembayaran): Promise<void> {
  const siapkanAntrean = async (nama: string, opsi: Parameters<PgBoss["createQueue"]>[1]) => {
    if ((await boss.getQueue(nama)) === null) await boss.createQueue(nama, opsi);
  };

  await siapkanAntrean(ANTREAN_PEMBAYARAN.cek, OPSI_ANTREAN_CEK);
  await boss.work<{ pembayaranId?: unknown }>(ANTREAN_PEMBAYARAN.cek, async (jobs) => {
    for (const j of jobs) {
      const id = idPembayaranDariData(j.data);
      // Data rusak = bukan galat sementara: selesai tanpa retry.
      if (id !== null) await job.cek(id);
    }
  });

  await siapkanAntrean(ANTREAN_PEMBAYARAN.sapuCek, { policy: "singleton" });
  // Per menit: bawaan `missed: skip` (run berikutnya menyapu semuanya).
  await boss.schedule(ANTREAN_PEMBAYARAN.sapuCek, "* * * * *");
  await boss.work(ANTREAN_PEMBAYARAN.sapuCek, async () => {
    await job.sapuCek();
  });

  await siapkanAntrean(ANTREAN_PEMBAYARAN.rekonsiliasi, OPSI_ANTREAN_REKON);
  // WAJIB tz WIB + missed once (T-010 §4.1, NG-18): worker mati saat 03.17 → satu run saat hidup lagi.
  await boss.schedule(ANTREAN_PEMBAYARAN.rekonsiliasi, CRON_REKONSILIASI, null, {
    tz: TZ_WIB,
    missed: "once",
  });
  await boss.work<unknown>(ANTREAN_PEMBAYARAN.rekonsiliasi, async (jobs) => {
    for (const j of jobs) await job.rekonsiliasi(j.data);
  });
}
