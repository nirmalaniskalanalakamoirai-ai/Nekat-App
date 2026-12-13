import { describe, expect, it } from "vitest";
import { tujuanSetelahZona } from "./simpanan";

describe("tujuanSetelahZona", () => {
  it("kembali ke link grup yang valid", () => {
    expect(tujuanSetelahZona("/g/AB12CD")).toBe("/g/AB12CD");
  });
  it("kembali ke detail produk /p/{uuid} (T-028)", () => {
    const p = "/p/0b9c3a52-1111-4222-8333-444455556666";
    expect(tujuanSetelahZona(p)).toBe(p);
  });
  it("kembali ke checkout grup / layar Buat Grup (T-033c)", () => {
    expect(tujuanSetelahZona("/checkout/AB12CD")).toBe("/checkout/AB12CD");
    expect(tujuanSetelahZona("/grup/baru")).toBe("/grup/baru");
  });
  it("menolak tujuan lain (cegah open redirect)", () => {
    for (const t of [
      "/checkout/../akun",
      "/checkout/AB12CD/../../akun",
      "/grup/baru/../akun",
      "https://jahat.example",
      "//jahat.example",
      "/akun",
      "/g/../akun",
      "/p/../akun",
      "/p/bukan-uuid",
      "/p/0b9c3a52-1111-4222-8333-444455556666/../../akun",
      null,
    ]) {
      expect(tujuanSetelahZona(t)).toBe("/");
    }
  });
});
