// T-078a (spec §5.1 butir 10, CB-7): job harian drift config/lokasi.json ↔ DB.
//   - Jadwal 05.21 WIB (teknis, menit sengaja bukan :00; sebelum cek timpaan 05.43 dan laporan 06.07), `tz:
//     Asia/Jakarta`, `missed: once`.
//   - Menjalankan rencana sinkron KERING (fungsi murni `rencanakanSinkronLokasi` atas status DB, tanpa kunci & tanpa
//     menulis). Selisih ≠ 0 (langkah atau konflik) → SATU alert `LOKASI_BELUM_DISINKRON` per hari WIB berisi
//     hitungan langkah per jenis/aksi — TANPA koordinat, nama, atau PII. Tidak pernah menyinkron sendiri: operator
//     menjalankan `cli.js sinkron-lokasi` (Z-03 tetap berlaku).
import type { RencanaSinkronLokasi } from "@nekat/db";
import { tanggalWibDari, type PencatatAlert } from "@nekat/domain";
import type { PgBoss } from "pg-boss";

export const ANTREAN_DRIFT_LOKASI = "lokasi-belum-disinkron";
/** 05.21 WIB setiap hari (teknis, bukan angka bisnis). */
export const CRON_DRIFT_LOKASI = "21 5 * * *";
export const TZ_WIB = "Asia/Jakarta";
export const OPSI_ANTREAN_DRIFT_LOKASI = {
  policy: "singleton",
  retryLimit: 3,
  retryDelay: 60,
  expireInSeconds: 300,
} as const;

export interface HasilDriftLokasi {
  readonly tanggal: string;
  readonly langkah: number;
  readonly konflik: number;
  readonly alertBaru: boolean;
}

/** Hitungan langkah per `jenis:aksi` (mis. `zona:UBAH`), urut kunci. */
export function hitungLangkahDrift(r: RencanaSinkronLokasi): Record<string, number> {
  const hitung: Record<string, number> = {};
  for (const l of r.langkah) {
    const k = `${l.jenis}:${l.aksi}`;
    hitung[k] = (hitung[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(hitung).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export async function jalankanCekDriftLokasi(d: {
  /** Rencana kering config ↔ DB (null = config tidak ada → tidak ada yang dibandingkan). */
  readonly rencana: () => Promise<RencanaSinkronLokasi | null>;
  readonly alert: PencatatAlert;
  readonly jam?: () => Date;
}): Promise<HasilDriftLokasi> {
  const tanggal = tanggalWibDari((d.jam ?? (() => new Date()))());
  const r = await d.rencana();
  if (r === null || (r.langkah.length === 0 && r.konflik.length === 0)) {
    return { tanggal, langkah: 0, konflik: 0, alertBaru: false };
  }
  const per = hitungLangkahDrift(r);
  const alertBaru = await d.alert({
    kode: "LOKASI_BELUM_DISINKRON",
    refJenis: "lokasi",
    ref: tanggal,
    jendela: tanggal,
    data: {
      langkah: r.langkah.length,
      konflik: r.konflik.length,
      konflikPemakaian: r.konflikPemakaian.length,
      ...Object.fromEntries(Object.entries(per).map(([k, v]) => [`langkah_${k}`, v])),
    },
  });
  return { tanggal, langkah: r.langkah.length, konflik: r.konflik.length, alertBaru };
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export async function daftarkanJobDriftLokasi(
  boss: BossJob,
  kerja: () => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_DRIFT_LOKASI)) === null) {
    await boss.createQueue(ANTREAN_DRIFT_LOKASI, OPSI_ANTREAN_DRIFT_LOKASI);
  }
  await boss.schedule(ANTREAN_DRIFT_LOKASI, CRON_DRIFT_LOKASI, null, {
    tz: TZ_WIB,
    missed: "once",
  });
  await boss.work(ANTREAN_DRIFT_LOKASI, async (jobs) => {
    if (jobs.length > 0) await kerja();
  });
}
