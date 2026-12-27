// Tes unit job pembersihan harian T-072 (tanpa DB): pengulangan batch, batas batch per run, tanggal batas OTP WIB,
// pendaftaran pg-boss (tz WIB + missed once).
import type { RepoPembersihan } from "@nekat/db";
import { describe, expect, it, vi } from "vitest";
import {
  ANTREAN_PEMBERSIHAN,
  CRON_PEMBERSIHAN,
  daftarkanJobPembersihan,
  jalankanPembersihan,
  tanggalWibMundur,
} from "./jobs.js";

function repoPalsu(hasil: { dihapus: number; dianonimkan: number }[]) {
  const panggil: { sekarang: Date; batas: number | undefined }[] = [];
  const otp: string[] = [];
  const repo: RepoPembersihan = {
    bersihkanAlamatBatch: (sekarang, batas) => {
      panggil.push({ sekarang, batas });
      return Promise.resolve(hasil.shift() ?? { dihapus: 0, dianonimkan: 0 });
    },
    bersihkanOtpGagalIp: (t) => {
      otp.push(t);
      return Promise.resolve(2);
    },
  };
  return { repo, panggil, otp };
}

describe("job pembersihan harian (T-072)", () => {
  const jam = () => new Date("2026-12-27T20:00:00Z"); // 28 Des 03.00 WIB

  it("mengulang batch penuh sampai batch tidak penuh; menjumlahkan; OTP per IP dibersihkan dengan tanggal WIB", async () => {
    const p = repoPalsu([
      { dihapus: 3, dianonimkan: 2 },
      { dihapus: 1, dianonimkan: 4 },
      { dihapus: 1, dianonimkan: 0 },
    ]);
    const h = await jalankanPembersihan({ repo: p.repo, jam, batas: 5 });
    expect(h).toEqual({
      dihapus: 5,
      dianonimkan: 6,
      batch: 3,
      otpGagalIpDihapus: 2,
      bersisa: false,
    });
    expect(p.panggil.every((x) => x.batas === 5)).toBe(true);
    // 7 hari sebelum 28 Des WIB = 21 Des.
    expect(p.otp).toEqual(["2026-12-21"]);
  });

  it("batas batch per run → berhenti dan menandai bersisa (diteruskan run berikutnya)", async () => {
    const p = repoPalsu(Array.from({ length: 10 }, () => ({ dihapus: 5, dianonimkan: 0 })));
    const h = await jalankanPembersihan({ repo: p.repo, jam, batas: 5, maksBatch: 3 });
    expect(h).toMatchObject({ dihapus: 15, batch: 3, bersisa: true });
  });

  it("tanggal WIB mundur mengikuti pergantian hari WIB", () => {
    expect(tanggalWibMundur(new Date("2026-12-27T16:59:00Z"), 0)).toBe("2026-12-27");
    expect(tanggalWibMundur(new Date("2026-12-27T17:00:00Z"), 0)).toBe("2026-12-28");
    expect(tanggalWibMundur(new Date("2026-12-27T17:00:00Z"), 7)).toBe("2026-12-21");
  });

  it("pendaftaran: antrean singleton, jadwal 03.41 WIB, missed once", async () => {
    const boss = {
      getQueue: vi.fn(() => Promise.resolve(null)),
      createQueue: vi.fn(() => Promise.resolve()),
      schedule: vi.fn(() => Promise.resolve()),
      work: vi.fn(() => Promise.resolve("id")),
    };
    await daftarkanJobPembersihan(boss as never, () => Promise.resolve());
    expect(boss.createQueue).toHaveBeenCalledWith(
      ANTREAN_PEMBERSIHAN,
      expect.objectContaining({ policy: "singleton" }),
    );
    expect(boss.schedule).toHaveBeenCalledWith(ANTREAN_PEMBERSIHAN, CRON_PEMBERSIHAN, null, {
      tz: "Asia/Jakarta",
      missed: "once",
    });
  });
});
