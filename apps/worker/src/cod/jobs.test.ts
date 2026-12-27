// Pendaftaran & orkestrasi J-11 (T-042): cron Senin 02.17 WIB `tz: Asia/Jakarta` + `missed: once`, minggu target,
// minggu terlewat berurutan, ambang kosong → gagal tertutup + alert, akun galat → minggu GAGAL + alert, lease.
import type {
  AmbangCodTersimpan,
  HasilEvaluasiAkunKpi,
  RepoKpiCod,
  StatusJobKpiCod,
} from "@nekat/db";
import { AMBANG_KPI_COD_KEPUTUSAN, type PermintaanAlert } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import {
  ANTREAN_KPI_COD,
  CRON_KPI_COD,
  daftarkanJobKpiCod,
  daftarMingguEvaluasi,
  jalankanEvaluasiKpiCod,
  MAKS_MINGGU_SUSULAN,
  mingguDariData,
  ringkasGalat,
  type PeristiwaKpiCod,
} from "./jobs.js";

// Senin 21 Des 2026 02.17 WIB.
const JAM = new Date("2026-12-20T19:17:00Z");

describe("daftarkanJobKpiCod", () => {
  it("antrean singleton + jadwal Senin 02.17 WIB missed once; pekerja meneruskan data", async () => {
    const dibuat: [string, Record<string, unknown>][] = [];
    const jadwal: unknown[][] = [];
    let pekerja: ((j: { data: unknown }[]) => Promise<void>) | null = null;
    const boss = {
      getQueue: () => Promise.resolve(null),
      createQueue: (n: string, o: Record<string, unknown>) => {
        dibuat.push([n, o]);
        return Promise.resolve();
      },
      schedule: (...a: unknown[]) => {
        jadwal.push(a);
        return Promise.resolve();
      },
      work: (_n: string, f: (j: { data: unknown }[]) => Promise<void>) => {
        pekerja = f;
        return Promise.resolve("id");
      },
    };
    const data: unknown[] = [];
    await daftarkanJobKpiCod(boss as never, (d) => {
      data.push(d);
      return Promise.resolve();
    });
    expect(dibuat).toEqual([
      [ANTREAN_KPI_COD, expect.objectContaining({ policy: "singleton", retryLimit: 3 })],
    ]);
    expect(jadwal).toEqual([
      ["cod-evaluasi-mingguan", "17 2 * * 1", null, { tz: "Asia/Jakarta", missed: "once" }],
    ]);
    expect(CRON_KPI_COD.startsWith("0 ")).toBe(false);
    await (pekerja as unknown as (j: { data: unknown }[]) => Promise<void>)([
      { data: null },
      { data: { minggu_mulai: "2026-12-07" } },
    ]);
    expect(data).toEqual([null, { minggu_mulai: "2026-12-07" }]);
  });
});

describe("mingguDariData", () => {
  it("bawaan = minggu lalu; manual = Senin yang sudah tutup", () => {
    expect(mingguDariData(null, JAM)).toBe("2026-12-14");
    expect(mingguDariData({}, JAM)).toBe("2026-12-14");
    expect(mingguDariData({ minggu_mulai: "2026-11-30" }, JAM)).toBe("2026-11-30");
  });
  it("bukan Senin / format salah / minggu berjalan → ditolak (tidak menebak)", () => {
    expect(() => mingguDariData({ minggu_mulai: "2026-12-15" }, JAM)).toThrow(/Senin/);
    expect(() => mingguDariData({ minggu_mulai: 20261214 }, JAM)).toThrow(RangeError);
    expect(() => mingguDariData("2026-12-14", JAM)).toThrow(RangeError);
    expect(() => mingguDariData({ minggu_mulai: "2026-12-21" }, JAM)).toThrow(/belum tutup/);
  });
});

describe("daftarMingguEvaluasi (minggu terlewat, tertua dulu)", () => {
  const s = (terakhirSelesai: string | null, tertuaBelumSelesai: string | null = null) => ({
    terakhirSelesai,
    tertuaBelumSelesai,
  });
  it("run pertama → hanya target; rerun minggu yang sama → kosong", () => {
    expect(daftarMingguEvaluasi("2026-12-14", s(null))).toEqual(["2026-12-14"]);
    expect(daftarMingguEvaluasi("2026-12-14", s("2026-12-14"))).toEqual([]);
    expect(daftarMingguEvaluasi("2026-12-07", s("2026-12-14"))).toEqual([]);
  });
  it("job mati 2 minggu → 3 minggu berurutan; minggu GAGAL tertua diulang lebih dulu", () => {
    expect(daftarMingguEvaluasi("2026-12-14", s("2026-11-23"))).toEqual([
      "2026-11-30",
      "2026-12-07",
      "2026-12-14",
    ]);
    expect(daftarMingguEvaluasi("2026-12-14", s(null, "2026-12-07"))).toEqual([
      "2026-12-07",
      "2026-12-14",
    ]);
  });
  it("dibatasi MAKS_MINGGU_SUSULAN minggu tertua", () => {
    const d = daftarMingguEvaluasi("2026-12-14", s("2025-01-06"));
    expect(d).toHaveLength(MAKS_MINGGU_SUSULAN);
    expect(d[0]).toBe("2025-01-13");
  });
});

// ---------------------------------------------------------------- orkestrasi dengan repo palsu

const AMBANG: AmbangCodTersimpan = {
  id: "ambang-1",
  ...AMBANG_KPI_COD_KEPUTUSAN,
  sumber: "BAWAAN_KEPUTUSAN",
  berlakuMulai: new Date("2026-11-17T17:00:00Z"),
  dibuatOlehNama: null,
  alasan: null,
};

class RepoPalsu implements RepoKpiCod {
  status: StatusJobKpiCod = { terakhirSelesai: null, tertuaBelumSelesai: null };
  ambang: AmbangCodTersimpan | null = AMBANG;
  akun = ["a1", "a2", "a3"];
  galat = new Set<string>();
  hasil: Record<string, HasilEvaluasiAkunKpi> = {};
  leaseAda = true;
  kehilanganLeaseSetelah: number | null = null;
  readonly selesai: [string, string][] = [];
  readonly dievaluasi: [string, string][] = [];
  readonly cursor: string[] = [];
  cursorAwal: string | null = null;

  statusJob() {
    return Promise.resolve(this.status);
  }
  statusSebelumnya: string | null = null;
  statusMinggu() {
    return Promise.resolve(this.statusSebelumnya);
  }
  ambilLease() {
    return Promise.resolve(this.leaseAda ? { cursor: this.cursorAwal } : null);
  }
  simpanKemajuan(_m: string, _p: string, c: string) {
    this.cursor.push(c);
    return Promise.resolve(
      this.kehilanganLeaseSetelah === null || this.cursor.length < this.kehilanganLeaseSetelah,
    );
  }
  selesaikan(m: string, _p: string, st: "SELESAI" | "GAGAL") {
    this.selesai.push([m, st]);
    return Promise.resolve(true);
  }
  ambangUntukMinggu() {
    return Promise.resolve(this.ambang);
  }
  kandidat(_m: string, setelah: string | null, batas: number) {
    return Promise.resolve(
      this.akun.filter((a) => setelah === null || a > setelah).slice(0, batas),
    );
  }
  evaluasiAkun(akunId: string, minggu: string): Promise<HasilEvaluasiAkunKpi> {
    this.dievaluasi.push([minggu, akunId]);
    if (this.galat.has(akunId)) return Promise.reject(new Error("db"));
    return Promise.resolve(
      this.hasil[akunId] ?? {
        jenis: "DIEVALUASI",
        lolos: true,
        diaktifkan: false,
        dicabut: false,
        sebelum: { aktif: false, mingguLolosBerturut: 0 },
        sesudah: { aktif: false, mingguLolosBerturut: 1 },
        alasanGagal: [],
        sebelumCabutManual: false,
        ditahanBlokir: false,
        waDiantre: false,
      },
    );
  }
}

const jalankan = (repo: RepoPalsu, alert: PermintaanAlert[] = [], data?: unknown) =>
  jalankanEvaluasiKpiCod({
    repo,
    pemegang: "uji",
    jam: () => JAM,
    data,
    batasHalaman: 2,
    alert: (a) => {
      alert.push(a);
      return Promise.resolve(true);
    },
  });

describe("jalankanEvaluasiKpiCod", () => {
  it("semua akun per halaman (cursor), hitungan per hasil, minggu SELESAI", async () => {
    const r = new RepoPalsu();
    r.hasil["a2"] = {
      jenis: "DIEVALUASI",
      lolos: false,
      diaktifkan: false,
      dicabut: true,
      sebelum: { aktif: true, mingguLolosBerturut: 4 },
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      alasanGagal: ["PENOLAKAN_MELEBIHI"],
      sebelumCabutManual: false,
      ditahanBlokir: false,
      waDiantre: true,
    };
    r.hasil["a3"] = { jenis: "SUDAH_ADA" };
    const h = await jalankan(r);
    expect(h).toEqual([
      expect.objectContaining({
        mingguMulai: "2026-12-14",
        status: "SELESAI",
        ambangId: "ambang-1",
        dievaluasi: 2,
        lolos: 1,
        dicabut: 1,
        sudahAda: 1,
        galat: 0,
      }),
    ]);
    expect(r.cursor).toEqual(["a1", "a2", "a3"]);
    expect(r.selesai).toEqual([["2026-12-14", "SELESAI"]]);
  });

  it("lanjut dari cursor tersimpan (run sebelumnya terputus)", async () => {
    const r = new RepoPalsu();
    r.cursorAwal = "a1";
    await jalankan(r);
    expect(r.dievaluasi.map(([, a]) => a)).toEqual(["a2", "a3"]);
  });

  it("minggu terlewat dievaluasi berurutan; minggu GAGAL menghentikan minggu sesudahnya + alert", async () => {
    const r = new RepoPalsu();
    r.status = { terakhirSelesai: "2026-11-30", tertuaBelumSelesai: null };
    r.galat.add("a2");
    const alert: PermintaanAlert[] = [];
    const h = await jalankan(r, alert);
    expect(h.map((x) => [x.mingguMulai, x.status, x.galat])).toEqual([["2026-12-07", "GAGAL", 1]]);
    // Akun lain tetap dievaluasi; minggu 14 Des tidak disentuh.
    expect(r.dievaluasi).toEqual([
      ["2026-12-07", "a1"],
      ["2026-12-07", "a2"],
      ["2026-12-07", "a3"],
    ]);
    expect(r.selesai).toEqual([["2026-12-07", "GAGAL"]]);
    expect(alert).toEqual([
      expect.objectContaining({ kode: "KPI_COD_GAGAL", refJenis: "kpi_cod", ref: "2026-W50" }),
    ]);
  });

  it("tanpa versi ambang sah → tidak menilai siapa pun, alert P1, minggu SELESAI, lanjut minggu berikutnya", async () => {
    const r = new RepoPalsu();
    r.status = { terakhirSelesai: "2026-11-30", tertuaBelumSelesai: null };
    let n = 0;
    r.ambangUntukMinggu = () =>
      Promise.resolve(n++ === 0 ? { ...AMBANG, id: "rusak", minSuksesBp: -1 } : AMBANG);
    const alert: PermintaanAlert[] = [];
    const h = await jalankan(r, alert);
    expect(h.map((x) => [x.mingguMulai, x.status])).toEqual([
      ["2026-12-07", "TANPA_AMBANG"],
      ["2026-12-14", "SELESAI"],
    ]);
    expect(r.dievaluasi.every(([m]) => m === "2026-12-14")).toBe(true);
    expect(alert).toEqual([
      expect.objectContaining({
        kode: "KPI_COD_TANPA_AMBANG",
        ref: "2026-W50",
        jendela: "2026-W50",
      }),
    ]);
  });

  it("lease dipegang worker lain → berhenti tanpa efek; lease hilang di tengah → berhenti", async () => {
    const r = new RepoPalsu();
    r.leaseAda = false;
    expect((await jalankan(r)).map((x) => x.status)).toEqual(["DIPEGANG"]);
    expect(r.dievaluasi).toEqual([]);

    const r2 = new RepoPalsu();
    r2.kehilanganLeaseSetelah = 1;
    expect((await jalankan(r2)).map((x) => x.status)).toEqual(["LEASE_HILANG"]);
    expect(r2.dievaluasi).toHaveLength(1);
    expect(r2.selesai).toEqual([]);
  });

  it("rerun minggu yang sudah SELESAI → tidak ada minggu yang dijalankan", async () => {
    const r = new RepoPalsu();
    r.status = { terakhirSelesai: "2026-12-14", tertuaBelumSelesai: null };
    expect(await jalankan(r)).toEqual([]);
    expect(r.dievaluasi).toEqual([]);
  });
});

describe("galat akun & eskalasi", () => {
  it("log hanya kelas galat + SQLSTATE (tanpa pesan); minggu yang GAGAL lagi → alert eskalasi", async () => {
    const r = new RepoPalsu();
    r.statusSebelumnya = "GAGAL";
    r.evaluasiAkun = () =>
      Promise.reject(Object.assign(new Error("nilai rahasia 0812"), { code: "40P01" }));
    const alert: PermintaanAlert[] = [];
    const catat: PeristiwaKpiCod[] = [];
    await jalankanEvaluasiKpiCod({
      repo: r,
      pemegang: "uji",
      jam: () => JAM,
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      catat: (p) => catat.push(p),
    });
    const g = catat.filter((p) => p.kode === "KPI_COD_AKUN_GALAT");
    expect(g[0]).toEqual({
      kode: "KPI_COD_AKUN_GALAT",
      mingguMulai: "2026-12-14",
      akunId: "a1",
      kelasGalat: "Error",
      sqlstate: "40P01",
    });
    expect(JSON.stringify(catat)).not.toContain("0812");
    expect(alert.map((a) => a.kode)).toEqual(["KPI_COD_GAGAL", "KPI_COD_GAGAL_BERULANG"]);
  });

  it("ringkasGalat membaca SQLSTATE dari cause (galat drizzle) dan menolak kode asing", () => {
    expect(ringkasGalat(Object.assign(new Error("x"), { cause: { code: "23505" } }))).toEqual({
      kelasGalat: "Error",
      sqlstate: "23505",
    });
    expect(ringkasGalat(new RangeError("x"))).toEqual({ kelasGalat: "RangeError", sqlstate: null });
    expect(ringkasGalat("teks")).toEqual({ kelasGalat: "string", sqlstate: null });
  });
});
