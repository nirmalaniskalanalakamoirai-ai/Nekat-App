// T-078b (ADR-0002 K4, spec T-077 §3.2): aturan cakupan gudang admin (fungsi murni). DATA FIKTIF.
import { describe, expect, it } from "vitest";
import {
  dalamCakupanGudang,
  PERAN_ADMIN,
  putusanCakupanRute,
  saringanGudang,
  tentukanCakupan,
  type CakupanGudang,
} from "./akses.js";

const A = { id: "a", kode: "g-a", nama: "A" };
const B = { id: "b", kode: "g-b", nama: "B" };

describe("cakupan gudang admin (T-078b)", () => {
  it("operasional_gudang ada di PERAN_ADMIN", () => {
    expect(PERAN_ADMIN).toContain("operasional_gudang");
  });

  it("tentukanCakupan: operasional_gudang → TERBATAS (urut kode); peran lain → SEMUA walau ada baris gudang", () => {
    expect(tentukanCakupan(["operasional_gudang"], [B, A])).toEqual({
      jenis: "TERBATAS",
      gudang: [A, B],
    });
    expect(tentukanCakupan(["operasional_gudang"], [])).toEqual({ jenis: "TERBATAS", gudang: [] });
    expect(tentukanCakupan(["admin"], [A])).toEqual({ jenis: "SEMUA" });
    expect(tentukanCakupan([], [])).toEqual({ jenis: "SEMUA" });
  });

  it("putusanCakupanRute: undefined = GLOBAL; TERBATAS ditolak di GLOBAL; DIRI lolos; GUDANG butuh ≥ 1 gudang", () => {
    const semua: CakupanGudang = { jenis: "SEMUA" };
    const terbatas: CakupanGudang = { jenis: "TERBATAS", gudang: [A] };
    const kosong: CakupanGudang = { jenis: "TERBATAS", gudang: [] };
    for (const k of [undefined, "GLOBAL", "GUDANG", "DIRI"] as const) {
      expect(putusanCakupanRute(semua, k)).toBe("LOLOS");
    }
    expect(putusanCakupanRute(terbatas, undefined)).toBe("TOLAK");
    expect(putusanCakupanRute(terbatas, "GLOBAL")).toBe("TOLAK");
    expect(putusanCakupanRute(terbatas, "DIRI")).toBe("LOLOS");
    expect(putusanCakupanRute(terbatas, "GUDANG")).toBe("LOLOS");
    expect(putusanCakupanRute(kosong, "GUDANG")).toBe("TOLAK_TANPA_CAKUPAN");
    expect(putusanCakupanRute(kosong, undefined)).toBe("TOLAK");
    expect(putusanCakupanRute(kosong, "DIRI")).toBe("LOLOS");
  });

  it("dalamCakupanGudang & saringanGudang", () => {
    const terbatas: CakupanGudang = { jenis: "TERBATAS", gudang: [A] };
    expect(dalamCakupanGudang(terbatas, "a")).toBe(true);
    expect(dalamCakupanGudang(terbatas, "b")).toBe(false);
    expect(dalamCakupanGudang({ jenis: "SEMUA" }, "b")).toBe(true);
    expect(saringanGudang(terbatas)).toEqual(["a"]);
    expect(saringanGudang({ jenis: "TERBATAS", gudang: [] })).toEqual([]);
    expect(saringanGudang({ jenis: "SEMUA" })).toBeNull();
  });
});
