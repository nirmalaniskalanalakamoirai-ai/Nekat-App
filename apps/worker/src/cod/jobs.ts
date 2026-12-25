// Job evaluasi KPI COD mingguan J-11 (T-042; docs/flow/pembayaran.md §10.1, T-010 §4.2 J-11, N-09):
//   - Jadwal Senin 02.17 WIB (`17 2 * * 1`, DEFAULT N-09; menit sengaja bukan :00), `tz: Asia/Jakarta`,
//     `missed: once`. Server tetap UTC.
//   - Minggu = Senin 00.00 – Minggu 23.59 WIB (K-52 DEFAULT); bawaan = minggu lalu. `data.minggu_mulai`
//     (Senin YYYY-MM-DD) untuk run manual; minggu yang belum tutup ditolak.
//   - Minggu terlewat (job mati) dievaluasi berurutan dari yang tertua (§10.1.5); minggu yang gagal menghentikan
//     minggu sesudahnya (hitungan berturut bergantung pada minggu sebelumnya).
//   - `job_run(kpi-cod:{YYYY-Www})`: lease + heartbeat per akun + cursor (akun terakhir) → run lanjutan meneruskan.
//     Efek ganda dicegah PK `kpi_cod_mingguan (akun, minggu)` di repo, bukan oleh lease.
//   - Versi KPI per minggu = `waktuPemilihanAmbangKpiCod` (CD-02 DIPUTUSKAN 24 Des 2026 sementara: versi berlaku di awal minggu itu = versi baru mulai minggu berikutnya).
//     Tidak ada versi sah → minggu itu tidak menilai siapa pun (gagal tertutup: tidak ada yang naik/dicabut)
//     + alert P1 `KPI_COD_TANPA_AMBANG`, lalu SELESAI agar minggu berikutnya tidak terhambat selamanya.
//   - Akun yang galat → akun lain tetap diproses; minggu ditandai GAGAL (cursor di-reset) + alert
//     `KPI_COD_GAGAL`; retry/run berikutnya mengulang minggu itu (akun yang sudah = no-op).
//   - Log & alert hanya kode, minggu, id akun, dan hitungan (tanpa PII/nominal).
import type { AmbangCodTersimpan, RepoKpiCod, StatusJobKpiCod } from "@nekat/db";
import {
  galatAmbangKpiCod,
  geserMinggu,
  jamWibAlert,
  labelMingguIso,
  mingguEvaluasiBawaan,
  mingguMulaiSah,
  mingguSudahTutup,
  type PencatatAlert,
} from "@nekat/domain";
import type { PgBoss } from "pg-boss";

export const ANTREAN_KPI_COD = "cod-evaluasi-mingguan";
/** J-11 Senin 02.17 WIB (DEFAULT N-09). */
export const CRON_KPI_COD = "17 2 * * 1";
export const TZ_WIB = "Asia/Jakarta";
/**
 * T-010 §4.2 J-11: lease 10 mnt · 3×. Batas pg-boss lebih panjang dari lease `job_run`: run yang lama tetap
 * memegang lease lewat heartbeat per akun; retry yang datang selagi lease dipegang langsung berhenti.
 */
export const OPSI_ANTREAN_KPI_COD = {
  policy: "singleton",
  retryLimit: 3,
  retryDelay: 300,
  expireInSeconds: 1_800,
} as const;
/** Lease `job_run` (T-010 §4.2 J-11: 10 menit), diperpanjang setiap akun selesai. */
export const LEASE_KPI_COD_MS = 10 * 60_000;
/** Akun per halaman kandidat (teknis, bukan angka bisnis). */
export const BATAS_HALAMAN_KPI_COD = 200;
/** Minggu susulan maksimal per run (teknis): sisanya diteruskan run berikutnya, tetap berurutan. */
export const MAKS_MINGGU_SUSULAN = 26;

/**
 * Minggu target dari data job (run manual) atau minggu lalu. Data rusak → galat (tidak menebak). Minggu yang
 * belum tutup penuh ditolak: KPI minggu berjalan belum lengkap dan hasilnya akan terkunci (PK).
 */
export function mingguDariData(data: unknown, sekarang: Date): string {
  if (data === null || data === undefined) return mingguEvaluasiBawaan(sekarang);
  if (typeof data !== "object") throw new RangeError("data job KPI COD tidak sah");
  const m = (data as Record<string, unknown>)["minggu_mulai"];
  if (m === undefined) return mingguEvaluasiBawaan(sekarang);
  if (!mingguMulaiSah(m))
    throw new RangeError("minggu_mulai job KPI COD harus hari Senin (YYYY-MM-DD)");
  if (!mingguSudahTutup(m, sekarang)) {
    throw new RangeError("minggu_mulai job KPI COD belum tutup (WIB)");
  }
  return m;
}

/**
 * Daftar minggu yang dievaluasi run ini, tertua dulu (§10.1.5): mulai minggu setelah SELESAI terakhir
 * (atau minggu tertua yang tertinggal bila belum pernah ada yang SELESAI), sampai `target`. Target ≤ SELESAI
 * terakhir → kosong (rerun = no-op). Dibatasi `MAKS_MINGGU_SUSULAN` minggu tertua.
 */
export function daftarMingguEvaluasi(target: string, s: StatusJobKpiCod): string[] {
  if (s.terakhirSelesai !== null && target <= s.terakhirSelesai) return [];
  let awal: string;
  if (s.terakhirSelesai !== null) awal = geserMinggu(s.terakhirSelesai, 1);
  else if (s.tertuaBelumSelesai !== null && s.tertuaBelumSelesai < target) {
    awal = s.tertuaBelumSelesai;
  } else awal = target;
  const hasil: string[] = [];
  for (let m = awal; m <= target && hasil.length < MAKS_MINGGU_SUSULAN; m = geserMinggu(m, 1)) {
    hasil.push(m);
  }
  return hasil;
}

export interface HasilMingguKpiCod {
  readonly mingguMulai: string;
  readonly status: "SELESAI" | "GAGAL" | "DIPEGANG" | "LEASE_HILANG" | "TANPA_AMBANG";
  readonly ambangId: string | null;
  readonly dievaluasi: number;
  readonly lolos: number;
  readonly diaktifkan: number;
  readonly dicabut: number;
  readonly sudahAda: number;
  readonly dilewati: number;
  readonly galat: number;
}

export type PeristiwaKpiCod =
  | ({ readonly kode: "KPI_COD_MINGGU" } & HasilMingguKpiCod)
  | {
      readonly kode: "KPI_COD_AKUN_GALAT";
      readonly mingguMulai: string;
      readonly akunId: string;
      /** Nama kelas galat + SQLSTATE (bila ada); tanpa pesan galat (bisa memuat data). */
      readonly kelasGalat: string;
      readonly sqlstate: string | null;
    }
  | {
      readonly kode: "KPI_COD_PERUBAHAN";
      readonly mingguMulai: string;
      readonly akunId: string;
      readonly hasil: "DIAKTIFKAN" | "DICABUT";
    };

export interface OpsiJobKpiCod {
  readonly repo: RepoKpiCod;
  readonly alert: PencatatAlert;
  /** Identitas pemegang lease — unik per eksekusi job (bukan per proses). */
  readonly pemegang: string;
  readonly data?: unknown;
  readonly jam?: () => Date;
  readonly catat?: (p: PeristiwaKpiCod) => void;
  readonly batasHalaman?: number;
  readonly leaseMs?: number;
}

/** Kelas galat & SQLSTATE saja (pesan galat PG bisa memuat nilai baris → tidak dicatat). */
export function ringkasGalat(e: unknown): { kelasGalat: string; sqlstate: string | null } {
  const kelasGalat = e instanceof Error ? e.name : typeof e;
  const kode = (e as { code?: unknown } | null)?.code;
  const sebab = (e as { cause?: { code?: unknown } } | null)?.cause?.code;
  const sqlstate =
    typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)
      ? kode
      : typeof sebab === "string" && /^[0-9A-Z]{5}$/.test(sebab)
        ? sebab
        : null;
  return { kelasGalat, sqlstate };
}

function ambangSah(a: AmbangCodTersimpan): boolean {
  return galatAmbangKpiCod(a).length === 0;
}

async function evaluasiSatuMinggu(o: OpsiJobKpiCod, minggu: string): Promise<HasilMingguKpiCod> {
  const jam = o.jam ?? (() => new Date());
  const leaseMs = o.leaseMs ?? LEASE_KPI_COD_MS;
  const batas = o.batasHalaman ?? BATAS_HALAMAN_KPI_COD;
  const hasil = {
    mingguMulai: minggu,
    ambangId: null as string | null,
    dievaluasi: 0,
    lolos: 0,
    diaktifkan: 0,
    dicabut: 0,
    sudahAda: 0,
    dilewati: 0,
    galat: 0,
  };
  // Minggu yang sebelumnya sudah GAGAL dan gagal lagi → alert eskalasi (sekali per minggu).
  const pernahGagal = (await o.repo.statusMinggu(minggu)) === "GAGAL";
  const lease = await o.repo.ambilLease(minggu, o.pemegang, jam(), leaseMs);
  if (lease === null) return { ...hasil, status: "DIPEGANG" };

  const ambang = await o.repo.ambangUntukMinggu(minggu);
  if (ambang === null || !ambangSah(ambang)) {
    await o.alert({
      kode: "KPI_COD_TANPA_AMBANG",
      refJenis: "kpi_cod",
      ref: labelMingguIso(minggu),
      jendela: labelMingguIso(minggu),
      data: { mingguMulai: minggu, ambangId: ambang?.id ?? null },
    });
    await o.repo.selesaikan(minggu, o.pemegang, "SELESAI", jam());
    return { ...hasil, status: "TANPA_AMBANG", ambangId: ambang?.id ?? null };
  }
  hasil.ambangId = ambang.id;

  let cursor = lease.cursor;
  for (;;) {
    const akun = await o.repo.kandidat(minggu, cursor, batas);
    if (akun.length === 0) break;
    for (const akunId of akun) {
      const sekarang = jam();
      try {
        const h = await o.repo.evaluasiAkun(akunId, minggu, ambang, sekarang);
        if (h.jenis === "SUDAH_ADA") hasil.sudahAda++;
        else if (h.jenis === "DILEWATI") hasil.dilewati++;
        else {
          hasil.dievaluasi++;
          if (h.lolos) hasil.lolos++;
          if (h.diaktifkan) {
            hasil.diaktifkan++;
            o.catat?.({
              kode: "KPI_COD_PERUBAHAN",
              mingguMulai: minggu,
              akunId,
              hasil: "DIAKTIFKAN",
            });
          }
          if (h.dicabut) {
            hasil.dicabut++;
            o.catat?.({ kode: "KPI_COD_PERUBAHAN", mingguMulai: minggu, akunId, hasil: "DICABUT" });
          }
        }
      } catch (e) {
        // Akun lain tetap diproses; minggu ini ditandai GAGAL di akhir sehingga akun ini diulang.
        hasil.galat++;
        o.catat?.({ kode: "KPI_COD_AKUN_GALAT", mingguMulai: minggu, akunId, ...ringkasGalat(e) });
      }
      cursor = akunId;
      const masih = await o.repo.simpanKemajuan(
        minggu,
        o.pemegang,
        akunId,
        new Date(jam().getTime() + leaseMs),
      );
      if (!masih) return { ...hasil, status: "LEASE_HILANG" };
    }
    if (akun.length < batas) break;
  }

  if (hasil.galat > 0) {
    await o.repo.selesaikan(minggu, o.pemegang, "GAGAL", jam());
    await o.alert({
      kode: "KPI_COD_GAGAL",
      refJenis: "kpi_cod",
      ref: labelMingguIso(minggu),
      jendela: jamWibAlert(jam()),
      data: { mingguMulai: minggu, galat: hasil.galat },
    });
    if (pernahGagal) {
      await o.alert({
        kode: "KPI_COD_GAGAL_BERULANG",
        refJenis: "kpi_cod",
        ref: labelMingguIso(minggu),
        jendela: labelMingguIso(minggu),
        data: { mingguMulai: minggu, galat: hasil.galat },
      });
    }
    return { ...hasil, status: "GAGAL" };
  }
  await o.repo.selesaikan(minggu, o.pemegang, "SELESAI", jam());
  return { ...hasil, status: "SELESAI" };
}

/**
 * `COD.evaluasiMinggu` (§12.4) untuk semua minggu yang tertinggal sampai minggu target. Berhenti pada minggu
 * pertama yang tidak SELESAI (GAGAL, dipegang worker lain, atau lease hilang).
 */
export async function jalankanEvaluasiKpiCod(o: OpsiJobKpiCod): Promise<HasilMingguKpiCod[]> {
  const jam = o.jam ?? (() => new Date());
  const target = mingguDariData(o.data, jam());
  const daftar = daftarMingguEvaluasi(target, await o.repo.statusJob());
  const hasil: HasilMingguKpiCod[] = [];
  for (const minggu of daftar) {
    const h = await evaluasiSatuMinggu(o, minggu);
    hasil.push(h);
    o.catat?.({ kode: "KPI_COD_MINGGU", ...h });
    if (h.status !== "SELESAI" && h.status !== "TANPA_AMBANG") break;
  }
  return hasil;
}

type BossJob = Pick<PgBoss, "getQueue" | "createQueue" | "schedule" | "work">;

export async function daftarkanJobKpiCod(
  boss: BossJob,
  kerja: (data: unknown) => Promise<unknown>,
): Promise<void> {
  if ((await boss.getQueue(ANTREAN_KPI_COD)) === null) {
    await boss.createQueue(ANTREAN_KPI_COD, OPSI_ANTREAN_KPI_COD);
  }
  // WAJIB tz WIB + missed once (T-010 §4.1, N-09).
  await boss.schedule(ANTREAN_KPI_COD, CRON_KPI_COD, null, { tz: TZ_WIB, missed: "once" });
  await boss.work<unknown>(ANTREAN_KPI_COD, async (jobs) => {
    for (const j of jobs) await kerja(j.data);
  });
}
