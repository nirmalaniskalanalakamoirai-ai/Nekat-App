// Job pembersihan data harian (T-072):
//   - AL-04: alamat terhapus yang melewati masa simpan teknis dihapus (tidak dirujuk) atau dianonimkan (dirujuk FK).
//   - W-06: penghitung gagal OTP per (nomor, IP) yang sudah lewat masa simpan teknis dihapus.
// Jadwal 03.41 WIB (jam sepi; menit sengaja bukan :00), `tz: Asia/Jakarta`, `missed: once`. Idempoten: baris yang
// sudah dihapus/dianonimkan tidak diproses lagi; worker ganda aman (antrean singleton + SKIP LOCKED di repo).
// Log hanya hitungan (tanpa PII).
import {
  BATCH_PEMBERSIHAN,
  RETENSI_OTP_GAGAL_IP_HARI,
  type HasilPembersihanAlamat,
  type RepoPembersihan,
} from "@nekat/db";
import { tanggalWibDari } from "@nekat/domain";
import type { PgBoss } from "pg-boss";

export const ANTREAN_PEMBERSIHAN = "pembersihan-harian";
export const CRON_PEMBERSIHAN = "41 3 * * *";
export const TZ_WIB = "Asia/Jakarta";
export const OPSI_ANTREAN_PEMBERSIHAN = {
  policy: "singleton",
  retryLimit: 3,
  retryDelay: 300,
  expireInSeconds: 1_800,
} as const;
/** Batch maksimal per run (teknis): sisa diteruskan run berikutnya, agar satu run tidak berjalan tanpa batas. */
export const MAKS_BATCH_PER_RUN = 200;

export interface HasilPembersihan extends HasilPembersihanAlamat {
  readonly batch: number;
  readonly otpGagalIpDihapus: number;
  /** true = masih ada sisa (batas batch per run tercapai). */
  readonly bersisa: boolean;
}

/** Tanggal WIB (YYYY-MM-DD) `hari` hari sebelum `sekarang`. */
export function tanggalWibMundur(sekarang: Date, hari: number): string {
  return tanggalWibDari(new Date(sekarang.getTime() - hari * 86_400_000));
}

export async function jalankanPembersihan(d: {
  readonly repo: RepoPembersihan;
  readonly jam?: () => Date;
  readonly batas?: number;
  readonly maksBatch?: number;
}): Promise<HasilPembersihan> {
  const sekarang = (d.jam ?? (() => new Date()))();
  const batas = d.batas ?? BATCH_PEMBERSIHAN;
  const maksBatch = d.maksBatch ?? MAKS_BATCH_PER_RUN;
  let dihapus = 0;
  let dianonimkan = 0;
  let batch = 0;
  let bersisa = false;
  for (;;) {
    if (batch >= maksBatch) {
      bersisa = true;
      break;
    }
    const h = await d.repo.bersihkanAlamatBatch(sekarang, batas);
    batch++;
    dihapus += h.dihapus;
    dianonimkan += h.dianonimkan;
    if (h.dihapus + h.dianonimkan < batas) break;
  }
  const otpGagalIpDihapus = await d.repo.bersihkanOtpGagalIp(
    tanggalWibMundur(sekarang, RETENSI_OTP_GAGAL_IP_HARI),
  );
  return { dihapus, dianonimkan, batch, otpGagalIpDihapus, bersisa };
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export async function daftarkanJobPembersihan(
  boss: BossJob,
  kerja: () => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_PEMBERSIHAN)) === null) {
    await boss.createQueue(ANTREAN_PEMBERSIHAN, OPSI_ANTREAN_PEMBERSIHAN);
  }
  await boss.schedule(ANTREAN_PEMBERSIHAN, CRON_PEMBERSIHAN, null, { tz: TZ_WIB, missed: "once" });
  await boss.work(ANTREAN_PEMBERSIHAN, async () => {
    await kerja();
  });
}
