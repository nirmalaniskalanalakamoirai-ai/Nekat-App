// Job harian timpaan modal di bawah modal Gudang (T-059, audit T-046 #7):
//   - Jadwal 05.43 WIB (teknis, menit sengaja bukan :00; sebelum laporan harian 06.07), `tz: Asia/Jakarta`,
//     `missed: once`. Server tetap UTC.
//   - Membaca timpaan modal aktif (P-25) yang lebih rendah dari modal Gudang terkini. Ada → SATU alert admin
//     `TIMPAAN_DI_BAWAH_MODAL_GUDANG` per hari WIB (pola alert operasional: log_audit `ALERT_*` + log error),
//     berisi jumlah + daftar satuan_jual_id. TIDAK ADA perubahan otomatis: admin meninjau di panel harga
//     (flag `timpaanDiBawahModalGudang` per satuan) dan memutuskan sendiri (CLAUDE.md aturan 4).
//   - Data alert tanpa nominal/PII (hanya hitungan & ID).
import type { RepoTimpaanModal } from "@nekat/db";
import { tanggalWibDari, type PencatatAlert } from "@nekat/domain";
import type { PgBoss } from "pg-boss";

export const ANTREAN_CEK_TIMPAAN = "timpaan-di-bawah-modal";
/** 05.43 WIB setiap hari (teknis, bukan angka bisnis). */
export const CRON_CEK_TIMPAAN = "43 5 * * *";
export const TZ_WIB = "Asia/Jakarta";
export const OPSI_ANTREAN_CEK_TIMPAAN = {
  policy: "singleton",
  retryLimit: 3,
  retryDelay: 60,
  expireInSeconds: 300,
} as const;
/** ID yang dicantumkan di alert (sisanya cukup jumlahnya; daftar lengkap di panel harga). */
export const MAKS_ID_ALERT_TIMPAAN = 50;

export interface HasilCekTimpaan {
  readonly tanggal: string;
  readonly jumlah: number;
  /** true bila alert hari ini baru dicatat (bukan ulangan run kedua di hari yang sama). */
  readonly alertBaru: boolean;
}

export async function jalankanCekTimpaan(d: {
  readonly repo: RepoTimpaanModal;
  readonly alert: PencatatAlert;
  readonly jam?: () => Date;
}): Promise<HasilCekTimpaan> {
  const tanggal = tanggalWibDari((d.jam ?? (() => new Date()))());
  const h = await d.repo.timpaanDiBawahModalGudang(MAKS_ID_ALERT_TIMPAAN);
  if (h.jumlah === 0) return { tanggal, jumlah: 0, alertBaru: false };
  const alertBaru = await d.alert({
    kode: "TIMPAAN_DI_BAWAH_MODAL_GUDANG",
    refJenis: "timpaan",
    ref: tanggal,
    jendela: tanggal,
    data: {
      jumlah: h.jumlah,
      satuanJualIds: h.satuanJualIds.join(","),
      terpotong: h.jumlah > h.satuanJualIds.length,
    },
  });
  return { tanggal, jumlah: h.jumlah, alertBaru };
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export async function daftarkanJobCekTimpaan(
  boss: BossJob,
  kerja: () => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_CEK_TIMPAAN)) === null) {
    await boss.createQueue(ANTREAN_CEK_TIMPAAN, OPSI_ANTREAN_CEK_TIMPAAN);
  }
  await boss.schedule(ANTREAN_CEK_TIMPAAN, CRON_CEK_TIMPAAN, null, {
    tz: TZ_WIB,
    missed: "once",
  });
  await boss.work(ANTREAN_CEK_TIMPAAN, async (jobs) => {
    // Tanpa data masukan: beberapa job dalam satu batch cukup satu cek (hasilnya sama; alert dedup per hari).
    if (jobs.length > 0) await kerja();
  });
}
