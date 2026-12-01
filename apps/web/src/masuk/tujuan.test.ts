import { describe, expect, it } from "vitest";
import { formatMenitDetik, linkMasuk, tujuanBilaBelumMasuk, tujuanSetelahMasuk } from "./tujuan";

describe("tujuan setelah masuk (anti open redirect)", () => {
  it.each([
    ["/g/AB12CD", "/g/AB12CD"],
    ["/checkout?slot=3", "/checkout?slot=3"],
    ["/cari?q=gula%20pasir", "/cari?q=gula%20pasir"],
    ["/cari?q=1%2F2+kg", "/cari?q=1%2F2+kg"],
    ["/cari?q=1%2E5kg", "/cari?q=1%2E5kg"],
    ["/p/gula-%C3%A9", "/p/gula-%C3%A9"],
    [
      "/tagihan/0193b9a0-0000-7000-8000-000000000001",
      "/tagihan/0193b9a0-0000-7000-8000-000000000001",
    ],
  ])("%s diterima", (masuk, hasil) => {
    expect(tujuanSetelahMasuk(masuk)).toBe(hasil);
  });

  it.each([
    null,
    "",
    "//jahat.contoh",
    "/\\jahat.contoh",
    "https://jahat.contoh",
    "javascript:alert(1)",
    "/masuk",
    "/masuk?kembali=/g/X",
    "/ada spasi",
    "/g/../admin",
    "/..",
    "/%2F%2Fjahat.contoh",
    "/%5cjahat.contoh",
    "/g/AB%2f..%2fadmin",
    "/g/%2e%2e/admin",
    "/g/%2E%2E/admin",
    "/g/.%2e/admin",
    "/%2e",
    "/%6Dasuk",
    "/%6dasuk/x",
    "/%4Dasuk",
    "/MASUK",
    "/Masuk?kembali=/g/X",
    "/masuk/",
    "/g/%252e%252e/admin",
    "/g/%E0%A4%A",
    `/${"a".repeat(600)}`,
  ])("%j → beranda", (masuk) => {
    expect(tujuanSetelahMasuk(masuk)).toBe("/");
  });

  it("linkMasuk membawa asal yang aman", () => {
    expect(linkMasuk("/g/AB12CD")).toBe("/masuk?kembali=%2Fg%2FAB12CD");
    expect(linkMasuk("//x")).toBe("/masuk");
  });

  it("hitung mundur m:ss", () => {
    expect(formatMenitDetik(60)).toBe("1:00");
    expect(formatMenitDetik(9)).toBe("0:09");
    expect(formatMenitDetik(-3)).toBe("0:00");
  });
});

describe("tujuanBilaBelumMasuk (T-016c: saldo/tagihan 401 → /masuk?kembali=…)", () => {
  it("401 → link masuk dengan halaman asal", () => {
    expect(tujuanBilaBelumMasuk(401, "/tagihan/abc-123")).toBe(
      "/masuk?kembali=%2Ftagihan%2Fabc-123",
    );
    expect(tujuanBilaBelumMasuk(401, "/saldo?cursor=5")).toBe(
      "/masuk?kembali=%2Fsaldo%3Fcursor%3D5",
    );
  });
  it("asal tidak aman tetap ke /masuk polos (tanpa open redirect)", () => {
    expect(tujuanBilaBelumMasuk(401, "//jahat.contoh")).toBe("/masuk");
  });
  it("status lain (403 dibekukan/CSRF, 404, 500, tanpa status) → null", () => {
    for (const s of [403, 404, 500, 0, null, undefined]) {
      expect(tujuanBilaBelumMasuk(s, "/tagihan/abc")).toBeNull();
    }
  });
});
