// Tes tampilan COD (T-034): kartu hanya untuk akun layak; batas diformat dari server; gagal → tidak tampil.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ambilStatusCod, COD_TIDAK_TERSEDIA } from "./api";
import { tampilkanCod, teksBatasCod } from "./teks";

describe("COD web", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tampil hanya bila tersedia dan batas diketahui", () => {
    expect(tampilkanCod(undefined)).toBe(false);
    expect(tampilkanCod({ tersedia: false, batasRp: null })).toBe(false);
    expect(tampilkanCod({ tersedia: true, batasRp: null })).toBe(false);
    expect(tampilkanCod({ tersedia: true, batasRp: 500_000 })).toBe(true);
  });

  it("teks batas memakai rupiah dari server (P-18: sebelum Poin NEKAT)", () => {
    expect(teksBatasCod(500_000)).toBe(
      "Maksimal Rp500.000 per pesanan (sebelum Poin NEKAT dipakai).",
    );
  });

  it("gagal tertutup: 401 / respons rusak / jaringan → tidak tersedia", async () => {
    const jawab = (status: number, isi: unknown) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.resolve(new Response(JSON.stringify(isi), { status }))),
      );
    jawab(401, { kode: "BELUM_MASUK" });
    expect(await ambilStatusCod()).toEqual(COD_TIDAK_TERSEDIA);
    jawab(200, { tersedia: true, batasRp: -5 });
    expect(await ambilStatusCod()).toEqual(COD_TIDAK_TERSEDIA);
    jawab(200, { tersedia: true, batasRp: 500_000 });
    expect(await ambilStatusCod()).toEqual({ tersedia: true, batasRp: 500_000 });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("offline"))),
    );
    expect(await ambilStatusCod()).toEqual(COD_TIDAK_TERSEDIA);
  });
});
