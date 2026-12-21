// Pendaftaran & orkestrasi J-16 (T-041): cron 06.07 ber-`tz: Asia/Jakarta` + `missed: once` (TC-NJ-24/41),
// tanggal kemarin WIB di batas tengah malam, data manual, peristiwa log tanpa nominal.
import type { HasilBuatLaporan, RepoLaporanHarian } from "@nekat/db";
import { describe, expect, it } from "vitest";
import {
  ANTREAN_LAPORAN,
  CRON_LAPORAN,
  daftarkanJobLaporan,
  jalankanLaporanHarian,
  tanggalDariData,
  type PeristiwaLaporan,
} from "./jobs.js";

describe("daftarkanJobLaporan", () => {
  it("antrean singleton + jadwal 06.07 WIB missed once; pekerja meneruskan data", async () => {
    const dibuat: [string, Record<string, unknown>][] = [];
    const jadwal: [string, string, unknown, Record<string, unknown> | undefined][] = [];
    let pekerja: ((j: { data: unknown }[]) => Promise<void>) | null = null;
    const boss = {
      getQueue: () => Promise.resolve(null),
      createQueue: (n: string, o: Record<string, unknown>) => {
        dibuat.push([n, o]);
        return Promise.resolve();
      },
      schedule: (n: string, c: string, d?: unknown, o?: Record<string, unknown>) => {
        jadwal.push([n, c, d, o]);
        return Promise.resolve();
      },
      work: (_n: string, f: (j: { data: unknown }[]) => Promise<void>) => {
        pekerja = f;
        return Promise.resolve("id");
      },
    };
    const data: unknown[] = [];
    await daftarkanJobLaporan(boss as never, (d) => {
      data.push(d);
      return Promise.resolve();
    });
    expect(dibuat).toEqual([
      [ANTREAN_LAPORAN, expect.objectContaining({ policy: "singleton", retryLimit: 3 })],
    ]);
    expect(jadwal).toEqual([
      [ANTREAN_LAPORAN, "7 6 * * *", null, { tz: "Asia/Jakarta", missed: "once" }],
    ]);
    expect(CRON_LAPORAN.startsWith("0 ")).toBe(false);
    await (pekerja as unknown as (j: { data: unknown }[]) => Promise<void>)([
      { data: null },
      { data: { tanggal: "2026-12-01" } },
    ]);
    expect(data).toEqual([null, { tanggal: "2026-12-01" }]);
  });
});

describe("tanggalDariData", () => {
  it("bawaan = kemarin WIB; 06.07 WIB = 23.07 UTC hari sebelumnya", () => {
    expect(tanggalDariData(null, new Date("2026-12-19T23:07:00Z"))).toBe("2026-12-19");
    expect(tanggalDariData(undefined, new Date("2026-12-19T16:59:59Z"))).toBe("2026-12-18");
    expect(tanggalDariData({}, new Date("2026-12-19T23:07:00Z"))).toBe("2026-12-19");
    expect(tanggalDariData({ tanggal: "2026-11-30" }, new Date("2026-12-21T00:00:00Z"))).toBe(
      "2026-11-30",
    );
  });
  it("data rusak ditolak (tidak menebak)", () => {
    expect(() => tanggalDariData({ tanggal: "2026-02-30" }, new Date())).toThrow(RangeError);
    expect(() => tanggalDariData({ tanggal: 20261201 }, new Date())).toThrow(RangeError);
    expect(() => tanggalDariData("2026-12-01", new Date())).toThrow(RangeError);
  });
  it("run manual: tanggal hari ini atau sesudahnya (WIB) ditolak; kemarin boleh", () => {
    // 21 Des 00.30 WIB = 20 Des 17.30 UTC.
    const jam = new Date("2026-12-20T17:30:00Z");
    expect(() => tanggalDariData({ tanggal: "2026-12-21" }, jam)).toThrow(/sebelum hari ini/);
    expect(() => tanggalDariData({ tanggal: "2027-01-01" }, jam)).toThrow(RangeError);
    expect(tanggalDariData({ tanggal: "2026-12-20" }, jam)).toBe("2026-12-20");
  });
});

describe("jalankanLaporanHarian", () => {
  const repo = (h: Omit<HasilBuatLaporan, "tanggal">, dipanggil: [string, Date][]) =>
    ({
      buatLaporan: (tanggal: string, sekarang: Date) => {
        dipanggil.push([tanggal, sekarang]);
        return Promise.resolve({ tanggal, ...h });
      },
    }) satisfies RepoLaporanHarian;

  it("memanggil repo dengan tanggal kemarin & mencatat hanya kode/tanggal/jumlah", async () => {
    const dipanggil: [string, Date][] = [];
    const log: PeristiwaLaporan[] = [];
    const jam = new Date("2026-12-19T23:07:00Z");
    await jalankanLaporanHarian({
      repo: repo({ dibuat: true, penerima: 2, konfigurasiPenerimaTidakSah: false }, dipanggil),
      jam: () => jam,
      catat: (p) => log.push(p),
    });
    expect(dipanggil).toEqual([["2026-12-19", jam]]);
    expect(log).toEqual([{ kode: "LAPORAN_DIBUAT", tanggal: "2026-12-19", penerima: 2 }]);
  });

  it("sudah ada → LAPORAN_SUDAH_ADA; penerima 0 / konfigurasi tidak sah → LAPORAN_TANPA_PENERIMA", async () => {
    const log: PeristiwaLaporan[] = [];
    const catat = (p: PeristiwaLaporan) => log.push(p);
    await jalankanLaporanHarian({
      repo: repo({ dibuat: false, penerima: 0, konfigurasiPenerimaTidakSah: false }, []),
      data: { tanggal: "2026-12-01" },
      catat,
    });
    await jalankanLaporanHarian({
      repo: repo({ dibuat: true, penerima: 0, konfigurasiPenerimaTidakSah: true }, []),
      data: { tanggal: "2026-12-02" },
      catat,
    });
    expect(log).toEqual([
      { kode: "LAPORAN_SUDAH_ADA", tanggal: "2026-12-01", penerima: 0 },
      {
        kode: "LAPORAN_TANPA_PENERIMA",
        tanggal: "2026-12-02",
        penerima: 0,
        konfigurasiTidakSah: true,
      },
    ]);
  });
});
