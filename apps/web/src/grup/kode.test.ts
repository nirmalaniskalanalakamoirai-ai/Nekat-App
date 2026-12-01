import { describe, expect, it } from "vitest";
import { normalisasiKode, pathApiGrup, pathGrup, POLA_KODE_GRUP } from "./kode";

describe("kode grup (sama dengan CHECK DB grup_kode_link_format)", () => {
  it("pola sama persis dengan CHECK DB '^[A-HJ-NP-Z2-9]{6}$'", () => {
    expect(POLA_KODE_GRUP.source).toBe("^[A-HJ-NP-Z2-9]{6}$");
  });

  it("menerima kode sah dan menormalkan huruf kecil/spasi tepi", () => {
    expect(normalisasiKode("AB2CDE")).toBe("AB2CDE");
    expect(normalisasiKode("ab2cde")).toBe("AB2CDE");
    expect(normalisasiKode(" ab2cde ")).toBe("AB2CDE");
  });

  it("menolak karakter ambigu I, O, 0, 1", () => {
    for (const k of ["AB0CDE", "AB1CDE", "ABICDE", "ABOCDE"]) expect(normalisasiKode(k)).toBeNull();
  });

  it("menolak panjang salah, karakter aneh, dan undefined", () => {
    for (const k of ["", "ABCDE", "ABCDEFG", "AB-CDE", "AB CDE", "ABČDE2", "../../x", "AB%2FCD"])
      expect(normalisasiKode(k)).toBeNull();
    expect(normalisasiKode(undefined)).toBeNull();
  });

  it("path API & halaman selalu di-encode", () => {
    expect(pathApiGrup("AB2CDE")).toBe("/api/grup/AB2CDE");
    expect(pathApiGrup("AB2CDE", "/gabung")).toBe("/api/grup/AB2CDE/gabung");
    // Pertahanan berlapis: walau kode tak tervalidasi, tidak bisa keluar dari segmen.
    expect(pathApiGrup("../x?y")).toBe("/api/grup/..%2Fx%3Fy");
    expect(pathGrup("A/B")).toBe("/g/A%2FB");
  });
});
