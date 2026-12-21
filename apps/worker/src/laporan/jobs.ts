// Job laporan harian owner J-16 (T-041; T-010 §4.2–§4.3, N-09, N-11):
//   - Jadwal 06.07 WIB (DEFAULT N-09; menit sengaja bukan :00), `tz: Asia/Jakarta`, `missed: once` (worker mati
//     saat 06.07 → satu run saat hidup lagi, TC-NJ-41). Server tetap UTC.
//   - Tanggal laporan = kemarin WIB; `data.tanggal` (YYYY-MM-DD) boleh untuk run manual/isi ulang.
//   - Idempoten per tanggal di repo (advisory lock + PK `laporan_harian`): run ganda → satu laporan, satu WA-30
//     per penerima. Prasyarat J-12 belum selesai → laporan tetap dibuat dengan tanda (TC-NJ-33), tidak menunggu.
import type { HasilBuatLaporan, RepoLaporanHarian } from "@nekat/db";
import { tanggalLaporanBawaan, tanggalWibDari, tanggalWibSah } from "@nekat/domain";
import type { PgBoss } from "pg-boss";

export const ANTREAN_LAPORAN = "laporan-harian";
/** J-16 06.07 WIB (DEFAULT N-09). */
export const CRON_LAPORAN = "7 6 * * *";
export const TZ_WIB = "Asia/Jakarta";
/** T-010 §4.2 J-16: 300 dtk · 3×. */
export const OPSI_ANTREAN_LAPORAN = {
  policy: "singleton",
  retryLimit: 3,
  retryDelay: 60,
  expireInSeconds: 300,
} as const;

/**
 * Tanggal dari data job (run manual) atau kemarin WIB. Data rusak → galat (tidak menebak tanggal). Tanggal
 * hari ini atau sesudahnya (WIB) ditolak: hari itu belum selesai, snapshot akan terkunci dengan data parsial.
 */
export function tanggalDariData(data: unknown, sekarang: Date): string {
  if (data === null || data === undefined) return tanggalLaporanBawaan(sekarang);
  if (typeof data !== "object") throw new RangeError("data job laporan tidak sah");
  const t = (data as Record<string, unknown>)["tanggal"];
  if (t === undefined) return tanggalLaporanBawaan(sekarang);
  if (!tanggalWibSah(t)) throw new RangeError("tanggal job laporan tidak sah");
  if (t >= tanggalWibDari(sekarang)) {
    throw new RangeError("tanggal job laporan harus sebelum hari ini (WIB)");
  }
  return t;
}

/** Peristiwa log: hanya kode, tanggal & jumlah (tanpa nominal/PII). */
export interface PeristiwaLaporan {
  readonly kode: "LAPORAN_DIBUAT" | "LAPORAN_SUDAH_ADA" | "LAPORAN_TANPA_PENERIMA";
  readonly tanggal: string;
  readonly penerima: number;
  readonly konfigurasiTidakSah?: true;
}

export async function jalankanLaporanHarian(d: {
  readonly repo: RepoLaporanHarian;
  readonly data?: unknown;
  readonly jam?: () => Date;
  readonly catat?: (p: PeristiwaLaporan) => void;
}): Promise<HasilBuatLaporan> {
  const jam = d.jam ?? (() => new Date());
  const sekarang = jam();
  const tanggal = tanggalDariData(d.data, sekarang);
  const h = await d.repo.buatLaporan(tanggal, sekarang);
  const catat = d.catat ?? (() => undefined);
  if (!h.dibuat) {
    catat({ kode: "LAPORAN_SUDAH_ADA", tanggal, penerima: 0 });
  } else if (h.penerima === 0) {
    // NG-19: penerima kosong → hanya panel (+ alert operasional di pemanggil).
    catat({
      kode: "LAPORAN_TANPA_PENERIMA",
      tanggal,
      penerima: 0,
      ...(h.konfigurasiPenerimaTidakSah ? { konfigurasiTidakSah: true as const } : {}),
    });
  } else {
    catat({ kode: "LAPORAN_DIBUAT", tanggal, penerima: h.penerima });
  }
  return h;
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export async function daftarkanJobLaporan(
  boss: BossJob,
  kerja: (data: unknown) => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_LAPORAN)) === null) {
    await boss.createQueue(ANTREAN_LAPORAN, OPSI_ANTREAN_LAPORAN);
  }
  // WAJIB tz WIB + missed once (T-010 §4.1, NG-18).
  await boss.schedule(ANTREAN_LAPORAN, CRON_LAPORAN, null, { tz: TZ_WIB, missed: "once" });
  await boss.work<unknown>(ANTREAN_LAPORAN, async (jobs) => {
    for (const j of jobs) await kerja(j.data);
  });
}
