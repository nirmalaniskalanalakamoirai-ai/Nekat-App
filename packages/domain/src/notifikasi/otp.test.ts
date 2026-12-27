import { describe, expect, it } from "vitest";
import {
  awalHariWib,
  jedaGagalOtpDetik,
  perluCaptchaOtp,
  sisaJedaGagalOtpDetik,
  tanggalWib,
} from "./otp.js";
import { WaGalat } from "./whatsapp.js";

describe("tanggal WIB untuk penghitung harian OTP", () => {
  it("pergantian hari mengikuti WIB (UTC+7), bukan UTC", () => {
    expect(tanggalWib(new Date("2026-11-28T16:59:59Z"))).toBe("2026-11-28");
    expect(tanggalWib(new Date("2026-11-28T17:00:00Z"))).toBe("2026-11-29");
    expect(awalHariWib(new Date("2026-11-28T20:00:00Z")).toISOString()).toBe(
      "2026-11-28T17:00:00.000Z",
    );
  });
});

describe("WaGalat", () => {
  it("pesan hanya memuat kelas & kode penyedia", () => {
    const g = new WaGalat("PENERIMA", { kodePenyedia: "131026" });
    expect(g.message).toBe("WhatsApp gagal: PENERIMA (131026)");
    expect(g.kelas).toBe("PENERIMA");
  });
});

describe("W-06 jeda bertahap & captcha (T-072)", () => {
  const k = { jedaGagalMulai: 3, jedaGagalDasarDetik: 30, jedaGagalMaksDetik: 900 };
  it("jeda 0 sebelum ambang, lalu dasar × 2^(gagal − mulai), dibatasi maks", () => {
    expect([0, 1, 2].map((g) => jedaGagalOtpDetik(g, k))).toEqual([0, 0, 0]);
    expect([3, 4, 5, 6, 7, 8, 9].map((g) => jedaGagalOtpDetik(g, k))).toEqual([
      30, 60, 120, 240, 480, 900, 900,
    ]);
    expect(jedaGagalOtpDetik(10_000, k)).toBe(900);
    expect(jedaGagalOtpDetik(Number.NaN, k)).toBe(0);
  });
  it("sisa jeda dari waktu gagal terakhir", () => {
    const t = new Date("2026-12-01T00:00:00Z");
    expect(sisaJedaGagalOtpDetik(3, t, new Date(t.getTime() + 10_000), k)).toBe(20);
    expect(sisaJedaGagalOtpDetik(3, t, new Date(t.getTime() + 30_000), k)).toBe(0);
    expect(sisaJedaGagalOtpDetik(3, null, t, k)).toBe(0);
    expect(sisaJedaGagalOtpDetik(1, t, t, k)).toBe(0);
  });
  it("captcha bila pemakaian jam ATAU hari ≥ ambang; anggaran 0 diabaikan", () => {
    const b = { anggaranPerJam: 600, anggaranPerHari: 5_000 };
    expect(perluCaptchaOtp({ jam: 419, hari: 3_499 }, b, 70)).toBe(false);
    expect(perluCaptchaOtp({ jam: 420, hari: 0 }, b, 70)).toBe(true);
    expect(perluCaptchaOtp({ jam: 0, hari: 3_500 }, b, 70)).toBe(true);
    expect(
      perluCaptchaOtp({ jam: 10_000, hari: 10_000 }, { anggaranPerJam: 0, anggaranPerHari: 0 }, 70),
    ).toBe(false);
  });
});
