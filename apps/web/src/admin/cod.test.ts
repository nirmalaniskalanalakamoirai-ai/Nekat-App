// Tes fungsi murni panel COD (T-034).
import { describe, expect, it } from "vitest";
import {
  bpDariIsian,
  hitunganDariIsian,
  KATEGORI_COD_WEB,
  LABEL_KATEGORI_COD,
  LABEL_LOG_COD,
  persenTampil,
} from "./cod";

describe("panel COD", () => {
  it("persen basis poin ↔ isian", () => {
    expect(persenTampil(9500)).toBe("95%");
    expect(persenTampil(9550)).toBe("95,5%");
    expect(persenTampil(9555)).toBe("95,55%");
    expect(persenTampil(-1)).toBe("—");
    expect(bpDariIsian("95")).toBe(9500);
    expect(bpDariIsian(" 95,5 ")).toBe(9550);
    expect(bpDariIsian("95.25")).toBe(9525);
    expect(bpDariIsian("100")).toBe(10_000);
    for (const x of ["100,01", "abc", "", "-1", "95,555"]) expect(bpDariIsian(x)).toBeNull();
  });

  it("hitungan bilangan bulat 0..1000", () => {
    expect(hitunganDariIsian("0")).toBe(0);
    expect(hitunganDariIsian("2")).toBe(2);
    for (const x of ["1001", "1.5", "-1", ""]) expect(hitunganDariIsian(x)).toBeNull();
  });
});

describe("T-072 K-53 blokir COD (label)", () => {
  it("kategori DIBLOKIR & log BLOKIR/BUKA_BLOKIR berlabel; kategori web = kategori server", () => {
    expect(KATEGORI_COD_WEB).toEqual([
      "LAYAK",
      "BERJALAN",
      "DIBLOKIR",
      "DICABUT_MANUAL",
      "BELUM_LAYAK",
    ]);
    expect(LABEL_KATEGORI_COD.DIBLOKIR).toBe("Diblokir COD");
    expect(LABEL_LOG_COD["BLOKIR"]).toBe("Blokir COD");
    expect(LABEL_LOG_COD["BUKA_BLOKIR"]).toBe("Blokir COD dilepas");
  });
});
