import { describe, expect, it } from "vitest";
import { linkMasuk, tujuanSetelahMasuk } from "../masuk/tujuan";
import { arahSetelahMasuk, linkPersetujuan, tujuanSetelahSetuju } from "./tujuan";

describe("arahSetelahMasuk", () => {
  const dok = (v: string | null) => [{ versiBerlaku: v }, { versiBerlaku: v }];
  it("perlu setuju → H-08 membawa tujuan", () => {
    expect(arahSetelahMasuk({ perluSetuju: true, dokumen: dok("2") }, "/g/AB")).toBe(
      "/persetujuan?kembali=%2Fg%2FAB",
    );
  });
  it("sudah setuju / status gagal dimuat → tujuan", () => {
    expect(arahSetelahMasuk({ perluSetuju: false, dokumen: dok("2") }, "/g/AB")).toBe("/g/AB");
    expect(arahSetelahMasuk(null, "/g/AB")).toBe("/g/AB");
  });
  it("dokumen belum dimuat di server → tujuan (tidak terjebak di H-08)", () => {
    expect(arahSetelahMasuk({ perluSetuju: true, dokumen: dok(null) }, "/g/AB")).toBe("/g/AB");
  });
});

describe("tujuanSetelahSetuju", () => {
  it.each([
    ["/g/AB12CD", "/g/AB12CD"],
    ["/checkout?slot=3", "/checkout?slot=3"],
    [null, "/"],
    ["https://jahat.contoh", "/"],
    ["//jahat.contoh", "/"],
    ["/persetujuan", "/"],
    ["/persetujuan?kembali=/g/x", "/"],
    ["/Persetujuan", "/"],
    ["/%70ersetujuan", "/"],
    ["/masuk", "/"],
  ])("%s → %s", (k, hasil) => {
    expect(tujuanSetelahSetuju(k)).toBe(hasil);
  });
});

describe("linkPersetujuan", () => {
  it("membawa halaman asal ter-encode", () => {
    expect(linkPersetujuan("/g/AB12CD")).toBe("/persetujuan?kembali=%2Fg%2FAB12CD");
    expect(linkPersetujuan("/")).toBe("/persetujuan");
    expect(linkPersetujuan("/persetujuan")).toBe("/persetujuan");
  });

  it("rantai halaman asal → masuk → persetujuan → asal tetap utuh (satu tingkat kembali=)", () => {
    // Halaman hanya memakai linkMasuk(asal); layar masuk sendiri yang meneruskan ke H-08 bila perlu.
    const asal = "/g/AB12CD?ajak=1";
    const masuk = new URL(linkMasuk(asal), "https://x.contoh");
    const setelahMasuk = tujuanSetelahMasuk(masuk.searchParams.get("kembali"));
    const h08 = new URL(linkPersetujuan(setelahMasuk), "https://x.contoh");
    expect(h08.pathname).toBe("/persetujuan");
    expect(tujuanSetelahSetuju(h08.searchParams.get("kembali"))).toBe(asal);
  });
});
