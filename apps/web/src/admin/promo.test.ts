// Logika form promo panel admin (T-032): kosong = null (bukan 0), persen → basis poin tanpa float,
// waktu WIB eksplisit. Angka FIKTIF.
import { describe, expect, it } from "vitest";
import {
  bacaDaftarId,
  bacaPositifAtauKosong,
  bpKeTeks,
  isoKeWib,
  persenKeBp,
  persenKeBpBatas,
  wibKeIso,
} from "./promo";

describe("form promo", () => {
  it("persen → basis poin; kosong → null; format salah ditolak", () => {
    expect(persenKeBp("")).toEqual({ ok: true, nilai: null });
    expect(persenKeBp("12")).toEqual({ ok: true, nilai: 1_200 });
    expect(persenKeBp("12,5")).toEqual({ ok: true, nilai: 1_250 });
    expect(persenKeBp("0.01")).toEqual({ ok: true, nilai: 1 });
    expect(persenKeBp("99,99")).toEqual({ ok: true, nilai: 9_999 });
    for (const salah of ["0", "100", "12,345", "-1", "abc", "1.000"]) {
      expect(persenKeBp(salah).ok).toBe(false);
    }
  });

  it("basis poin → teks", () => {
    expect([bpKeTeks(null), bpKeTeks(1_200), bpKeTeks(1_250), bpKeTeks(1_205)]).toEqual([
      "",
      "12",
      "12,5",
      "12,05",
    ]);
  });

  it("angka positif: kosong = null, 0 ditolak", () => {
    expect(bacaPositifAtauKosong("", 100)).toEqual({ ok: true, nilai: null });
    expect(bacaPositifAtauKosong("0", 100).ok).toBe(false);
    expect(bacaPositifAtauKosong("12.500", 100_000)).toEqual({ ok: true, nilai: 12_500 });
  });

  it("waktu WIB ↔ ISO; daftar id unik", () => {
    expect(wibKeIso("2026-12-01T08:30")).toBe("2026-12-01T08:30:00+07:00");
    expect(wibKeIso("")).toBeNull();
    expect(isoKeWib("2026-12-01T01:30:00.000Z")).toBe("2026-12-01T08:30");
    expect(bacaDaftarId(" A, b\nA ")).toEqual(["a", "b"]);
  });

  it("batas bawah β: 0 boleh, kosong = null, desimal maks 2", () => {
    expect(persenKeBpBatas("0")).toEqual({ ok: true, nilai: 0 });
    expect(persenKeBpBatas("0,00")).toEqual({ ok: true, nilai: 0 });
    expect(persenKeBpBatas("5")).toEqual({ ok: true, nilai: 500 });
    expect(persenKeBpBatas("5,25")).toEqual({ ok: true, nilai: 525 });
    expect(persenKeBpBatas("")).toEqual({ ok: true, nilai: null });
    for (const salah of ["-1", "5,255", "abc", "10001"])
      expect(persenKeBpBatas(salah).ok).toBe(false);
  });
});
