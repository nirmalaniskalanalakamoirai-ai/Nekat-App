import { describe, expect, it } from "vitest";
import { bacaAngkaAtauKosong, menonaktifkanTerakhir, pratinjauKg, tampilAngka } from "./ongkir";

describe("bacaAngkaAtauKosong", () => {
  it("kosong → null (bukan 0); angka bulat & pemisah ribuan yang benar diterima", () => {
    expect(bacaAngkaAtauKosong("", 1_000_000)).toEqual({ ok: true, nilai: null });
    expect(bacaAngkaAtauKosong("   ", 1_000_000)).toEqual({ ok: true, nilai: null });
    expect(bacaAngkaAtauKosong("0", 1_000_000)).toEqual({ ok: true, nilai: 0 });
    expect(bacaAngkaAtauKosong("1.000", 1_000_000)).toEqual({ ok: true, nilai: 1_000 });
    expect(bacaAngkaAtauKosong("12.500", 1_000_000)).toEqual({ ok: true, nilai: 12_500 });
    expect(bacaAngkaAtauKosong("1.000.000", 1_000_000)).toEqual({ ok: true, nilai: 1_000_000 });
    expect(bacaAngkaAtauKosong("2500", 1_000_000)).toEqual({ ok: true, nilai: 2_500 });
  });

  it.each([
    "2.5",
    "1.50",
    "1.0000",
    "1000.000.0",
    ".500",
    "1.",
    "1 000",
    "-1",
    "1,5",
    "1e3",
    "abc",
  ])("%s ditolak (bukan pemisah ribuan yang benar)", (t) => {
    expect(bacaAngkaAtauKosong(t, 1_000_000).ok).toBe(false);
  });

  it("di atas maks ditolak; min 1 untuk kapasitas", () => {
    expect(bacaAngkaAtauKosong("1.001", 1_000).ok).toBe(false);
    expect(bacaAngkaAtauKosong("0", 1_000, 1).ok).toBe(false);
  });
});

describe("pratinjauKg & tampilAngka", () => {
  it("gram → kg; isian kosong/salah → kosong", () => {
    expect(pratinjauKg("20.000")).toBe("= 20 kg");
    expect(pratinjauKg("1500")).toBe("= 1,5 kg");
    expect(pratinjauKg("")).toBe("");
    expect(pratinjauKg("2.5")).toBe("");
  });

  it("null → Belum diatur", () => {
    expect(tampilAngka(null, "g")).toBe("Belum diatur");
    expect(tampilAngka(20_000, "g")).toBe("20.000 g");
  });
});

describe("menonaktifkanTerakhir", () => {
  const daftar = [
    { kode: "MOTOR", aktif: true },
    { kode: "TOSSA", aktif: false },
  ];
  it("hanya true saat mematikan satu-satunya armada aktif", () => {
    expect(menonaktifkanTerakhir(daftar, "MOTOR", false)).toBe(true);
    expect(menonaktifkanTerakhir(daftar, "MOTOR", true)).toBe(false);
    expect(menonaktifkanTerakhir(daftar, "TOSSA", false)).toBe(false);
    expect(
      menonaktifkanTerakhir([...daftar, { kode: "PICKUP", aktif: true }], "MOTOR", false),
    ).toBe(false);
  });
});
