import { describe, expect, it } from "vitest";
import { bacaAngkaAtauKosong, tampilAngka } from "./ongkir";

describe("bacaAngkaAtauKosong", () => {
  it("kosong → null (bukan 0); angka bulat & pemisah ribuan diterima", () => {
    expect(bacaAngkaAtauKosong("", 1_000)).toEqual({ ok: true, nilai: null });
    expect(bacaAngkaAtauKosong("   ", 1_000)).toEqual({ ok: true, nilai: null });
    expect(bacaAngkaAtauKosong("0", 1_000)).toEqual({ ok: true, nilai: 0 });
    expect(bacaAngkaAtauKosong("1.000", 1_000)).toEqual({ ok: true, nilai: 1_000 });
  });

  it.each(["-1", "1,5", "1e3", "abc", "1001"])("%s ditolak", (t) => {
    expect(bacaAngkaAtauKosong(t, 1_000).ok).toBe(false);
  });

  it("min 1 untuk kapasitas", () => {
    expect(bacaAngkaAtauKosong("0", 1_000, 1).ok).toBe(false);
  });
});

describe("tampilAngka", () => {
  it("null → Belum diatur", () => {
    expect(tampilAngka(null, "g")).toBe("Belum diatur");
    expect(tampilAngka(20_000, "g")).toBe("20.000 g");
  });
});
